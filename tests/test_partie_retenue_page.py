"""Partie retenue avec son taux, et montants retirés d'une pièce, depuis la page.

Le geste à la page : « Ne retenir qu'une partie… » (montant et taux de la partie) et « Retirer un
montant… » (montant, devise, taux, motif). Le calcul, lui, part du serveur : la page lui envoie la
pièce telle qu'elle est en train d'être saisie, y compris une ligne dont le montant n'est pas
encore tapé."""
from pathlib import Path

import pytest

try:
    from fastapi.testclient import TestClient
except Exception as exc:  # noqa: BLE001
    pytest.skip(f"client de test indisponible ({exc})", allow_module_level=True)

from decompte.app import app

APP_JS = Path(__file__).resolve().parents[1] / "decompte" / "static" / "app.js"


@pytest.fixture()
def client(tmp_path, monkeypatch):
    import decompte.app as mod

    monkeypatch.setattr(mod, "DATA_DIR", tmp_path)
    with TestClient(app, base_url="http://127.0.0.1") as c:
        yield c


def piece(id, numero, total, **kw):
    p = {"id": id, "numero": numero, "page": 1, "bbox": [0, 0, 1, 1], "kind": "facture", "currency": "CHF", "total": total,
         "total_chf": None, "rate": None, "fares": [], "rubrique": "Activité", "mode": "prorata", "include": True}
    p.update(kw)
    return p


def test_la_page_propose_les_deux_gestes():
    js = APP_JS.read_text(encoding="utf-8")
    assert "Ne retenir qu'une partie…" in js and "Retirer un montant…" in js
    assert "p.taux_retenu = num(e.target.value)" in js and "Taux de cette partie (EUR → CHF)" in js
    assert "d.montant = num(e.target.value)" in js and "d.taux = num(e.target.value)" in js


def test_recalcul_avec_partie_retenue_et_montant_retire(client):
    dossier = {"id": "t1", "type_activite": "camp", "effectifs": {"eleves": 23, "enseignants_dgeo": 2},
               "pieces": [piece(1, "20", 268.75),
                          piece(2, "21", 512.0, currency="EUR", total_chf=470.85, montant_retenu=180.0, taux_retenu=0.9254),
                          piece(3, "27", 320.0, currency="EUR", total_chf=298.65,
                                deductions=[{"montant": 14.0, "devise": "EUR", "taux": 0.9387, "motif": "entrées des élèves"},
                                            # ligne ajoutée à la page, montant pas encore tapé : ignorée
                                            {"montant": None, "devise": "CHF", "taux": None, "motif": ""}])]}
    r = client.post("/api/recompute", json=dossier)
    assert r.status_code == 200, r.text
    [row] = r.json()["rows"]
    assert row["libelle"] == "Pces 20-21+27 (268.75+(180x0.9254)+298.65-(14*0.9387))"
    assert row["cout_total"] == 720.83  # 268.75 + 166.57 + 298.65 − 13.14
    # l'Excel porte la somme en formule dans H
    x = client.post("/api/excel", json=dict(dossier, rows=r.json()["rows"]))
    assert x.status_code == 200
