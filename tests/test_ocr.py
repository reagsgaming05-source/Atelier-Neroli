"""Lecture des pages scannées : délai de Tesseract, page blanche, scan penché.

Ces tests n'ont pas besoin de Tesseract : on simule ses réponses."""
import io

import pymupdf
import pytest
from PIL import Image, ImageDraw

from decompte import ocr
from decompte.analyse import analyse_pdf
from decompte.models import Word


def _pdf_scanne(tmp_path, n_pages=2, texte_couche=False):
    """PDF d'images (comme un scanner), avec ou sans couche texte."""
    doc = pymupdf.open()
    for i in range(n_pages):
        img = Image.new("RGB", (1240, 1754), "white")
        d = ImageDraw.Draw(img)
        for k in range(12):
            d.rectangle([150, 200 + k * 90, 900, 230 + k * 90], fill=(20, 20, 20))
        buf = io.BytesIO()
        img.save(buf, "JPEG")
        page = doc.new_page(width=595, height=842)
        page.insert_image(page.rect, stream=buf.getvalue())
        if texte_couche:
            page.insert_text((80, 120), f"Coop Total CHF 12.{i}0", fontsize=1, render_mode=3)
    path = tmp_path / "scan.pdf"
    doc.save(str(path))
    return path


def _reponse(*mots):
    """Ce que rend pytesseract.image_to_data : une colonne par champ."""
    return {"text": list(mots), "conf": [90] * len(mots), "left": [10 + 220 * i for i in range(len(mots))],
            "top": [10] * len(mots), "width": [200] * len(mots), "height": [30] * len(mots)}


def _tesseract_qui_bloque(n_echecs: int, *mots):
    """Les `n_echecs` premiers appels dépassent le délai (comme pytesseract), puis la lecture réussit."""
    appels = {"n": 0}

    def image_to_data(*a, **k):
        appels["n"] += 1
        if appels["n"] <= n_echecs:
            raise RuntimeError("Tesseract process timeout")
        return _reponse(*mots)

    return image_to_data


@pytest.fixture
def faux_tesseract(monkeypatch):
    monkeypatch.setattr(ocr, "tesseract_available", lambda: True)
    monkeypatch.setattr(ocr, "_ocr_langs", lambda: "fra")
    monkeypatch.setattr(ocr, "detect_rotation", lambda img: 0)
    if hasattr(ocr, "deskew"):
        monkeypatch.setattr(ocr, "deskew", lambda img: (img, 0.0))


def test_delai_depasse_sur_une_page_ne_perd_pas_le_dossier(tmp_path, monkeypatch, faux_tesseract):
    """Un délai dépassé sur UNE page faisait tomber l'analyse des 85 pages (vrai dossier, page 20).

    La page est relue une fois plus simplement ; si cela échoue encore, elle reste « non lue »,
    avec un avertissement, et les autres pages sont lues."""
    # page 1 : lecture complète puis relecture simple, toutes deux trop longues
    monkeypatch.setattr(ocr.pytesseract, "image_to_data", _tesseract_qui_bloque(2, "Total", "12.50"))
    d = analyse_pdf(_pdf_scanne(tmp_path), tmp_path / "w", "t", "scan.pdf")
    assert [p.source for p in d.pages] == ["none", "tesseract"]
    assert d.pages[1].words, "la page 2 doit être lue malgré l'échec de la page 1"
    assert any("Page 1 non lue" in w for w in d.warnings), d.warnings


def test_delai_depasse_relecture_simple_reussie(tmp_path, monkeypatch, faux_tesseract):
    monkeypatch.setattr(ocr.pytesseract, "image_to_data", _tesseract_qui_bloque(1, "Coop"))
    pages, _ = ocr.load_pages(_pdf_scanne(tmp_path, n_pages=1), tmp_path / "w")
    assert pages[0].source == "tesseract" and pages[0].words[0].text == "Coop"


def test_delai_depasse_repli_sur_la_couche_texte_du_scanner(tmp_path, monkeypatch, faux_tesseract):
    monkeypatch.setattr(ocr.pytesseract, "image_to_data", _tesseract_qui_bloque(99))
    pages, _ = ocr.load_pages(_pdf_scanne(tmp_path, n_pages=1, texte_couche=True), tmp_path / "w")
    assert pages[0].source == "textlayer"
    assert "Coop" in [w.text for w in pages[0].words]


def test_le_delai_de_tesseract_devient_ocrtimeout(monkeypatch):
    def lent(*a, **k):
        raise RuntimeError("Tesseract process timeout")

    monkeypatch.setattr(ocr.pytesseract, "image_to_data", lent)
    with pytest.raises(ocr.OcrTimeout):
        ocr.words_from_tesseract(Image.new("RGB", (50, 50), "white"), "fra")


def test_page_blanche_nest_pas_lue(tmp_path, monkeypatch, faux_tesseract):
    """Verso blanc avec le grain du papier et l'ombre du couvercle : l'OCR y trouvait des
    « mots » qui devenaient une pièce fantôme."""
    from tests.corpus_synthetique import Feuille, PageScan, scanner, ticket_coop, mm
    import random

    blanche = scanner(PageScan(Feuille.a4(), bruit=8, ombre=True), random.Random(1))
    assert ocr.ink_fraction(blanche) < ocr.BLANK_INK
    # un seul petit ticket sur la page n'est pas une page blanche
    page = Feuille.a4()
    t, _ = ticket_coop("Blonay", "01.06.2026", [("Pain", 1, 2.40), ("Eau", 2, 0.55)], carte=False)
    page.coller(t, mm(20), mm(20))
    assert ocr.ink_fraction(scanner(PageScan(page, bruit=8), random.Random(1))) > 2 * ocr.BLANK_INK


def _lignes_de_texte(angle: float) -> Image.Image:
    from tests.corpus_synthetique import police

    img = Image.new("RGB", (2480, 3508), "white")
    d = ImageDraw.Draw(img)
    f = police("sans", 10)
    for k in range(30):
        d.text((200, 300 + k * 90), f"Nuitées accompagnants (4 nuits)   16   38.00   608.00   ligne {k}", font=f, fill="black")
    return img.rotate(angle, resample=Image.BICUBIC, fillcolor="white") if angle else img


@pytest.mark.parametrize("angle", [2.5, -3.0, 1.0])
def test_inclinaison_du_scan_estimee(angle):
    """Penché de 3°, une ligne de facture d'un bord à l'autre descend de 80 pixels : « Total »
    et son montant ne tombaient plus sur la même ligne lue."""
    assert ocr.estimate_skew(_lignes_de_texte(angle)) == pytest.approx(-angle, abs=0.3)


def test_page_droite_nest_pas_tournee():
    assert ocr.estimate_skew(_lignes_de_texte(0)) == 0.0
    assert ocr.estimate_skew(Image.new("RGB", (800, 1000), "white")) == 0.0


def test_ni_page_demesuree_ni_dossier_sans_fin_ni_autre_chose_quun_pdf(tmp_path):
    import pymupdf
    import pytest
    from decompte import ocr
    from decompte.analyse import analyse_pdf
    # une page de plusieurs mètres : refusée avant d'en faire une image
    geante = tmp_path / "geante.pdf"
    doc = pymupdf.open(); doc.new_page(width=14400, height=14400); doc.save(str(geante)); doc.close()
    with pytest.raises(ValueError, match="démesurée"):
        analyse_pdf(geante, tmp_path / "p1", "a" * 12, "geante.pdf")
    # trop de pages
    longue = tmp_path / "longue.pdf"
    doc = pymupdf.open()
    for _ in range(ocr.PAGES_MAX + 1):
        doc.new_page(width=100, height=100)
    doc.save(str(longue)); doc.close()
    with pytest.raises(ValueError, match="pages"):
        analyse_pdf(longue, tmp_path / "p2", "b" * 12, "longue.pdf")
    # une page web sous un nom de PDF : le lecteur l'ouvrirait, nous non
    web = tmp_path / "web.pdf"
    web.write_text("<html><body><p>" + "mot " * 200 + "</p></body></html>", encoding="utf8")
    with pytest.raises(Exception):
        analyse_pdf(web, tmp_path / "p3", "c" * 12, "web.pdf")
