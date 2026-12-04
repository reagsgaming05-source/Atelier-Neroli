"""Pipeline complet : PDF → pages → formulaire + pièces → propositions → lignes."""
from __future__ import annotations

import datetime as dt
import logging
import re
import unicodedata
from pathlib import Path

from .forms import is_form_page, parse_form
from .models import Block, Dossier, FareLine, PageData, Piece
from .ocr import load_pages
from .pieces import (
    analyse_block, est_recap_voyage, est_suite, find_amounts, guess_rubrique, is_releve, lire_voyage_groupe, motif_hors_depense,
    operations_releve, suite_recap_voyage,
)
from .rules import _chf_debite, compute_rows, nombre_court, numeroter, propose
from .segment import normalize, segment_page
from .textutils import recoller_decimales

log = logging.getLogger(__name__)

NUMERO_RE = re.compile(r"[A-Z]{3}\d{6}")


def is_decompte_page(page: PageData) -> bool:
    """Page « Décompte DGEO » déjà établie (jointe au dossier) : on l'ignore."""
    text = normalize(" ".join(w.text for w in page.words))
    return "decompte dgeo" in text and ("total du remboursement" in text or "charge de l'etat" in text)


def _strip_accents(s: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFKD", s) if not unicodedata.combining(c))


def make_numero(filename: str, enseignant: str, date_debut: str | None) -> str:
    m = NUMERO_RE.search(Path(filename).stem.upper())
    if m:
        return m.group(0)
    if enseignant and date_debut:
        parts = [p for p in re.split(r"[\s,]+", _strip_accents(enseignant)) if len(p) > 2 and not p.endswith(".")]
        last = parts[-1] if parts else ""
        letters = re.sub(r"[^A-Z]", "", last.upper())[:3]
        try:
            d, mth, y = date_debut.split(".")
            return f"{letters}{int(d):02d}{int(mth):02d}{y[-2:]}" if len(letters) == 3 else ""
        except ValueError:
            return ""
    return ""


def guess_type(form: dict) -> str:
    t = normalize(form.get("type_activite_texte") or "")
    if "camp" in t or "colonie" in t or "sejour" in t:
        return "camp"
    if form.get("date_debut") and form.get("date_fin") and form["date_debut"] != form["date_fin"]:
        return "camp"
    for e in form.get("form_expenses", []):
        if e.categorie == "Hébergement" and (e.paye_commune or e.paye_enseignant or e.cout_total):
            return "camp"
    return "course"


def analyse_pdf(
    pdf_path: str | Path,
    work_dir: str | Path,
    dossier_id: str,
    filename: str = "",
    pages: list[PageData] | None = None,
    engine: str = "",
    progress=None,
    type_activite: str | None = None,
) -> Dossier:
    if pages is None:
        pages, engine = load_pages(pdf_path, work_dir, progress=progress)
    form_pages: list[PageData] = []
    for p in pages:
        if not p.words:
            p.kind = "empty"
        elif is_decompte_page(p):
            p.kind = "decompte"
        elif is_form_page(p):
            p.kind = "form"
            form_pages.append(p)
    form = parse_form(form_pages)
    warnings = list(form.pop("warnings", []))
    if not form_pages:
        warnings.append("Formulaire de décompte non détecté dans le PDF : complétez les effectifs à la main.")
    non_lues = [p.number for p in pages if p.source == "none"]
    if non_lues and engine.startswith("tesseract"):
        s = "s" if len(non_lues) > 1 else ""
        warnings.append(
            f"Page{s} {', '.join(map(str, non_lues))} non lue{s} : la lecture a dépassé son délai. "
            "Regardez-la et ajoutez ses justificatifs à la main."
        )
    pieces = lire_pieces(pages)
    filename = filename or Path(pdf_path).name
    dossier = Dossier(
        id=dossier_id,
        filename=filename,
        numero=make_numero(filename, form.get("enseignant", ""), form.get("date_debut")),
        # Le type choisi à l'envoi doit être connu avant propose() : celui-ci ramène à « Autre »
        # toute rubrique absente de la liste du type, et l'imposer après coup ne rendait plus
        # « Hébergement », « Nourriture » ou « Cuisinière » à un camp détecté comme course.
        type_activite=(type_activite if type_activite in ("course", "camp") else guess_type(form)),  # type: ignore[arg-type]
        pages=pages,
        pieces=pieces,
        warnings=warnings,
        ocr_engine=engine,
        date_decompte=dt.date.today().strftime("%d.%m.%Y"),
        **form,
    )
    if not pieces:
        dossier.warnings.append("Aucune pièce justificative détectée.")
    numeroter(dossier)
    propose(dossier)
    ecarter_hors_depenses(dossier)
    ecarter_montants_invraisemblables(dossier)
    montants_chf_des_releves(dossier)
    ecarter_factures_refacturees(dossier)
    renumeroter(dossier)
    rapprocher_du_formulaire(dossier)
    voyages_de_groupe(dossier)
    for p in dossier.pieces:  # les annexes repérées en dernier n'ont pas de n° non plus
        if (p.exclusion_reason or "").startswith(MOTIFS_ANNEXE):
            p.numero = ""
    formulaire_colonne_vertebrale(dossier)
    factures_mixtes(dossier)
    ecarter_eleves_seulement(dossier)
    indices_de_quantite(dossier)
    memes_montants(dossier)
    compute_rows(dossier)
    return dossier


def _chf(p: Piece, dossier: Dossier) -> float | None:
    """Montant CHF connu d'une pièce, sans taux deviné."""
    if p.total is None:
        return None
    if p.currency == "EUR":
        return p.total_chf
    return round(p.total, 2)


def _ligne_deja_lue(a: float, dossier: Dossier) -> bool:
    """Ce montant du formulaire est déjà celui d'une pièce lue (on ne le donne pas à une autre)."""
    return any(q.include and _chf(q, dossier) is not None and abs(_chf(q, dossier) - a) <= 0.011 for q in dossier.pieces)


CATEGORIES_FORMULAIRE = {"Nourriture": "Nourriture", "Hébergement": "Hébergement", "Transport": "Transport"}


def _rubrique_du_formulaire(p: Piece, e) -> None:
    """La catégorie du formulaire (Nourriture, Hébergement, Transport, Divers) l'emporte sur un
    mot-clé de la pièce ; « Divers » contredit Nourriture, Hébergement ou Transport : Activité."""
    if p.rubrique in ("Cuisinier", "Voiture de camp"):
        return  # lus sur la pièce elle-même (salaire du cuisinier, frais de voiture) : ils priment
    rub = CATEGORIES_FORMULAIRE.get(e.categorie)
    if e.categorie == "Divers" and p.rubrique in ("Nourriture", "Hébergement", "Transport", "Autre"):
        rub = "Activité"
    if rub and rub != p.rubrique:
        p.notes.append(f"Rubrique « {rub} » d'après le formulaire (au lieu de « {p.rubrique} »).")
        p.rubrique = rub


def _page_source(p: Piece) -> int:
    """Page du relevé qui a donné le montant CHF d'une pièce (sinon sa propre page)."""
    for n in p.notes:
        m = re.search(r"relevé de paiement \(page (\d+)\)", n)
        if m:
            return int(m.group(1))
    return p.page


def _chf_estime(p: Piece, dossier: Dossier) -> float | None:
    if p.currency != "EUR" or p.total is None:
        return _chf(p, dossier)
    if p.total_chf:
        return p.total_chf
    taux = p.rate or dossier.taux_eur_chf or 0.93
    return round(p.total * taux, 2)


REFACTURATION_RE = re.compile(r"frais avances|remboursement des frais|refactur|debours|frais engages pour votre compte")


def ecarter_factures_refacturees(dossier: Dossier) -> None:
    """Facture d'une agence qui avance les frais puis les refacture en CHF (« Remboursement des
    frais avancés pour la visite… ») : la facture d'origine en EUR, jointe derrière, n'est pas une
    pièce de plus. Comptées toutes les deux, la visite l'était deux fois.

    On écarte les pièces en EUR des pages qui suivent (jusqu'à la prochaine pièce en CHF) dont la
    contre-valeur, seule ou additionnée aux précédentes, retombe à 2,5 % près sur la facture."""
    pieces = dossier.pieces
    for i, f in enumerate(pieces):
        if not f.include or f.currency != "CHF" or not f.total or not REFACTURATION_RE.search(normalize(f.text)):
            continue
        cumul = 0.0
        suivantes = []
        for q in pieces[i + 1:]:
            if q.page > f.page + 6 or (q.currency == "CHF" and q.include and q.total):
                break
            if q.currency != "EUR" or q.total is None or q.kind in ("recepisse", "recu_carte", "taux_change"):
                continue
            est = _chf_estime(q, dossier) or 0.0
            cumul += est
            suivantes.append(q)
            seule = abs(est - f.total) <= 0.025 * f.total
            if seule or abs(cumul - f.total) <= 0.025 * f.total:
                for r in ([q] if seule else suivantes):
                    r.include = False
                    r.exclusion_reason = (
                        f"Facture d'origine, avancée puis refacturée en CHF par le justificatif n° {f.numero or '?'} "
                        f"({f.total:.2f}) : pas une pièce de plus"
                    )
                break


def _numeros(txt: str) -> list[str]:
    """« 4-7 » → 4, 5, 6, 7 ; « 35 / 36 » → 35, 36 ; « 9 à 19 »."""
    out: list[str] = []
    for part in re.split(r"[,;/+]|\bet\b", txt or ""):
        m = re.fullmatch(r"\s*(\d{1,3})\s*(?:-|à|a)\s*(\d{1,3})\s*", part)
        if m and int(m.group(1)) <= int(m.group(2)) <= int(m.group(1)) + 60:
            out += [str(k) for k in range(int(m.group(1)), int(m.group(2)) + 1)]
        elif re.fullmatch(r"\s*\d{1,3}\s*", part):
            out.append(part.strip())
    return out


# Exclusion proposée seulement pour un repas explicitement destiné aux élèves (décompte fait à la
# main : le pique-nique et le repas de midi des élèves sont exclus). « Collations pour les élèves »,
# des entrées « per alunno » restent comptées : au plus une note.
ELEVES_SEULS_RE = re.compile(r"pique-?nique|repas (?:de )?midi (?:des )?eleves?|pranzo (?:degli )?alunni")
ELEVES_NOTE_RE = re.compile(r"collations? (?:pour les |des )?eleves|pour les eleves|per alunno|students only|solo (?:gli )?alunni")
PROFS_RE = re.compile(r"enseignant|accompagn|prof\b|profs\b|teacher|docent|lehrer|maitre|adulte|adult")


def rapprocher_du_formulaire(dossier: Dossier) -> None:
    """Le formulaire tapé de la commune donne, ligne par ligne, n° de pièce et montant CHF.

    Une pièce dont le montant CHF tombe sur une seule ligne du formulaire en reçoit le n° (si la
    ligne n'en porte qu'un) et le descriptif. La numérotation par ordre de lecture se décalait dès
    qu'une page jointe ou un ticket manquait ; les n° du formulaire sont ceux du papier."""
    lignes = []
    for e in dossier.form_expenses:
        montants = [a for a in (e.paye_enseignant, e.paye_commune, e.cout_total) if a]
        if montants:
            lignes.append((e, montants, _numeros(e.pieces)))
    if not lignes:
        return
    pris: set[str] = set()
    porteurs: set[int] = set()  # pièces dont le n° vient du formulaire
    montants_form = {round(a, 2) for _, montants, _ in lignes for a in montants}
    lignes_prises: set[int] = set()
    for p in dossier.pieces:
        chf = _chf(p, dossier)
        if chf is None or chf < 1 or not (p.include or p.kind not in ("recepisse", "recu_carte", "taux_change")):
            continue
        if (p.exclusion_reason or "").startswith(MOTIFS_SANS_NUMERO):
            continue  # pièce comptable, demande de remboursement : ni n° ni ligne du formulaire
        retenue_ou_tarifs = p.include or (p.exclusion_reason or "").startswith(("Aucun tarif adulte", "Accompagnants invités"))
        if retenue_ou_tarifs and p.currency == "CHF" and round(chf, 2) not in montants_form:
            # Facture qui couvre plusieurs classes (facture CFF du mois : 2'983.80, dont 1'441.20 pour
            # ce voyage) : le formulaire donne la ligne qui concerne ce dossier. On la propose, avec
            # le total de la facture en clair, et la personne vérifie.
            dans_texte = {a.value for a in find_amounts(p.text.split("\n"))}
            cands = [(k, e, a) for k, (e, montants, nums) in enumerate(lignes) for a in montants
                     if a >= 20 and a in dans_texte and k not in lignes_prises and len(nums) <= 1 and a < chf]
            if len({a for _, _, a in cands}) == 1:
                k, e, a = cands[0]
                lignes_prises.add(k)
                p.notes.append(
                    f"Total de la facture {chf:.2f} ; le formulaire retient {a:.2f} (« {e.descriptif or e.categorie} »), "
                    f"une de ses lignes : {a:.2f} est proposé, vérifiez."
                )
                p.total = a
                p.fares = []
                p.mode = "prorata"
                p.include, p.exclusion_reason = True, None  # la dépense figure au formulaire
                chf = a
        ok = [(e, nums) for e, montants, nums in lignes if any(abs(a - chf) <= 0.011 for a in montants)]
        if len(ok) != 1:
            continue
        e, nums = ok[0]
        desc = e.descriptif or e.categorie
        if p.include:
            _rubrique_du_formulaire(p, e)
        if len(nums) == 1 and nums[0] not in pris:
            pris.add(nums[0])
            porteurs.add(p.id)
            if p.numero != nums[0]:
                avant = p.numero
                p.numero = nums[0]
                p.notes.append(f"N° {nums[0]} d'après le formulaire (« {desc} », {chf:.2f})" + (f", au lieu de {avant} par ordre de lecture." if avant else "."))
        else:
            p.notes.append(f"Montant conforme au formulaire (« {desc} », {chf:.2f}).")
        if ELEVES_SEULS_RE.search(normalize(desc)) and p.include and len(nums) <= 1:
            p.include = False
            p.exclusion_reason = f"Ne concerne que les élèves, d'après le formulaire (« {desc} ») : rien pour l'État. Recochez si des enseignant·e·s en ont profité."


    # Pièce en EUR sans montant CHF connu : si une seule ligne du formulaire (un seul n°, pas encore
    # prise) a un montant CHF plausible pour elle (cours de 0.88 à 1.00), elle donne le montant
    # débité et le n°, à vérifier (« Solde atelier pâtes, 37 : 648.34 » pour une facture de 700.00 EUR).
    for p in dossier.pieces:
        if not p.include or p.currency != "EUR" or p.total_chf or not p.total or _chf_debite(p, dossier):
            continue
        libres = [(k, e, a, nums) for k, (e, montants, nums) in enumerate(lignes) for a in montants
                  if len(nums) <= 1 and (not nums or nums[0] not in pris) and k not in lignes_prises and not _ligne_deja_lue(a, dossier)]
        cands = [c for c in libres if 0.88 * p.total <= c[2] <= 1.0 * p.total]
        if len({c[2] for c in cands}) != 1:
            # sinon un mot du descriptif sur la pièce : « Activité Planétarium lundi » ↔ « Planetario »
            texte = normalize(p.text)
            cands = [c for c in libres if any(m[:8] in texte for m in re.findall(r"[a-z]{7,}", normalize(c[1].descriptif or ""))
                                               if m[:8] not in ("activite", "paiement", "payees p"))]
        if len({c[2] for c in cands}) == 1:
            k, e, a, nums = cands[0]
            lignes_prises.add(k)
            p.total_chf = a
            if nums:
                pris.add(nums[0])
                porteurs.add(p.id)
                p.numero = nums[0]
            _rubrique_du_formulaire(p, e)
            p.notes = [n for n in p.notes if not n.startswith("Pièce en EUR")]
            p.notes.append(f"Montant CHF {a:.2f}" + (f" et n° {nums[0]}" if nums else "")
                           + f" d'après le formulaire (« {e.descriptif or e.categorie} ») : vérifiez.")
    # Ligne du formulaire pour plusieurs pièces (« Tickets carte EC, 9 à 19, 1957.80 ») : une suite
    # de pièces consécutives, autant que de n°, dont les montants CHF font ce total (à 5 ct près),
    # reçoit ces n° dans l'ordre.
    comptees = [p for p in dossier.pieces if p.include and _chf(p, dossier) is not None]
    for e, montants, nums in lignes:
        if len(nums) < 2 or any(n in pris for n in nums):
            continue
        k = len(nums)
        for a in montants:
            suites = [comptees[i:i + k] for i in range(len(comptees) - k + 1)
                      if not any(q.id in porteurs for q in comptees[i:i + k])
                      and abs(sum(_chf(q, dossier) for q in comptees[i:i + k]) - a) <= 0.05]
            if len(suites) == 1:
                # dans l'ordre du papier : un ticket lu sur sa page prend la place de son relevé
                for q, n in zip(sorted(suites[0], key=_page_source), nums):
                    q.numero = n
                    porteurs.add(q.id)
                    pris.add(n)
                    q.notes.append(f"N° {n} d'après le formulaire (« {e.descriptif or e.categorie} », {k} pièces, total {a:.2f}).")
                break
    # Un n° repris du formulaire ne doit pas rester en double sur une autre pièce numérotée par
    # ordre de lecture : celle-ci perd son n°, et la page demande de l'écrire d'après le papier.
    for p in dossier.pieces:
        if p.numero in pris and p.id not in porteurs:
            p.notes.append(f"Le n° {p.numero} proposé par ordre de lecture est celui d'une autre pièce d'après le formulaire : écrivez le n° du papier.")
            p.numero = ""


QTE_LIGNE_RE = re.compile(r"^\s*(\d{1,3})\s*[xX×]?\s+([A-Za-zÀ-ÿ][^\d]{2,40}?)\s+(\d+[.,]\d{2})\b")


COUVERTS_RE = re.compile(r"couverts?\s*:?\s*(\d{1,3})\b|^(?!.*couverts?\s*:?\s*\d)(?:.*\D)?(\d{1,3})\s*couverts?\b")


ARTICLE_RE = re.compile(r"^\s*([A-Za-zÀ-ÿ][^\n]{2,40}?)\s+(-?\d+[.,]\d{2})\s*$")
NON_ARTICLE_RE = re.compile(r"total|tva|mwst|iva|vat|chf\s*$|^chf|euro|eur\b|espece|bar\b|cash|carte|card|pay|rendu|monnay|rabais|client|ticket|duplicata")


def _articles(p: Piece) -> list[str]:
    """Articles d'un ticket, un par ligne et sans quantité, avant la ligne du total ; seulement s'ils
    font ensemble le total (sinon ce n'est pas une liste d'articles sûre)."""
    if not p.total:
        return []
    noms, somme = [], 0.0
    for l in p.text.split("\n"):
        n = normalize(l)
        if TOTAL_LIGNE_RE.match(n):
            break
        m = ARTICLE_RE.match(recoller_decimales(l))
        # un article seul : pas de quantité ni de prix unitaire dans le libellé (« Petits pains 27
        # 0.80 21.60 » en compte 27) ; « 33cl », « 200g » restent des libellés
        if m and re.search(r"(?<![\w.,])\d+(?:[.,]\d+)?(?![\w.,])", m.group(1)):
            continue
        if m and not NON_ARTICLE_RE.search(n) and re.search(r"[a-z]{3,}", normalize(m.group(1))):
            noms.append(m.group(1).strip(" .:-"))
            somme += float(m.group(2).replace(",", "."))
    return noms if noms and abs(somme - p.total) <= 0.011 else []


TOTAL_LIGNE_RE = re.compile(r"^\W*total\b")


def indices_de_quantite(dossier: Dossier) -> None:
    """Règle confirmée : sur un ticket sans annotation, comparer la quantité aux effectifs.

    * toutes les quantités = le nombre de titré·e·s (2 menus, 2 cafés) : les profs seulement →
      comptée en entier (saisie directe) ;
    * la plus grande quantité ≤ le nombre d'élèves (17 gobelets pour 23 élèves) : les élèves
      seulement → écartée ;
    * plus que le nombre d'élèves (24 couverts pour 22 élèves) : les profs en ont pris aussi →
      règle de trois.
    Le motif est écrit sur la pièce ; la case « compter » et le mode de calcul restent à un clic."""
    eff = dossier.effectifs
    titres, eleves = eff.titres, eff.eleves
    if not titres or not eleves:
        return
    for p in dossier.pieces:
        if (not p.include or p.mode != "prorata" or p.kind not in ("billet", "autre") or p.rubrique not in ("Nourriture", "Activité")
                or is_releve(normalize(p.text))):
            continue
        qtes = []
        for l in p.text.split("\n"):
            m = QTE_LIGNE_RE.match(l)
            if m:
                qtes.append((int(m.group(1)), m.group(2).strip(" .:-")))
            mc = COUVERTS_RE.search(normalize(l))
            # « Couverts: 1 » : la valeur par défaut d'une caisse de bar, pas un nombre de personnes
            if mc and int(mc.group(1) or mc.group(2)) > 1:
                qtes.append((int(mc.group(1) or mc.group(2)), "couverts"))
        articles = [] if qtes else _articles(p)
        if articles:
            # un article par ligne, sans quantité (« Coca Cola zero 6.30 », « Kinley tonic 6.00 ») : un
            # article par personne
            qtes = [(len(articles), " + ".join(articles)[:60])]
        if not qtes:
            continue
        couverts = [q for q, quoi in qtes if quoi == "couverts"]
        # les personnes servies : les couverts s'ils sont imprimés, sinon la somme des quantités
        # (« 23 menus enfant » + « 2 plats du jour » = 25 personnes, pas 23)
        q_max = max(couverts) if couverts else sum(q for q, _ in qtes)
        quoi = "couverts" if couverts else " + ".join(f"{q} {t}" for q, t in qtes)[:60]
        if not couverts and all(q == titres for q, _ in qtes):
            q_max, quoi = titres, qtes[0][1]
            p.mode = "entier"  # type: ignore[assignment]
            p.notes.append(f"« {titres} {quoi} » = {titres} enseignant·e·s titré·e·s : les profs seulement → compté en entier (à confirmer).")
        elif titres < q_max <= eleves:
            p.include = False
            p.exclusion_reason = f"{q_max} ({quoi}) pour {eleves} élèves : les élèves seulement → écarté (à confirmer ; recochez si les profs en ont pris)."
        elif q_max > eleves:
            p.notes.append(f"{q_max} ({quoi}) pour {eleves} élèves : les profs en ont pris aussi → règle de trois.")


def ecarter_eleves_seulement(dossier: Dossier) -> None:
    """Règle confirmée : ce qui ne concerne que les élèves est exclu quand c'est écrit sur la pièce
    (« collations pour les élèves », « pique-nique élèves », « 4,50 € per alunno »)."""
    for p in dossier.pieces:
        if not p.include:
            continue
        n = normalize(p.text)
        m = ELEVES_SEULS_RE.search(n)
        if m and not PROFS_RE.search(n):
            p.include = False
            p.exclusion_reason = f"Ne concerne que les élèves (« {m.group(0)} ») : rien pour l'État. Recochez si des enseignant·e·s en ont profité."
            continue
        m = ELEVES_NOTE_RE.search(n)
        if m:
            p.notes.append(f"Mentionne « {m.group(0)} » : comptée. Décochez si la dépense ne concerne que les élèves.")


# ---------------------------------------------------------------------------
# Du bloc à la pièce : pièces sur plusieurs pages, relevés de paiement, documents joints
# ---------------------------------------------------------------------------


def _norm_block(block: Block) -> str:
    return normalize("\n".join(l.text for l in block.lines))


def lire_pieces(pages: list[PageData]) -> list[Piece]:
    """Une pièce par bloc, sauf la suite d'un document de plusieurs pages.

    Une facture de deux pages donnait deux pièces : la première avec le « à reporter » de bas
    de page pour total, la seconde avec le vrai total — la dépense était comptée une fois et demie,
    sans un mot. La page qui commence par « Page 2/2 », « (suite) » ou « Report » est rattachée à
    la pièce de la page précédente."""
    pieces: list[Piece] = []
    dernier: Block | None = None  # dernier bloc lu, pour y rattacher une page de suite
    debut: dict[int, int] = {}  # id de pièce → première page
    for p in pages:
        if p.kind != "pieces":
            continue
        blocs = segment_page(p)
        if len(blocs) > 1 and is_releve(normalize(" ".join(w.text for w in p.words))):
            # Relevé de compte, ordre e-finance : un seul document par page. Découpé en blocs, ses
            # morceaux sans en-tête (« Montant du versement EUR 300.00 ») passaient pour des pièces.
            lignes = [l for b in blocs for l in b.lines]
            lignes.sort(key=lambda l: (l.y0, l.x0))
            bb = (min(b.bbox[0] for b in blocs), min(b.bbox[1] for b in blocs), max(b.bbox[2] for b in blocs), max(b.bbox[3] for b in blocs))
            blocs = [Block(page=p.number, bbox=bb, lines=lignes)]
        for i, block in enumerate(blocs):
            n = _norm_block(block)
            if (
                i == 0 and dernier is not None and pieces and dernier.page < p.number
                and (est_suite(n) or (est_recap_voyage(_norm_block(dernier)) and suite_recap_voyage(n)))
                and not is_releve(n) and not is_releve(_norm_block(dernier))
                and pieces[-1].kind not in ("recepisse", "recu_carte", "taux_change")
            ):
                fusion = Block(page=dernier.page, bbox=dernier.bbox, lines=dernier.lines + block.lines)
                ancien = pieces[-1]
                piece = analyse_block(fusion, ancien.id)
                premiere = debut.get(ancien.id, ancien.page)
                piece.notes.append(f"Pièce sur plusieurs pages (pages {premiere} à {p.number}) : lue comme une seule pièce.")
                pieces[-1] = piece
                dernier = fusion
                continue
            piece = analyse_block(block, len(pieces) + 1)
            debut[piece.id] = p.number
            pieces.append(piece)
            dernier = block
    return pieces


MONTANT_INVRAISEMBLABLE = 20000.0  # aucun justificatif d'une course ou d'un camp n'atteint ce montant


def ecarter_montants_invraisemblables(dossier: Dossier) -> None:
    """Un total de 256'110.62 sur un ticket Coop (chiffres de plusieurs lignes recollés par l'OCR),
    le solde d'un relevé de compte (489'358.96) : un tel montant ne part pas en silence dans le
    décompte. La pièce est écartée avec le montant lu, la personne le corrige d'un geste."""
    for p in dossier.pieces:
        if p.include and p.total is not None and p.total >= MONTANT_INVRAISEMBLABLE:
            p.include = False
            p.exclusion_reason = f"Montant lu invraisemblable ({p.total:,.2f}) : vérifiez le total et saisissez-le".replace(",", "'")


def ecarter_hors_depenses(dossier: Dossier) -> None:
    """Relevés de paiement et documents joints (demande de remboursement, avance, caisse de
    classe…) : jamais comptés, avec le motif en clair."""
    textes_pages = {pg.number: normalize(" ".join(w.text for w in pg.words)) for pg in dossier.pages}
    for p in dossier.pieces:
        n = normalize(p.text)
        if is_releve(n):
            p.include = False
            p.exclusion_reason = "Relevé ou confirmation de paiement : il donne le montant CHF débité d'une pièce, ce n'est pas une pièce de plus"
            continue
        motif = motif_hors_depense(n)
        page = textes_pages.get(p.page, "")
        if not motif and any(k in page for k in ("demande de remboursement", "caisse de classe")) or (
            not motif and ("piece comptable" in page or "pcecomptable" in page)
        ):
            # document d'une page entière, découpé en morceaux : le motif vaut pour toute la page
            motif = motif_hors_depense(page)
        if motif:
            p.include = False
            p.exclusion_reason = motif


def montants_chf_des_releves(dossier: Dossier) -> None:
    """Montant CHF d'une pièce en EUR : le débit lu sur son relevé de paiement, frais compris.

    C'est le montant que retient la personne qui établit les décomptes (« EUR 325.00 au cours de
    0.9287 + 1.5 % de frais = 306.36 »). Sans lui, la pièce était convertie au premier taux venu du
    dossier, sans les frais. Le relevé dont EUR, taux et CHF se confirment passe avant un relevé
    mal lu ; le plus proche qui suit la pièce passe avant les autres."""
    ops = []
    for q in dossier.pieces:
        if not is_releve(normalize(q.text)):
            continue
        lus = operations_releve(q.text.split("\n"))
        for op in lus:
            ops.append((q, op))
        if lus:
            op = lus[0]
            q.currency, q.total, q.total_chf = "EUR", op.eur, op.chf
            q.rate = round(op.chf / op.eur, 6) if op.eur else q.rate
            q.notes = [n for n in q.notes if not n.startswith("Pièce en EUR")]
            q.notes.append("Paiement lu : " + " ; ".join(
                f"EUR {o.eur:.2f}" + (f" au cours de {o.taux}" if o.taux else "") + f" = CHF {o.chf:.2f}" + (" (calculé)" if o.calcule else "")
                for o in lus))
    if not ops:
        return
    # Tickets collés bord à bord sur une page (dix tickets italiens, certains de travers) : lus en
    # un seul bloc, ils donnent un total qui n'est celui d'aucun ticket. Quand ce bloc n'est pas un
    # ticket seul, il est écarté ; les tickets payés par carte sont repris par leur relevé, plus bas.
    for p in dossier.pieces:
        if p.include and p.currency == "EUR" and _plusieurs_tickets(p.text):
            p.include = False
            p.exclusion_reason = (
                "Plusieurs tickets collés lus ensemble (le total lu n'est celui d'aucun) : les tickets payés par carte "
                "sont comptés d'après leur relevé de paiement ; ajoutez les autres à la main"
            )
    pris: set[int] = set()
    for p in dossier.pieces:
        if not p.include or p.currency != "EUR" or p.total is None or is_releve(normalize(p.text)):
            continue
        cands = [(i, q, op) for i, (q, op) in enumerate(ops) if i not in pris and abs(op.eur - p.total) < 0.005]
        if not cands:
            continue
        i, q, op = min(cands, key=lambda c: (not c[2].exact, c[2].calcule, (0 if c[1].page >= p.page else 1000) + abs(c[1].page - p.page)))
        pris.add(i)
        avant = p.total_chf
        p.total_chf = op.chf
        p.notes = [n for n in p.notes if not n.startswith("Pièce en EUR")]
        doute = "" if op.exact else " — à vérifier sur le relevé"
        p.notes.append(f"Montant CHF débité d'après le relevé de paiement (page {q.page}) : EUR {p.total:.2f} = CHF {op.chf:.2f}{doute}.")
        if avant is not None and abs(avant - op.chf) > 0.01:
            p.notes.append(f"Montant CHF lu sur la pièce ({avant:.2f}) différent du débit du relevé ({op.chf:.2f}) : vérifiez lequel est juste.")
    # Paiement par carte dont le ticket n'a pas été lu seul (collé avec d'autres) : le relevé
    # (« Justificatif comptable », un achat, un montant) devient la pièce, avec ses montants EUR et
    # CHF débités. La personne vérifie le ticket papier ; c'est ce montant qu'elle retient.
    nouvelles: list[tuple[int, Piece]] = []
    for i, (q, op) in enumerate(ops):
        if i in pris:
            continue
        n = normalize(q.text)
        if not (CARTE_RE.search(n) and len(operations_releve(q.text.split("\n"))) == 1):
            continue
        # rubrique d'après le commerçant seul (lignes après « CARTE NO ») : « au cours de » faisait
        # d'un repas un « cours », donc une « Activité »
        commercant = n.split("carte no", 1)[1] if "carte no" in n else ""
        rub = guess_rubrique(commercant, "autre") if commercant else "Nourriture"
        if rub not in ("Nourriture", "Transport", "Activité", "Hébergement"):
            rub = "Nourriture"
        nouvelles.append((dossier.pieces.index(q) + 1, Piece(
            id=0, page=q.page, bbox=q.bbox, kind="billet", vendor=q.vendor, date=q.date, currency="EUR", total=op.eur,
            total_chf=op.chf, rubrique=rub, mode="prorata", include=True, text=q.text,
            notes=[f"Ticket payé par carte, lu d'après son relevé de paiement (page {q.page}) : EUR {op.eur:.2f} = CHF {op.chf:.2f}"
                   + ("" if op.exact else " (à vérifier)") + ". Vérifiez le ticket papier et sa rubrique."],
        )))
    for k, (pos, piece) in enumerate(nouvelles):
        dossier.pieces.insert(pos + k, piece)
    if nouvelles:
        for k, p in enumerate(dossier.pieces, start=1):
            p.id = k
        # Restes des tickets collés sur les pages qui précèdent leurs relevés : sans montant CHF ni
        # en-tête de ticket, ce sont des morceaux de ces tickets, déjà comptés par leur relevé.
        premiere = min(q.page for _, q in nouvelles)
        for p in dossier.pieces:
            if (p.include and p.kind == "autre" and p.currency == "EUR" and not p.total_chf
                    and premiere - 6 <= p.page < premiere):
                p.include = False
                p.exclusion_reason = (
                    "Plusieurs tickets collés lus ensemble (morceau sans montant CHF) : les tickets payés par carte "
                    "sont comptés d'après leur relevé de paiement ; ajoutez les autres à la main"
                )


CARTE_RE = re.compile(r"apple pay|achat/service|achat\b|details de la transaction|paiement par carte|carte no")
TICKET_FIN_RE = re.compile(r"totale complessivo|importo pagato|documento commerciale|^totale?\b|^importo\b", re.M)


def _plusieurs_tickets(text: str) -> bool:
    """Plusieurs tickets de caisse dans un seul bloc : plusieurs « DOCUMENTO COMMERCIALE », ou
    plusieurs lignes de total aux montants différents."""
    n = normalize(text)
    if n.count("documento commerciale") >= 2 or n.count("totale complessivo") >= 2:
        return True
    totaux = set()
    for l in text.split("\n"):
        if TICKET_FIN_RE.search(normalize(l)):
            totaux |= {a.value for a in find_amounts([l])}
    return len(totaux) >= 3


def voyages_de_groupe(dossier: Dossier) -> None:
    """Récapitulatif CFF d'un voyage de groupe : ses tarifs, trajet par trajet, vont à la pièce du
    montant facturé (la facture CFF, ou le récapitulatif lui-même) ; les billets de ses trajets,
    joints derrière (Trenitalia « Payment: Cash »), ne sont pas des pièces de plus."""
    for r in list(dossier.pieces):
        if not est_recap_voyage(normalize(r.text)):
            continue
        vg = lire_voyage_groupe(r.text.split("\n"))
        if vg is None or not vg.fares:
            continue
        cible = r
        if vg.facture is not None:
            autres = [p for p in dossier.pieces if p is not r and p.include and p.total is not None and abs(p.total - vg.facture) < 0.005
                      and p.page < r.page and p.kind not in ("recepisse", "recu_carte", "taux_change")]
            if autres:
                cible = autres[-1]
                r.include = False
                r.exclusion_reason = f"Détail des trajets de la pièce de la page {cible.page} (ses tarifs y sont repris) : pas une pièce de plus"
        cible.fares = vg.fares
        cible.mode = "direct"
        cible.include, cible.exclusion_reason = True, None
        if vg.facture is not None:
            cible.total = vg.facture
        cible.notes = [n for n in cible.notes if not n.startswith("Somme des lignes")]
        cible.notes.append(
            f"Voyage de groupe : {len(vg.trajets)} trajet(s) du montant facturé"
            + (f" ({vg.facture:.2f})" if vg.facture is not None else "") + " : "
            + " ; ".join(f"{a} → {b}" for a, b, _ in vg.trajets)
            + ". Tarifs adultes retenus trajet par trajet."
        )
        # billets des trajets joints derrière
        for p in dossier.pieces:
            if p is cible or p is r or not p.include or p.page <= r.page or p.page > r.page + 25:
                continue
            n = normalize(p.text)
            for a, b, jour in vg.trajets:
                if _station(a) in n and _station(b) in n and (not jour or _meme_jour(jour, n)):
                    p.include = False
                    p.exclusion_reason = f"Billet du trajet {a} → {b} du voyage de groupe (pièce de la page {cible.page}) : pas une pièce de plus"
                    break


def _station(nom: str) -> str:
    return re.split(r"\s+", nom.strip())[0][:8]


def _meme_jour(jour: str, n: str) -> bool:
    j, m = jour.split(".")
    return bool(re.search(rf"\b0?{j}[./]0?{m}[./]\d{{2,4}}", n))


# Pièces qui ne sont pas des justificatifs à part entière : elles n'ont pas de n° sur le papier.
MOTIFS_ANNEXE = ("Relevé ou confirmation", "Demande de remboursement", "Coordonnées bancaires", "Liste des voyageurs",
                 "Conditions générales", "Facture d'origine", "Détail des trajets", "Billet du trajet", "Plusieurs tickets collés")


def renumeroter(dossier: Dossier) -> None:
    """Numéros par ordre de lecture, sans les annexes (relevés, détails, morceaux de tickets) : avec
    elles, tous les n° suivants étaient décalés."""
    rang = 0
    for p in dossier.pieces:
        if p.kind in ("recepisse", "recu_carte", "taux_change") or (p.exclusion_reason or "").startswith(MOTIFS_ANNEXE):
            p.numero = ""
        else:
            rang += 1
            p.numero = str(rang)


# ---------------------------------------------------------------------------
# Le formulaire comme colonne vertébrale : chaque ligne explique une pièce, ou plusieurs
# ---------------------------------------------------------------------------

MOTS_VIDES_FORMULAIRE = {"pour", "par", "des", "les", "une", "avec", "personnes", "eleves", "aller", "retour", "midi", "soir", "solde", "payees", "paye", "facture", "tickets", "montant"}
MOTIFS_SANS_NUMERO = MOTIFS_ANNEXE + ("Pièce comptable", "Caisse de classe", "Annotation", "Fait partie de la pièce")
SOUS_TOTAL_PERSONNE_RE = re.compile(r"^\W*sous[\s-]?tot\w*\W*(\d+[.,]\d{2})\b", re.I)


def _depense_reelle(p: Piece) -> bool:
    """Un justificatif de dépense (compté ou non), pas une annexe ni un document joint."""
    return p.kind not in ("recepisse", "recu_carte", "taux_change") and not (p.exclusion_reason or "").startswith(MOTIFS_SANS_NUMERO)


def _lignes_du_formulaire(dossier: Dossier) -> list[tuple]:
    out = []
    for e in dossier.form_expenses:
        montants = sorted({round(a, 2) for a in (e.paye_enseignant, e.paye_commune, e.cout_total) if a and a >= 1})
        if montants:
            out.append((e, montants, _numeros(e.pieces)))
    return out


def _porteur_du_formulaire(p: Piece) -> str:
    """N° de pièce repris du formulaire (écrit dans une note), sinon vide."""
    for n in p.notes:
        m = re.search(r"\bN° (\d{1,3}) d'après le formulaire|et n° (\d{1,3}) d'après le formulaire", n)
        if m:
            return m.group(1) or m.group(2)
    return ""


def _prix_par_personne(pieces: list[Piece]) -> tuple[float, list[Piece]] | None:
    """Tickets d'une activité payée par personne (bowling : « Lucie / École / 2 Game Bowling
    10.00 CHF / Sous Tot 10.00 CHF », une personne après l'autre). Le prix par personne est le
    sous-total qui revient au moins trois fois ; les tickets qui le portent sont ceux des personnes."""
    compte: dict[float, int] = {}
    par_ticket: dict[int, float] = {}
    for p in pieces:
        for l in p.text.split("\n"):
            m = SOUS_TOTAL_PERSONNE_RE.match(l)
            if m:
                v = round(float(m.group(1).replace(",", ".")), 2)
                compte[v] = compte.get(v, 0) + 1
    if not compte:
        return None
    prix = max(compte, key=lambda v: (compte[v], -v))
    if compte[prix] < 3 or prix <= 0:
        return None
    for p in pieces:
        n = sum(1 for l in p.text.split("\n") if (m := SOUS_TOTAL_PERSONNE_RE.match(l)) and abs(float(m.group(1).replace(",", ".")) - prix) < 0.005)
        if n:
            par_ticket[p.id] = n
    tickets = [p for p in pieces if p.id in par_ticket and p.total]
    return (prix, tickets) if tickets else None


def _compter_prix_par_personne(groupe: list[Piece], dossier: Dossier, desc: str) -> bool:
    """Règle confirmée (exception de la règle des quantités) : sur des tickets au prix par personne,
    plus de personnes que d'élèves → les profs en font partie : prix par personne × titré·e·s, en
    saisie directe (« Pce 2 (10*2) ») ; pas plus que les élèves → les élèves seulement. Le groupe
    devient une seule pièce, comme sur le papier ; ce qui n'est pas au prix par personne (sirop)
    n'est pas compté."""
    pp = _prix_par_personne(groupe)
    eff = dossier.effectifs
    if pp is None or not eff.eleves:
        return False
    prix, tickets = pp
    personnes = round(sum(t.total for t in tickets) / prix)
    tete = groupe[0]
    reste = "+".join(f"{q.total:.2f}" for q in groupe if q not in tickets and q.total)
    detail = "+".join(nombre_court(q.total) for q in groupe if q.total is not None)
    tete.notes.append(
        f"{len(groupe)} tickets du même achat ({detail} = {nombre_court(sum(q.total or 0 for q in groupe))}, formulaire « {desc} ») : une seule pièce."
    )
    for q in groupe[1:]:
        q.include = False
        q.exclusion_reason = f"Fait partie de la pièce n° ? (« {desc} ») : comptée avec elle."  # n° donné à la numérotation
    tete.kind = "billet"
    tete.total = round(sum(q.total or 0 for q in groupe), 2)
    tete.currency = "CHF"
    if personnes > eff.eleves:
        tete.fares = [FareLine(label="prix par personne", category="plein", qty=personnes, unit_price=prix, source_line=f"{personnes} × {nombre_court(prix)}")]
        tete.mode = "direct"
        tete.include, tete.exclusion_reason = True, None
        tete.notes.append(
            f"Prix par personne {prix:.2f} pour {personnes} personnes ({eff.eleves} élèves) : les profs en font partie → "
            f"{eff.titres} × {prix:.2f} en saisie directe"
            + (f" ; le reste ({reste}, sans prix par personne) n'est pas compté" if reste else "")
            + " (à confirmer)."
        )
    else:
        tete.include = False
        tete.exclusion_reason = f"Prix par personne {prix:.2f} pour {personnes} personnes ({eff.eleves} élèves) : les élèves seulement → écarté (à confirmer)."
    return True


def formulaire_colonne_vertebrale(dossier: Dossier) -> None:
    """Le formulaire donne le montant de chaque dépense : chaque ligne doit trouver sa pièce.

    Ce qui reste sans pièce après le rapprochement simple (un montant, une pièce) :
    * un ticket au montant proche (pourboire ajouté à la main : 1239.00 sur le ticket, 1249.00 au
      formulaire) reçoit le montant du formulaire ;
    * plusieurs tickets qui se suivent font ensemble le montant d'une ligne (glaces + poke + boissons
      = 159.20) : une seule pièce sur le papier, un seul n° ;
    * une pièce illisible (quittance écrite à la main) reçoit le montant de la seule ligne restante ;
    * une ligne sans aucune pièce devient une pièce « montant à vérifier », pour qu'elle ne
      disparaisse pas du décompte.
    Chaque montant venu du formulaire le dit sur la pièce. Enfin, les n° : seules les vraies
    dépenses en ont, dans l'ordre du dossier, les tickets d'un même groupe partagent le leur."""
    lignes = _lignes_du_formulaire(dossier)
    groupes: list[list[Piece]] = []
    reelles = [p for p in dossier.pieces if _depense_reelle(p)]

    def explique(a: float) -> bool:
        return any(_chf(p, dossier) is not None and abs(_chf(p, dossier) - a) <= 0.011 for p in reelles)

    def ligne_expliquee(e, montants, nums) -> bool:
        if len(nums) >= 2:
            return True  # plusieurs n° : rapprochée pièce par pièce (rapprocher_du_formulaire)
        return any(explique(a) for a in montants)

    restantes = [(e, m, n) for e, m, n in lignes if not ligne_expliquee(e, m, n)]
    prises: set[int] = set()  # pièces qui portent déjà le montant (ou le n°) d'une ligne
    for p in reelles:
        c = _chf(p, dossier)
        if c is not None and any(abs(c - a) <= 0.011 for _, m, _ in lignes for a in m) or _porteur_du_formulaire(p):
            prises.add(p.id)

    def donner(p: Piece, e, nums) -> None:
        if p.include:
            _rubrique_du_formulaire(p, e)
        if len(nums) == 1:
            p.notes.append(f"N° {nums[0]} d'après le formulaire (« {e.descriptif or e.categorie} »).")

    # 0. deux pièces au même montant pour une ligne, et la ligne voisine sans pièce à 1 % près
    # (acompte 1482.50 et solde 1481.37 de la même auberge, tous deux lus 1481.37 d'après les
    # ordres de paiement) : l'une des deux porte le montant de la ligne restante
    for e, montants, nums in list(restantes):
        if len(montants) != 1 or len(nums) > 1:
            continue
        a = montants[0]
        for e2, m2, n2 in lignes:
            b = next((x for x in m2 if 0 < abs(x - a) <= 0.01 * a), None)
            if b is None or (e2, m2, n2) in restantes:
                continue
            jumelles = [p for p in reelles if p.include and _chf(p, dossier) is not None and abs(_chf(p, dossier) - b) <= 0.011]
            if len(jumelles) != 2:
                continue
            avant = bool(nums and n2 and nums[0].isdigit() and n2[0].isdigit() and int(nums[0]) < int(n2[0]))
            p = jumelles[0] if avant or not (nums and n2) else jumelles[1]
            autre = jumelles[1] if p is jumelles[0] else jumelles[0]
            if p.currency == "EUR":
                p.total_chf = a
            else:
                p.total = a
            # le n° suit la ligne : chacune des deux pièces porte celui de sa ligne
            for q in jumelles:
                q.notes = [n for n in q.notes if not re.match(r"N° \d+ d'après le formulaire|Le n° \d+ proposé", n)]
            p.notes.append(f"Deux pièces lues {b:.2f} ; le formulaire indique {a:.2f} pour « {e.descriptif or e.categorie} » : "
                           f"{a:.2f} retenu pour celle-ci, vérifiez le montant débité.")
            if len(nums) == 1:
                p.notes.append(f"N° {nums[0]} d'après le formulaire (« {e.descriptif or e.categorie} »).")
            if len(n2) == 1:
                autre.notes.append(f"N° {n2[0]} d'après le formulaire (« {e2.descriptif or e2.categorie} »).")
            prises.add(p.id)
            restantes.remove((e, montants, nums))
            break

    # 1. pourboire ou correction : un seul ticket, une seule ligne, à 15 % près
    for e, montants, nums in list(restantes):
        cands = [(p, a) for p in reelles for a in montants if p.include and p.id not in prises and p.currency == "CHF"
                 and p.total and p.total >= 5 and 0.05 <= abs(a - p.total) <= 0.15 * p.total]
        if len({p.id for p, _ in cands}) != 1:
            continue
        if len({a for _, a in cands}) > 1:
            # deux montants dans la ligne (payé par l'enseignant·e 1249.00, coût total mal lu 1235.00) :
            # le pourboire s'ajoute au ticket, le montant au-dessus l'emporte
            cands = [(q, a) for q, a in cands if a > q.total]
            if len({a for _, a in cands}) != 1:
                continue
        p, a = cands[0]
        if sum(1 for _, m, _ in restantes if any(0.05 <= abs(b - p.total) <= 0.15 * p.total for b in m)) != 1:
            continue
        if a < p.total:
            # le formulaire en dessous du ticket : le ticket fait foi (le formulaire a pu être mal
            # recopié) ; on le signale seulement
            p.notes.append(f"Le formulaire indique {a:.2f} (« {e.descriptif or e.categorie} ») pour ce ticket de {p.total:.2f} : "
                           f"{p.total:.2f} retenu, vérifiez lequel est juste.")
            prises.add(p.id)
            restantes.remove((e, montants, nums))
            continue
        p.notes.append(
            f"Ticket lu {p.total:.2f} ; le formulaire indique {a:.2f} (« {e.descriptif or e.categorie} ») : {a:.2f} retenu "
            f"(pourboire ajouté, ou ticket mal lu) — vérifiez sur le ticket."
        )
        p.total = a
        p.fares = []
        prises.add(p.id)
        donner(p, e, nums)
        restantes.remove((e, montants, nums))

    # 1 bis. ligne dont le descriptif nomme une pièce de la même rubrique, au total lu autrement
    # (« train CFF MOB (22 personnes) x 15 » et la carte journalière MOB) : c'est sa pièce
    for e, montants, nums in list(restantes):
        rub = CATEGORIES_FORMULAIRE.get(e.categorie) or ("Activité" if e.categorie == "Divers" else None)
        mots = [m for m in re.findall(r"[a-z]{3,}", normalize(e.descriptif or "")) if m not in MOTS_VIDES_FORMULAIRE]
        cands = [p for p in reelles if p.include and p.id not in prises and _chf(p, dossier) is not None and rub and p.rubrique == rub
                 and any(re.search(rf"\b{m}\b", normalize(p.text)) for m in mots)]
        if len(cands) == 1:
            p = cands[0]
            prises.add(p.id)
            p.notes.append(f"Le formulaire indique {' / '.join(f'{a:.2f}' for a in montants)} pour « {e.descriptif or e.categorie} » ; "
                           f"total lu sur la pièce {_chf(p, dossier):.2f} : vérifiez.")
            if len(nums) == 1:
                p.notes.append(f"N° {nums[0]} d'après le formulaire (« {e.descriptif or e.categorie} »).")
            restantes.remove((e, montants, nums))

    # 2. plusieurs tickets qui se suivent font le montant d'une ligne
    avec_montant = [p for p in reelles if _chf(p, dossier) is not None and p.id not in prises]
    for e, montants, nums in list(restantes):
        trouve = None
        for a in montants:
            suites = []
            for i in range(len(avec_montant)):
                cumul = 0.0
                for j in range(i, len(avec_montant)):
                    if j > i and avec_montant[j].page > avec_montant[j - 1].page + 1:
                        break
                    cumul += _chf(avec_montant[j], dossier)
                    if j > i and abs(cumul - a) <= 0.05:
                        suites.append(avec_montant[i:j + 1])
                    if cumul > a + 0.05:
                        break
            if len(suites) == 1:
                trouve = suites[0]
                break
        if not trouve:
            continue
        desc = e.descriptif or e.categorie
        for q in trouve:
            prises.add(q.id)
            if q.include:
                _rubrique_du_formulaire(q, e)
            q.notes.append(f"Avec {len(trouve) - 1} autre(s) ticket(s), même pièce sur le papier : ensemble {sum(_chf(t, dossier) for t in trouve):.2f}, "
                           f"ligne « {desc} » du formulaire.")
        groupes.append(trouve)
        _compter_prix_par_personne(trouve, dossier, desc)
        restantes.remove((e, montants, nums))
    avec_montant = [p for p in avec_montant if p.id not in prises]

    # 3. morceaux sans montant sur la page d'une pièce rapprochée (n° et montant écrits à la main)
    pages_prises = {p.page for p in reelles if p.id in prises}
    for p in reelles:
        if p.total is None and p.page in pages_prises and len(p.text.split()) < 8:
            p.include = False
            p.exclusion_reason = "Annotation écrite à la main (n°, montant) sur la page d'une pièce : pas une pièce de plus."
    reelles = [p for p in reelles if _depense_reelle(p)]

    # 4. pièce illisible ↔ ligne restante (une seule de chaque)
    illisibles = [p for p in reelles if p.total is None]
    simples = [(e, m, n) for e, m, n in restantes if len(n) <= 1 and len(m) == 1]
    if len(illisibles) == 1 and len(simples) == 1:
        p, (e, montants, nums) = illisibles[0], simples[0]
        a = montants[0]
        p.total, p.currency = a, "CHF"
        p.include, p.exclusion_reason = True, None
        p.rubrique = p.rubrique if p.rubrique != "Autre" else "Activité" if e.categorie == "Divers" else p.rubrique
        _rubrique_du_formulaire(p, e)
        donner(p, e, [])
        if len(nums) == 1:
            p.numero = nums[0]
        p.notes.append(f"Montant illisible sur la pièce : {a:.2f} repris du formulaire (« {e.descriptif or e.categorie} ») — montant à saisir d'après la pièce, vérifiez.")
        restantes.remove(simples[0])

    # 5. ligne sans aucune pièce : une pièce « montant à vérifier ». Pas si une pièce lue, sans ligne
    # du formulaire, a un montant proche : c'est sans doute elle, mal lue (on le lui dit).
    page_form = next((pg.number for pg in dossier.pages if pg.kind == "form"), 1)
    orphelines = [p for p in reelles if p.include and p.id not in prises and not _porteur_du_formulaire(p) and _chf(p, dossier) is not None
                  and not any(abs(_chf(p, dossier) - a) <= 0.011 for _, m, _ in lignes for a in m)]
    for e, montants, nums in restantes:
        if len(nums) > 1 or len(montants) != 1 or montants[0] < 1:
            continue
        a = montants[0]
        desc = e.descriptif or e.categorie
        # le montant est sur un papier du dossier (reçu de carte, relevé, récépissé) : la pièce est là
        if any(abs(v - a) <= 0.011 for q in dossier.pieces for v in (q.total if q.currency != "EUR" else None, q.total_chf) if v):
            continue
        proches = [p for p in orphelines if abs(_chf(p, dossier) - a) <= 0.15 * a]
        if proches:
            for p in proches:
                p.notes.append(f"Le formulaire indique {a:.2f} pour « {desc} » : est-ce cette pièce ? Vérifiez son montant.")
            continue
        rub = CATEGORIES_FORMULAIRE.get(e.categorie) or ("Activité" if e.categorie == "Divers" else guess_rubrique(normalize(desc), "autre"))
        p = Piece(
            id=max([q.id for q in dossier.pieces] + [0]) + 1, page=page_form, bbox=(0, 0, 0, 0), kind="autre", vendor=desc,
            currency="CHF", total=a, rubrique=rub, mode="prorata", numero=nums[0] if nums else "", text=f"Ligne du formulaire : {desc} {a:.2f}",
            notes=[f"Pièce introuvable ou illisible dans le PDF : montant {a:.2f} repris du formulaire (« {desc} ») — montant à saisir d'après la pièce, vérifiez."],
        )
        dossier.pieces.append(p)
        dossier.warnings.append(f"Ligne du formulaire « {desc} » ({a:.2f}) : pièce non trouvée dans le PDF, ajoutée avec le montant du formulaire — à vérifier.")

    numeroter_depenses(dossier, groupes)


def numeroter_depenses(dossier: Dossier, groupes: list[list[Piece]]) -> None:
    """N° de pièce : seules les vraies dépenses en ont (ni pièce comptable, ni formulaire, ni
    relevé), dans l'ordre du dossier ; les tickets d'un même groupe partagent le leur. Un n° lu au
    formulaire est gardé, et les suivants reprennent après lui."""
    groupe_de = {q.id: i for i, g in enumerate(groupes) for q in g}
    porteurs = {p.id: _porteur_du_formulaire(p) for p in dossier.pieces}
    pris = {n for n in porteurs.values() if n}
    vus: dict[int, str] = {}
    dernier = 0
    ajoutees = [p for p in dossier.pieces if p.bbox == (0, 0, 0, 0) and p.text.startswith("Ligne du formulaire")]
    for p in dossier.pieces:
        if p in ajoutees:
            continue
        if not _depense_reelle(p) and not (p.exclusion_reason or "").startswith("Fait partie de la pièce"):
            p.numero = ""
            continue
        g = groupe_de.get(p.id)
        if g is not None and g in vus:
            p.numero = vus[g]
            continue
        membres = groupes[g] if g is not None else [p]
        n = next((porteurs[q.id] for q in membres if porteurs.get(q.id)), "")
        if n:
            dernier = int(n) if n.isdigit() else dernier
        else:
            dernier += 1
            n = str(dernier)
            if n in pris:
                p.notes.append(f"Le n° {n} proposé dans l'ordre du dossier est celui d'une autre pièce d'après le formulaire : écrivez le n° du papier.")
                n = ""
        for q in membres:
            q.numero = n
        if g is not None:
            vus[g] = n
        for q in membres:
            if q.exclusion_reason and q.exclusion_reason.startswith("Fait partie de la pièce n° ?"):
                q.exclusion_reason = q.exclusion_reason.replace("n° ?", f"n° {n or '?'}", 1)
    # un n° est maintenant donné : l'avis d'un n° de lecture en double (rapprochement) n'a plus lieu d'être
    for p in dossier.pieces:
        if p.numero:
            p.notes = [n for n in p.notes if not re.match(r"Le n° \d+ proposé par ordre de lecture est celui d'une autre pièce", n)]
    # pièce ajoutée d'après une ligne du formulaire sans n° : la personne l'écrit d'après le papier
    for p in ajoutees:
        if not p.numero:
            p.notes.append("Sans n° au formulaire : écrivez le n° inscrit sur la pièce.")


# ---------------------------------------------------------------------------
# Facture mixte : une prestation pour tout le groupe et les entrées des élèves
# ---------------------------------------------------------------------------

GROUPE_LIGNE_RE = re.compile(r"visita guidata|visite guidee|guided tour|fuhrung|visita con guida|\bguide\b|\bguida\b")
ELEVES_LIGNE_RE = re.compile(r"scuol|studen|\bstud\b|eleve|alunn|ridott|schul|enfant|ragazz|bambin")
# « Cours 0.9231 » ; l'OCR met parfois le nombre avant son étiquette (« 0.9231 Cours »)
COURS_ORDRE_RE = re.compile(r"\bcours\s*:?\s*(\d[.,]\d{3,6})|(?<![\d.,])(0[.,]\d{3,6})\s*cours\b")


def _lignes_montants(p: Piece) -> list[tuple[str, float]]:
    """(texte de la prestation, montant) : le libellé est sur la ligne du montant, ou juste au-dessus."""
    lignes = p.text.split("\n")
    out = []
    for i, l in enumerate(lignes):
        ams = [a for a in find_amounts([l]) if a.value > 0]
        if not ams:
            continue
        libelle = normalize(l)
        if i > 0 and not find_amounts([lignes[i - 1]]):
            libelle = normalize(lignes[i - 1]) + " " + libelle
        out.append((libelle, max(a.value for a in ams)))
    return out


def _cours_de_l_ordre(p: Piece, dossier: Dossier) -> tuple[float, int] | None:
    """Cours de l'ordre de paiement e-finance du même montant (« Montant du versement EUR 545.00 …
    Cours 0.9231 »), dans les pages qui suivent la facture : c'est le taux qu'écrit le décompte fait à
    la main, plutôt que celui du relevé de compte (« au cours de 0.9201 »)."""
    for q in dossier.pieces:
        if q is p or not (p.page <= q.page <= p.page + 4):
            continue
        n = normalize(q.text)
        if "montant du versement" not in n:
            continue
        m_v = re.search(r"montant du versement\s*eur\s*([\d'’.,]+)", n)
        m_c = COURS_ORDRE_RE.search(n)
        if not (m_v and m_c):
            continue
        try:
            verse = float(m_v.group(1).replace("'", "").replace("’", "").replace(",", ".")) if m_v.group(1).count(".") <= 1 else None
        except ValueError:
            verse = None
        if verse is not None and p.total and abs(verse - p.total) <= 0.01:
            return float((m_c.group(1) or m_c.group(2)).replace(",", ".")), q.page
    return None


def factures_mixtes(dossier: Dossier) -> None:
    """Règle confirmée : une facture qui compte une prestation pour tout le groupe (la visite guidée,
    200 EUR) et les entrées des élèves (« ingresso ridotto scuole », 345 EUR) ne compte que pour la
    prestation de groupe : les profs en profitent, les entrées des élèves ne les concernent pas.
    Elle était écartée en entier (« accompagnants invités »). Une facture d'entrées seules, ou d'une
    seule ligne, reste comptée en entier."""
    eleves = dossier.effectifs.eleves
    for p in dossier.pieces:
        if not _depense_reelle(p) or p.total is None or p.kind not in ("facture", "autre", "billet") or p.rubrique not in ("Activité", "Autre"):
            continue
        if p.include and p.mode == "direct":
            continue  # tarifs adultes lus : la règle des billets s'applique
        lignes = [(t, v) for t, v in _lignes_montants(p) if abs(v - p.total) > 0.011]
        groupe = [(t, v) for t, v in lignes if GROUPE_LIGNE_RE.search(t) and not ELEVES_LIGNE_RE.search(t)]
        # « Entrées classe (19 élèves et 2 accompagnants) » : les profs y sont, la ligne compte
        par_eleve = [(t, v) for t, v in lignes if ELEVES_LIGNE_RE.search(t) and not GROUPE_LIGNE_RE.search(t) and not PROFS_RE.search(t)]
        if len(groupe) != 1 or not par_eleve:
            continue
        g = groupe[0][1]
        s = sum(v for _, v in par_eleve)
        if abs(g + s - p.total) > 0.05:
            # une ligne d'élèves de trop (« 23 STUD » au-dessus d'un montant mal lu) : la seule qui,
            # avec la prestation de groupe, fait le total
            seules = [(t, v) for t, v in par_eleve if abs(g + v - p.total) <= 0.05]
            if len(seules) != 1:
                continue
            par_eleve, s = seules, seules[0][1]
        qte = [int(m.group(1)) for t, _ in par_eleve for m in [re.match(r"^\s*(\d{1,3})\s", t)] if m]
        if qte and eleves and sum(qte) > eleves:
            continue  # plus d'entrées que d'élèves : les profs en ont aussi, la facture reste entière
        dev = p.currency or "CHF"
        p.montant_retenu = g
        p.fares = []
        p.mode = "prorata"
        p.include, p.exclusion_reason = True, None
        p.notes.append(
            f"Facture mixte : la prestation de groupe ({g:.2f} {dev}, « {groupe[0][0][:40]} ») est retenue ; les entrées des élèves "
            f"({s:.2f} {dev}) ne concernent pas les profs et ne sont pas comptées (à confirmer)."
        )
        if dev == "EUR":
            cours = _cours_de_l_ordre(p, dossier)
            if cours:
                p.taux_retenu = cours[0]
                p.notes = [n for n in p.notes if not n.startswith("Pièce en EUR : montant CHF ou taux")]
                p.notes.append(f"Taux {cours[0]} de l'ordre de paiement (page {cours[1]}), comme le décompte fait à la main.")


MEME_MONTANT_NOTE = "Même montant que le justificatif n°"


def memes_montants(dossier: Dossier) -> None:
    """Les avis « même montant » sont écrits à la première lecture, avec les n° de ce moment-là : une
    pièce comptable écartée ensuite, ou des n° repris du formulaire, les rendaient faux (« n° 2 et
    n° 3 : même montant (159.20) » pour deux lignes de la pièce comptable). Refaits ici, avec les n°
    définitifs et seulement entre pièces comptées."""
    dossier.warnings = [w for w in dossier.warnings if not (w.startswith("Justificatifs n° ") and ": même montant" in w)]
    vues: dict[tuple, Piece] = {}
    for p in dossier.pieces:
        p.notes = [n for n in p.notes if not n.startswith(MEME_MONTANT_NOTE)]
        if not (p.include and p.mode == "prorata" and p.total is not None and p.kind in ("facture", "autre")):
            continue
        cle = (p.currency or "CHF", round(p.total, 2))
        if cle not in vues:
            vues[cle] = p
            continue
        jumelle = vues[cle]
        p.notes.append(f"{MEME_MONTANT_NOTE} {jumelle.numero or '?'} ({p.total:.2f}) : deux nuitées ou deux repas au même prix, "
                       "ou bien la même dépense comptée deux fois — à vérifier.")
        dossier.warnings.append(f"Justificatifs n° {jumelle.numero or '?'} et n° {p.numero or '?'} : même montant ({p.total:.2f}). "
                                "Les deux sont comptés ; décochez-en un s'il s'agit de la même dépense.")
