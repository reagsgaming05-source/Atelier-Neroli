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
from .pieces import analyse_block, est_suite, find_amounts, is_releve, motif_hors_depense, operations_releve
from .rules import compute_rows, numeroter, propose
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
    montants_chf_des_releves(dossier)
    ecarter_factures_refacturees(dossier)
    rapprocher_du_formulaire(dossier)
    ecarter_eleves_seulement(dossier)
    compute_rows(dossier)
    return dossier


def _chf(p: Piece, dossier: Dossier) -> float | None:
    """Montant CHF connu d'une pièce, sans taux deviné."""
    if p.total is None:
        return None
    if p.currency == "EUR":
        return p.total_chf
    return round(p.total, 2)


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


    # Un n° repris du formulaire ne doit pas rester en double sur une autre pièce numérotée par
    # ordre de lecture : celle-ci perd son n°, et la page demande de l'écrire d'après le papier.
    for p in dossier.pieces:
        if p.numero in pris and p.id not in porteurs:
            p.notes.append(f"Le n° {p.numero} proposé par ordre de lecture est celui d'une autre pièce d'après le formulaire : écrivez le n° du papier.")
            p.numero = ""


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
                and est_suite(n) and not is_releve(n) and not is_releve(_norm_block(dernier))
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
            not motif and "piece comptable" in page and "avance" in page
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
    pris: set[int] = set()
    for p in dossier.pieces:
        if p.currency != "EUR" or p.total is None or is_releve(normalize(p.text)):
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
