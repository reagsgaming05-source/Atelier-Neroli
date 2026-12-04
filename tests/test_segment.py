from decompte.models import PageData, Word
from decompte.segment import segment_page

TICKET = ["Mobilis", "Billet de groupes individuel", "Valable: 10.03.2025 09:12 -", "Zones 70 72",
          "3 Prix entier CHF 2.80", "38 Jeune 6-24.99 CHF 1.70", "41 Total", "", "", "", "", "", "2. Cl.", "CHF 73.00", "No article: 80186"]


def words_for(lines, x_off, y_off, h=30):
    out = []
    for i, t in enumerate(lines):
        y = y_off + i * (h + 12)
        x = x_off
        for tok in t.split():
            w = 14 * len(tok)
            out.append(Word(x0=x, y0=y, x1=x + w, y1=y + h, text=tok))
            x += w + 12
    return out


def test_grid_of_four_tickets_gives_four_pieces_in_reading_order():
    words = words_for(TICKET, 100, 100) + words_for(TICKET, 1200, 100) + words_for(TICKET, 100, 1500) + words_for(TICKET, 1200, 1500)
    page = PageData(number=3, width=2400, height=3400, words=words)
    blocks = segment_page(page)
    assert len(blocks) == 4
    assert [round(b.bbox[0]) for b in blocks] == [100, 1200, 100, 1200]
    assert all("CHF 73.00" in b.text and b.text.startswith("Mobilis") for b in blocks)


def test_invoice_page_is_one_piece_plus_recepisse():
    invoice = ["Ville de Vevey", "Musée suisse", "", "", "FACTURE N° 296'868", "Payable jusqu'au: 20.12.2025", "", "", "Excursion photographique", "300.00",
               "", "", "", "", "", "", "", "", "", "", "Récépissé Section paiement", "CH53 3000 0001 1800 0004 6", "Payable par", "CHF 300.00", "Point de dépôt"]
    page = PageData(number=5, width=2400, height=3400, words=words_for(invoice, 100, 100))
    blocks = segment_page(page)
    assert len(blocks) == 2
    assert blocks[0].text.startswith("Ville de Vevey") and "300.00" in blocks[0].text and "Récépissé" not in blocks[0].text
    assert blocks[1].text.startswith("Récépissé")


# ---------------------------------------------------------------------------
# Audit
# ---------------------------------------------------------------------------


def test_recus_numerotes_a_la_main_restent_des_pieces_distinctes():
    """« Auberge du Lac 1 » … « Auberge du Lac 4 » : quatre reçus, pas un seul."""
    from decompte.segment import _is_header_line, _repeated_first_lines

    firsts = [f"Auberge du Lac {i}" for i in range(1, 5)]
    repeated = _repeated_first_lines(firsts)
    assert repeated, "les premières lignes répétées doivent être reconnues"
    for f in firsts:
        assert _is_header_line(f, repeated), f"« {f} » n'est pas vu comme un en-tête de pièce"


def test_colonne_de_prix_un_peu_plus_haute_reste_avec_son_billet():
    """Dans une police comme Arial, les chiffres montent plus haut que les mots : « 524.00 » est
    18 px au-dessus de « Total ». Le billet était coupé en deux, la colonne des montants d'un côté,
    les tarifs de l'autre, et la part de l'État était fausse (construction Windows). Les boîtes
    ci-dessous sont celles d'un billet de remontées mécaniques dessiné avec les largeurs d'Arial."""
    boites = [(680, 443, 953, 496, "Télé-Mayen"), (967, 443, 1036, 481, "SA"), (707, 514, 747, 536, "Ski"),
              (773, 513, 838, 541, "Luge"), (863, 508, 1013, 533, "Randonnée"), (418, 586, 495, 612, "Billet"),
              (1129, 570, 1304, 597, "12.05.2026"), (419, 635, 519, 662, "Forfait"), (527, 631, 673, 666, "journalier"),
              (682, 636, 791, 663, "groupe"), (800, 626, 922, 654, "scolaire"), (421, 698, 460, 723, "22"),
              (469, 695, 571, 722, "Enfant"), (580, 694, 651, 720, "6-15"), (660, 699, 716, 718, "ans"),
              (854, 689, 926, 714, "CHF"), (935, 687, 1024, 712, "18.00"), (1199, 681, 1307, 707, "396.00"),
              (422, 748, 441, 773, "4"), (451, 745, 550, 772, "Adulte"), (855, 738, 927, 764, "CHF"),
              (936, 736, 1025, 762, "32.00"), (1200, 730, 1308, 757, "128.00"), (423, 809, 520, 841, "Total"),
              (532, 808, 618, 839, "CHF"), (1180, 794, 1309, 826, "524.00"), (424, 867, 479, 888, "TVA"),
              (485, 865, 551, 886, "8.1%"), (559, 863, 611, 885, "incl."), (1401, 359, 1460, 461, "6")]
    words = [Word(x0=a, y0=b, x1=c, y1=d, text=t) for a, b, c, d, t in boites]
    blocks = segment_page(PageData(number=8, width=2480, height=3508, words=words))
    assert len(blocks) == 1, [b.text for b in blocks]
    assert "396.00" in blocks[0].text and "524.00" in blocks[0].text and "4 Adulte" in blocks[0].text
