"""Banc d'essai sur de vrais dossiers : le logiciel contre le décompte fait à la main.

Les vrais dossiers contiennent des données personnelles : ils ne sont JAMAIS dans le dépôt. On
les passe dans un dossier à part, en argument :

    python -m tests.banc.banc <dossier des vrais cas> [--cache <dossier>] [--detail] [NOM …]

Le dossier contient, pour chaque cas, `<NOM>.pdf` (le dossier scanné complet) et `<NOM>.xlsx`
(le décompte fait à la main, modèle officiel). Pour chaque cas :
1. lecture du PDF par `analyse_pdf`, comme dans l'application (l'OCR de chaque page est gardé
   dans `--cache` pour ne pas relire 85 pages à chaque essai) ;
2. effectifs repris de l'Excel (cellules D11, E11, F11) : la personne les saisit toujours ;
3. calcul des lignes, puis comparaison avec l'Excel, rubrique et mode de calcul par rubrique et
   mode (deux lignes « Activité » en règle de trois s'additionnent), et le total.

Score : « dossiers au centime / total ».
"""
from __future__ import annotations

import json
import sys
import time
from collections import OrderedDict
from pathlib import Path

import openpyxl

from decompte.analyse import analyse_pdf
from decompte.models import Effectifs, PageData
from decompte.ocr import load_pages
from decompte.rules import compute_rows, row_amount_etat


def lire_excel(path: Path) -> dict:
    """Effectifs, lignes (rubrique, mode, libellé, H, I/J) et total du décompte fait à la main."""
    valeurs = openpyxl.load_workbook(path, data_only=True).active
    formules = openpyxl.load_workbook(path, data_only=False).active

    def num(v) -> float:
        try:
            return float(v or 0)
        except (TypeError, ValueError):
            return 0.0

    eff = {"autres": int(num(valeurs["D11"].value)), "eleves": int(num(valeurs["E11"].value)),
           "enseignants_dgeo": int(num(valeurs["F11"].value))}
    lignes, total = [], None
    for r in range(12, valeurs.max_row + 1):
        b = valeurs[f"B{r}"].value
        if b is None:
            continue
        if "total" in str(b).lower():
            total = num(valeurs[f"J{r}"].value)
            break
        i_formule = str(formules[f"I{r}"].value or "")
        mode = "prorata" if "IFERROR" in i_formule.upper() or "/$G$11" in i_formule.upper() else "direct"
        lignes.append({"rubrique": str(b).strip(), "mode": mode, "libelle": str(valeurs[f"C{r}"].value or ""),
                       "H": num(valeurs[f"H{r}"].value), "J": num(valeurs[f"J{r}"].value)})
    return {"effectifs": eff, "lignes": lignes, "total": total}


def pages_du_cas(pdf: Path, cache: Path | None, travail: Path) -> tuple[list[PageData], str, float]:
    fichier = cache / pdf.stem / "pages.json" if cache else None
    if fichier and fichier.exists():
        data = json.loads(fichier.read_text(encoding="utf-8"))
        return [PageData.model_validate(p) for p in data["pages"]], data["engine"], data.get("duree", 0.0)
    t = time.time()
    pages, engine = load_pages(pdf, (cache / pdf.stem) if cache else travail / pdf.stem)
    duree = time.time() - t
    if fichier:
        fichier.parent.mkdir(parents=True, exist_ok=True)
        fichier.write_text(json.dumps({"engine": engine, "duree": duree, "pages": [p.model_dump() for p in pages]}, ensure_ascii=False), encoding="utf-8")
    return pages, engine, duree


def paires(base: Path) -> list[tuple[Path, Path]]:
    """`NOM.pdf` + `NOM.xlsx` ; à défaut, le seul Excel restant qui commence par les mêmes trois
    lettres (le n° du dossier scanné et celui du décompte diffèrent parfois d'un chiffre)."""
    pdfs = sorted(base.glob("*.pdf"))
    xlsx = sorted(base.glob("*.xlsx"))
    exacts = {p.stem for p in pdfs} & {x.stem for x in xlsx}
    out = []
    for p in pdfs:
        if p.stem in exacts:
            out.append((p, base / f"{p.stem}.xlsx"))
            continue
        restants = [x for x in xlsx if x.stem not in exacts and x.stem[:3] == p.stem[:3]]
        pdf_meme_prefixe = [q for q in pdfs if q.stem not in exacts and q.stem[:3] == p.stem[:3]]
        if len(restants) == 1 and len(pdf_meme_prefixe) == 1:
            out.append((p, restants[0]))
    return out


def comparer(nom: str, excel: dict, dossier) -> dict:
    par_cle: "OrderedDict[tuple[str, str], dict]" = OrderedDict()
    for l in excel["lignes"]:
        c = par_cle.setdefault((l["rubrique"], l["mode"]), {"excel": 0.0, "logiciel": 0.0, "lib_excel": [], "lib_logiciel": []})
        c["excel"] += l["J"]
        c["lib_excel"].append(l["libelle"])
    for r in dossier.rows:
        c = par_cle.setdefault((r.rubrique, r.mode), {"excel": 0.0, "logiciel": 0.0, "lib_excel": [], "lib_logiciel": []})
        c["logiciel"] += row_amount_etat(r, dossier)
        c["lib_logiciel"].append(r.libelle)
    return {"nom": nom, "lignes": par_cle, "total_excel": excel["total"], "total_logiciel": dossier.total}


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print(__doc__)
        return 2
    base = Path(argv[1])
    cache = Path(argv[argv.index("--cache") + 1]) if "--cache" in argv else None
    detail = "--detail" in argv
    travail = Path(argv[argv.index("--travail") + 1]) if "--travail" in argv else base / "_banc"
    valeurs = {argv[i + 1] for i, a in enumerate(argv[:-1]) if a in ("--cache", "--travail")}
    choix = [a for a in argv[2:] if not a.startswith("--") and a not in valeurs]
    resultats = []
    for pdf, xlsx in paires(base):
        if choix and pdf.stem not in choix:
            continue
        excel = lire_excel(xlsx)
        pages, engine, duree_ocr = pages_du_cas(pdf, cache, travail)
        t = time.time()
        d = analyse_pdf(pdf, travail / pdf.stem, pdf.stem.lower(), pdf.name, pages=pages, engine=engine)
        lu = d.effectifs.model_dump()
        d.effectifs = Effectifs(**excel["effectifs"])
        compute_rows(d)
        r = comparer(pdf.stem, excel, d)
        r.update(pages=len(pages), duree=time.time() - t + duree_ocr, effectifs_lus=lu, effectifs=excel["effectifs"], dossier=d)
        resultats.append(r)
    # un PDF sans justificatif (le décompte imprimé seul) ne se compare pas
    sans = [r for r in resultats if not r["dossier"].pieces or r["pages"] <= 1]
    for r in sans:
        print(f"\n## {r['nom']} — {r['pages']} page(s) : pas de justificatifs dans le PDF, laissé de côté.")
    resultats = [r for r in resultats if r not in sans]
    au_centime = 0
    for r in resultats:
        ok = r["total_excel"] is not None and abs(r["total_excel"] - r["total_logiciel"]) < 0.005
        au_centime += ok
        ecart = r["total_logiciel"] - (r["total_excel"] or 0)
        etat = "(au centime)" if ok else f"(écart {ecart:+.2f})"
        print(f"\n## {r['nom']} — {r['pages']} pages, {r['duree']:.0f} s — total Excel {r['total_excel']:.2f}, "
              f"logiciel {r['total_logiciel']:.2f} {etat}")
        lus = r["effectifs_lus"]
        print(f"effectifs lus : {lus['eleves']} élèves, {lus['enseignants_dgeo'] + lus['enseignants_js']} titrés, "
              f"{lus['moniteurs_js'] + lus['autres']} non titrés (Excel : {r['effectifs']})")
        print("| Rubrique | Calcul | Excel (J) | Logiciel (J) | Écart | Libellé Excel | Libellé logiciel |")
        print("|---|---|---|---|---|---|---|")
        for (rub, mode), c in r["lignes"].items():
            print(f"| {rub} | {mode} | {c['excel']:.2f} | {c['logiciel']:.2f} | {c['logiciel'] - c['excel']:+.2f} | "
                  f"{' ; '.join(c['lib_excel'])[:90]} | {' ; '.join(c['lib_logiciel'])[:90]} |")
        if detail:
            for p in r["dossier"].pieces:
                print(f"  p{p.page:>2} n°{p.numero or '-':>3} {p.kind:<10} {'✓' if p.include else '✕'} {p.total!s:>9} {p.currency or '':<3} "
                      f"chf={p.total_chf!s:>8} {p.rubrique:<11} {p.mode:<7} {(p.exclusion_reason or '; '.join(p.notes))[:110]}")
    print(f"\nScore : {au_centime}/{len(resultats)} dossiers au centime.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
