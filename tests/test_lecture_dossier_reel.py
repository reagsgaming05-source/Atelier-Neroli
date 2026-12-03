"""Situations relevées sur un vrai dossier de voyage d'étude (85 pages), réécrites avec des noms
fictifs et des montants inventés de même forme. Le vrai dossier n'est pas dans le dépôt.

Ce qu'il montre : chaque ticket payé par carte est suivi du « Justificatif comptable » PostFinance
de son débit ; chaque facture de l'ordre e-finance et du relevé de compte qui la paient ; une agence
refacture en CHF des visites payées en EUR ; des documents joints ne sont pas des dépenses
(demande de remboursement, avance, caisse de classe) ; le formulaire tapé donne les n° de pièce
et les montants CHF."""
from decompte.analyse import analyse_pdf
from decompte.forms import parse_form
from decompte.models import Line, PageData, Word
from decompte.pieces import analyse_block, guess_rubrique
from decompte.textutils import normalize
from tests.test_pieces import block


def page(num: int, lignes: list[str], x: float = 120, y: float = 120, h: float = 34) -> PageData:
    words = []
    for i, t in enumerate(lignes):
        yy = y + i * (h + 14)
        xx = x
        for tok in t.split():
            w = 16 * len(tok)
            words.append(Word(x0=xx, y0=yy, x1=xx + w, y1=yy + h, text=tok, conf=90))
            xx += w + 14
    return PageData(number=num, width=2480, height=3508, words=words, source="tesseract", kind="pieces" if words else "empty")


def analyser(*pages_lignes, tmp_path=None, pages=None):
    pages = pages or [page(i + 1, l) for i, l in enumerate(pages_lignes)]
    return analyse_pdf("x.pdf", tmp_path or "/tmp", "t", "TST010526.pdf", pages=pages, engine="tesseract (fra)")


TICKET_ITALIEN = [
    "TRATTORIA DEL PONTE", "Via Roma 12 - 41121 Modena", "DOCUMENTO COMMERCIALE", "di vendita o prestazione",
    "DESCRIZIONE IVA Prezzo", "23 MENU RAGAZZI 10% 253,00", "3 MENU ADULTI 10% 72,00", "TOTALE COMPLESSIVO 325,00",
    "PAGAMENTO ELETTRONICO 325,00", "IMPORTO PAGATO 325,00", "IMPORTO € 325,00", "ARRIVEDERCI E GRAZIE",
]
JUSTIFICATIF = [
    "PostFinance", "PostFinance SA", "Page: 1/1", "Justificatif comptable IBAN CH00 0900 0000 1234 5678 9 CHF",
    "Date Texte Crédit Débit Valeur", "05.05.2026 APPLE PAY ACHAT/SERVICE DU 04.05.2026 306.36 04.05.2026",
    "EUR 325.00 AU COURS DE 0.9287", "MONTANT DANS LA MONNAIE DU COMPTE 301.83", "1.5% FRAIS DE TRAITEMENT CHF 4.53",
    "CARTE NO XXXX0000", "TRATTORIA DEL PONTE", "MODENA", "ITALIE", "Avec nos meilleures salutations",
]


def test_justificatif_postfinance_donne_le_chf_debite_et_nest_pas_une_piece():
    """Le justificatif comptable était compté comme une pièce de plus (301.83, « EUR »), et le ticket
    en EUR converti au premier taux venu, sans les frais. Attendu : le ticket vaut CHF 306.36 (débit,
    frais compris), le justificatif est écarté avec un motif."""
    d = analyser(TICKET_ITALIEN, JUSTIFICATIF)
    ticket, justif = d.pieces
    assert ticket.include and ticket.currency == "EUR" and ticket.total == 325.0
    assert ticket.total_chf == 306.36
    assert any("relevé de paiement (page 2)" in n for n in ticket.notes)
    assert not justif.include and "Relevé" in (justif.exclusion_reason or "")
    assert justif.numero == ""  # pas de n° de pièce : il accompagne le ticket


def test_operations_releve_controle_eur_taux_chf():
    from decompte.pieces import operations_releve

    ops = operations_releve(JUSTIFICATIF)
    assert [(o.eur, o.chf, o.taux, o.exact) for o in ops] == [(325.0, 306.36, 0.9287, True)]
    # ordre e-finance dont l'OCR a mal lu le débit et le cours : opération « non exacte »
    ops = operations_releve(["Impression directe depuis e-finance", "Montant du versement EUR 300.00",
                             "Montant de débit CHF 276.93", "Cours 0.9281"])
    assert len(ops) == 1 and ops[0].eur == 300.0 and not ops[0].exact
    # application de la banque : « EUR -18.50 », « CHF -17.55 », cours plus bas sur la page
    ops = operations_releve(["< Détails de la transaction", "CHF -17.55", "EUR -18.50", "BAR DEL CORSO", "Date d'achat",
                             "07.05.2026 - 11:13", "Date de comptabilisation", "08.05.2026", "Cours de change",
                             "EUR 1.00 = CHF 0.94880582"])
    assert [(o.eur, o.chf) for o in ops] == [(18.5, 17.55)]


RELEVE_COMPTE = [
    "PostFinance", "Date 10.03.2026", "IBAN CH00 0900 0000 1111 2222 3", "Date Texte Crédit Débit Valeur Solde",
    "04.03.26 CRÉDIT 1 004.00 04.03.26", "DONNEUR D'ORDRE:", "FONDATION FICTIVE POUR LES ÉCHANGES",
    "PAIEMENT INTERNATIONAL (SEPA) 276.03 04.03.26", "EUR 300.00 AU COURS DE 0.9201", "ATELIER DI PASTA SNC",
    "41124 MODENA", "CRÉDIT GROUPÉ POUR COMPTE 489 358.96", "Page 4/14",
]
EFINANCE_MAL_LU = [
    "Impression directe depuis e-finance", "PostFinance", "Paiement", "Bénéficiaire", "Compte bénéficiaire IT00 X000 0000",
    "Données de paiement", "Compte de débit Commune de Blonay - St-Légier CHF", "Montant du versement EUR 300.00",
    "Montant de débit CHF 276.93", "Cours 0.9281", "Exécution Normal", "Message Voyage - atelier de pâtes",
]
FACTURE_ATELIER = [
    "Invoice - 0059 Atelier di Pasta", "Mrs. A. Berger", "Commune de Blonay - St-Légier", "Cooking class : 23 students - 2 teachers",
    "Fresh Pasta Workshop", "Workshop UNIT PRICE QTY TOTAL", "group 25 p. 300 EUR 1 300 EUR", "TOTAL 300 EUR",
]


def test_releve_de_compte_ecarte_et_le_debit_exact_passe_avant_un_ordre_mal_lu():
    """Un relevé de compte apportait son solde (489'358.96) au décompte ; le total « 300 EUR », sans
    décimales, n'était pas lu. Attendu : facture 300 EUR = CHF 276.03 (le relevé dont EUR, cours et
    CHF se confirment), relevé et ordre e-finance écartés."""
    d = analyser(FACTURE_ATELIER, RELEVE_COMPTE, EFINANCE_MAL_LU)
    facture = d.pieces[0]
    assert facture.total == 300.0 and facture.currency == "EUR"
    assert facture.total_chf == 276.03
    assert [p.include for p in d.pieces] == [True, False, False]
    assert not any(p.total and p.total > 100000 for p in d.pieces if p.include)


def test_documents_joints_qui_ne_sont_pas_des_depenses():
    demande = ["COMMUNE DE Blonay - Saint-Légier", "Demande de remboursement", "Merci de compléter TOUTES les rubriques",
               "Nom Berger", "Concerne : Voyage d'étude 11VP/3 - divers repas", "Montant à rembourser : CHF 1'957.80"]
    avance = ["pcecomptable", "PIECE COMPTABLE 49", "DOIT - N° du compte SOMME AVOIR", "52000.3662.10 CHF 1600.00 9100.104",
              "AVANCE voyage 11VP/3", "du 04-08.05.2026", "Total CHF 1'600.00"]
    caisse = ["Etablissement primaire et secondaire", "Caisse de classe - 11VP/3", "21.09.2024 Recette désalpe 2238.60 2238.60",
              "29.06.2026 Voyage 1063.60 1175.00"]
    d = analyser(demande, avance, caisse)
    assert d.pieces and not any(p.include for p in d.pieces), [(p.page, p.total, p.include) for p in d.pieces]
    motifs = " | ".join(p.exclusion_reason or "" for p in d.pieces)
    assert "Demande de remboursement" in motifs and "avance" in motifs and "Caisse de classe" in motifs


def test_facture_sur_deux_pages_est_une_seule_piece():
    """Page 1 : « À reporter 3'678.80 » ; page 2 : « Report », la suite et le vrai total. Deux pièces
    comptaient la dépense une fois et demie, sans rien signaler."""
    p1 = ["Auberge de jeunesse Les Mélèzes", "FACTURE N° 2026-0412", "Désignation Quantité Prix unit. Montant CHF",
          "Nuitées élèves (4 nuits) 88 32.00 2'816.00", "Nuitées accompagnants (4 nuits) 16 38.00 608.00",
          "Taxe de séjour 104 1.20 124.80", "À reporter 3'548.80", "Page 1/2"]
    p2 = ["Auberge de jeunesse Les Mélèzes", "Facture N° 2026-0412 (suite)", "Report 3'548.80",
          "Pension complète élèves 88 24.00 2'112.00", "Total TTC CHF 5'660.80", "Page 2/2"]
    d = analyser(p1, p2)
    comptees = [p for p in d.pieces if p.include]
    assert len(comptees) == 1, [(p.page, p.total) for p in d.pieces]
    assert comptees[0].total == 5660.80 and comptees[0].page == 1
    assert any("plusieurs pages" in n for n in comptees[0].notes)
    # une facture d'hébergement se partage en règle de trois, même si elle détaille les nuitées
    # des accompagnants (lues comme tarifs, l'État ne payait que 2 nuitées sur 4)
    assert comptees[0].mode == "prorata" and comptees[0].fares == []


def test_facture_d_agence_refacturee_ecarte_la_facture_d_origine_en_eur():
    """L'agence avance 92 EUR pour une visite et refacture CHF 85.80 : les deux étaient comptées."""
    agence = ["Agence Voyages du Léman Sàrl", "Facture RE-00022", "Description Quantité Prix unitaire Prix total CHF",
              "Remboursement des frais avancés pour la visite guidée de la tour 1.00 85.80 85.80",
              "Montant de la facture (exonéré de la TVA) 85.80"]
    origine = ["INVOICE", "Issuer (Service Provider): Municipality of Modena", "Billed To: Commune de Blonay - St-Légier",
               "Invoice Number: INV-2026-001", "Description Quantity Unit Price Total", "Paid visitors 23 4.00 €92.00",
               "Free visitors 3 €0.00 €0.00", "Total Amount Due: €92.00"]
    d = analyser(agence, origine)
    a, o = d.pieces
    assert a.include and a.total == 85.80
    assert not o.include and "refacturée" in o.exclusion_reason


FORMULAIRE_REEL = [
    "Formulaire de décompte camp & course pour les écoles de Blonay - St-Légier",
    "Type d'activité: Voyage d'étude 11e Nom de l'activité : Voyage à Modène",
    "Classe(s) participante(s): 11VP3 Dates : du 04.05.26 Budget total accordé par la",
    "au 08.05.26 selon le projet de sortie : 13978,60",
    "Nombre de participants 23 élèves 2 enseignants DGEO Noms des enseignants : A. Berger",
    "2 accompagnants enseignants avec J&S Noms des enseignants : Ch. Dupraz",
    "moniteurs J+S Noms des accompagnants J +S:",
    "autres Noms et fonction (ex. cuisinier):",
    "DEPENSES Descriptif Payées par l'enseignant-e Payées par la commune Coût total",
    "Nourriture / Boissons Tickets cash et montant midi 4à7 40.30 CHF 40.30",
    "Pique-nique midi élève 34 1409.05 CHF 1'409.05",
    "Hébergement Solde Auberge San Pietro 32 1481.37",
    "Transport Train Suisse-Italie aller et retour 29 1441.20",
    "Divers Activités payées par facture 20 1855.46 CHF 1855.45",
    "Total des dépenses 3552.75 9249.97 CHF 12'802.72",
    "Total des recettes Montant à rembourser par la DGEO Participation communale",
]


def test_formulaire_tape_date_de_fin_et_numeros_sans_en_tete():
    """« au 08.05.26 » est seul sur sa ligne (case du dessous) : la fin était prise égale au début.
    L'en-tête « N° pièce » (case encadrée) n'est pas lu : aucun n° de pièce n'était lu."""
    f = parse_form([page(1, FORMULAIRE_REEL)])
    assert (f["date_debut"], f["date_fin"]) == ("04.05.2026", "08.05.2026")
    lus = {e.pieces: {e.paye_enseignant, e.paye_commune, e.cout_total} - {None} for e in f["form_expenses"]}
    assert lus.get("4-7") == {40.30}
    assert lus.get("32") == {1481.37}
    assert lus.get("29") == {1441.20}


def test_formulaire_donne_le_numero_le_montant_et_les_depenses_des_eleves(tmp_path):
    form = page(1, FORMULAIRE_REEL)
    form.kind = "pieces"
    auberge = page(2, ["Ostello San Pietro", "Spett. Commune de Blonay-St-Légier", "fattura n. 64A del 14/04/2026",
                       "DESCRIZIONE UM QT PREZZO UN. IMPORTO", "Saldo Pernottamento 1,00 1.606,00 1.606,00",
                       "Totale € 1.606,00", "Netto a pagare € 1.606,00"])
    ordre = page(3, ["impression directe depuis e-finance", "PostFinance", "Paiement", "Données de paiement",
                     "Compte de débit Commune de Blonay - St-Légier CHF", "Montant du versement EUR 1'606.00",
                     "Montant de débit CHF 1'481:37", "Cours 0.9224", "Message Voyage - solde hébergement"])
    piquenique = page(4, ["Etablissement primaire et secondaire de Blonay", "Quittance", "Voyage 11VP/3 Modène",
                          "Pique-nique : 65.00 EUR x 23", "La somme de EUR 1495.-", "Montant total en CHF : 1495 x 0.9425",
                          "CHF 1409.05"])
    cff = page(5, ["SBB CFF FFS", "Facture 9412170250 04 janvier 2026", "Prestations de la division Voyageurs",
                   "Vevey Carte journalière pour écoles 05.12.2025 8.10 % 285.00",
                   "Zürich HB Rail Europe - Verkauf 18.12.2025 0.00 % 1,441.20", "Sous-total CHF 1,726.20",
                   "Montant total incl. TVA CHF 1,726.20"])
    d = analyser(pages=[form, auberge, ordre, piquenique, cff], tmp_path=tmp_path)
    assert d.date_fin == "08.05.2026"
    pieces = {p.page: p for p in d.pieces}
    assert pieces[2].total_chf == 1481.37 and pieces[2].numero == "32"
    assert pieces[2].rubrique == "Hébergement"
    assert not pieces[4].include and "élèves" in pieces[4].exclusion_reason
    assert pieces[5].total == 1441.20 and any("1726.20" in n for n in pieces[5].notes)


def test_repas_des_eleves_ecarte_mais_collations_comptees():
    """Décompte fait à la main : le pique-nique et le repas de midi des élèves sont exclus ; les
    « collations pour les élèves » restent comptées (une note seulement), comme un atelier
    « 23 students - 2 teachers »."""
    d = analyser(["Payement collations pour les élèves", "Coop Modena", "Article Quant Prix Total",
                  "Biscotti 23 0.90 20.70", "Totale CHF 20.70", "TVA 2.6% Merci pour votre achat"],
                 ["Repas midi élèves", "Coop Modena", "Article Quant Prix Total", "Panini 23 2.50 57.50",
                  "Totale CHF 57.50", "TVA 2.6% Merci pour votre achat"],
                 FACTURE_ATELIER)
    collation, repas, atelier = d.pieces
    assert collation.include and any("élèves" in n for n in collation.notes)
    assert not repas.include and "élèves" in repas.exclusion_reason
    assert atelier.include


def test_montants_entiers_capital_social_et_total_a_la_ligne():
    p = analyse_block(block(["Invoice - 0059 Atelier di Pasta", "TOTAL 300 EUR"]), 1)
    assert (p.total, p.currency) == (300.0, "EUR")
    acetaia = ["Acetaia Fittizia S.r.l. Fattura", "MODENA Cap. Sociale", "€ 15.600,00", "Codice Descrizione Importo",
              "EVENTI Visita guidata 23 pax 226,23", "22 IVA al 22% 226,23 49,77", "TOTALE GENERALE :", "S.E. & O.", "276,00"]
    p = analyse_block(block(acetaia), 1)
    assert p.total == 276.0, p.total


def test_morceau_de_bulletin_qr_detache_est_un_recepisse():
    p = analyse_block(block(["Monnaie Montant", "CHF 101.75"]), 1)
    assert p.kind == "recepisse"


def test_rubriques_mots_entiers_auberge_italienne_et_frais_d_agence():
    # « jus » dans « payable jusqu'au », « eau » dans « bureau » : plus de points pour Nourriture
    assert guess_rubrique(normalize("Facture RE-00031 Remboursement soirée film Payable jusqu'au 10.06.2026 bureau"), "facture") == "Activité"
    assert guess_rubrique(normalize("Ostello San Pietro saldo pernottamento"), "facture") == "Hébergement"
    assert guess_rubrique(normalize("Facilitation voyage d'étude en Émilie-Romagne Prix total CHF 1450.00"), "facture") == "Activité"


def test_chf_ecrit_sur_un_ticket_en_eur_est_signale():
    """Le CHF est souvent écrit à la main dans un cadre (« CHF 276.03 ») et l'OCR le lit mal : il
    est gardé, mais signalé pour que la personne sache où regarder."""
    p = analyse_block(block(["Visite guidée", "TOTALE € 100,00", "CHF 92.65"]), 1)
    assert p.currency == "EUR" and p.total_chf == 92.65
    assert any("vérifiez" in n for n in p.notes)
