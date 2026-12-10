"""Points d'entrée web (audit) : export du classeur et type d'activité imposé."""

import pymupdf
import pytest

# Le client de test de Starlette réclame httpx (ou httpx2 selon la version) : là où il n'est
# pas installé, ces essais sont sautés plutôt que de faire échouer toute la suite.
try:
    from fastapi.testclient import TestClient
except Exception as exc:  # noqa: BLE001
    pytest.skip(f"client de test indisponible ({exc})", allow_module_level=True)

from decompte.app import app


@pytest.fixture()
def client(tmp_path, monkeypatch):
    import decompte.app as mod

    monkeypatch.setattr(mod, "DATA_DIR", tmp_path)
    with TestClient(app, base_url="http://127.0.0.1") as c:
        yield c


def test_export_dun_decompte_au_nom_accentue_hors_latin1(client):
    """« Bożena » : l'en-tête HTTP ne sait écrire que du latin-1, l'export répondait 500."""
    dossier = {
        "id": "t1",
        "filename": "Bożena.pdf",
        "numero": "BOŻ120626",
        "type_activite": "course",
        "classe": "5P/3",
        "enseignant": "B. Nowak",
        "effectifs": {"eleves": 20, "enseignants_dgeo": 2, "enseignants_js": 0, "moniteurs_js": 0, "autres": 1},
        "pieces": [],
        "rows": [{"rubrique": "Transport", "libelle": "pce 1", "mode": "direct", "cout_direct": 24.4, "pieces": []}],
        "warnings": [],
    }
    r = client.post("/api/excel", json=dossier)
    assert r.status_code == 200, r.text
    cd = r.headers["content-disposition"]
    assert "filename=" in cd
    cd.encode("latin-1")  # l'en-tête doit être transmissible telle quelle
    assert len(r.content) > 1000


def _pdf_camp(path):
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((60, 90), "Hotel des Alpes - Leysin", fontsize=12)
    page.insert_text((60, 120), "Nuitees pension complete", fontsize=12)
    page.insert_text((60, 150), "Total CHF 1200.00", fontsize=12)
    doc.save(str(path))
    doc.close()
    return path


def test_type_dactivite_impose_avant_le_classement_des_rubriques(client, tmp_path):
    """Imposer « camp » après coup ne rendait plus « Hébergement » : les rubriques du camp
    avaient déjà été ramenées à « Autre » pour une course."""
    pdf = _pdf_camp(tmp_path / "camp.pdf")
    with pdf.open("rb") as fh:
        r = client.post("/api/analyse", files={"file": ("camp.pdf", fh, "application/pdf")}, data={"type_activite": "camp"})
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["type_activite"] == "camp"
    rubriques = {p["rubrique"] for p in d["pieces"]}
    assert rubriques and rubriques != {"Autre"}, f"rubriques lues : {rubriques}"


def test_le_serveur_ne_repond_qua_ce_poste(client):
    """Une page web qui fait pointer son propre domaine sur 127.0.0.1 garde son nom d'hôte : refusée."""
    assert client.get("/api/health").status_code == 200
    assert client.get("/api/health", headers={"host": "localhost:8765"}).status_code == 200
    for hote in ("pirate.example:8765", "127.0.0.1.pirate.example", "localhost.pirate.example:8765", "192.168.1.20:8765", ""):
        for chemin in ("/", "/api/health", "/api/dossiers", "/static/style.css"):
            assert client.get(chemin, headers={"host": hote}).status_code == 403, (hote, chemin)


def test_lance_par_compta_blonay_seul_qui_presente_le_jeton_est_servi(client, monkeypatch):
    import decompte.app as mod

    monkeypatch.setattr(mod, "JETON", "a" * 48)
    for chemin in ("/", "/api/health", "/api/dossiers", "/static/style.css"):
        assert client.get(chemin).status_code == 403, chemin
        assert client.get(chemin, headers={"x-compta-jeton": "b" * 48}).status_code == 403, chemin
        assert client.get(chemin, headers={"x-compta-jeton": "a" * 48}).status_code == 200, chemin


def test_une_page_scannee_ne_se_lit_que_dans_un_dossier_analyse(client, tmp_path, monkeypatch):
    import decompte.app as mod

    donnees = tmp_path / "donnees"
    (donnees / "0123456789ab" / "pages").mkdir(parents=True)
    (donnees / "0123456789ab" / "pages" / "page-1.jpg").write_bytes(b"dedans")
    (tmp_path / "pages").mkdir()
    (tmp_path / "pages" / "page-1.jpg").write_bytes(b"dehors")  # à côté du dossier des données
    monkeypatch.setattr(mod, "DATA_DIR", donnees)
    assert client.get("/api/pages/0123456789ab/1").content == b"dedans"
    for ident in ("%2e%2e", "..", "0123456789AB", "0123456789ab%2f..", "x"):
        assert client.get(f"/api/pages/{ident}/1").status_code == 404, ident


def test_avant_le_jeton_la_preuve_didentite(client, monkeypatch):
    """Compta Blonay envoie un défi ; seul qui connaît le jeton y répond, et rien d'autre n'est dit sans jeton."""
    import hashlib
    import hmac as _hmac

    import decompte.app as mod

    jeton = "c" * 48
    monkeypatch.setattr(mod, "JETON", jeton)
    defi = "0123456789abcdef" * 2
    r = client.get(f"/api/health?defi={defi}")
    assert r.status_code == 200
    assert r.json() == {"preuve": _hmac.new(jeton.encode(), b"sante:" + defi.encode(), hashlib.sha256).hexdigest()}
    # un défi mal formé, un autre chemin, ou le même sous un autre nom d'hôte : refusés
    for chemin in ("/api/health", "/api/health?defi=court", "/api/health?defi=" + "g" * 32, f"/api/dossiers?defi={defi}", f"/?defi={defi}"):
        assert client.get(chemin).status_code == 403, chemin
    assert client.get(f"/api/health?defi={defi}", headers={"host": "pirate.example"}).status_code == 403
    # avec le jeton, la réponse habituelle
    assert "version" in client.get("/api/health", headers={"x-compta-jeton": jeton}).json()
    # sans jeton configuré (Décompte DGEO lancé seul), pas de preuve à donner : la réponse habituelle
    monkeypatch.setattr(mod, "JETON", "")
    assert "version" in client.get(f"/api/health?defi={defi}").json()


def test_lance_par_compta_blonay_le_port_pris_ne_fait_pas_demarrer_ailleurs():
    import socket

    from decompte.cli import _free_port

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as pris:
        pris.bind(("127.0.0.1", 0))
        pris.listen(1)
        port = pris.getsockname()[1]
        assert _free_port("127.0.0.1", port, repli=False) is None
        autre = _free_port("127.0.0.1", port)  # lancé seul : il se rabat sur un port libre, comme avant
        assert autre and autre != port
    assert _free_port("127.0.0.1", port, repli=False) == port


def test_seul_un_vrai_pdf_est_analyse_et_rien_ne_reste_dun_refus(client, tmp_path, monkeypatch):
    """Le nom ne suffit pas : une page web renommée « x.pdf » était ouverte par un autre lecteur."""
    import decompte.app as mod
    monkeypatch.setattr(mod, "DATA_DIR", tmp_path)
    faux = b"<html><body><script>alert(1)</script>" + b"x" * 2000 + b"</body></html>"
    r = client.post("/api/analyse", files={"file": ("dossier.pdf", faux, "application/pdf")})
    assert r.status_code == 400 and "pas un PDF" in r.json()["detail"]
    assert list(tmp_path.iterdir()) == [], "le faux PDF est resté sur le disque"
    # trop gros : arrêté en route, rien ne reste
    monkeypatch.setattr(mod, "PDF_MAX", 4096)
    r = client.post("/api/analyse", files={"file": ("gros.pdf", b"%PDF-1.4\n" + b"0" * 10000, "application/pdf")})
    assert r.status_code == 413
    assert list(tmp_path.iterdir()) == []


def test_un_pdf_illisible_ne_laisse_rien_sur_le_pc(client, tmp_path, monkeypatch):
    import decompte.app as mod
    monkeypatch.setattr(mod, "DATA_DIR", tmp_path)
    r = client.post("/api/analyse", files={"file": ("abime.pdf", b"%PDF-1.4\nceci n'est pas un vrai PDF", "application/pdf")})
    assert r.status_code == 500
    assert list(tmp_path.iterdir()) == [], "le scan refusé est resté dans les données du poste"


def test_pas_de_pages_de_documentation_en_ligne(client):
    """/docs et /redoc chargent leurs scripts sur Internet : rien ici ne sort du PC."""
    for chemin in ("/docs", "/redoc", "/openapi.json"):
        assert client.get(chemin).status_code == 404, chemin
