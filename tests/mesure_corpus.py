"""Mesure de la lecture sur le corpus synthétique : pièce par pièce, contre la vérité.

    python -m tests.mesure_corpus <dossier de travail> [--sans-ocr] [--json resultats.json] [D1 D3 …]

Avec Tesseract (par défaut) : chaque dossier est écrit en PDF scanné puis lu par `analyse_pdf`,
comme dans l'application. `--sans-ocr` : on donne à l'analyse le texte exact de chaque page (un
OCR parfait) ; cela mesure le découpage, le classement et les montants sans le bruit de l'OCR.

Le plus grave : un montant faux qui n'est PAS signalé (« faux silencieux »). Le montant mesuré est
la part de l'État pour la pièce, avec les vrais effectifs (la personne les saisit toujours)."""
from __future__ import annotations

import json
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

from decompte.analyse import analyse_pdf
from decompte.models import Effectifs
from decompte.rules import _eur_rate_for, compute_rows, normalize_rubrique, take_adult_fares
from decompte.models import FareLine
from tests.corpus_synthetique import DossierSynth, PieceVraie, ecrire_pdf, pages_sans_ocr, tous_les_dossiers

DOUTE = ("vérif", "à préciser", "illisible", "≠", "douteu", "corrigées", "Même montant", "déduite", "écrivez")


@dataclass
class Echec:
    dossier: str
    piece: str
    gravite: int  # 1 = montant faux silencieux … 6 = détail
    quoi: str
    detail: str


@dataclass
class Resultat:
    nom: str
    pages: int
    duree: float
    n_pieces: int = 0
    n_justif: int = 0
    ok: dict = field(default_factory=lambda: {k: 0 for k in ("decoupe", "type", "total", "tarifs", "rubrique", "numero", "compte", "montant")})
    effectifs_ok: bool = False
    dates_ok: bool = False
    type_ok: bool = False
    total_etat: float = 0.0
    total_etat_vrai: float = 0.0
    echecs: list = field(default_factory=list)


def _surface(b):
    return max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])


def _inter(a, b):
    return _surface((max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])))


def part_vraie(v: PieceVraie, eff: Effectifs) -> float:
    if not v.compte:
        return 0.0
    taux = v.taux if v.devise == "EUR" else 1.0
    if v.mode == "direct":
        fares = [FareLine(label=c, category=c, qty=q, unit_price=u) for c, q, u in v.tarifs]
        return round(sum(q * u * taux for q, u, _ in take_adult_fares(fares, eff.titres)), 2)
    return round((v.total or 0) * taux / eff.total * eff.titres, 2)


def signale(p) -> bool:
    return any(any(k in n for k in DOUTE) for n in p.notes) or any("illisible" in f.label for f in p.fares) or p.total is None


def evaluer(synth: DossierSynth, d, duree: float) -> Resultat:
    r = Resultat(synth.nom, len(synth.pages), duree)
    eff_vrai = Effectifs(**synth.effectifs)
    r.effectifs_ok = d.effectifs.model_dump() == eff_vrai.model_dump()
    r.dates_ok = (d.date_debut, d.date_fin) == (synth.date_debut, synth.date_fin)
    r.type_ok = d.type_activite == synth.type_activite
    if not r.effectifs_ok:
        r.echecs.append(Echec(synth.nom, "formulaire", 5, "effectifs", f"lus {d.effectifs.model_dump()} ≠ {synth.effectifs}"))
    if not r.type_ok:
        r.echecs.append(Echec(synth.nom, "formulaire", 5, "type d'activité", f"{d.type_activite} ≠ {synth.type_activite}"))
    # la personne saisit toujours les effectifs : la part de l'État se mesure avec les vrais
    d.effectifs = eff_vrai
    compute_rows(d)
    dims = {p.number: (p.width, p.height) for p in d.pages}
    det_zone = {}
    for p in d.pieces:
        w, h = dims.get(p.page, (1, 1))
        det_zone[p.id] = (p.page, (p.bbox[0] / w, p.bbox[1] / h, p.bbox[2] / w, p.bbox[3] / h))
    # chaque pièce lue va à la pièce vraie qu'elle recouvre le plus
    attrib: dict[int, list] = {i: [] for i in range(len(synth.pieces))}
    fantomes = []
    for p in d.pieces:
        pg, zb = det_zone[p.id]
        best, best_s = None, 0.0
        for i, v in enumerate(synth.pieces):
            for vpg, vz in v.zones:
                if vpg == pg:
                    s = _inter(zb, vz) / max(1e-9, _surface(zb))
                    if s > best_s:
                        best, best_s = i, s
        if best is not None and best_s >= 0.3:
            attrib[best].append(p)
        else:
            fantomes.append(p)
    r.n_pieces = len(synth.pieces)
    r.n_justif = sum(1 for v in synth.pieces if v.justificatif)
    for i, v in enumerate(synth.pieces):
        lues = attrib[i]
        nom = f"{v.numero or v.kind} {v.libelle}"
        # découpage : une seule pièce lue, qui ne déborde pas sur une autre pièce vraie
        deborde = False
        for p in lues:
            pg, zb = det_zone[p.id]
            for j, w in enumerate(synth.pieces):
                if j != i and any(wpg == pg and _inter(zb, wz) > 0.5 * _surface(wz) for wpg, wz in w.zones):
                    deborde = True
        decoupe = len(lues) == 1 and not deborde
        r.ok["decoupe"] += decoupe
        if not decoupe:
            r.echecs.append(Echec(synth.nom, nom, 4, "découpage", f"{len(lues)} pièce(s) lue(s)" + (", fondue avec une voisine" if deborde else "")))
        p = max(lues, key=lambda q: _inter(det_zone[q.id][1], v.zones[0][1]), default=None)
        part_lue = 0.0
        for q in lues:
            res = d.resultats.get(q.id)
            if q.include and res and res.montant:
                part_lue += res.montant
        pv = part_vraie(v, eff_vrai)
        if p is None:
            if pv > 0:
                r.echecs.append(Echec(synth.nom, nom, 3, "pièce perdue", f"part de l'État {pv:.2f} manquante"))
            continue
        type_ok = p.kind == v.kind or (v.kind in ("billet", "facture", "autre") and p.kind in ("billet", "facture", "autre"))
        r.ok["type"] += type_ok
        total_ok = p.total is not None and v.total is not None and abs(p.total - v.total) < 0.005
        r.ok["total"] += total_ok
        adultes = sorted((f.category, f.qty, round(f.unit_price, 2)) for f in p.fares if f.category in ("plein", "demi"))
        adultes_vrais = sorted((c, q, round(u, 2)) for c, q, u in v.tarifs if c in ("plein", "demi")) if v.mode == "direct" else []
        tarifs_ok = adultes == adultes_vrais
        r.ok["tarifs"] += tarifs_ok
        rub_ok = not v.justificatif or normalize_rubrique(p.rubrique, synth.type_activite) == normalize_rubrique(v.rubrique, synth.type_activite)
        r.ok["rubrique"] += rub_ok
        num_ok = (p.numero or "") == (v.numero or "")
        r.ok["numero"] += num_ok
        compte_ok = p.include == v.compte
        r.ok["compte"] += compte_ok
        montant_ok = abs(part_lue - pv) <= 0.05
        r.ok["montant"] += montant_ok
        if not montant_ok:
            vu = signale(p) or (v.compte and not p.include)
            grav = 2 if vu else 1
            quoi = "montant faux signalé" if vu else "MONTANT FAUX SILENCIEUX"
            if v.compte and not p.include:
                grav, quoi = 3, "écartée à tort (motif visible)"
            r.echecs.append(Echec(synth.nom, nom, grav, quoi,
                                  f"part lue {part_lue:.2f} ≠ {pv:.2f} ; total lu {p.total} ({p.currency}) ≠ {v.total} ; "
                                  f"{p.kind}/{p.mode}/{'compté' if p.include else 'écarté'}" + (f" [{p.exclusion_reason}]" if not p.include else "")
                                  + (f" ; notes : {'; '.join(p.notes)[:160]}" if p.notes else "")))
        if not total_ok and montant_ok and v.justificatif:
            r.echecs.append(Echec(synth.nom, nom, 5, "total lu faux (sans effet)", f"{p.total} ≠ {v.total}"))
        if not tarifs_ok and montant_ok and v.mode == "direct":
            r.echecs.append(Echec(synth.nom, nom, 5, "tarifs lus faux (sans effet)", f"{adultes} ≠ {adultes_vrais}"))
        if not type_ok:
            r.echecs.append(Echec(synth.nom, nom, 5, "type", f"{p.kind} ≠ {v.kind}"))
        if not rub_ok:
            r.echecs.append(Echec(synth.nom, nom, 4, "rubrique", f"{p.rubrique} ≠ {v.rubrique}"))
        if not num_ok:
            r.echecs.append(Echec(synth.nom, nom, 6, "n° de pièce", f"{p.numero or '—'} ≠ {v.numero or '—'}"))
    for p in fantomes:
        res = d.resultats.get(p.id)
        if p.include and res and res.montant:
            grav = 2 if signale(p) else 1
            r.echecs.append(Echec(synth.nom, f"fantôme p{p.page}", grav, "pièce fantôme comptée", f"{p.total} {p.currency} : {p.text[:60]!r}"))
    r.total_etat = d.total
    r.total_etat_vrai = round(round(sum(part_vraie(v, eff_vrai) for v in synth.pieces) / 0.05) * 0.05, 2)
    if abs(r.total_etat - r.total_etat_vrai) > 0.051:
        r.echecs.append(Echec(synth.nom, "dossier", 0, "total de l'État", f"{r.total_etat:.2f} ≠ {r.total_etat_vrai:.2f}"))
    return r


def mesurer(dossiers: list[DossierSynth], travail: Path, sans_ocr: bool) -> list[Resultat]:
    out = []
    for s in dossiers:
        t = time.time()
        if sans_ocr:
            d = analyse_pdf(travail / f"{s.nom}.pdf", travail / s.nom, s.nom.lower(), f"{s.nom}.pdf", pages=pages_sans_ocr(s, travail / s.nom / "img"), engine="exact")
        else:
            pdf = ecrire_pdf(s, travail / f"{s.nom}.pdf")
            t = time.time()
            d = analyse_pdf(pdf, travail / s.nom, s.nom.lower(), pdf.name)
        out.append(evaluer(s, d, time.time() - t))
    return out


def tableau(res: list[Resultat]) -> str:
    cols = ["decoupe", "type", "total", "tarifs", "rubrique", "numero", "compte", "montant"]
    tete = "| Dossier | pages | durée | " + " | ".join(cols) + " | effectifs | dates | type | total État lu / vrai |"
    lignes = [tete, "|" + "---|" * (len(cols) + 7)]
    tot = {c: 0 for c in cols}
    n = 0
    for r in res:
        n += r.n_pieces
        for c in cols:
            tot[c] += r.ok[c]
        lignes.append(f"| {r.nom} | {r.pages} | {r.duree:.0f} s | " + " | ".join(f"{r.ok[c]}/{r.n_pieces}" for c in cols)
                      + f" | {'oui' if r.effectifs_ok else 'non'} | {'oui' if r.dates_ok else 'non'} | {'oui' if r.type_ok else 'non'}"
                      + f" | {r.total_etat:.2f} / {r.total_etat_vrai:.2f} |")
    lignes.append("| **Total** | | | " + " | ".join(f"{tot[c]}/{n} ({100 * tot[c] / max(1, n):.0f} %)" for c in cols)
                  + f" | {sum(r.effectifs_ok for r in res)}/{len(res)} | {sum(r.dates_ok for r in res)}/{len(res)} | {sum(r.type_ok for r in res)}/{len(res)}"
                  + f" | {sum(abs(r.total_etat - r.total_etat_vrai) <= 0.051 for r in res)}/{len(res)} justes |")
    return "\n".join(lignes)


def echecs_tries(res: list[Resultat]) -> str:
    tous = [e for r in res for e in r.echecs]
    tous.sort(key=lambda e: (e.gravite, e.quoi, e.dossier))
    freq: dict[str, int] = {}
    for e in tous:
        freq[e.quoi] = freq.get(e.quoi, 0) + 1
    out = ["Échecs par gravité (0 = total du dossier, 1 = montant faux silencieux) et fréquence :"]
    for q, n in sorted(freq.items(), key=lambda kv: (min(e.gravite for e in tous if e.quoi == kv[0]), -kv[1])):
        out.append(f"  [{min(e.gravite for e in tous if e.quoi == q)}] {q} : {n}")
    out.append("")
    for e in tous:
        out.append(f"  [{e.gravite}] {e.dossier} · {e.piece} · {e.quoi} : {e.detail}")
    return "\n".join(out)


def main(argv: list[str]) -> int:
    travail = Path(argv[1] if len(argv) > 1 and not argv[1].startswith("-") else "corpus")
    travail.mkdir(parents=True, exist_ok=True)
    sans_ocr = "--sans-ocr" in argv
    choix = [a for a in argv[2:] if a.startswith("D")]
    dossiers = [s for s in tous_les_dossiers() if not choix or any(s.nom.startswith(c) for c in choix)]
    res = mesurer(dossiers, travail, sans_ocr)
    print(tableau(res))
    print()
    print(echecs_tries(res))
    if "--json" in argv:
        Path(argv[argv.index("--json") + 1]).write_text(
            json.dumps([{**{k: v for k, v in r.__dict__.items() if k != "echecs"}, "echecs": [e.__dict__ for e in r.echecs]} for r in res],
                       ensure_ascii=False, indent=1), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
