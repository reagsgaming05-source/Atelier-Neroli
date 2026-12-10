"""Le parcours d'un décompte, du dossier déposé au fichier Excel : savoir où l'on en est, ce qui
reste à vérifier, et retrouver un décompte d'il y a des mois pour le corriger.

static/verifier.js est exécuté par Node, tel que la page le charge ; sans Node, ces essais-là
sont sautés."""

import json
import shutil
import subprocess
from pathlib import Path

import pytest

STATIC = Path(__file__).resolve().parents[1] / "decompte" / "static"
VERIF = STATIC / "verifier.js"
NODE = shutil.which("node")
avec_node = pytest.mark.skipif(NODE is None, reason="Node introuvable")


def node(script: str):
    prog = f"const V = require({json.dumps(str(VERIF))});\nconst out = (() => {{ {script} }})();\nprocess.stdout.write(JSON.stringify(out));"
    r = subprocess.run([NODE, "-"], input=prog, capture_output=True, text=True, encoding="utf-8", timeout=30)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


EFF_LU = {"eleves": 0, "enseignants_dgeo": 4, "enseignants_js": 0, "moniteurs_js": 0, "autres": 0}
EFF = {"eleves": 22, "enseignants_dgeo": 2, "enseignants_js": 0, "moniteurs_js": 0, "autres": 1}


def piece(id, numero, total, **kw):
    p = {"id": id, "numero": numero, "kind": "facture", "currency": "CHF", "total": total, "total_chf": None, "include": True,
         "exclusion_reason": None, "notes": [], "rubrique": "Transport", "mode": "prorata", "fares": []}
    p.update(kw)
    return p


def dossier(**kw):
    d = {
        "id": "abc123abc123", "numero": "MOR180926", "type_activite": "course", "effectifs": EFF,
        "form_expenses": [{"pieces": "1"}, {"pieces": "2"}, {"pieces": "3-4"}, {"pieces": "5"}],
        "pieces": [piece(1, "1", 650.0), piece(2, "2", 245.5), piece(3, "3", 38.6), piece(4, "4", 12.0)],
        "warnings": [], "rows": [], "resultats": {}, "motifs_exclusion": {"recu_carte": "Reçu de paiement par carte"},
    }
    d.update(kw)
    return d


@avec_node
def test_un_ticket_fondu_dans_un_autre_se_voit():
    """Deux tickets collés sur une page, lus comme un seul : le n° 5 du formulaire n'était plus
    porté par aucun justificatif, et son montant manquait au décompte sans un mot."""
    d = dossier()
    d["pieces"] = d["pieces"][:3]
    pts = node(f"return V.points({json.dumps(d)}, {{ effectifs: true }});")
    assert pts["manquants"] == ["4", "5"]
    assert pts["total"] == 2


@avec_node
def test_chaque_justificatif_douteux_dit_pourquoi():
    d = dossier(pieces=[
        piece(1, "1", 246.0, currency="EUR", kind="billet", notes=["Pièce en EUR : montant CHF ou taux de change à préciser"]),
        piece(2, "", None, kind="autre", include=False, exclusion_reason="Montant total illisible : à saisir ou à exclure"),
        piece(3, "3", 245.5, notes=["Même montant que le justificatif n° 2 (245.50) : à vérifier."]),
        piece(4, "9", 12.0),
        piece(5, "", 233.7, kind="recu_carte", include=False, exclusion_reason="Reçu de paiement par carte"),
        piece(6, "5", 38.6),
    ])
    pts = node(f"return V.points({json.dumps(d)}, {{ effectifs: true }});")
    raisons = {p["id"]: " · ".join(p["raisons"]) for p in pts["pieces"]}
    assert "EUR" in raisons[1]
    assert "sorte non reconnue" in raisons[2] and "total illisible" in raisons[2]
    assert "Même montant" in raisons[3]
    assert "n° 9 absent du formulaire" in raisons[4]
    assert 5 not in raisons, "un reçu de carte n'est jamais compté : rien à y décider"
    assert 6 not in raisons, "un justificatif sans souci n'encombre pas la liste"


@avec_node
def test_effectifs_lus_a_verifier_avant_lexcel():
    """Vrai cas : 4 titrés et 0 élève lus sur des cases manuscrites. Chaque montant partagé
    était compté en entier pour l'État, et l'Excel se créait sans une question."""
    d = dossier(effectifs=EFF_LU)
    pts = node(f"return V.points({json.dumps(d)}, {{}});")
    assert any("pas encore vérifiés" in r for r in pts["effectifs"])
    assert any("aucun élève" in r for r in pts["effectifs"])
    dire = node(f"return V.avantExcel({json.dumps(d)}, {{}});")
    assert dire and "4 titré·e·s" in dire[0] and "0 élèves" in dire[0]
    assert node(f"return V.avantExcel({json.dumps(dossier())}, {{ effectifs: true }});") == []
    zero = node(f"return V.avantExcel({json.dumps(dossier(effectifs={**EFF, 'enseignants_dgeo': 0}))}, {{ effectifs: true }});")
    assert zero and "CHF 0.00" in zero[0]


@avec_node
def test_lexcel_cree_se_sait_perime_quand_le_decompte_change():
    """Rouvrir un décompte pour le corriger ne disait pas que le fichier déjà créé gardait
    l'ancien total."""
    rows = [{"rubrique": "Transport", "mode": "prorata", "libelle": "(Pce 2)", "cout_total": 650.0, "cout_direct": None}]
    a = node(f"return V.empreinte({json.dumps(dossier(rows=rows, total=52.0))});")
    b = node(f"return V.empreinte({json.dumps(dossier(rows=rows, total=52.0))});")
    rows2 = [dict(rows[0], cout_total=662.0)]
    c = node(f"return V.empreinte({json.dumps(dossier(rows=rows2, total=52.95))});")
    e = node(f"return V.empreinte({json.dumps(dossier(rows=rows, total=52.0, effectifs={**EFF, 'eleves': 23}))});")
    assert a == b
    assert a != c and a != e


def test_la_page_charge_la_liste_a_verifier_et_demande_les_effectifs():
    html = (STATIC / "index.html").read_text(encoding="utf-8")
    js = (STATIC / "app.js").read_text(encoding="utf-8")
    assert '<script src="/static/verifier.js"></script>' in html
    assert 'id="eff-verifies"' in html and 'id="a-verifier"' in html and 'id="excel-etat"' in html
    assert "V.avantExcel(dossier, verifs)" in js, "le fichier Excel se créait sans regarder les effectifs"
    assert "verifs, excel: excelFait" in js, "vérifications et Excel créé sont gardés avec le décompte"
    assert "sauvegarderMaintenant().then(() => chargerListe());" in js, "la liste disait encore « en cours » après l'Excel"
    assert "Réessayer avec le même fichier" in js, "après une lecture impossible, il fallait rechercher le fichier"


@pytest.fixture()
def client(tmp_path, monkeypatch):
    try:
        from fastapi.testclient import TestClient
    except Exception as exc:  # noqa: BLE001
        pytest.skip(f"client de test indisponible ({exc})")
    import decompte.app as mod

    monkeypatch.setattr(mod, "DATA_DIR", tmp_path)
    with TestClient(mod.app, base_url="http://127.0.0.1") as c:
        yield c


def test_un_decompte_dil_y_a_six_mois_se_retrouve(client, tmp_path):
    """À une vingtaine de décomptes par an, la liste « Reprendre » (douze au plus) perdait ceux
    de l'été : plus aucun moyen de rouvrir la course de juin pour la corriger."""
    for i in range(20):
        ident = f"{i:012x}"
        (tmp_path / ident).mkdir()
        etat = {"version": 1, "dossier": {"id": ident, "numero": f"BER{i:02d}0626", "classe": "6P/2", "activite": "Lausanne", "total": 15.2,
                                          "date_debut": "12.06.2026", "enseignant": "A. Berger"}}
        if i == 0:
            etat["excel"] = {"nom": "BER000626.xlsx", "quand": "2026-06-20T10:00:00", "total": 15.2, "empreinte": "x"}
        r = client.post(f"/api/dossiers/{ident}", content=json.dumps(etat))
        assert r.status_code == 200, r.text
    liste = client.get("/api/dossiers").json()
    assert len(liste) == 20
    le_plus_ancien = next(x for x in liste if x["id"] == f"{0:012x}")
    assert le_plus_ancien["excel"] == {"nom": "BER000626.xlsx", "quand": "2026-06-20T10:00:00", "total": 15.2}
    assert le_plus_ancien["date_debut"] == "12.06.2026" and le_plus_ancien["enseignant"] == "A. Berger"
    assert next(x for x in liste if x["id"] == f"{1:012x}")["excel"] is None


def test_la_lecture_dit_ou_elle_en_est(client, monkeypatch):
    """85 pages, plusieurs minutes : la page ne disait que « quelques secondes par page »."""
    import io

    import decompte.app as mod

    vu = []

    def faux(pdf_path, work_dir, dossier_id, filename="", progress=None, type_activite=None, **kw):
        for i in (1, 2, 3):
            progress(i, 85)
            vu.append(client.get("/api/analyse/progression/abcdef12").json())
        raise RuntimeError("arrêt de l'essai")

    monkeypatch.setattr(mod, "analyse_pdf", faux)
    r = client.post("/api/analyse", files={"file": ("d.pdf", io.BytesIO(b"%PDF-1.4"), "application/pdf")}, data={"suivi": "abcdef12"})
    assert r.status_code == 500
    assert [v["page"] for v in vu] == [1, 2, 3] and vu[0]["pages"] == 85
    assert client.get("/api/analyse/progression/abcdef12").json()["pages"] == 0, "oubliée une fois la lecture finie"


def test_une_lecture_abandonnee_se_dit_en_francais(client, monkeypatch):
    """Vrai dossier de 85 pages, page 59 : « Analyse impossible : Tesseract process timeout »
    s'affichait tel quel après huit minutes d'attente."""
    import io

    import decompte.app as mod

    def faux(*a, **kw):
        raise RuntimeError("Tesseract process timeout")

    monkeypatch.setattr(mod, "analyse_pdf", faux)
    r = client.post("/api/analyse", files={"file": ("d.pdf", io.BytesIO(b"%PDF-1.4"), "application/pdf")})
    assert r.status_code == 500
    detail = r.json()["detail"]
    assert "Tesseract process timeout" not in detail
    assert "plus de deux minutes" in detail and "Réessayer" in detail


@avec_node
def test_texte_dattente_pendant_la_lecture():
    lignes = STATIC / "lignes.js"
    prog = f"const L = require({json.dumps(str(lignes))}); process.stdout.write(JSON.stringify([L.attente(0, 0, 0), L.attente(2, 85, 6), L.attente(13, 85, 48), L.attente(84, 85, 300)]));"
    r = subprocess.run([NODE, "-"], input=prog, capture_output=True, text=True, encoding="utf-8", timeout=30)
    assert r.returncode == 0, r.stderr
    t = json.loads(r.stdout)
    assert t[0] == "Préparation du dossier…"
    assert t[1] == "Lecture de la page 2 sur 85"
    assert t[2] == "Lecture de la page 13 sur 85 · encore environ 5 min"
    assert t[3] == "Lecture de la page 84 sur 85 · encore moins d'une minute"


@avec_node
def test_ne_pas_compter_avec_un_motif_ne_laisse_rien_a_verifier():
    """Règle confirmée : on retire ce qui ne concerne que les élèves, une avance, une recette.
    Décocher seul écrivait « Décoché à la main », sans dire pourquoi."""
    motifs = node("return V.MOTIFS_EXCLUSION;")
    assert "Ne concerne que les élèves" in motifs and any("Avance" in m for m in motifs) and any("Recette" in m for m in motifs)
    d = dossier(pieces=[piece(1, "1", 650.0), piece(2, "2", 1409.05, include=False, exclusion_reason=motifs[0]),
                        piece(3, "3", 38.6, include=False, exclusion_reason="Aucun tarif adulte lu sur la pièce (seulement des élèves) : à vérifier")])
    pts = node(f"return V.points({json.dumps(d)}, {{ effectifs: true }});")
    ids = [p["id"] for p in pts["pieces"]]
    assert 2 not in ids, "retiré avec un motif : rien à redire"
    assert 3 in ids, "écarté d'office par le logiciel : à confirmer d'un regard"
    js = (STATIC / "app.js").read_text(encoding="utf-8")
    assert "MOTIFS_EXCLUSION.map" in js, "un bouton par motif, sur la fiche du justificatif"


@avec_node
def test_une_seule_voiture_de_camp_la_plus_chere():
    """Règle confirmée : une seule « Voiture de camp » par décompte, la plus chère."""
    d = dossier(type_activite="camp", pieces=[piece(1, "1", 56.0, rubrique="Voiture de camp", mode="direct"),
                                              piece(2, "2", 72.4, rubrique="Voiture de camp", mode="direct"), piece(3, "3", 650.0)])
    pts = node(f"return V.points({json.dumps(d)}, {{ effectifs: true }});")
    signal = {p["id"]: " ".join(p["raisons"]) for p in pts["pieces"]}
    assert 1 in signal and "la plus chère (n° 2, 72.40)" in signal[1]
    assert 2 not in signal, "la plus chère est celle à garder"


@avec_node
def test_la_page_arrondit_comme_lexcel():
    """60.30 ÷ 24 × 2 = 5.025 : la page (et la caisse) disaient 5.00, l'Excel 5.05."""
    lignes = STATIC / "lignes.js"
    prog = (f"const L = require({json.dumps(str(lignes))}); const eff = {{ eleves: 20, enseignants_dgeo: 2, autres: 2 }};"
            "process.stdout.write(JSON.stringify([L.total([{ mode: 'prorata', cout_total: 60.30 }], eff), L.arrondi005(47.85), L.arrondi005(5.025)]));")
    r = subprocess.run([NODE, "-"], input=prog, capture_output=True, text=True, encoding="utf-8", timeout=30)
    assert r.returncode == 0, r.stderr
    assert json.loads(r.stdout) == [5.05, 47.85, 5.05]


def test_lexcel_attend_le_recalcul_en_cours():
    """Un clic sur « Créer le fichier Excel » moins de 250 ms après un changement d'effectif
    partait avant le recalcul : la caisse recevait l'ancien total."""
    js = (STATIC / "app.js").read_text(encoding="utf-8")
    debut = js.index('$("#btn-excel").addEventListener("click"')
    handler = js[debut:js.index("});", debut)]
    assert handler.index("await calculAJour();") < handler.index('fetch("/api/excel"')
    assert "if (aRecalculer) await recomputeRows();" in js


def test_les_calculs_dune_piece_viennent_du_serveur(client):
    """« En entier » (repas des profs, voiture de camp) manquait à la fiche, et la partie retenue
    d'une facture mixte ne se saisissait pas."""
    from decompte.models import PieceMode
    from typing import get_args

    r = client.post("/api/recompute", json=dossier(effectifs=EFF, pieces=[]))
    assert r.status_code == 200, r.text
    assert r.json()["modes"] == list(get_args(PieceMode)) and "entier" in r.json()["modes"]
    js = (STATIC / "app.js").read_text(encoding="utf-8")
    assert 'const MODES = [["direct"' not in js, "liste des calculs recopiée à la main"
    assert "p.montant_retenu = num(e.target.value)" in js
    assert "« (Pce" not in js and "« (Pce" not in (STATIC / "index.html").read_text(encoding="utf-8"), "le libellé s'écrit « Pce 4 (…) »"


def test_une_ligne_en_entier_ne_se_dit_pas_tarif_adulte():
    """Vrai dossier : « Pce 1 (41.80+12.30) », deux tickets des profs comptés en entier, s'expliquait
    « un tarif adulte par enseignant·e titré·e · justificatifs n° 1, 1 »."""
    js = (STATIC / "app.js").read_text(encoding="utf-8")
    assert "en entier, dépense des enseignant·e·s seul·e·s" in js
    assert "[...new Set(sesPieces.map((p) => p.numero" in js


def test_un_recu_de_carte_ne_se_coche_pas():
    """Coché à la main, le reçu de carte comptait en plus de son ticket (42.30 + 42.30)."""
    js = (STATIC / "app.js").read_text(encoding="utf-8")
    assert "includeCb.disabled = true;" in js and "if (motifs()[p.kind]) {" in js


def test_la_visionneuse_au_clavier():
    """Ouverte au clavier, la visionneuse laissait le focus derrière son voile."""
    js = (STATIC / "app.js").read_text(encoding="utf-8")
    assert '$("#viewer-close").focus();' in js and "vRetour.focus()" in js
    assert 'role: "button", tabindex: "0"' in js, "l'aperçu d'un justificatif ne se prenait qu'à la souris"
