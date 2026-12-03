from decompte.models import DecompteRow, Dossier, Effectifs, FareLine, Piece
from decompte.rules import compute_rows, compute_total, propose, round_005, take_adult_fares


def piece(id, kind="billet", fares=None, total=None, currency="CHF", rubrique="Transport", numero=None, **kw):
    return Piece(id=id, numero=str(id) if numero is None else numero, page=1, bbox=(0, 0, 1, 1), kind=kind, fares=fares or [], total=total,
                 currency=currency, rubrique=rubrique, **kw)


def fare(cat, qty, price, cur="CHF"):
    return FareLine(label=cat, category=cat, qty=qty, unit_price=price, currency=cur)


def dossier(pieces, titres=6, eleves=77, autres=2, type_activite="course", **kw):
    d = Dossier(id="t", type_activite=type_activite, effectifs=Effectifs(eleves=eleves, enseignants_dgeo=titres, autres=autres), pieces=pieces, **kw)
    propose(d)
    compute_rows(d)
    return d


def test_take_adult_fares_plein_first_then_demi_capped_by_titres():
    fares = [fare("enfant", 39, 2.10), fare("demi", 1, 2.10), fare("plein", 3, 4.20)]
    assert take_adult_fares(fares, 6) == [(3, 4.20, "CHF"), (1, 2.10, "CHF")]
    assert take_adult_fares(fares, 2) == [(2, 4.20, "CHF")]
    assert take_adult_fares(fares, 0) == []


def test_depense_des_seuls_enseignants_comptee_en_entier():
    """R3 : ce qui ne concerne que les enseignant·e·s (« repas prof midi ») se compte en entier, en
    saisie directe. Décompte fait à la main : « Pce 2 (3.60+20.30) » en Nourriture, direct. Le
    logiciel n'avait que les tarifs par personne ou la règle de trois (3.60 + 20.30 partagés entre
    41 personnes : 2.91)."""
    cafe, repas = (piece(i, kind="facture", total=t, rubrique="Nourriture", numero="2", mode="entier") for i, t in ((1, 3.6), (2, 20.3)))
    d = dossier([cafe, repas, piece(3, kind="facture", total=2303.9, rubrique="Nourriture", numero="1")], titres=5, eleves=34, autres=2, type_activite="camp")
    assert [(r.rubrique, r.mode, r.libelle, r.cout_direct) for r in d.rows] == [
        ("Nourriture", "direct", "Pce 2 (3.60+20.30)", 23.9), ("Nourriture", "prorata", "Pce 1", None)]
    assert d.rows[0].formule == "3.60 + 20.30"
    assert d.resultats[2].montant == 20.3 and "en entier" in d.resultats[2].texte
    # un seul montant : « Pce 8 », comme à la main
    d = dossier([piece(8, kind="facture", total=56.0, rubrique="Activité", mode="entier")], titres=5, eleves=34, autres=2)
    assert [(r.libelle, r.cout_direct) for r in d.rows] == [("Pce 8", 56.0)]
    # sans titré·e, rien
    d = dossier([piece(8, kind="facture", total=56.0, rubrique="Activité", mode="entier")], titres=0, eleves=34, autres=2)
    assert d.rows == [] and d.total == 0


def test_facture_retenue_en_partie():
    """R2 : facture mixte, seule la visite guidée compte (les entrées des élèves non). Décompte fait à
    la main : « (200x0.9231) » dans la ligne Activité. Le logiciel ne connaissait que le total de la
    pièce."""
    musee = piece(21, kind="facture", total=545.0, currency="EUR", rubrique="Activité", montant_retenu=200.0)
    d = dossier([piece(20, kind="facture", total=276.03, rubrique="Activité"), musee], titres=2, eleves=23, autres=0, taux_eur_chf=0.9231)
    assert [(r.libelle, r.cout_total) for r in d.rows] == [("Pces 20-21 (276.03+(200x0.9231))", 460.65)]
    assert "partie retenue 200.00 sur 545.00 EUR" in d.resultats[21].texte
    # montant CHF débité connu (501.45 pour 545 EUR) : la partie est convertie au taux de ce débit
    musee.total_chf = 501.45
    compute_rows(d)
    assert [(r.libelle, r.cout_total) for r in d.rows] == [("Pces 20-21 (276.03+(200x0.9201))", 460.05)]
    # en francs : 60.00 retenus sur 336.00
    d = dossier([piece(27, kind="facture", total=336.0, rubrique="Activité", montant_retenu=60.0)], titres=2, eleves=23, autres=0)
    assert [(r.libelle, r.cout_total) for r in d.rows] == [("Pce 27", 60.0)]


def test_partie_retenue_a_son_taux_et_deductions_en_fin_de_ligne():
    """Ligne Activité de la forme du vrai décompte DUN (montants inventés) :
    « Pces 3+20-28 (…+(200x0.9231)+…+313.55+101.75-(12*0.9415)) ». La partie retenue d'une
    facture en EUR porte son propre taux (la visite guidée à 0.9254, alors que le débit de la carte,
    frais compris, ferait 0.9196 : 165.53 au lieu de 166.57) ; une déduction (les entrées des
    élèves d'une autre facture) s'écrit en fin de ligne et se soustrait."""
    from decompte.models import Deduction

    autres = [(3, 91.2), (20, 268.75), (22, 247.3), (23, 79.6), (24, 88.45), (25, 139.9), (26, 82.1), (28, 97.4)]
    pieces = [piece(n, kind="facture", total=m, rubrique="Activité") for n, m in autres]
    pieces.append(piece(21, kind="facture", total=512.0, total_chf=470.85, currency="EUR", rubrique="Activité", montant_retenu=180.0, taux_retenu=0.9254))
    pieces.append(piece(27, kind="facture", total=320.0, total_chf=298.65, currency="EUR", rubrique="Activité",
                        deductions=[Deduction(montant=14.0, devise="EUR", taux=0.9387, motif="entrées des élèves")]))
    d = dossier(pieces, titres=2, eleves=23, autres=0)
    [row] = d.rows
    assert row.libelle == "Pces 3+20-28 (91.2+268.75+(180x0.9254)+247.3+79.6+88.45+139.9+82.1+298.65+97.4-(14*0.9387))"
    # 180 × 0.9254 = 166.57 ; 14 × 0.9387 = 13.14, soustrait
    assert row.montants == [91.2, 268.75, 166.57, 247.3, 79.6, 88.45, 139.9, 82.1, 298.65, 97.4, -13.14]
    assert row.cout_total == 1546.78
    assert "moins 13.14" in d.resultats[27].texte and d.resultats[21].montant is not None
    # sans son taux, la partie retenue prend celui du débit (470.85 ÷ 512)
    pieces[-2].taux_retenu = None
    compute_rows(d)
    assert "(180x0.9196)" in d.rows[0].libelle and d.rows[0].montants[2] == 165.53


def test_deductions_en_francs_et_sans_taux():
    from decompte.models import Deduction

    # en francs : « -12.5 » ; une pièce seule avec sa déduction montre son détail
    d = dossier([piece(4, kind="facture", total=150.0, rubrique="Activité", deductions=[Deduction(montant=12.5)])], titres=2, eleves=23, autres=0)
    assert (d.rows[0].libelle, d.rows[0].cout_total, d.rows[0].montants) == ("Pce 4 (150-12.5)", 137.5, [150.0, -12.5])
    # en EUR sans taux, sur une pièce en francs : le taux du dossier
    p = piece(4, kind="facture", total=150.0, rubrique="Activité", deductions=[Deduction(montant=10.0, devise="EUR")])
    d = dossier([p], titres=2, eleves=23, autres=0, taux_eur_chf=0.94)
    assert (d.rows[0].libelle, d.rows[0].cout_total) == ("Pce 4 (150-(10*0.9400))", 140.6)
    # et sans aucun taux : non compté, et la page le dit
    d = dossier([p], titres=2, eleves=23, autres=0)
    assert d.rows == [] and any("déduction en EUR" in w for w in d.warnings)
    # sur une dépense comptée en entier : la déduction se soustrait aussi (« Pce 2 (24.00-(3*0.94)) »)
    e = piece(2, kind="facture", total=24.0, rubrique="Nourriture", mode="entier", deductions=[Deduction(montant=3.0, devise="EUR", taux=0.94)])
    d = dossier([e], titres=2, eleves=23, autres=0)
    assert [(r.mode, r.libelle, r.cout_direct, r.formule) for r in d.rows] == [("direct", "Pce 2 (24.00-(3*0.9400))", 21.18, "24.00 + -2.82")]


def test_effectifs_titres_et_total_des_personnes():
    """Titré·e·s = enseignant·e·s DGEO + enseignant·e·s J+S ; total = élèves + titré·e·s + moniteurs J+S
    + autres. 1000.00 ÷ (17 + 3 + 2 + 3) × 3 = 120.00."""
    d = Dossier(id="t", effectifs=Effectifs(eleves=17, enseignants_dgeo=2, enseignants_js=1, moniteurs_js=2, autres=3),
                pieces=[piece(1, kind="facture", total=1000.0, rubrique="Activité")])
    propose(d)
    compute_rows(d)
    assert (d.effectifs.titres, d.effectifs.non_titres, d.effectifs.total) == (3, 5, 25)
    assert d.total == 120.0


def test_effectifs_negatifs_refuses():
    """2 titré·e·s et « -1 » élève : un total d'une personne, et 100.00 ÷ 1 × 2 = 200.00 réclamés pour
    une facture de 100.00. La page borne déjà la saisie à 0 ; le modèle le refuse aussi."""
    import pytest
    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        Effectifs(eleves=-1, enseignants_dgeo=2)
    with pytest.raises(ValidationError):
        Dossier.model_validate({"id": "t", "effectifs": {"eleves": 20, "autres": -3, "enseignants_dgeo": 2}})


def test_facture_de_voyage_en_groupe_plusieurs_trajets():
    """Facture CFF d'un voyage de groupe qui détaille quatre trajets, chacun « adultes 2 × … ; enfants
    23 × … ». Le décompte fait à la main retient 2 × le tarif adulte de chaque trajet ; le logiciel
    traitait la facture comme un seul billet et ne retenait que 2 tarifs adultes en tout (49.60 au
    lieu de 166.40)."""
    def trajet(t, prix):
        return [FareLine(label="adultes", category="plein", qty=2, unit_price=prix, trajet=t),
                FareLine(label="enfants", category="enfant", qty=23, unit_price=9.5, trajet=t)]
    facture = piece(7, fares=trajet(1, 24.8) + trajet(2, 19.4) + trajet(3, 14.2) + trajet(4, 24.8), total=1311.4)
    d = dossier([facture], titres=2, eleves=23, autres=0)
    assert [(r.libelle, r.cout_direct) for r in d.rows] == [("Pce 7 (4*24.80+2*19.40+2*14.20)", 166.4)]
    # sans trajets (un seul billet) : au plus 2 tarifs adultes, comme avant
    assert take_adult_fares([fare("plein", 2, 24.8), fare("plein", 2, 19.4)], 2) == [(2, 24.8, "CHF")]


def test_ans100325_like_dossier():
    t1 = [fare("plein", 3, 2.80), fare("enfant", 38, 1.70)]
    t3 = [fare("plein", 3, 4.20), fare("demi", 1, 2.10), fare("enfant", 39, 2.10)]
    theatre = piece(5, kind="facture", fares=[fare("enfant", 38, 15.0), fare("invite", 4, 0.0)], total=1155.0, rubrique="Activité")
    d = dossier([piece(1, fares=t1, total=73.0), piece(2, fares=t1, total=73.0), piece(3, fares=t3, total=96.6), piece(4, fares=t3, total=96.6), theatre])
    assert not theatre.include and "invités" in theatre.exclusion_reason
    assert len(d.rows) == 1
    row = d.rows[0]
    assert row.rubrique == "Transport" and row.mode == "direct"
    assert row.libelle == "Pces 1-4 (6*2.80+6*4.20+2*2.10)"
    assert row.cout_direct == 46.20
    assert d.total == 46.20


def test_del311025_like_dossier():
    d = dossier([piece(1, fares=[fare("demi", 1, 5.5), fare("enfant", 19, 5.5)], total=110.0),
                 piece(2, kind="facture", total=300.0, rubrique="Activité")], titres=2, eleves=19, autres=0)
    assert [(r.rubrique, r.mode, r.libelle, r.cout_total, r.cout_direct) for r in d.rows] == [
        ("Transport", "direct", "Pce 1 (1*5.50)", 110.0, 5.5),  # coût total du billet en H (information), part État directe en I
        ("Activité", "prorata", "Pce 2", 300.0, None),
    ]
    assert d.rows[0].formule == "1*5.50"
    assert d.total == 34.05  # 5.50 + 300/21*2 = 34.07 → arrondi à 0.05


def test_non_reimbursable_kinds_excluded():
    d = dossier([piece(1, kind="facture", total=300.0, rubrique="Activité"), piece(2, kind="recepisse", total=300.0),
                 piece(3, kind="recu_carte", total=300.0)], titres=2, eleves=19, autres=0)
    assert [p.include for p in d.pieces] == [True, False, False]
    assert len(d.rows) == 1


def test_same_amount_twice_is_flagged_but_counted():
    """Quatre nuits à l'auberge font quatre fois le même montant.

    Ces pièces étaient écartées d'office comme « doublon probable » : les trois quarts d'un
    hébergement disparaissaient du décompte sans que rien ne le dise, et une pièce écartée ne se
    réclame pas toute seule. Elles comptent maintenant toutes, avec un avertissement.
    """
    d = dossier([piece(i, kind="facture", total=300.0, rubrique="Hébergement") for i in (1, 2, 3, 4)],
                titres=2, eleves=19, autres=0, type_activite="camp")
    assert [p.include for p in d.pieces] == [True, True, True, True]
    # le coût total de la ligne porte bien les quatre nuits
    assert sum(r.cout_total or 0 for r in d.rows) == 1200.0
    # et la personne est prévenue, sur la pièce comme sur le dossier
    assert any("Même montant" in n for n in d.pieces[1].notes)
    assert any("même montant" in w for w in d.warnings)


def test_prorata_grouping_and_libelle_with_several_pieces():
    d = dossier([piece(2, kind="facture", total=300.0, rubrique="Activité"), piece(3, kind="facture", total=150.0, rubrique="Activité")], titres=2, eleves=19, autres=0)
    assert d.rows[0].libelle == "Pces 2-3 (300+150)"
    assert d.rows[0].cout_total == 450.0


def test_eur_piece_uses_printed_chf_or_rate():
    printed = piece(1, kind="facture", total=100.0, currency="EUR", total_chf=95.0, rubrique="Activité")
    d = dossier([printed], titres=2, eleves=18, autres=0)
    # montant CHF imprimé : retenu tel quel, sans conversion dans le libellé (comme à la main)
    assert d.rows[0].cout_total == 95.0 and d.rows[0].libelle == "Pce 1"
    rated = piece(1, fares=[fare("plein", 2, 10.0, "EUR")], total=20.0, currency="EUR")
    d = dossier([rated], titres=2, eleves=18, autres=0, taux_eur_chf=0.95)
    assert d.rows[0].cout_direct == 19.0 and d.rows[0].libelle == "Pce 1 (2*10.00 EUR*0.9500)"
    missing = piece(1, kind="facture", total=20.0, currency="EUR", rubrique="Activité")
    d = dossier([missing], titres=2, eleves=18, autres=0)
    assert d.rows == [] and any("taux" in w for w in d.warnings)


def test_camp_rubriques_kept_course_rubriques_folded_to_autre():
    d = dossier([piece(1, kind="facture", total=500.0, rubrique="Hébergement")], type_activite="camp", titres=3, eleves=20, autres=1)
    assert d.rows[0].rubrique == "Hébergement"
    d = dossier([piece(1, kind="facture", total=500.0, rubrique="Hébergement")], type_activite="course", titres=3, eleves=20, autres=1)
    assert d.rows[0].rubrique == "Autre"


def test_cuisinier_a_sa_propre_ligne_en_regle_de_trois():
    """R5 : le salaire et les honoraires du cuisinier ont leur propre ligne « Cuisinier », en règle de
    trois, la dernière comme sur le décompte fait à la main ; ses achats de nourriture restent dans
    « Nourriture ». 1000.00 ÷ 41 × 5 = 121.95."""
    d = dossier([piece(10, kind="facture", total=1000.0, rubrique="Cuisinier"),
                 piece(1, kind="facture", total=763.4, rubrique="Nourriture"),
                 piece(3, kind="facture", total=4775.0, rubrique="Hébergement")], titres=5, eleves=34, autres=2, type_activite="camp")
    assert [(r.rubrique, r.mode, r.libelle) for r in d.rows] == [
        ("Nourriture", "prorata", "Pce 1"), ("Hébergement", "prorata", "Pce 3"), ("Cuisinier", "prorata", "Pce 10")]
    # un décompte gardé avec l'ancien nom « Cuisinière » retrouve la ligne, au lieu de tomber dans « Autre »
    d.pieces[0].rubrique = "Cuisinière"
    compute_rows(d)
    assert d.rows[-1].rubrique == "Cuisinier"


def test_voiture_de_camp_en_entier_une_seule_la_plus_chere():
    """R6 : frais de l'enseignant·e qui a pris sa voiture : sa propre ligne « Voiture de camp », en
    saisie directe, montant entier. Une seule par décompte : la plus chère, les autres exclues."""
    d = dossier([piece(8, kind="facture", total=56.0, rubrique="Voiture de camp"),
                 piece(9, kind="facture", total=84.5, rubrique="Voiture de camp"),
                 piece(4, kind="facture", total=1260.0, rubrique="Transport")], titres=5, eleves=34, autres=2, type_activite="camp")
    assert [(r.rubrique, r.mode, r.libelle, r.cout_direct) for r in d.rows] == [
        ("Transport", "prorata", "Pce 4", None), ("Voiture de camp", "direct", "Pce 9", 84.5)]
    assert not d.pieces[0].include and "une seule par décompte" in d.pieces[0].exclusion_reason and "n° 9" in d.pieces[0].exclusion_reason
    # recochée à la main : toujours une seule comptée, et la page le dit
    d.pieces[0].include = True
    compute_rows(d)
    assert [r.cout_direct for r in d.rows if r.rubrique == "Voiture de camp"] == [84.5]
    assert any("une seule voiture de camp" in w for w in d.warnings)
    assert "la plus chère, n° 9" in d.resultats[8].texte
    # la voiture se compte en entier même si la pièce était en règle de trois
    d.pieces[0].include, d.pieces[1].include, d.pieces[0].mode = True, False, "prorata"
    compute_rows(d)
    assert [(r.mode, r.cout_direct) for r in d.rows if r.rubrique == "Voiture de camp"] == [("direct", 56.0)]


def test_round_005():
    assert round_005(34.07) == 34.05
    assert round_005(34.08) == 34.10
    assert round_005(46.20) == 46.20


def test_piece_without_readable_adult_fare_falls_back_to_rule_of_three():
    # billet où seuls des tarifs élèves ont été lus : exclu avec motif, mode règle de trois si on le retient quand même
    kids_only = piece(1, fares=[fare("enfant", 20, 5.2)], total=143.9)
    d = dossier([kids_only], titres=2, eleves=20, autres=1)
    assert not kids_only.include and kids_only.mode == "prorata" and "Aucun tarif adulte" in kids_only.exclusion_reason
    kids_only.include = True
    compute_rows(d)
    assert [(r.mode, r.cout_total, r.cout_direct) for r in d.rows] == [("prorata", 143.9, None)]
    assert d.total == 12.5  # 143.90 / 23 × 2 = 12.51 → 12.50
    # pièce forcée en saisie directe (interface) sans tarif adulte : règle de trois sur son total, avec avertissement,
    # au lieu de disparaître du décompte
    forced = piece(2, fares=[fare("autre", 23, 8.0)], total=184.0, rubrique="Activité", mode="direct")
    d2 = Dossier(id="t", type_activite="course", effectifs=Effectifs(eleves=20, enseignants_dgeo=2, autres=1), pieces=[forced])
    compute_rows(d2)
    assert [(r.rubrique, r.mode, r.cout_total) for r in d2.rows] == [("Activité", "prorata", 184.0)]
    assert any("règle de trois" in w for w in d2.warnings)
    # sans total lisible : non comptée, mais signalée
    forced.total = None
    compute_rows(d2)
    assert d2.rows == [] and any("non compté" in w for w in d2.warnings)


def test_direct_rows_keep_ticket_totals_and_formula_detail():
    t = [fare("plein", 2, 19.95), fare("enfant", 20, 5.2)]
    d = dossier([piece(1, fares=t, total=143.9), piece(2, fares=t, total=143.9)], titres=2, eleves=20, autres=1)
    row = d.rows[0]
    # deux billets (aller, retour) : 2 titrés retenus sur chacun ; coût total des deux billets en H
    assert row.mode == "direct" and row.cout_direct == 79.8 and row.cout_total == 287.8
    assert row.formule == "4*19.95" and row.libelle == "Pces 1-2 (4*19.95)"


# ---------------------------------------------------------------------------
# Relecture de septembre
# ---------------------------------------------------------------------------


def test_deux_pieces_eur_sans_total_ne_font_pas_echouer_le_calcul():
    # Deux totaux illisibles ne sont pas « le même montant » : la recherche d'un taux ne doit pas
    # tenter une division sur None. Cas atteint quand on retient malgré tout des pièces que le
    # logiciel avait écartées : le recalcul et l'export échouaient alors en erreur.
    d = dossier([piece(1, kind="facture", total=None, total_chf=50.0, currency="EUR", rubrique="Activité"),
                 piece(2, kind="facture", total=None, currency="EUR", rubrique="Activité")], titres=2, eleves=19, autres=0)
    for p in d.pieces:
        p.include = True
    compute_rows(d)
    assert d.rows == []
    assert any("n° 2" in w and "taux de change" in w for w in d.warnings)


def test_montant_chf_egal_a_la_contre_valeur_dune_piece_eur_reste_dans_le_detail():
    d = dossier([piece(1, kind="facture", total=100.0, currency="EUR", rate=1.0, rubrique="Activité"),
                 piece(2, kind="facture", total=100.0, currency="CHF", rubrique="Activité")], titres=2, eleves=19, autres=0)
    row = next(r for r in d.rows if r.rubrique == "Activité")
    assert row.cout_total == 200.0
    assert row.libelle == "Pces 1-2 ((100x1.0000)+100)"


def test_piece_sans_tarif_adulte_ni_total_nest_pas_annoncee_dans_la_ligne():
    # pièce retenue à la main, en saisie directe, sans tarif adulte lisible ni total
    d = dossier([piece(1, fares=[fare("plein", 2, 2.80)], total=5.6),
                 piece(2, fares=[fare("enfant", 3, 1.0)], total=None)], titres=2, eleves=19, autres=0)
    d.pieces[1].include = True
    d.pieces[1].mode = "direct"
    compute_rows(d)
    row = next(r for r in d.rows if r.rubrique == "Transport")
    assert row.pieces == [1]
    assert row.libelle == "Pce 1 (2*2.80)"
    assert any("n° 2" in w and "non compté" in w for w in d.warnings)


# ---------------------------------------------------------------------------
# Arrondis : ceux de l'Excel, qui fait foi
# ---------------------------------------------------------------------------


def test_total_arrondi_comme_mround_de_l_excel():
    """100.50 partagés entre 20 personnes pour 1 titré·e : 5.025, et MROUND(5.025;0.05) = 5.05 dans
    l'Excel. L'arrondi de Python (au pair, sur le binaire 5.02499999…) rendait 5.00 : cinq centimes
    de moins que le fichier envoyé à l'État."""
    d = dossier([piece(1, kind="facture", total=100.5, rubrique="Activité")], titres=1, eleves=19, autres=0)
    assert d.total == 5.05
    # 60.30 ÷ 24 × 2 = 5.025 aussi
    d = dossier([piece(1, kind="facture", total=60.3, rubrique="Nourriture")], titres=2, eleves=22, autres=0)
    assert d.total == 5.05
    # valeurs vérifiées dans LibreOffice : =MROUND(x;0.05)
    assert [round_005(x) for x in (0.025, 12.125, 2.675, 0.075, 34.07, 34.075, 1.0249999, 46.2)] == [0.05, 12.15, 2.7, 0.1, 34.05, 34.1, 1.0, 46.2]


def test_montant_retouche_a_trois_decimales_compte_comme_dans_l_excel():
    """Montant payé retouché à la main : 10.045. L'Excel écrit 10.05 en H (au centime) et partage
    10.05 ÷ 2 × 1 = 5.025 → 5.05 ; le logiciel partageait 10.045 → 5.0225 → 5.00."""
    d = Dossier(id="t", effectifs=Effectifs(eleves=1, enseignants_dgeo=1),
                rows=[DecompteRow(rubrique="Activité", libelle="Pce 1", mode="prorata", cout_total=10.045)])
    assert compute_total(d) == 5.05


def test_centimes_arrondis_comme_round_de_l_excel():
    # 1 × 10.10 EUR × 0.95 = 9.595 : ROUND(…;2) donne 9.60 dans l'Excel, Python rendait 9.59
    d = dossier([piece(1, fares=[fare("plein", 1, 10.10, "EUR")], total=10.10, currency="EUR")], titres=1, eleves=20, autres=0, taux_eur_chf=0.95)
    assert d.rows[0].cout_direct == 9.6
    assert d.resultats[1].montant == 9.6
    # montant tapé avec trois décimales : 2.675 → 2.68 (Python : 2.67)
    d = dossier([piece(1, kind="facture", total=2.675, rubrique="Activité")], titres=1, eleves=19, autres=0)
    assert d.rows[0].cout_total == 2.68


# ---------------------------------------------------------------------------
# Euros
# ---------------------------------------------------------------------------


def test_tarif_en_eur_sur_un_billet_lu_en_chf_ne_fait_plus_echouer_le_calcul():
    """Le ticket est lu en CHF (son total), mais une ligne tarifaire porte « EUR ». Faute de taux, le
    recalcul tombait en erreur (TypeError) : la page affichait « Le calcul n'a pas pu être refait »
    et plus rien ne suivait les corrections."""
    billet = piece(1, fares=[fare("plein", 2, 10.0, "EUR"), fare("enfant", 20, 5.0, "EUR")], total=115.0, currency="CHF")
    d = dossier([billet], titres=2, eleves=20, autres=0)
    assert d.rows == [] and any("n° 1" in w and "taux" in w for w in d.warnings)
    # avec le taux du dossier : 2 × 10.00 EUR × 0.95 = 19.00
    d = dossier([billet], titres=2, eleves=20, autres=0, taux_eur_chf=0.95)
    assert [(r.libelle, r.cout_direct) for r in d.rows] == [("Pce 1 (2*10.00 EUR*0.9500)", 19.0)]
    assert d.total == 19.0


def test_eur_le_montant_chf_debite_passe_avant_un_taux_general():
    """Facture de 45.00 EUR ; le relevé de la carte (même montant) dit 42.30 CHF débités ; une pièce
    « taux de change » à 0.95 est classée plus haut dans le dossier. Le montant payé est 42.30 : le
    logiciel prenait le premier taux venu, 45.00 × 0.95 = 42.75."""
    d = dossier([piece(1, kind="taux_change", total=1.0, currency="EUR", rate=0.95, rubrique="Autre"),
                 piece(2, kind="facture", total=45.0, currency="EUR", rubrique="Activité"),
                 piece(3, kind="recu_carte", total=45.0, currency="EUR", total_chf=42.30, rubrique="Autre")],
                titres=2, eleves=18, autres=0)
    assert [(r.cout_total, r.libelle) for r in d.rows] == [(42.3, "Pce 2")]
    # une autre facture en EUR, sans relevé : le taux de la pièce « taux de change »
    d = dossier([piece(1, kind="taux_change", total=1.0, currency="EUR", rate=0.95, rubrique="Autre"),
                 piece(2, kind="facture", total=40.0, currency="EUR", rubrique="Activité")], titres=2, eleves=18, autres=0)
    assert d.rows[0].cout_total == 38.0


def test_taux_du_libelle_assez_precis_pour_retrouver_la_part():
    """Billet en EUR dont le montant CHF est imprimé : 850.00 EUR = 785.58 CHF, taux 0.924211…
    10 tarifs adultes à 45.00 EUR font 415.90 CHF. Le libellé écrivait « EUR*0.9242 », qui redonne
    415.89 à la main comme dans l'Excel."""
    d = dossier([piece(1, fares=[fare("plein", 10, 45.0, "EUR"), fare("enfant", 20, 20.0, "EUR")], total=850.0, total_chf=785.58, currency="EUR")],
                titres=10, eleves=20, autres=0)
    assert (d.rows[0].cout_direct, d.rows[0].libelle) == (415.9, "Pce 1 (10*45.00 EUR*0.924212)")
    # un taux qui tombe juste garde ses quatre décimales
    d = dossier([piece(1, fares=[fare("plein", 2, 10.0, "EUR")], total=20.0, currency="EUR")], titres=2, eleves=18, autres=0, taux_eur_chf=0.95)
    assert d.rows[0].libelle == "Pce 1 (2*10.00 EUR*0.9500)"


# ---------------------------------------------------------------------------
# Numéros de pièces dans le libellé
# ---------------------------------------------------------------------------


def test_libelle_montants_dans_l_ordre_des_numeros():
    """Pièce n° 4 à 10.00 lue avant la pièce n° 2 à 20.00 : le libellé écrivait « 10.00 + 20.00
    (Pces 2, 4) », et on lisait 10.00 pour la pièce 2. Il écrit « Pces 2+4 (20+10) »."""
    d = dossier([piece(1, kind="facture", total=10.0, rubrique="Activité", numero="4"),
                 piece(2, kind="facture", total=20.0, rubrique="Activité", numero="2")], titres=2, eleves=19, autres=0)
    assert d.rows[0].libelle == "Pces 2+4 (20+10)"
    # « ? » (sans numéro) à la fin, après les numéros dans l'ordre
    d = dossier([piece(1, kind="facture", total=10.0, rubrique="Activité", numero="3"),
                 piece(2, kind="facture", total=20.0, rubrique="Activité", numero=""),
                 piece(3, kind="facture", total=30.0, rubrique="Activité", numero="1")], titres=2, eleves=19, autres=0)
    assert d.rows[0].libelle == "Pces 1+3+? (30+10+20)"
    # une pièce en EUR garde sa place (montant CHF imprimé : tel quel)
    d = dossier([piece(1, kind="facture", total=100.0, rubrique="Activité", numero="5"),
                 piece(2, kind="facture", total=45.0, currency="EUR", total_chf=42.3, rubrique="Activité", numero="2")], titres=2, eleves=19, autres=0)
    assert d.rows[0].libelle == "Pces 2+5 (42.3+100)"


def test_libelle_numero_repete_et_suites():
    """Les tickets de courses d'un camp rangés sous la pièce 1 : « Pce 1 (…) », pas « Pces 1, 1, 1 »."""
    d = dossier([piece(i, kind="facture", total=t, rubrique="Nourriture", numero="1") for i, t in ((1, 76.35), (2, 93.8), (3, 12.25))],
                titres=5, eleves=34, autres=2, type_activite="camp")
    assert d.rows[0].libelle == "Pce 1 (76.35+93.8+12.25)"
    # une suite se resserre avec un tiret, les pièces séparées avec un « + » : 1, 2, 3 et 5
    d = dossier([piece(i, kind="facture", total=10.0 * i, rubrique="Activité") for i in (1, 2, 3, 5)], titres=2, eleves=19, autres=0)
    assert d.rows[0].libelle.startswith("Pces 1-3+5 (")


def test_libelle_au_format_des_decomptes_faits_a_la_main():
    """Les décomptes faits à la main écrivent d'abord les numéros, puis le détail entre parenthèses :
    « Pces 9-19 (306.36+695.08+…) », « Pce 8+30(48.05+141.1) », « Pce 2 (3.60+20.30) », « Pce 3 ».
    (Montants inventés, de même forme.)"""
    eur = piece(5, kind="facture", total=200.0, currency="EUR", rubrique="Activité")
    d = dossier([piece(3, kind="facture", total=88.4, rubrique="Activité"), eur,
                 piece(8, kind="facture", total=52.3, rubrique="Transport"), piece(30, kind="facture", total=128.6, rubrique="Transport"),
                 piece(31, kind="facture", total=1395.4, rubrique="Hébergement"), piece(32, kind="facture", total=1388.15, rubrique="Hébergement"),
                 piece(35, fares=[fare("plein", 2, 12.0), fare("enfant", 21, 12.0)], total=276.0, rubrique="Transport"),
                 piece(36, fares=[fare("plein", 2, 12.0), fare("enfant", 21, 12.0)], total=276.0, rubrique="Transport"),
                 piece(40, kind="facture", total=4120.0, rubrique="Nourriture")],
                titres=2, eleves=21, autres=0, type_activite="camp", taux_eur_chf=0.9231)
    assert [(r.rubrique, r.libelle) for r in d.rows] == [
        ("Nourriture", "Pce 40"),
        ("Hébergement", "Pces 31-32 (1395.4+1388.15)"),
        ("Transport", "Pces 35-36 (4*12.00)"),
        ("Transport", "Pces 8+30 (52.3+128.6)"),
        # une pièce en EUR convertie au taux montre sa conversion, entre parenthèses parmi les autres
        ("Activité", "Pces 3+5 (88.4+(200x0.9231))"),
    ]
    # seule, la conversion n'a pas de double parenthèse
    d = dossier([eur], titres=2, eleves=21, autres=0, taux_eur_chf=0.9231)
    assert d.rows[0].libelle == "Pce 5 (200x0.9231)" and d.rows[0].cout_total == 184.62
