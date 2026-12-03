"""Vrai dossier de voyage d'étude (suite) : ce qui manquait pour retrouver le décompte fait à la
main ligne par ligne. Noms fictifs, montants inventés de même forme ; le vrai dossier reste hors
du dépôt (banc d'essai : python -m tests.banc.banc <dossier des vrais cas>)."""
from decompte.models import PageData, Word
from decompte.pieces import classify_kind, guess_rubrique, lire_voyage_groupe
from decompte.segment import segment_page
from decompte.textutils import normalize
from tests.test_lecture_dossier_reel import FORMULAIRE_REEL, analyser, page


def justificatif(eur: str, taux: str, chf: str, frais: str, commercant: str) -> list[str]:
    return ["PostFinance", "Justificatif comptable IBAN CH00 0900 0000 1234 5678 9 CHF", "Date Texte Crédit Débit Valeur",
            f"05.05.2026 APPLE PAY ACHAT/SERVICE DU 04.05.2026 {chf} 04.05.2026", f"EUR {eur} AU COURS DE {taux}",
            "MONTANT DANS LA MONNAIE DU COMPTE 0.00", f"1.5% FRAIS DE TRAITEMENT CHF {frais}", "CARTE NO XXXX0000",
            commercant, "MODENA", "ITALIE"]


def test_tickets_colles_comptes_par_leurs_releves_de_carte():
    """Trois tickets italiens collés bord à bord, lus en un seul bloc au total faux ; chacun a son
    justificatif PostFinance. Le décompte fait à la main retient les trois débits en CHF : ce sont
    eux qui deviennent les pièces, numérotées d'après la ligne « 9 à 11 » du formulaire."""
    colles = ["TRATTORIA DEL PONTE DOCUMENTO COMMERCIALE OSTERIA DEL CORSO", "DOCUMENTO COMMERCIALE di vendita",
              "TOTALE COMPLESSIVO 325,00 TOTALE COMPLESSIVO 80,50", "IMPORTO PAGATO 325,00", "TOTALE COMPLESSIVO 19,20",
              "IMPORTO € 424,70"]
    form = ["Formulaire de décompte camp & course pour les écoles de Blonay - St-Légier", "Nombre de participants",
            "23 élèves 2 enseignants DGEO", "Noms des enseignants : A. Berger, Ch. Dupraz",
            "DEPENSES Descriptif Payées par l'enseignant-e Payées par la commune Coût total",
            "Nourriture / Boissons Tickets carte EC 9 à 11 400.30 CHF 400.30",
            "Total des dépenses 400.30 Total des recettes Montant à rembourser par la DGEO Participation communale"]
    d = analyser(form, colles,
                 justificatif("325.00", "0.9287", "306.36", "4.53", "TRATTORIA DEL PONTE"),
                 justificatif("80.50", "0.9287", "75.88", "1.12", "OSTERIA DEL CORSO"),
                 justificatif("19.20", "0.9268", "18.06", "0.27", "BAR CENTRALE"))
    comptes = [p for p in d.pieces if p.include]
    assert [(p.total_chf, p.numero, p.rubrique) for p in comptes] == [
        (306.36, "9", "Nourriture"), (75.88, "10", "Nourriture"), (18.06, "11", "Nourriture")]
    bloc = [p for p in d.pieces if p.page == 2][0]
    assert not bloc.include and "collés" in bloc.exclusion_reason
    assert all(any("relevé de paiement" in n for n in p.notes) for p in comptes)


RECAP = [
    "CFF SA, Voyages de groupe internationaux, Bahnhofplatz 15, CH-8001 Zurich", "Détails des coûts",
    "De: Vevey À: Brig Total parcours", "Heure de départ: 4.05.2026 07:03:00 Heure d'arrivée: 4.05.2026 08:32:00 CHF375.00",
    "2e classe Tarif de groupe adultes 2 CHF15.00", "2e classe Enfants/jeunes âgés de 6 ans jusqu'à la veille de 23 CHF15.00",
    "De: Brig À: Milano Centrale Total parcours", "Heure de départ: 4.05.2026 08:44:00 Heure d'arrivée: 4.05.2026 10:50:00 CHF296.70",
    "2e classe Tarif de groupe enfants 23 CHF 10.50", "2e classe Tarif de groupe adultes 2 CHF27.60",
    "De: Milano Centrale À: Modena Total parcours", "Heure de départ: 4.05.2026 11:15:00 Heure d'arrivée: 4.05.2026 13:24:00 CHF466.40",
    "2e classe Tarif de groupe adultes 16 CHF23.30", "2e classe Tarif de groupe enfants 8 CHF11.70",
    "Frais de réservation CHF55.00", "Total de l'ensemble du voyage CHF1,193.10", "facturé le 18.12.25 CHF818.10",
]


def test_recapitulatif_cff_trajets_du_montant_facture():
    """Le montant facturé (818.10) = deux trajets + frais : le trajet Vevey-Brig (carte journalière,
    « facturée deux mois avant ») n'en fait pas partie. Tarifs adultes trajet par trajet."""
    vg = lire_voyage_groupe(RECAP)
    assert vg.facture == 818.10
    assert [(t[0], t[1]) for t in vg.trajets] == [("brig", "milano centrale"), ("milano centrale", "modena")]
    adultes = [(f.trajet, f.qty, f.unit_price) for f in vg.fares if f.category == "plein"]
    assert adultes == [(1, 2, 27.60), (2, 16, 23.30)]


def test_recapitulatif_cff_va_a_la_facture_et_ecarte_les_billets_du_trajet():
    facture = ["SBB CFF FFS", "Facture 9412170250 04 janvier 2026", "Prestations de la division Voyageurs",
               "Zürich HB Rail Europe - Verkauf 18.12.2025 0.00 % 818.10", "Montant total incl. TVA CHF 818.10"]
    billet = ["TRENITALIA", "Journey from Milano Centrale To Modena on 04/05/2026 at 11:15", "Total amount: 344.00 €",
              "Buyer: --", "Payment: Cash"]
    d = analyser(facture, RECAP, billet)
    f, recap, b = d.pieces
    assert f.include and f.mode == "direct" and f.total == 818.10
    assert {(x.trajet, x.qty, x.unit_price) for x in f.adult_fares()} == {(1, 2, 27.60), (2, 16, 23.30)}
    assert not recap.include and "Détail des trajets" in recap.exclusion_reason
    assert not b.include and "Billet du trajet" in b.exclusion_reason


def _mots(lignes, x, y, h=34):
    out = []
    for i, t in enumerate(lignes):
        xx = x
        for tok in t.split():
            w = 16 * len(tok)
            out.append(Word(x0=xx, y0=y + i * (h + 14), x1=xx + w, y1=y + i * (h + 14) + h, text=tok, conf=90))
            xx += w + 14
    return out


def test_deux_cartes_journalieres_cote_a_cote_sous_une_note_manuscrite():
    """Deux cartes journalières identiques, et au-dessus une note écrite qui couvre les deux : un
    seul bloc, donc 2 « Prix entier » au lieu de 2 + 2 (30 au lieu de 60)."""
    carte = ["Carte journalière pour écoles", "Valable: 04.05.2026 00:00 -", "23 Jeune 6-24.99 CHF 15.00",
             "2 Prix entier CHF 15.00", "25 Total", "2. Cl.", "CHF 375.00"]
    note = _mots(["Train CFF Vevey - Brig aller le 04.05 et retour le 08.05 déjà payé avant le camp"], 120, 100)
    words = note + _mots(carte, 120, 260) + _mots(carte, 1300, 262)
    blocs = segment_page(PageData(number=1, width=2480, height=3508, words=words))
    cartes = [b for b in blocs if "Carte journalière" in b.text]
    assert len(cartes) == 2 and all(b.text.count("Carte journalière") == 1 for b in cartes)


def test_facture_italienne_sans_devise_et_montant_chf_du_formulaire(tmp_path):
    form = page(1, FORMULAIRE_REEL[:-2] + ["Divers Solde à payer atelier pâtes 37 648.34"] + FORMULAIRE_REEL[-2:])
    fattura = page(2, ["Cedente/prestatore (fornitore)", "Denominazione: ATELIER DI PASTA SNC", "Partita IVA 00000000000",
                       "TD01 fattura 76", "Imponibile 700,00", "Totale documento 700,00", "MP05 Bonifico Beneficiario 700,00"])
    d = analyser(pages=[form, fattura], tmp_path=tmp_path)
    f = [p for p in d.pieces if p.page == 2][0]
    assert f.currency == "EUR" and f.total == 700.0
    assert f.total_chf == 648.34 and f.numero == "37" and f.rubrique == "Activité"


def test_change_a_la_poste_et_partie_paiement_du_bulletin_qr():
    assert classify_kind(normalize("Poste CH Quittance fontant résiduel EUR 1597.54 total CHF 1600.00"))[0] == "taux_change"
    assert classify_kind(normalize("SBB CFF FFS Section paiement Compte / Payable à CH04 Monnaie Montant CHF 2 983.80"))[0] == "recepisse"


def test_le_salaire_du_cuisinier_garde_sa_ligne_meme_classe_nourriture_au_formulaire(tmp_path):
    form = page(1, FORMULAIRE_REEL[:-2] + ["Nourriture / Boissons Cuisinier du camp 845.00"] + FORMULAIRE_REEL[-2:])
    cuisinier = page(2, ["S. Monod", "Facture - cuisinier du camp", "Salaire de cuisinier : 5 jours à CHF 160.00 CHF 800.00",
                         "Frais de déplacement CHF 45.00", "Total à payer CHF 845.00"])
    d = analyser(pages=[form, cuisinier], tmp_path=tmp_path)
    c = [p for p in d.pieces if p.page == 2][0]
    assert c.rubrique == "Cuisinier" and c.total == 845.0


def _ticket(tmp_path, lignes):
    """Formulaire : 23 élèves, 2 enseignants DGEO ; puis un ticket sans annotation."""
    d = analyser(pages=[page(1, FORMULAIRE_REEL), page(2, lignes)], tmp_path=tmp_path)
    return [p for p in d.pieces if p.page == 2][0], d


def test_quantite_egale_aux_titres_les_profs_seulement_en_entier(tmp_path):
    """Règle confirmée : « 2 menus, 2 cafés » pour 2 titrés → les profs seulement : en entier."""
    t, d = _ticket(tmp_path, ["Pizzeria del Sole", "2 Pizza margherita 14.50 29.00", "2 Café 4.20 8.40",
                              "Total CHF 37.40", "TVA 8.1% incl. Merci de votre visite"])
    assert t.include and t.mode == "entier" and any("profs seulement" in n for n in t.notes)
    assert d.resultats[t.id].montant == 37.40


def test_quantite_au_plus_le_nombre_d_eleves_les_eleves_seulement(tmp_path):
    """« 17 gobelets » pour 23 élèves → les élèves seulement : écarté, avec le motif."""
    t, _ = _ticket(tmp_path, ["Gelateria Fittizia", "17 Gobelet glace 4.50 76.50", "6 Bracelet parfumé 3.50 21.00",
                              "Total CHF 97.50", "TVA 2.6% Merci de votre visite"])
    assert not t.include and "élèves seulement" in t.exclusion_reason


def test_plus_que_le_nombre_d_eleves_les_profs_en_ont_pris_aussi(tmp_path):
    """« 23 menus enfant + 2 plats du jour » (25 personnes) ou « 24 couverts » pour 23 élèves →
    les profs en ont pris aussi : règle de trois, avec le motif."""
    t, _ = _ticket(tmp_path, ["Café-Restaurant du Vieux-Port", "23 Menu enfant 14.50 333.50", "2 Plat du jour 21.00 42.00",
                              "Total CHF 375.50", "TVA 8.1% incl. Merci de votre visite"])
    assert t.include and t.mode == "prorata" and any("profs en ont pris aussi" in n for n in t.notes)
    t, _ = _ticket(tmp_path, ["Restaurant du Port", "Table 14 Couverts 24", "1 Menu groupe 1239.00 1239.00",
                              "Total CHF 1239.00", "TVA 8.1% incl."])
    assert t.include and t.mode == "prorata" and any("24 (couverts)" in n for n in t.notes)


def test_piece_comptable_de_decompte_n_est_jamais_une_depense():
    """Leçon L5 : « PIECE COMPTABLE … DECOMPTE course d'école 159.20 » (écriture de la caisse) était
    comptée deux fois (159.20 + 159.20). Une pièce comptable n'est jamais une dépense."""
    d = analyser(["pcecomptable", "PIECE COMPTABLE 71", "DOIT - N° du compte SOMME AVOIR - N° du compte",
                  "51000.3662.00 CHF 159.20 9100.104", "Libellé", "DECOMPTE course d'école 29.05.2026",
                  "Total CHF 159.20"])
    assert d.pieces and not any(p.include for p in d.pieces)


def test_montant_invraisemblable_ecarte_avec_motif():
    """Corpus scanné (OCR) : un ticket Coop lu 256'110.62 partait en silence dans le décompte
    (21'342.55 pour l'État)."""
    d = analyser(["coop", "Coop Supermarché Monthey", "Article Quant Prix Total", "Lait entier 1l 10 1.60 16.00",
                  "Total CHF 256 110.62", "TVA 2.6% Merci pour votre achat"])
    (t,) = d.pieces
    assert not t.include and "invraisemblable" in t.exclusion_reason


def test_rubrique_carte_d_un_restaurant_italien():
    assert guess_rubrique(normalize("trattoria del ponte modena italie"), "autre") == "Nourriture"
