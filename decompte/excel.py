"""Remplissage du modèle Excel « Décompte DGEO » (course d'école ou camp).

On part du modèle fourni (.xltx), on conserve ses formules (G11, règle de trois,
MROUND du total) et on ajuste le nombre de lignes : seules les rubriques utilisées
apparaissent, comme dans les décomptes établis à la main.
"""
from __future__ import annotations

import datetime as dt
import io
import re
import zipfile
from copy import copy
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

import openpyxl
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.utils import get_column_letter
from openpyxl.workbook.properties import CalcProperties
from openpyxl.worksheet.properties import PageSetupProperties
from openpyxl.worksheet.worksheet import Worksheet

from .models import Dossier
from .rules import arrondi, nombre_court

TEMPLATES_DIR = Path(__file__).parent / "templates"
TEMPLATES = {"course": "modele_course.xltx", "camp": "modele_camp.xltx"}

FIRST_DATA_ROW = 12
STYLE_COLS = range(1, 12)  # A..K
DATE_FMT = "dd.mm.yyyy"


def _find_total_row(ws: Worksheet) -> int:
    for r in range(FIRST_DATA_ROW, ws.max_row + 1):
        v = ws.cell(r, 2).value
        if isinstance(v, str) and "total du remboursement" in v.lower():
            return r
    raise ValueError("Ligne « Total du remboursement » introuvable dans le modèle")


def _find_date_label_row(ws: Worksheet, after: int) -> int | None:
    for r in range(after, ws.max_row + 1):
        for c in range(1, 12):
            v = ws.cell(r, c).value
            if isinstance(v, str) and v.strip().lower().startswith("date"):
                return r
    return None


def _copy_row_style(ws: Worksheet, src_row: int, dst_row: int) -> None:
    for c in STYLE_COLS:
        s, d = ws.cell(src_row, c), ws.cell(dst_row, c)
        d.font = copy(s.font)
        d.border = copy(s.border)
        d.fill = copy(s.fill)
        d.alignment = copy(s.alignment)
        d.number_format = s.number_format
        d.protection = copy(s.protection)


def _resize_data_rows(ws: Worksheet, n_rows: int) -> int:
    """Ajuste le nombre de lignes de données (12..total-1) à n_rows. Retourne la nouvelle ligne total."""
    total_row = _find_total_row(ws)
    slots = total_row - FIRST_DATA_ROW
    n_rows = max(1, n_rows)
    delta = n_rows - slots
    if delta == 0:
        return total_row
    # fusions et hauteurs situées sous la zone de données : à décaler à la main
    merged_below = [r for r in list(ws.merged_cells.ranges) if r.min_row >= total_row]
    for r in merged_below:
        ws.unmerge_cells(str(r))
    heights = {r: ws.row_dimensions[r].height for r in range(total_row, ws.max_row + 1) if ws.row_dimensions[r].height}
    if delta > 0:
        ws.insert_rows(total_row, delta)
        for r in range(total_row, total_row + delta):
            _copy_row_style(ws, FIRST_DATA_ROW, r)
    else:
        ws.delete_rows(FIRST_DATA_ROW + n_rows, -delta)
    for r in merged_below:
        ws.merge_cells(
            start_row=r.min_row + delta, start_column=r.min_col, end_row=r.max_row + delta, end_column=r.max_col
        )
    for r in range(total_row, total_row + max(delta, 0) + len(heights) + 5):
        ws.row_dimensions[r].height = None
    for r, hgt in heights.items():
        ws.row_dimensions[r + delta].height = hgt
    if ws.print_area:
        area = ws.print_area if isinstance(ws.print_area, str) else ws.print_area[0]
        cells = area.split("!")[-1].replace("$", "")
        start, end = cells.split(":")
        col_end = "".join(ch for ch in end if ch.isalpha())
        row_end = int("".join(ch for ch in end if ch.isdigit())) + delta
        ws.print_area = f"{start}:{col_end}{row_end}"
    return total_row + delta


def _parse_date(s: str | None) -> dt.date | None:
    if not s:
        return None
    try:
        d, m, y = s.split(".")
        return dt.date(int(y), int(m), int(d))
    except (ValueError, AttributeError):
        return None


TERM_RE = re.compile(r"[0-9]+(?:\.[0-9]+)?(?:\*[0-9]+(?:\.[0-9]+)?)*")


CENTIME = Decimal("0.01")


def _product(term: str) -> Decimal | None:
    """Valeur exacte d'un produit (« 6*2.80 »), ou None si ce n'est pas cette forme.

    Calculée à la main : la formule vient de la page (elle peut être modifiée par l'utilisateur ou
    par ce qui lui est envoyé) et une expression Python évaluée telle quelle pourrait bloquer le
    programme (« 9**9**9 »)."""
    if not TERM_RE.fullmatch(term):
        return None
    value = Decimal(1)
    for factor in term.split("*"):
        value *= Decimal(factor)
    return value


def _direct_formula(row) -> "str | float":
    """Colonne I d'une ligne « saisie directe » : « =ROUND(6*2.80+6*4.20+2*2.10,2) » (le détail des tarifs
    adultes retenus), ou le montant si le détail n'est pas disponible (ligne saisie à la main).

    La formule n'est écrite que si l'Excel en tire exactement le montant de la page, au centime :
    l'écart toléré (1 centime) laissait passer « =ROUND(10*45.00*0.9242,2) » = 415.89 pour une part
    de 415.90 (taux imprimé 785.58 ÷ 850 = 0.924211…). Un tarif en EUR est arrondi à part, comme le
    logiciel le fait, quand la ligne a plusieurs termes."""
    amount = arrondi(row.cout_direct or 0.0)
    detail = (row.formule or "").replace(" ", "")
    if not detail or len(detail) > 500:
        return amount
    seul = "+" not in detail
    if seul and "*" not in detail:
        return amount  # un seul montant compté en entier (voiture de camp : 56) : le nombre, comme à la main
    termes, total = [], Decimal(0)
    for term in detail.split("+"):
        # un terme négatif est une déduction déjà en francs (« -11.30 »)
        moins = term.startswith("-")
        eur = "EUR" in term
        expr = term.lstrip("-").replace("EUR", "").replace("CHF", "")
        value = _product(expr)
        if value is None:
            return amount
        if eur and not seul:
            value = value.quantize(CENTIME, rounding=ROUND_HALF_UP)
            expr = f"ROUND({expr},2)"
        termes.append(f"-{expr}" if moins else expr)
        total += -value if moins else value
    if total.quantize(CENTIME, rounding=ROUND_HALF_UP) != Decimal(f"{amount:.2f}"):
        return amount
    return f"=ROUND({'+'.join(termes).replace('+-', '-')},2)"


def _somme_formula(row) -> "str | float":
    """Colonne H d'une ligne en règle de trois : la somme des montants des pièces, écrite comme sur les
    décomptes faits à la main (« =1482.5+1481.37 »), ou le montant seul. La formule n'est écrite que
    si elle redonne exactement le montant de la ligne (une retouche à la main l'emporte)."""
    amount = arrondi(row.cout_total or 0.0)
    montants = list(getattr(row, "montants", None) or [])
    if len(montants) < 2 or len(montants) > 60:
        return amount
    somme = sum((Decimal(f"{m:.2f}") for m in montants), Decimal(0))
    if somme != Decimal(f"{amount:.2f}"):
        return amount
    texte = "".join(f"-{nombre_court(abs(m))}" if m < 0 else f"+{nombre_court(m)}" for m in montants)
    return "=" + texte.lstrip("+")


def _texte(cell, valeur, limite: int = 255) -> None:
    """Écrit du TEXTE dans une cellule — jamais une formule.

    Classe, responsable, numéro, rubrique, libellé : ces mots viennent du PDF analysé (ou de la
    page), pas de nous. openpyxl prend pour une formule toute valeur qui commence par « = » : un
    formulaire où l'on aurait écrit « =WEBSERVICE(…) » à la place d'un nom donnait un classeur qui,
    ouvert dans Excel, calculait ce qu'on lui demandait — aller chercher une adresse, par exemple.
    Le texte est donc écrit comme texte, quoi qu'il contienne ; l'apostrophe d'Excel (« ceci est
    du texte ») est posée quand il commence par un signe de calcul, pour qu'une cellule rééditée
    à la main ne devienne pas une formule non plus. Les caractères qu'un classeur n'accepte pas
    sont retirés (ils faisaient échouer l'enregistrement).
    """
    s = ILLEGAL_CHARACTERS_RE.sub("", str(valeur or ""))[:limite]
    if not s:
        cell.value = None
        return
    cell.value = s
    cell.data_type = "s"
    if s[0] in "=+-@":
        cell.quotePrefix = True


def build_workbook(dossier: Dossier, today: dt.date | None = None) -> bytes:
    template = TEMPLATES_DIR / TEMPLATES.get(dossier.type_activite, TEMPLATES["course"])
    wb = openpyxl.load_workbook(template)
    wb.template = False
    ws = wb.worksheets[0]

    # En-tête
    _texte(ws["C5"], dossier.classe)
    _texte(ws["C6"], dossier.enseignant)
    if dossier.type_activite == "camp":
        _texte(ws["C7"], f"Camp – {dossier.activite}" if dossier.activite else "Camp")
    else:
        ws["C7"] = "Course d'école"
    d0, d1 = _parse_date(dossier.date_debut), _parse_date(dossier.date_fin)
    if d0 and d1 and d1 != d0:
        ws["C8"] = f"{d0:%d.%m.%Y} – {d1:%d.%m.%Y}"
    elif d0:
        ws["C8"] = d0
        ws["C8"].number_format = DATE_FMT
    else:
        ws["C8"] = None
    _texte(ws["J8"], dossier.numero)

    # Effectifs (G11 = SUM(D11:F11) reste une formule du modèle)
    eff = dossier.effectifs
    ws["D11"] = eff.non_titres or None
    ws["E11"] = eff.eleves
    ws["F11"] = eff.titres

    # Lignes
    rows = dossier.rows
    total_row = _resize_data_rows(ws, len(rows))
    for i in range(max(1, len(rows))):
        r = FIRST_DATA_ROW + i
        for c in range(2, 11):
            ws.cell(r, c).value = None
    for i, row in enumerate(rows):
        r = FIRST_DATA_ROW + i
        _texte(ws.cell(r, 2), row.rubrique)
        _texte(ws.cell(r, 3), row.libelle)
        if row.mode == "direct":
            # Comme sur les décomptes faits à la main : H vide (le coût total des billets n'entre pas
            # dans le calcul et se lisait comme un montant partagé), part de l'État en I sous forme de
            # formule qui montre les tarifs retenus.
            ws.cell(r, 8).value = None
            ws.cell(r, 9).value = _direct_formula(row)
        else:
            ws.cell(r, 8).value = _somme_formula(row)
            ws.cell(r, 9).value = f"=IFERROR(H{r}/$G$11*$F$11,0)"
        ws.cell(r, 10).value = f"=I{r}"
        for c in (8, 9, 10):
            ws.cell(r, c).number_format = "#,##0.00"
    if not rows:
        r = FIRST_DATA_ROW
        ws.cell(r, 9).value = f"=IFERROR(H{r}/$G$11*$F$11,0)"
        ws.cell(r, 10).value = f"=I{r}"
    last = FIRST_DATA_ROW + max(1, len(rows)) - 1
    ws.cell(total_row, 10).value = f"=MROUND(SUM(J{FIRST_DATA_ROW}:J{last}),0.05)"

    # Date de signature
    date_row = _find_date_label_row(ws, total_row + 1)
    if date_row:
        cell = ws.cell(date_row, 9)
        cell.value = _parse_date(dossier.date_decompte) or today or dt.date.today()
        cell.number_format = DATE_FMT

    _mise_en_page(ws, rows)
    wb.calculation = CalcProperties(fullCalcOnLoad=True)
    buf = io.BytesIO()
    wb.save(buf)
    return _entete_du_modele(buf.getvalue(), template)


LIBELLE_LARGEUR_MAX = 100  # au-delà, le libellé passe à la ligne dans sa case


def _mise_en_page(ws: Worksheet, rows) -> None:
    """Impression sur une page, libellés entiers, comme sur les décomptes faits à la main : la colonne
    Description est élargie au plus long libellé (le modèle lui donne 23 caractères ; « Pces 9-19
    (306.36+695.08+…) » en fait 80 à 100) et la page est ajustée à une feuille (« Ajuster à 1 page »).
    Le libellé débordait sur les colonnes D à G et s'arrêtait net devant H : à l'impression, la fin du
    détail — et, avec les numéros en fin de libellé, les numéros de pièces — disparaissait."""
    col = ws.column_dimensions["C"]
    largeur = max((len(r.libelle or "") for r in rows), default=0) * 0.95 + 2
    if largeur > (col.width or 0):
        col.width = min(largeur, LIBELLE_LARGEUR_MAX)
    for i, r in enumerate(rows):
        if len(r.libelle or "") * 0.95 + 2 > LIBELLE_LARGEUR_MAX:
            cell = ws.cell(FIRST_DATA_ROW + i, 3)
            al = copy(cell.alignment)
            al.wrap_text = True
            al.vertical = "top"
            cell.alignment = al
    ws.sheet_properties.pageSetUpPr = PageSetupProperties(fitToPage=True)
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 1


HEADER_FOOTER_RE = re.compile(r"<headerFooter\b.*?</headerFooter>|<headerFooter\s*/>", re.S)


def _entete_du_modele(data: bytes, template: Path) -> bytes:
    """Remet l'en-tête et le pied de page du modèle tels quels. openpyxl les réécrit : les retours à la
    ligne de l'adresse de l'établissement devenaient « _x000a_ », imprimés tels quels par LibreOffice
    (« … secondaire _x000a_de Blonay – St-Légier_x000a_Ch. de … »), et le nom perdait son gras."""
    with zipfile.ZipFile(template) as z:
        m = HEADER_FOOTER_RE.search(z.read("xl/worksheets/sheet1.xml").decode("utf-8"))
    if not m:
        return data
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(data)) as zin, zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as zout:
        for item in zin.infolist():
            contenu = zin.read(item.filename)
            if item.filename == "xl/worksheets/sheet1.xml":
                xml, n = HEADER_FOOTER_RE.subn(lambda _: m.group(0), contenu.decode("utf-8"), count=1)
                if n:
                    contenu = xml.encode("utf-8")
            zout.writestr(item, contenu)
    return out.getvalue()


def output_filename(dossier: Dossier) -> str:
    base = dossier.numero or Path(dossier.filename).stem or "decompte"
    base = "".join(ch for ch in base if ch.isalnum() or ch in "-_")
    return f"{base or 'decompte'}.xlsx"
