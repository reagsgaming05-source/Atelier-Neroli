"""Le classeur produit, recalculé par LibreOffice, tombe sur le total que la page et la caisse reçoivent.

Le total envoyé à l'État est celui de l'Excel : MROUND(SUM(J…);0.05), recalculé à l'ouverture. On
fait donc recalculer chaque classeur par LibreOffice (soffice --headless --convert-to xlsx, profil
temporaire) et on compare au centime avec le total du logiciel. Sans LibreOffice, ces essais sont
sautés."""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import openpyxl
import pytest

from decompte.excel import build_workbook
from decompte.models import Deduction, DecompteRow, Dossier, Effectifs, FareLine, Piece
from decompte.rules import compute_rows, compute_total, propose

SOFFICE = shutil.which("soffice") or shutil.which("libreoffice")
pytestmark = pytest.mark.skipif(SOFFICE is None, reason="LibreOffice introuvable")


def piece(id, kind="facture", fares=None, total=None, currency="CHF", rubrique="Activité", **kw):
    return Piece(id=id, numero=str(id), page=1, bbox=(0, 0, 1, 1), kind=kind, fares=fares or [], total=total,
                 currency=currency, rubrique=rubrique, **kw)


def fare(cat, qty, price, cur="CHF"):
    return FareLine(label=cat, category=cat, qty=qty, unit_price=price, currency=cur)


def dossier(nom, pieces, titres=2, eleves=20, autres=0, type_activite="course", rows=None, **kw):
    d = Dossier(id=nom, numero=nom, type_activite=type_activite, classe="7P/2", enseignant="A. Berger", date_debut="12.06.2026",
                effectifs=Effectifs(eleves=eleves, enseignants_dgeo=titres, autres=autres), pieces=pieces, **kw)
    if rows is None:
        propose(d)
        compute_rows(d)
    else:
        d.rows = rows
        d.total = compute_total(d)
    return d


def recalcule(dossiers: list[Dossier], tmp_path: Path) -> dict[str, openpyxl.worksheet.worksheet.Worksheet]:
    src, out = tmp_path / "xlsx", tmp_path / "recalc"
    src.mkdir()
    for d in dossiers:
        (src / f"{d.id}.xlsx").write_bytes(build_workbook(d))
    subprocess.run([SOFFICE, f"-env:UserInstallation=file://{tmp_path / 'profil'}", "--headless", "--convert-to", "xlsx",
                    "--outdir", str(out), *sorted(str(p) for p in src.glob("*.xlsx"))], capture_output=True, timeout=600, check=True)
    return {d.id: openpyxl.load_workbook(out / f"{d.id}.xlsx", data_only=True).worksheets[0] for d in dossiers}


def total_excel(ws) -> float:
    r = next(r for r in range(12, ws.max_row + 1) if "total du remboursement" in str(ws.cell(r, 2).value or "").lower())
    return round(ws.cell(r, 10).value, 2)


def erreurs(ws) -> list[str]:
    return [f"{c.coordinate}={c.value}" for row in ws.iter_rows() for c in row
            if isinstance(c.value, str) and (c.value.startswith("#") or c.value.startswith("Err:"))]


def test_le_total_du_logiciel_est_celui_que_libreoffice_recalcule(tmp_path):
    cas = [
        # 100.50 ÷ 20 × 1 = 5.025 : MROUND donne 5.05 (le logiciel disait 5.00)
        dossier("milieu1", [piece(1, total=100.5)], titres=1, eleves=19),
        # 60.30 ÷ 24 × 2 = 5.025
        dossier("milieu2", [piece(1, total=60.3, rubrique="Nourriture")], titres=2, eleves=22),
        # billets : 6*2.80 + 6*4.20 + 2*2.10 = 46.20, et une invitation exclue
        dossier("billets", [piece(i, kind="billet", fares=f, total=t, rubrique="Transport") for i, f, t in (
            (1, [fare("plein", 3, 2.80), fare("enfant", 38, 1.70)], 73.0), (2, [fare("plein", 3, 2.80), fare("enfant", 38, 1.70)], 73.0),
            (3, [fare("plein", 3, 4.20), fare("demi", 1, 2.10), fare("enfant", 39, 2.10)], 96.6),
            (4, [fare("plein", 3, 4.20), fare("demi", 1, 2.10), fare("enfant", 39, 2.10)], 96.6))]
            + [piece(5, fares=[fare("enfant", 38, 15.0), fare("invite", 4, 0.0)], total=1155.0)], titres=6, eleves=77, autres=2),
        # EUR : 1 × 10.10 × 0.95 = 9.595 → 9.60 ; 10 × 45.00 au taux imprimé 785.58 / 850 = 415.895… → 415.90
        dossier("eur1", [piece(1, kind="billet", fares=[fare("plein", 1, 10.10, "EUR")], total=10.10, currency="EUR", rubrique="Transport")],
                titres=1, taux_eur_chf=0.95),
        dossier("eur2", [piece(1, kind="billet", fares=[fare("plein", 10, 45.0, "EUR"), fare("enfant", 20, 20.0, "EUR")], total=850.0,
                               total_chf=785.58, currency="EUR", rubrique="Transport")], titres=10),
        # personne de titré, puis personne du tout : 0, sans #DIV/0!
        dossier("zero_titre", [piece(1, total=100.0)], titres=0),
        dossier("zero_personne", [piece(1, total=100.0)], titres=0, eleves=0),
        # vingt lignes dont les centimes s'accumulent (règle de trois non arrondie ligne à ligne, comme le modèle)
        dossier("vingt_lignes", [], titres=2, eleves=21, rows=[
            DecompteRow(rubrique="Autre", libelle=f"(Pce {i})", mode="prorata", cout_total=10.01 + i, pieces=[i]) for i in range(1, 21)]),
        # camp, les six rubriques en règle de trois et en direct : douze lignes pour neuf places du modèle
        dossier("camp", [p for i, rub in enumerate(["Nourriture", "Hébergement", "Transport", "Activité", "Autre", "Cuisinière"]) for p in (
            piece(10 + 2 * i, total=100.0 + 37.35 * i, rubrique=rub),
            piece(11 + 2 * i, kind="billet", fares=[fare("plein", 3, 8.0 + i)], total=24.0 + 3 * i, rubrique=rub))],
            titres=3, eleves=24, autres=2, type_activite="camp"),
    ]
    feuilles = recalcule(cas, tmp_path)
    ecarts = {d.id: (d.total, total_excel(feuilles[d.id])) for d in cas if abs(d.total - total_excel(feuilles[d.id])) > 0.001}
    assert ecarts == {}
    assert {d.id: erreurs(feuilles[d.id]) for d in cas if erreurs(feuilles[d.id])} == {}
    assert total_excel(feuilles["milieu1"]) == 5.05 and total_excel(feuilles["billets"]) == 46.2
    # chaque ligne en saisie directe vaut, dans l'Excel, le montant que la page affiche (10 × 45.00
    # EUR au taux imprimé : 415.90, et non 415.89 d'une formule au taux arrondi)
    for d in cas:
        ws = feuilles[d.id]
        for i, row in enumerate(d.rows):
            if row.mode == "direct":
                assert round(ws.cell(12 + i, 10).value, 2) == row.cout_direct, (d.id, row.libelle)
    assert feuilles["eur2"]["I12"].value == 415.9


def test_impression_une_page_libelles_entiers(tmp_path):
    """Douze lignes de camp, des libellés de 80 caractères : une seule page, chaque libellé lisible
    jusqu'au bout, l'en-tête de l'établissement sans « _x000a_ »."""
    pymupdf = pytest.importorskip("pymupdf")
    rubs = ["Nourriture", "Hébergement", "Transport", "Activité", "Autre", "Cuisinière"]
    rows = []
    for i, rub in enumerate(rubs):
        rows.append(DecompteRow(rubrique=rub, libelle=f"Pces {10 * i + 1}-{10 * i + 9} (" + "+".join(f"{100 + j * 11.15:.2f}" for j in range(9)) + ")",
                               mode="prorata", cout_total=1301.4, montants=[]))
        rows.append(DecompteRow(rubrique=rub, libelle=f"Pce {10 * i + 9} (2*12.00)", mode="direct", cout_direct=24.0, formule="2*12.00"))
    d = dossier("impression", [], titres=3, eleves=24, autres=2, type_activite="camp", rows=rows)
    src = tmp_path / "src"
    src.mkdir()
    (src / "impression.xlsx").write_bytes(build_workbook(d))
    subprocess.run([SOFFICE, f"-env:UserInstallation=file://{tmp_path / 'profil'}", "--headless", "--convert-to", "pdf",
                    "--outdir", str(tmp_path), str(src / "impression.xlsx")], capture_output=True, timeout=600, check=True)
    doc = pymupdf.open(tmp_path / "impression.pdf")
    assert doc.page_count == 1
    texte = doc[0].get_text().replace("\n", " ")
    assert "_x000a_" not in texte
    for r in rows:
        assert r.libelle in texte, r.libelle


def test_decomptes_de_la_forme_des_vrais(tmp_path):
    """Deux décomptes de la forme des deux vrais décomptes faits à la main (noms fictifs, montants
    inventés) : pièces → règles → Excel → LibreOffice, et le total attendu, calculé à la main.

    Voyage d'étude, 23 élèves et 2 titré·e·s : repas en règle de trois (pièces 9 à 19), auberge
    (31-32), bus et train refacturé (8, 30), cartes journalières en direct (35-36, 2 × 12.00
    chacune), facture CFF de quatre trajets en direct (29 : 2 × le tarif adulte de chaque trajet),
    activités en règle de trois, dont seulement la visite guidée d'une facture de 530 EUR (200 EUR à
    son propre taux 0.9231 = 184.62, alors que le débit de la carte ferait 0.9228), et une facture
    payée 310.40 dont on retire les entrées des élèves, 12 EUR à 0.9415 = 11.30.
    (48.00 + 166.40) + (1950.75 + 2783.55 + 180.90 + 3571.22) ÷ 25 × 2 = 893.3136 → 893.30."""
    def trajet(t, prix):
        return [fare("plein", 2, prix).model_copy(update={"trajet": t}), fare("enfant", 23, 9.5).model_copy(update={"trajet": t})]

    pieces = [piece(n, total=m, rubrique="Nourriture") for n, m in zip(range(9, 20), (
        298.40, 702.15, 664.90, 81.25, 16.80, 7.35, 39.10, 19.45, 35.90, 44.60, 40.85))]
    pieces += [piece(31, total=1395.40, rubrique="Hébergement"), piece(32, total=1388.15, rubrique="Hébergement"),
               piece(8, total=52.30, rubrique="Transport"), piece(30, total=128.60, rubrique="Transport"),
               piece(35, kind="billet", fares=[fare("plein", 2, 12.0), fare("enfant", 21, 12.0)], total=276.0, rubrique="Transport"),
               piece(36, kind="billet", fares=[fare("plein", 2, 12.0), fare("enfant", 21, 12.0)], total=276.0, rubrique="Transport"),
               piece(29, fares=trajet(1, 24.8) + trajet(2, 19.4) + trajet(3, 14.2) + trajet(4, 24.8), total=1311.4, rubrique="Transport"),
               piece(21, total=530.0, total_chf=489.10, currency="EUR", rubrique="Activité", montant_retenu=200.0, taux_retenu=0.9231),
               piece(27, total=336.0, total_chf=310.40, currency="EUR", rubrique="Activité",
                     deductions=[Deduction(montant=12.0, devise="EUR", taux=0.9415, motif="entrées des élèves")])]
    pieces += [piece(n, total=m) for n, m in ((3, 91.20), (20, 268.75), (22, 247.30), (23, 79.60), (24, 88.45), (25, 139.90),
                                               (26, 82.10), (28, 97.40), (37, 612.80), (38, 1380.00))]
    voyage = dossier("voyage", pieces, titres=2, eleves=23, type_activite="camp")

    # Camp de ski, 34 élèves, 5 titré·e·s, 2 non titré·e·s : sept tickets de courses sous la pièce 1,
    # deux cafés des seul·e·s enseignant·e·s comptés en entier (pièce 2), hébergement, car, voiture de
    # camp (pièce 8, en entier), forfaits de ski en direct (5 × 48.60), une activité, le cuisinier
    # (pièce 10, sa propre ligne en règle de trois). (22.90 + 61.00 + 243.00) + (2292.95 + 4650 + 1185
    # + 320 + 950) ÷ 41 × 5 = 1472.9915 → 1473.00.
    courses = [piece(i, total=m, rubrique="Nourriture") for i, m in enumerate((741.20, 1012.35, 72.40, 188.90, 79.15, 90.25, 108.70), start=101)]
    cafes = [piece(i, total=m, rubrique="Nourriture", mode="entier") for i, m in ((201, 4.20), (202, 18.70))]
    for p in courses:
        p.numero = "1"
    for p in cafes:
        p.numero = "2"
    camp = dossier("camp_ski", courses + cafes + [
        piece(3, total=4650.0, rubrique="Hébergement"), piece(4, total=1185.0, rubrique="Transport"),
        piece(8, total=61.0, rubrique="Voiture de camp"),
        piece(6, kind="billet", fares=[fare("plein", 5, 48.6), fare("enfant", 34, 40.0)], total=1603.0),
        piece(11, total=320.0), piece(10, total=950.0, rubrique="Cuisinier"),
    ], titres=5, eleves=34, autres=2, type_activite="camp")

    feuilles = recalcule([voyage, camp], tmp_path)
    assert (voyage.total, total_excel(feuilles["voyage"])) == (893.3, 893.3)
    assert (camp.total, total_excel(feuilles["camp_ski"])) == (1473.0, 1473.0)
    assert erreurs(feuilles["voyage"]) == [] and erreurs(feuilles["camp_ski"]) == []
    ws = feuilles["voyage"]
    lignes = {ws.cell(r, 3).value: (ws.cell(r, 2).value, ws.cell(r, 8).value and round(ws.cell(r, 8).value, 2), round(ws.cell(r, 10).value, 4))
              for r in range(12, 17)}
    assert lignes["Pces 29+35-36 (4*12.00+4*24.80+2*19.40+2*14.20)"] == ("Transport", None, 214.4)
    assert lignes["Pces 31-32 (1395.4+1388.15)"] == ("Hébergement", 2783.55, 222.684)
    assert lignes["Pces 3+20-28+37-38 (91.2+268.75+(200x0.9231)+247.3+79.6+88.45+139.9+82.1+310.4+97.4+612.8+1380-(12*0.9415))"] == (
        "Activité", 3571.22, 285.6976)
    # le camp : les lignes du décompte fait à la main, dans son ordre
    ws = feuilles["camp_ski"]
    assert [(ws.cell(r, 2).value, ws.cell(r, 3).value, round(ws.cell(r, 10).value, 2)) for r in range(12, 20)] == [
        ("Nourriture", "Pce 2 (4.20+18.70)", 22.9),
        ("Nourriture", "Pce 1 (741.2+1012.35+72.4+188.9+79.15+90.25+108.7)", 279.63),
        ("Hébergement", "Pce 3", 567.07),
        ("Transport", "Pce 4", 144.51),
        ("Voiture de camp", "Pce 8", 61.0),
        ("Activité", "Pce 6 (5*48.60)", 243.0),
        ("Activité", "Pce 11", 39.02),
        ("Cuisinier", "Pce 10", 115.85),
    ]
