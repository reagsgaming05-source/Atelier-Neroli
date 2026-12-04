"""Petites courses d'école, les cas les plus fréquents : situations relevées sur deux vrais dossiers
(une course à Genève, une à Martigny), réécrites avec des noms fictifs et des montants de même
forme. Les vrais dossiers ne sont pas dans le dépôt.

Ce qu'ils montrent : des tickets collés sur une feuille quadrillée ou l'un sous l'autre ; une
« pièce comptable » de la caisse en tête du dossier ; un formulaire qui donne, ligne par ligne, le
montant de chaque dépense (pourboire compris) — parfois celui de plusieurs tickets ensemble, ou
d'une quittance écrite à la main que l'OCR ne lit pas ; un bowling payé par personne."""
from PIL import Image, ImageDraw

from decompte.analyse import analyse_pdf
from decompte.forms import _sans_bordures, parse_form
from decompte.models import Block, Line, PageData, Word
from decompte.ocr import effacer_quadrillage
from decompte.pieces import analyse_block, guess_rubrique
from decompte.segment import segment_page
from decompte.textutils import normalize, recoller_decimales
from tests.test_lecture_dossier_reel import page
from tests.test_pieces import block


# ---------------------------------------------------------------------------
# Outils : formulaire de la commune posé case par case, dossier analysé
# ---------------------------------------------------------------------------

def page_xy(num: int, cellules: list[tuple[float, float, str]], w: int = 3507, h: int = 2480) -> PageData:
    words = []
    for x, y, t in cellules:
        xx = x
        for tok in t.split():
            ww = 16 * len(tok)
            words.append(Word(x0=xx, y0=y, x1=xx + ww, y1=y + 30, text=tok, conf=90))
            xx += ww + 14
    return PageData(number=num, width=w, height=h, words=words, source="tesseract", kind="pieces")


def formulaire(depenses: list[tuple], eleves: int = 22, titres: int = 2, num: int = 1) -> PageData:
    """Formulaire de décompte : (catégorie, descriptif, n° de pièce, payé par l'enseignant·e, payé par la commune)."""
    c = [(100, 40, "Formulaire de décompte camp & course pour les écoles de Blonay - St-Légier"),
         (100, 90, "Type d'activité: Course d'école Nom de l'activité : Course à Martigny"),
         (100, 140, "Classe(s) participante(s): 9P2 Dates : du 23.06.26"), (100, 190, "au 23.06.26"),
         (100, 240, f"Nombre de participants {eleves} élèves"),
         (700, 240, f"{titres} enseignants DGEO Noms des enseignants : A. Berger, T. Morel"),
         (700, 290, "enseignants avec J&S"), (700, 340, "moniteurs J+S"), (700, 390, "autres Noms et fonction (ex. cuisinier):"),
         (100, 460, "DEPENSES"), (400, 460, "Descriptif"), (1100, 460, "N° pièce"), (1400, 460, "Payées par l'enseignant-e"),
         (1950, 460, "Payées par la commune"), (2600, 460, "Coût total")]
    y = 530
    for cat, desc, numero, ens, com in depenses:
        if cat:
            c.append((100, y, cat))
        c.append((400, y, desc))
        if numero:
            c.append((1150, y, numero))
        if ens:
            c.append((1500, y, ens))
        if com:
            c.append((2050, y, com))
        c.append((2650, y, ens or com))
        y += 60
    c.append((1300, y + 20, "Total des dépenses"))
    return page_xy(num, c)


def analyser(*pages: PageData, tmp_path="/tmp"):
    return analyse_pdf("x.pdf", tmp_path, "t", "BER230626.pdf", pages=list(pages), engine="tesseract (fra)")


def pieces_de(d, page_num: int):
    return [p for p in d.pieces if p.page == page_num]


PIECE_COMPTABLE = ["PIECE COMPTABLE", "9100.104", "DECOMPTE course d'école 9P/2", "du 23.06.2026", "A. Berger",
                   "51000.3662.00 CHF 159.20", "Libellé", "Total CHF 159.20", "07.07.2026"]
GLACES = ["GELATERIA DEL PONTE", "Rue du Marché 3", "1204 Genève", "3 Cornet 1 boule 5.00 15.00",
          "17 Petit gobelet 5.30 90.10", "Total CHF 105.10", "Mastercard CHF 105.10", "TVA 2.6% sur 102.44: CHF 2.66"]
POKE = ["POKE DU PARC", "Place du Lac 2", "1204 Genève", "2 BOL SIGNATURE 19.90 39.80", "RIZ NOIR 2.00",
        "Total CHF 41.80", "TVA 2.6% sur 40.74: CHF 1.06 (41.80)", "Merci pour votre visite!"]
BAR = ["Pizzeria du Rond-Point", "1204 Genève", "CHF", "Coca Cola zero 33cl 6. 30", "Kinley tonic 20cl 6. 00",
       "Total CHF 12. 30", "Total Euro 0.890 13.85", "Note: 1 Couverts: 1", "Grazie della vostra visita"]
CARTE_CFF = ["Carte journalière pour écoles", "Valable 29.05.2026", "23 Jeune 6-24.99 CHF 15.00", "2 Prix entier CHF 15.00",
             "25 Total", "Nom du groupe 9P/2", "CHF 375.00"]


# ---------------------------------------------------------------------------
# Lecture d'un ticket
# ---------------------------------------------------------------------------

def test_decimales_decollees_par_l_ocr():
    """« 12. 30 », « Total 36 60 », « CHF 92 6S » (écrit à la main) : le montant n'était pas lu, ou
    lu 92.00. Une date « 29. 05. 26 » ne devient pas un montant."""
    assert recoller_decimales("Total CHF 12. 30") == "Total CHF 12.30"
    assert recoller_decimales("Total 36 60") == "Total 36.60"
    assert recoller_decimales("2 BOL SIGNATURE, 18, 90 39,80") == "2 BOL SIGNATURE, 18,90 39,80"
    assert recoller_decimales("CHF 92 6S") == "CHF 92.65"
    assert recoller_decimales("Date 29. 05. 26") == "Date 29. 05. 26"
    p = analyse_block(block(BAR), 1)
    assert (p.total, p.currency) == (12.30, "CHF")


def test_monnayeur_et_rendu_ne_sont_jamais_le_montant():
    """Payé 80.00 au monnayeur, 43.40 rendus : le ticket de 36.60 était lu 80 EUR (« Monnay-eur »)."""
    croissants = ["Au Croissant du Bourg Sàrl", "1920 Martigny", "Qté Description Prix CHF TVA",
                  "24 Croissants 1,50 36,00", "1 Latte Macchiato 4,20 4,20", "-10 % Client -3,60", "Total 36,60",
                  "Paiement Montant", "Monnayeur 80,00 CHF", "Rendu -43,40 CHF", "Merci pour votre visite"]
    p = analyse_block(block(croissants), 1)
    assert (p.total, p.currency) == (36.60, "CHF")
    # le total mal lu (« Total 36 2 60 ») : jamais l'argent donné ni la monnaie rendue à sa place
    illisible = [("Total 36 2 60" if l.startswith("Total") else l) for l in croissants]
    assert analyse_block(block(illisible), 1).total not in (80.0, 43.40)


def test_total_en_francs_imprime_gagne_sur_l_equivalent_en_euros():
    """« TOTAL CHF 1239.00 » puis « Total EUR 1239.00 » (l'équivalent affiché) : le ticket était lu
    en euros, et converti une seconde fois."""
    resto = ["LA TABLE DU BOURG", "23 MENU DU JOUR 49.00 1127.00", "9 EAU 1.5 L 10.00 90.00",
             "TOTAL CHF 1239.00", "Total EUR 1239.00", "PRIX / PERS. : 51.62 COUVERTS : 24"]
    p = analyse_block(block(resto), 1)
    assert (p.total, p.currency) == (1239.0, "CHF")


def test_tva_reduite_dit_nourriture():
    """Un bol « signature » n'est dans aucune liste de mots ; la TVA à 2,6 % (nourriture) le dit."""
    assert guess_rubrique(normalize("\n".join(POKE)), "autre") == "Nourriture"


# ---------------------------------------------------------------------------
# Image et découpage
# ---------------------------------------------------------------------------

def _feuille_quadrillee(avec_grille: bool = True) -> Image.Image:
    img = Image.new("L", (1240, 1754), 255)
    d = ImageDraw.Draw(img)
    if avec_grille:
        for y in range(0, 1754, 30):
            d.line((0, y, 1239, y), fill=185, width=2)
        for x in range(0, 1240, 30):
            d.line((x, 0, x, 1753), fill=185, width=2)
    d.rectangle((400, 600, 800, 1000), fill=255)  # le ticket collé
    d.rectangle((450, 700, 470, 730), fill=20)  # de l'encre imprimée
    d.rectangle((500, 702, 512, 728), fill=150)  # de l'encre pâle, entre les lignes
    return img


def test_quadrillage_efface_avant_la_lecture():
    """Tickets collés sur une feuille quadrillée : les lignes grises coupaient les mots (« TOTAL C
    1239.00 », « ER CHF », « EURO »). Elles sont effacées ; l'encre du ticket, même pâle, reste."""
    img = _feuille_quadrillee()
    out = effacer_quadrillage(img)
    assert out.getpixel((100, 120)) == 255 and out.getpixel((120, 50)) == 255  # lignes de la grille
    assert out.getpixel((460, 715)) == 20 and out.getpixel((506, 715)) == 150  # encre du ticket
    sans = _feuille_quadrillee(avec_grille=False)
    assert effacer_quadrillage(sans) is sans  # page sans quadrillage : inchangée


def test_case_du_formulaire_relue_sans_ses_bords():
    """« 2 » dans sa case était relu « 9 » ou « 20 » : les bords de la case sont effacés."""
    img = Image.new("L", (80, 50), 255)
    d = ImageDraw.Draw(img)
    d.rectangle((0, 0, 79, 49), outline=0, width=2)
    d.rectangle((35, 15, 45, 35), fill=0)  # le chiffre
    out = _sans_bordures(img)
    assert out.getpixel((0, 25)) == 255 and out.getpixel((79, 25)) == 255 and out.getpixel((40, 0)) == 255
    assert out.getpixel((40, 25)) == 0


def test_case_du_formulaire_relue_en_noir_et_blanc_avec_une_marge(tmp_path, monkeypatch):
    """Sur le vrai formulaire, le gris du bord de la case faisait encore lire « 9 » pour « 2 » (9
    enseignant·e·s titré·e·s) : la case est relue en noir et blanc, avec une marge blanche."""
    import decompte.forms as forms

    img = Image.new("L", (900, 200), 255)
    d = ImageDraw.Draw(img)
    d.rectangle((520, 60, 640, 130), outline=170, width=3)  # bord gris de la case
    d.rectangle((570, 80, 585, 110), fill=30)  # le chiffre
    chemin = tmp_path / "form.png"
    img.save(chemin)
    pg = page_xy(1, [(660, 80, "enseignants DGEO")], w=900, h=200)
    pg.image = str(chemin)
    lus = []
    monkeypatch.setattr(forms.pytesseract, "image_to_string", lambda im, config="": lus.append(im.copy()) or "2")
    fp = forms.FormPages([pg])
    assert fp.ocr_box_left_of(fp.find(r"ens\w+ dgeo")[0]) == 2
    vu = lus[0]
    assert sum(vu.histogram()[1:255]) == 0  # rien que du noir et du blanc
    assert all(vu.getpixel(xy) == 255 for xy in [(0, 0), (vu.width - 1, vu.height - 1), (5, vu.height // 2)])


def test_categorie_sur_la_ligne_meme_si_elle_penche():
    """« Nourriture / Boissons restaurant 1249.00 » : l'étiquette, un peu plus bas que la ligne
    (scan penché), donnait sa catégorie à la ligne suivante, et la première n'en avait pas."""
    f = formulaire([("Nourriture / Boissons", "restaurant", "4", "1249.00", None), (None, "croissants", None, "36.60", None)])
    # un trait de tableau lu comme un mot, haut comme la case, sur la ligne du restaurant : la ligne
    # commence plus haut que son étiquette
    resto = next(w for w in f.words if w.text == "restaurant")
    f.words.append(Word(x0=1380, y0=resto.y0 - 35, x1=1386, y1=resto.y1 + 35, text="|", conf=60))
    lus = parse_form([f])["form_expenses"]
    assert [(e.descriptif, e.categorie) for e in lus][:1] == [("restaurant", "Nourriture")]


def test_deux_tickets_l_un_sous_l_autre_sont_deux_pieces():
    """Un poke puis, collé dessous, un ticket de bar, sans en-tête connu, avec un logo entre les deux
    (lu comme du bruit) : une seule pièce au total du premier, le second disparaissait."""
    words, y = [], 100
    for texte, conf in [(t, 92) for t in POKE] + [("ee ane ae ne ma 2 ee", 20), ("zi L2EZ009 e0S4", 30)] + [(t, 92) for t in BAR]:
        x = 1400
        for tok in texte.split():
            words.append(Word(x0=x, y0=y, x1=x + 18 * len(tok), y1=y + 34, text=tok, conf=conf))
            x += 18 * len(tok) + 14
        y += 48 if conf > 50 else 150
    blocs = segment_page(PageData(number=3, width=2480, height=3507, words=words, source="tesseract", kind="pieces"))
    assert [analyse_block(b, i).total for i, b in enumerate(blocs)] == [41.80, 12.30]


# ---------------------------------------------------------------------------
# Le formulaire comme colonne vertébrale
# ---------------------------------------------------------------------------

def test_piece_comptable_ne_prend_pas_de_numero():
    """La « pièce comptable » de la caisse, en tête du dossier, prenait les n° 1 à 3 : le premier
    ticket devenait le n° 4. Seules les vraies dépenses sont numérotées."""
    d = analyser(page(1, PIECE_COMPTABLE), formulaire([("Transport", "train", None, None, "375.00")], eleves=23, num=2),
                 page(3, CARTE_CFF))
    assert [p.numero for p in pieces_de(d, 1)] == [""] * len(pieces_de(d, 1))
    assert [p.numero for p in pieces_de(d, 3)] == ["1"]


def test_pas_d_avis_meme_montant_pour_les_pieces_comptables():
    """Deux écritures de la pièce comptable à 159.20 : « Justificatifs n° 2 et n° 3 : même montant,
    les deux sont comptés », alors qu'aucune ne l'est et qu'elles n'ont pas de n°."""
    d = analyser(page(1, PIECE_COMPTABLE), page(2, PIECE_COMPTABLE),
                 formulaire([("Transport", "train", None, None, "375.00")], eleves=23, num=3), page(4, CARTE_CFF))
    assert not any("même montant" in w for w in d.warnings)
    assert not any(n.startswith("Même montant") for p in d.pieces for n in p.notes)


def test_plusieurs_tickets_d_une_meme_ligne_du_formulaire_partagent_leur_numero():
    """Glaces + poke + bar = 159.20, une seule ligne du formulaire, un seul n° entouré sur le papier :
    les trois tickets sont la pièce 1, la carte journalière la pièce 2 ; le poke (2 bols pour 2
    titré·e·s) et le bar (2 boissons) sont aux profs, les glaces (17 gobelets pour 23 élèves) aux élèves."""
    d = analyser(formulaire([("Nourriture / Boissons", "boissons, friandises et glaces", None, None, "159.20"),
                             ("Transport", "train", None, None, "375.00")], eleves=23, num=1),
                 page(2, GLACES), page(3, POKE), page(4, BAR), page(5, CARTE_CFF))
    glaces, poke, bar = (pieces_de(d, n)[0] for n in (2, 3, 4))
    assert [glaces.numero, poke.numero, bar.numero, pieces_de(d, 5)[0].numero] == ["1", "1", "1", "2"]
    assert not glaces.include
    assert (poke.include, poke.mode, poke.rubrique) == (True, "entier", "Nourriture")
    assert (bar.include, bar.mode) == (True, "entier")
    nourriture = [r for r in d.rows if r.rubrique == "Nourriture"]
    assert [(r.mode, r.cout_direct) for r in nourriture] == [("direct", 54.10)]


def test_pourboire_ecrit_au_formulaire():
    """Ticket de 1239.00, « +10.– pourboire » écrit à la main, 1249.00 au formulaire : le décompte
    fait à la main compte 1249.00. Le montant retenu le dit."""
    resto = ["LA TABLE DU BOURG", "23 MENU DU JOUR 49.00 1127.00", "9 EAU 1.5 L 10.00 90.00", "TOTAL CHF 1239.00",
             "PRIX / PERS. : 51.62 COUVERTS : 24"]
    d = analyser(formulaire([("Nourriture / Boissons", "restaurant", "4", "1249.00", None)]), page(2, resto))
    p = pieces_de(d, 2)[0]
    assert (p.total, p.numero) == (1249.0, "4")
    assert any("1249.00 retenu" in n and "vérifiez" in n for n in p.notes)


def test_formulaire_plus_bas_que_le_ticket_le_ticket_fait_foi():
    """Le formulaire indique moins que le ticket : le ticket fait foi, avec une note."""
    coop = ["Coop Saint-Légier", "Pain 3.20", "Fromage 12.40", "Total CHF 60.25", "Carte CHF 60.25"]
    d = analyser(formulaire([("Nourriture / Boissons", "pique-nique", None, "58.35", None)]), page(2, coop))
    p = pieces_de(d, 2)[0]
    assert p.total == 60.25 and any("58.35" in n for n in p.notes)
    assert len(d.pieces) == 1  # pas de pièce « ajoutée » pour 58.35


def test_bowling_paye_par_personne_une_seule_piece_prix_fois_profs():
    """Cinq tickets de bowling (sirop, puis les joueurs un par un, 10.00 chacun) : quatre pièces en
    règle de trois. Le décompte fait à la main : une seule pièce, 10.00 × 2 titré·e·s en saisie
    directe, le sirop n'est pas compté. 11 joueurs pour 9 élèves : les profs ont joué."""
    sirop = ["BOWLING DU RHÔNE", "Ticket R1037221", "4 LITRE SIROP 5.00 20.00", "Total CHF 20.00", "Espèces CHF 20.00"]

    def joueurs(noms):
        lignes = ["Bowling du Rhône", "Rue des Finettes 5", "SALE RECEIPT", "Piste 2"]
        for n in noms:
            lignes += [n, "Ecole / Foyers", "2,00 Game Bowling 10.00 CHF", "1,00 Shoes 0.00 CHF", "Sous Tot: 10.00 CHF"]
        return lignes + [f"Sous Tot: {10 * len(noms)}.00 CHF", f"Total net: {10 * len(noms)}.00 CHF"]

    d = analyser(formulaire([("Divers", "bowling", None, "130.00", None)], eleves=9),
                 page(2, sirop), page(3, joueurs(["Léa", "Noé", "Zoé", "Tim", "Ana"])),
                 page(4, joueurs(["Jules", "Eva", "Lou", "Paul", "Iris", "Hugo"])))
    tete, *autres = [p for p in d.pieces if p.page in (2, 3, 4)]
    assert (tete.include, tete.mode, tete.numero) == (True, "direct", "1")
    assert not any(p.include for p in autres) and {p.numero for p in autres} == {"1"}
    activite = [r for r in d.rows if r.rubrique == "Activité"]
    assert [(r.mode, r.cout_direct) for r in activite] == [("direct", 20.0)]


def test_quittance_illisible_recoit_le_montant_de_la_ligne_restante():
    """Quittance de piscine écrite à la main (« Fr. 76.– »), illisible : la pièce était écartée sans
    montant. La seule ligne du formulaire restée sans pièce (« piscine 76.00 ») le lui donne, et la
    pièce dit de le vérifier."""
    cff = ["Carte journalière pour écoles", "22 Jeune 6-24.99 CHF 15.00", "1 Prix entier CHF 15.00", "23 Total", "CHF 345.00"]
    quittance = ["VILLE DE MARTIGNY", "ETABLISSEMENTS DE BAINS", "QUITTANCE", "R= 7S QMS? Ate", "Mme/ M te"]
    d = analyser(formulaire([("Transport", "train", None, None, "345.00"), ("Divers", "piscine", None, "76.00", None)]),
                 page(2, cff), page(3, quittance))
    p = pieces_de(d, 3)[0]
    assert (p.include, p.total, p.numero) == (True, 76.0, "2")
    assert any("76.00 repris du formulaire" in n for n in p.notes)


def test_ligne_du_formulaire_sans_piece_devient_une_piece_a_verifier():
    """« Bus 48.05 » au formulaire, le ticket introuvable dans le scan : la dépense disparaissait du
    décompte. Elle y est, avec le montant du formulaire, signalée."""
    d = analyser(formulaire([("Transport", "train", None, None, "345.00"), ("Transport", "Bus Modène", None, "48.05", None)]),
                 page(2, ["Carte journalière pour écoles", "22 Jeune 6-24.99 CHF 15.00", "1 Prix entier CHF 15.00",
                          "23 Total", "CHF 345.00"]))
    bus = [p for p in d.pieces if p.total == 48.05]
    assert len(bus) == 1 and bus[0].include and bus[0].rubrique == "Transport"
    assert any("à saisir" in n for n in bus[0].notes)
    assert any("Bus Modène" in w for w in d.warnings)


def test_acompte_et_solde_lus_au_meme_montant():
    """Deux factures d'auberge de 1606 EUR, toutes deux lues 1481.37 CHF d'après les ordres de
    paiement ; le formulaire : acompte n° 31 1482.50, solde n° 32 1481.37. L'acompte comptait
    1481.37, et une pièce de plus était ajoutée pour 1482.50."""
    def facture(n, quoi):
        return ["Ostello del Ponte", f"fattura n. {n}A", f"{quoi} Pernottamenti 1,00 1.606,00", "Totale € 1.606,00"]

    def ordre(n):
        return ["impression directe depuis e-finance", "PostFinance", "Paiement", "Montant du versement EUR 1'606.00",
                "Montant de débit CHF 1'481.37", "Cours 0.9224", f"Message facture n°{n} hébergement"]
    form = formulaire([("Hébergement", "Premier acompte Ostello", "31", None, "1482.50"),
                       ("Hébergement", "Solde Ostello", "32", None, "1481.37")])
    d = analyser(form, page(2, facture(261, "Acconto")), page(3, ordre(261)), page(4, facture(64, "Saldo")), page(5, ordre(64)))
    acompte, solde = pieces_de(d, 2)[0], pieces_de(d, 4)[0]
    assert (acompte.total_chf, acompte.numero) == (1482.50, "31")
    assert (solde.total_chf, solde.numero) == (1481.37, "32")
    assert len([p for p in d.pieces if p.include]) == 2


def test_facture_mixte_visite_de_groupe_et_entrees_des_eleves():
    """Musée : visite guidée 200 EUR (tout le groupe) + entrées « ridotto scuole » 345 EUR : la
    facture était écartée (« accompagnants invités »). Le décompte fait à la main compte la visite,
    200 EUR au cours de l'ordre de paiement (0.9231), pas celui du relevé (0.9201)."""
    musee = ["Museo dell'Automobile", "ORDER DETAILS", "Museo - 05/05/2026 - VISITA GUIDATA",
             "Modena _ 16:00 -FRANCESE | 200,00 FREE", "Museo - 05/05/2026 INGRESSO RIDOTTO SCUOLE 345,00 VAT",
             "Total price Euro", "545,00", "EPS BLONAY - 23 STUD"]
    releve = ["PostFinance", "Date Texte Crédit Débit Valeur", "04.03.26 PAIEMENT INTERNATIONAL (SEPA) 501.45 04.03.26",
              "EUR 545.00 AU COURS DE 0.9201", "MUSEO DELL'AUTOMOBILE"]
    ordre = ["Impression directe depuis e-finance", "PostFinance", "Paiement", "Montant du versement EUR 545.00",
             "Montant de débit CHF 503.09", "Cours 0.9231", "Message FA musée"]
    d = analyser(formulaire([("Divers", "musée", None, None, "503.09")], eleves=23), page(2, musee), page(3, releve), page(4, ordre))
    p = pieces_de(d, 2)[0]
    assert (p.include, p.montant_retenu, p.taux_retenu) == (True, 200.0, 0.9231)
    assert "(200x0.9231)" in " ".join(r.libelle for r in d.rows)


def test_entrees_avec_les_accompagnants_ne_sont_pas_une_facture_mixte():
    """« Entrées classe (19 élèves et 2 accompagnants) » : les profs y sont, la facture compte en entier."""
    musee = ["Musée du Vieux-Pressoir", "FACTURE N° 296-868", "Désignation Montant CHF",
             "Visite guidée pour groupe scolaire, forfait 150.00",
             "Entrées classe (19 élèves et 2 accompagnants), forfait groupe 60.00", "Total CHF 210.00"]
    d = analyser(formulaire([("Divers", "musée", None, None, "210.00")], eleves=19), page(2, musee))
    p = pieces_de(d, 2)[0]
    assert p.include and p.montant_retenu is None
