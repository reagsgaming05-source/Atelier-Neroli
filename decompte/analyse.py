"""Pipeline complet : PDF → pages → formulaire + pièces → propositions → lignes."""
from __future__ import annotations

import datetime as dt
import logging
import re
import unicodedata
from pathlib import Path

from .forms import is_form_page, parse_form
from .models import Block, Dossier, PageData, Piece
from .ocr import load_pages
from .pieces import (
    analyse_block, est_recap_voyage, est_suite, find_amounts, guess_rubrique, is_releve, lire_voyage_groupe, motif_hors_depense,
    operations_releve, suite_recap_voyage,
)
from .rules import _chf_debite, compute_rows, numeroter, propose
from .segment import normalize, segment_page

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
    ecarter_eleves_seulement(dossier)
    indices_de_quantite(dossier)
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
        if (not p.include or p.mode != "prorata" or p.kind != "billet" or p.rubrique not in ("Nourriture", "Activité")
                or is_releve(normalize(p.text))):
            continue
        qtes = []
        for l in p.text.split("\n"):
            m = QTE_LIGNE_RE.match(l)
            if m:
                qtes.append((int(m.group(1)), m.group(2).strip(" .:-")))
            mc = COUVERTS_RE.search(normalize(l))
            if mc:
                qtes.append((int(mc.group(1) or mc.group(2)), "couverts"))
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
