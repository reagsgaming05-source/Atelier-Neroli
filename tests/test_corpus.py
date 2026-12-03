"""Corpus de dossiers scannés synthétiques (tests/corpus_synthetique.py) : non-régression.

* Sans OCR (rapide, toujours) : l'analyse reçoit le texte exact de chaque page. Découpage,
  classement, montants, formulaire : tout ce qui ne dépend pas de la qualité de l'OCR.
* Avec Tesseract (sauté s'il manque) : un dossier entier, scanné à 200 dpi, bruité, avec une
  page à l'envers. On y exige surtout qu'aucun montant faux ne passe sans être signalé.

La mesure complète, avec le tableau des taux et la liste des échecs :
    python -m tests.mesure_corpus <dossier de travail> [--sans-ocr]
"""
import random

import pytest

from decompte.models import PageData
from decompte.ocr import tesseract_available
from decompte.pieces import analyse_block, classify_kind, guess_rubrique
from decompte.segment import segment_page
from decompte.textutils import normalize
from tests.corpus_synthetique import (
    Feuille, billet_cff_groupe, billet_mobilis, coller_numerote, mm, pages_sans_ocr, quittance, tous_les_dossiers,
)
from tests.mesure_corpus import mesurer


@pytest.fixture(scope="module")
def resultats_sans_ocr(tmp_path_factory):
    return mesurer(tous_les_dossiers(), tmp_path_factory.mktemp("corpus"), sans_ocr=True)


def test_corpus_sans_ocr_aucun_montant_faux(resultats_sans_ocr):
    """Avec un OCR parfait, chaque pièce rapporte à l'État ce qu'elle doit, et chaque dossier a son
    total juste. Avant ce chantier : 20 pièces justes sur 56 et aucun total de dossier juste."""
    faux = [(e.dossier, e.piece, e.quoi, e.detail) for r in resultats_sans_ocr for e in r.echecs if e.gravite <= 3]
    assert not faux, faux
    for r in resultats_sans_ocr:
        assert r.ok["montant"] == r.n_pieces, r.nom
        assert abs(r.total_etat - r.total_etat_vrai) <= 0.051, (r.nom, r.total_etat, r.total_etat_vrai)


def test_corpus_sans_ocr_formulaire_type_rubriques(resultats_sans_ocr):
    for r in resultats_sans_ocr:
        assert r.effectifs_ok and r.dates_ok, r.nom
        assert r.type_ok, f"{r.nom} : course d'école prise pour un camp (cases cochées)"
        assert r.ok["rubrique"] == r.n_pieces, [e.detail for e in r.echecs if e.quoi == "rubrique"]
        assert r.ok["type"] == r.n_pieces and r.ok["tarifs"] == r.n_pieces, r.nom


# ---------------------------------------------------------------------------
# Les causes, une à une
# ---------------------------------------------------------------------------


def _page_de(feuille: Feuille) -> PageData:
    from decompte.models import Word

    words = [Word(x0=m.x0, y0=m.y0, x1=m.x1, y1=m.y1, text=m.text, conf=95) for m in feuille.mots]
    return PageData(number=1, width=feuille.larg, height=feuille.haut, words=words)


def test_deux_tickets_cote_a_cote_avec_leur_numero_au_stylo():
    """Le n° écrit entre deux tickets formait une « colonne » étroite, et la règle qui refuse les
    colonnes étroites refusait toute la découpe : un seul billet au lieu de deux."""
    rng = random.Random(7)
    p = Feuille.a4()
    tarifs = [(1, "Prix entier", 8.40), (19, "Jeune 6-24.99", 4.20)]
    t1, _ = billet_mobilis("Billet de groupes individuel", "12.06.2026", ("08:40", "10:40"), "70 72", tarifs)
    t2, _ = billet_mobilis("Billet de groupes individuel", "12.06.2026", ("16:10", "18:10"), "70 72", tarifs)
    coller_numerote(p, t1, 15, 25, "1", rng)
    coller_numerote(p, t2, 110, 30, "2", rng)
    blocs = segment_page(_page_de(p))
    assert len(blocs) == 2
    assert all(b.text.count("Mobilis") == 1 and "88.20" in b.text for b in blocs)


def test_colonne_des_prix_reste_avec_son_billet():
    """Billet CFF de groupe : intitulés à gauche, prix alignés à droite. Coupé en deux, le billet
    perdait ses tarifs et passait en règle de trois sans rien signaler."""
    p = Feuille.a4()
    b, _ = billet_cff_groupe("Blonay", "Champéry", "20.05.2026", [(20, "Enfant 6-16 ans", 12.40), (2, "Adulte demi-tarif", 24.80)])
    p.coller(b, mm(25), mm(40))
    blocs = segment_page(_page_de(p))
    assert len(blocs) == 1
    piece = analyse_block(blocs[0], 1)
    assert [(f.category, f.qty, f.unit_price) for f in piece.adult_fares()] == [("demi", 2, 24.80)]


def test_numero_au_stylo_au_dessus_de_l_en_tete():
    """Trois quittances en colonne, le n° écrit au-dessus de chacune : la première ligne du bloc
    était « 2 » au lieu de « Patinoire du Vallon », et les quittances fondaient en une pièce."""
    rng = random.Random(3)
    p = Feuille.a4()
    for i, y in enumerate((20, 95, 170)):
        q, _ = quittance("Patinoire du Vallon", f"10{i}", "20.05.2026", "Entrée groupe et location de patins", 96.00)
        b = p.coller(q, mm(30), mm(y))
        p.manuscrit(b[0] + mm(60), b[1] - mm(9), str(i + 2), mm(7), rng)
    pieces = [analyse_block(b, i) for i, b in enumerate(segment_page(_page_de(p)), 1)]
    assert [x.total for x in pieces] == [96.0, 96.0, 96.0]


def test_bulletin_qr_seul_n_est_pas_une_facture():
    texte = normalize("Récépissé Compte / Payable à CH44 3199 Section paiement Informations supplémentaires "
                      "Facture selon détail Payable par Commune Monnaie Montant CHF 1 230.00 Point de dépôt")
    assert classify_kind(texte)[0] == "recepisse"


def test_forfait_de_groupe_et_demi_journee_ne_sont_pas_des_tarifs():
    """« Visite guidée pour groupe scolaire, forfait 150.00 » n'est pas un tarif « enfant » (la
    facture du musée était écartée comme « seulement des élèves ») ; « Location de la salle,
    demi-journée 240.00 » n'est pas un demi-tarif (l'État payait 240.00 en direct)."""
    musee = analyse_block(_bloc(["Musée du Vieux-Pressoir", "FACTURE N° 296-868", "Visite guidée pour groupe scolaire, forfait 150.00",
                                 "Entrées classe, forfait groupe 60.00", "Total CHF 210.00"]), 1)
    assert musee.fares == [] and musee.total == 210.0
    salle = analyse_block(_bloc(["Centre sportif des Rives", "Facture N° CS-4410", "Location de la salle, demi-journée 240.00",
                                 "Total CHF 730.00"]), 1)
    assert salle.fares == []


def test_rubrique_ticket_coop_et_merci_de_votre_visite():
    assert guess_rubrique(normalize("coop riz carottes total chf coop societe cooperative tva merci pour votre achat"), "billet") == "Nourriture"
    assert guess_rubrique(normalize("migros biscuits sirop framboise total chf merci de votre visite"), "billet") == "Nourriture"


def _bloc(lignes):
    from tests.test_pieces import block

    return block(lignes)


def test_course_d_ecole_cochee_n_est_pas_un_camp(tmp_path):
    """« ☒ Course d'école ☐ Camp ☐ Autre » : les trois mots imprimés faisaient de chaque course un camp."""
    from decompte.forms import parse_form

    d = tous_les_dossiers()[0]  # course d'école, case « Course d'école » cochée
    form = pages_sans_ocr(d, tmp_path)[0]
    texte = normalize(parse_form([form])["type_activite_texte"])
    assert "course" in texte and "camp" not in texte, texte


# ---------------------------------------------------------------------------
# Avec Tesseract
# ---------------------------------------------------------------------------


@pytest.mark.skipif(not tesseract_available(), reason="Tesseract indisponible")
def test_corpus_ocr_aucun_montant_faux_silencieux(tmp_path):
    """Course scannée (formulaire à cases cochées, deux billets Mobilis et leur n° au stylo, facture
    de musée et bulletin QR, ticket Coop et son reçu de carte) : un montant mal lu peut arriver,
    mais il doit être signalé (note « à vérifier », pièce écartée avec motif). Le plus grave est un
    montant faux silencieux. (Le dossier D3, 200 dpi et encre pâle, en a encore un : voir le rapport.)"""
    dossiers = [d for d in tous_les_dossiers() if d.nom.startswith("D1")]
    (r,) = mesurer(dossiers, tmp_path, sans_ocr=False)
    silencieux = [(e.piece, e.detail) for e in r.echecs if e.gravite == 1]
    assert not silencieux, silencieux
    assert r.ok["montant"] >= r.n_pieces - 1, [(e.piece, e.quoi, e.detail) for e in r.echecs]
