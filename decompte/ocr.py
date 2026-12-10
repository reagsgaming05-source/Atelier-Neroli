"""Extraction des mots (avec coordonnées) de chaque page d'un PDF.

Stratégie, 100 % locale :
1. Page « native » (PDF généré par un logiciel, texte vectoriel) → couche texte exacte.
2. Page scannée → rendu 300 dpi, détection de l'orientation (Tesseract OSD),
   redressement, puis OCR Tesseract en mode « texte épars » (psm 11).
3. Si Tesseract n'est pas installé → repli sur la couche texte du scanner si elle existe.
"""
from __future__ import annotations

import logging
import os
import re
import shutil
import sys
import time
from pathlib import Path
from typing import Callable

import pymupdf
from PIL import Image, ImageDraw

from .models import PageData, Word

log = logging.getLogger(__name__)

DPI = 300
JPEG_QUALITY = 80

_OCR_LANGS_PREFERRED = ["fra", "deu", "eng"]

try:  # pytesseract est optionnel à l'import : on veut un message clair si absent
    import pytesseract
except ImportError:  # pragma: no cover
    pytesseract = None


def app_dir() -> Path:
    """Dossier de l'application : celui de l'exécutable (version portable) ou du dépôt."""
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parents[1]


def configure_tesseract() -> str | None:
    """Utilise Tesseract embarqué (dossier `tesseract/` à côté de l'exécutable) ou `TESSERACT_CMD`.

    Retourne le chemin retenu, ou None pour laisser pytesseract chercher dans le PATH."""
    if pytesseract is None:
        return None
    cmd = os.environ.get("TESSERACT_CMD")
    if not cmd:
        base = app_dir()
        for cand in (
            base / "tesseract" / "tesseract.exe", base / "tesseract" / "tesseract",
            base / "_internal" / "tesseract" / "tesseract.exe", base / "_internal" / "tesseract" / "tesseract",
        ):
            if cand.exists():
                cmd = str(cand)
                break
    if not cmd:
        return None
    pytesseract.pytesseract.tesseract_cmd = cmd
    tessdata = Path(cmd).parent / "tessdata"
    if tessdata.is_dir():
        os.environ.setdefault("TESSDATA_PREFIX", str(tessdata))
    return cmd


TESSERACT_CMD = configure_tesseract()


def tesseract_available() -> bool:
    if pytesseract is None:
        return False
    if TESSERACT_CMD is None and shutil.which("tesseract") is None:
        return False
    try:
        pytesseract.get_tesseract_version()
    except Exception:
        return False
    return True


def _ocr_langs() -> str:
    try:
        installed = set(pytesseract.get_languages(config=""))
    except Exception:
        installed = {"eng"}
    langs = [l for l in _OCR_LANGS_PREFERRED if l in installed] or ["eng"]
    return "+".join(langs)


# ---------------------------------------------------------------------------
# Rendu
# ---------------------------------------------------------------------------


PAGES_MAX = 400  # un dossier de course ou de camp en compte quelques dizaines
PIXELS_MAX = 40_000_000  # une page A3 à 200 ppp en fait 9 millions


def render_page(page: pymupdf.Page, dpi: int = DPI) -> Image.Image:
    pix = page.get_pixmap(dpi=dpi, colorspace=pymupdf.csRGB, alpha=False)
    return Image.frombytes("RGB", (pix.width, pix.height), pix.samples)


def is_native_text_page(page: pymupdf.Page) -> bool:
    """Vrai si la page contient du vrai texte (pas seulement une image scannée + OCR)."""
    text = page.get_text().strip()
    if len(text) < 40:
        return False
    page_area = page.rect.width * page.rect.height
    for info in page.get_image_info():
        x0, y0, x1, y1 = info["bbox"]
        if (x1 - x0) * (y1 - y0) > 0.5 * page_area:
            return False  # une image couvre la page : c'est un scan
    return True


# ---------------------------------------------------------------------------
# Couche texte
# ---------------------------------------------------------------------------


def words_from_textlayer(page: pymupdf.Page, scale: float) -> list[Word]:
    words: list[Word] = []
    mat = page.rotation_matrix if page.rotation else None
    for x0, y0, x1, y1, text, *_ in page.get_text("words"):
        if not text.strip():
            continue
        if mat is not None:
            r = pymupdf.Rect(x0, y0, x1, y1) * mat
            x0, y0, x1, y1 = r.x0, r.y0, r.x1, r.y1
        words.append(Word(x0=x0 * scale, y0=y0 * scale, x1=x1 * scale, y1=y1 * scale, text=text))
    return _normalize_textlayer_numbers(words)


def _normalize_textlayer_numbers(words: list[Word]) -> list[Word]:
    """Les OCR de scanner coupent souvent « 2.80 » en « 2. » + « 80 » : on recolle."""
    out: list[Word] = []
    i = 0
    while i < len(words):
        w = words[i]
        if i + 1 < len(words):
            n = words[i + 1]
            same_line = abs(n.cy - w.cy) < max(w.h, n.h) * 0.6
            # L'écart ne doit pas être franchement négatif : sur une ligne lue de droite à gauche,
            # recoller donnait un mot dont x1 < x0, dont l'intervalle inversé fausse la découpe en
            # colonnes. Un léger chevauchement reste admis : les cadres de mots des OCR de scanner
            # se recouvrent souvent d'une fraction de pixel, et c'est justement ce cas qu'on recolle.
            gap = n.x0 - w.x1
            if same_line and re.fullmatch(r"\d+[.,]", w.text) and re.fullmatch(r"\d{2}", n.text) and -0.25 * w.h <= gap < w.h * 1.5:
                out.append(Word(x0=w.x0, y0=min(w.y0, n.y0), x1=n.x1, y1=max(w.y1, n.y1), text=w.text + n.text, conf=min(w.conf, n.conf)))
                i += 2
                continue
        out.append(w)
        i += 1
    return out


# ---------------------------------------------------------------------------
# Tesseract
# ---------------------------------------------------------------------------


OCR_TIMEOUT = 120  # secondes par passage de Tesseract


class OcrTimeout(RuntimeError):
    """Tesseract a dépassé son délai sur une page."""


def detect_rotation(img: Image.Image) -> int:
    """Angle (0/90/180/270, sens horaire) à appliquer pour redresser la page."""
    try:
        osd = pytesseract.image_to_osd(img, config="--psm 0", timeout=OCR_TIMEOUT)
    except Exception as exc:  # page vide, trop peu de texte, délai dépassé…
        log.debug("OSD indisponible: %s", exc)
        return 0
    m = re.search(r"Rotate:\s*(\d+)", osd)
    return int(m.group(1)) % 360 if m else 0


def rotate_image(img: Image.Image, rotation: int) -> Image.Image:
    if rotation % 360 == 0:
        return img
    # PIL tourne dans le sens anti-horaire pour un angle positif
    return img.rotate(-rotation, expand=True)


def ink_fraction(img: Image.Image) -> float:
    """Part de pixels sombres (encre) sur une image réduite : 0 pour une page blanche."""
    g = img.convert("L")
    # sans les bords : l'ombre du couvercle du scanner n'est pas de l'encre
    mx, my = g.width // 20, g.height // 20
    g = g.crop((mx, my, g.width - mx, g.height - my))
    g = g.resize((max(1, g.width // 3), max(1, g.height // 3)), Image.BOX)
    hist = g.histogram()
    return sum(hist[:170]) / max(1, g.width * g.height)


def estimate_skew(img: Image.Image, max_angle: float = 5.0) -> float:
    """Inclinaison d'un scan penché (degrés, à passer à `Image.rotate` pour la redresser).

    Profil de projection : sur une image réduite et binarisée, les lignes de texte bien
    horizontales donnent des rangées très noires séparées de rangées blanches ; on garde
    l'angle qui rend ce profil le plus contrasté. Penché de 3°, un scan coupait chaque ligne
    d'une facture en deux : l'intitulé « Total » et son montant, au bout de la ligne, ne se
    retrouvaient plus sur la même ligne lue."""
    g = img.convert("L")
    if g.width > 1000:
        g = g.resize((1000, max(1, round(g.height * 1000 / g.width))), Image.BILINEAR)
    bw = g.point(lambda v: 255 if v < 150 else 0)
    hist = bw.histogram()
    if hist[255] < 0.002 * bw.width * bw.height:
        return 0.0

    def score(angle: float) -> float:
        r = bw.rotate(angle, resample=Image.NEAREST, expand=False, fillcolor=0)
        prof = r.resize((1, r.height), Image.BOX).tobytes()
        return float(sum((b - a) * (b - a) for a, b in zip(prof, prof[1:])))

    best, best_s = 0.0, score(0.0)
    steps = int(max_angle / 0.5)
    for i in range(-steps, steps + 1):
        a = i * 0.5
        if a == 0:
            continue
        s = score(a)
        if s > best_s:
            best, best_s = a, s
    centre = best
    for i in range(-4, 5):
        a = round(centre + i * 0.1, 2)
        if a == centre:
            continue
        s = score(a)
        if s > best_s:
            best, best_s = a, s
    # un gain de quelques pour cent n'est que du bruit : on ne tourne pas une page droite
    return best if abs(best) >= 0.3 and best_s > 1.03 * score(0.0) else 0.0


def deskew(img: Image.Image) -> tuple[Image.Image, float]:
    angle = estimate_skew(img)
    if not angle:
        return img, 0.0
    return img.rotate(angle, resample=Image.BICUBIC, expand=False, fillcolor=(255, 255, 255) if img.mode == "RGB" else 255), angle


QUADRILLAGE_GRIS = (120, 215)  # gris des lignes d'une feuille quadrillée ; l'encre imprimée est plus sombre
QUADRILLAGE_DENSITE = 20  # bandes grises par 1000 px, dans les deux sens : un formulaire en a moins de 20


def _bandes_grises(profil: bytes, seuil: int) -> list[tuple[int, int]]:
    bandes, debut = [], None
    for i, v in enumerate(profil):
        if v > seuil and debut is None:
            debut = i
        elif v <= seuil and debut is not None:
            bandes.append((debut, i - 1))
            debut = None
    if debut is not None:
        bandes.append((debut, len(profil) - 1))
    return bandes


def effacer_quadrillage(img: Image.Image) -> Image.Image:
    """Tickets collés sur une feuille quadrillée : le quadrillage gris est effacé avant la lecture.

    Ses lignes coupaient les mots du ticket (« TOTAL C 1239.00 », puis « ER CHF » et « EURO » sur
    des lignes à part : le ticket en francs était lu en euros) et remplissaient la page de mots
    inventés. On ne blanchit que les pixels gris situés sur les lignes du quadrillage : un ticket
    pâli, collé entre ces lignes, garde son encre."""
    g = img.convert("L")
    lo, hi = QUADRILLAGE_GRIS
    gris = g.point(lambda v: 255 if lo <= v <= hi else 0)
    rangs = _bandes_grises(gris.resize((1, g.height), Image.BOX).tobytes(), 25)
    cols = _bandes_grises(gris.resize((g.width, 1), Image.BOX).tobytes(), 25)
    if len(rangs) * 1000 < QUADRILLAGE_DENSITE * g.height or len(cols) * 1000 < QUADRILLAGE_DENSITE * g.width:
        return img
    masque = Image.new("L", g.size, 0)
    dessin = ImageDraw.Draw(masque)
    for a, b in rangs:
        dessin.rectangle((0, a - 2, g.width, b + 2), fill=255)
    for a, b in cols:
        dessin.rectangle((a - 2, 0, b + 2, g.height), fill=255)
    out = g.copy()
    out.paste(g.point(lambda v: 255 if v > lo + 15 else v), mask=masque)
    return out


def words_from_tesseract(img: Image.Image, langs: str, psm: int = 11, timeout: float = OCR_TIMEOUT) -> list[Word]:
    gray = img.convert("L")
    # timeout : un tesseract bloqué laissait l'analyse (et la fenêtre de progression) sans fin
    try:
        data = pytesseract.image_to_data(gray, lang=langs, config=f"--psm {psm}", output_type=pytesseract.Output.DICT, timeout=timeout)
    except RuntimeError as exc:
        if "timeout" in str(exc).lower():
            raise OcrTimeout(str(exc)) from exc
        raise
    words: list[Word] = []
    for i, text in enumerate(data["text"]):
        text = (text or "").strip()
        if not text:
            continue
        try:
            conf = float(data["conf"][i])
        except (TypeError, ValueError):
            conf = 0.0
        if conf < 0:
            continue
        x, y, w, h = data["left"][i], data["top"][i], data["width"][i], data["height"][i]
        words.append(Word(x0=x, y0=y, x1=x + w, y1=y + h, text=text, conf=conf))
    return words


def _quality(words: list[Word]) -> float:
    """Score grossier de lisibilité : mots « sûrs » contenant des lettres ou des chiffres."""
    return sum(1 for w in words if w.conf >= 60 and re.search(r"[A-Za-zÀ-ÿ]{3,}|\d", w.text))


def ocr_page_best_rotation(img: Image.Image, langs: str) -> tuple[Image.Image, list[Word], int]:
    """OSD d'abord ; si le résultat est pauvre, on sonde les autres orientations.

    La sonde se fait sur l'image réduite de moitié (quatre fois moins de pixels) : c'était
    auparavant trois lectures complètes de plus pour chaque page pauvre en texte (ticket seul,
    page presque vide), la moitié du temps d'un dossier. Seule l'orientation gagnante est relue
    en entier."""
    rotation = detect_rotation(img)
    rotated, _ = deskew(rotate_image(img, rotation))
    words = words_from_tesseract(effacer_quadrillage(rotated), langs)
    q = _quality(words)
    if q >= 15:
        return rotated, words, rotation
    small = img.reduce(2)
    probes = {alt: _quality(words_from_tesseract(rotate_image(small, alt), langs)) for alt in (0, 90, 180, 270)}
    alt = max(probes, key=lambda a: (probes[a], a == rotation))
    if alt == rotation or probes[alt] <= probes[rotation]:
        return rotated, words, rotation
    r, _ = deskew(rotate_image(img, alt))
    w = words_from_tesseract(effacer_quadrillage(r), langs)
    if _quality(w) > q:
        return r, w, alt
    return rotated, words, rotation


# ---------------------------------------------------------------------------
# Point d'entrée
# ---------------------------------------------------------------------------


ProgressCb = Callable[[int, int], None]

BLANK_INK = 0.0025  # moins de 0,25 % d'encre (bords exclus) : page blanche


def _ocr_page_robuste(page: pymupdf.Page, img: Image.Image, langs: str, scale: float, num: int):
    """Lecture d'une page scannée qui ne fait jamais tomber le dossier entier.

    Un délai dépassé sur UNE page (PC lent ou chargé) remontait jusqu'à l'analyse et perdait les
    85 pages. Elle est relue une fois plus simplement (sans recherche d'orientation) ; sinon on
    prend la couche texte du PDF (OCR du scanner) ; sinon la page reste « non lue »
    (source « none »), signalée dans les avertissements du dossier."""
    try:
        img2, words, rotation = ocr_page_best_rotation(img, langs)
        return img2, words, rotation, "tesseract"
    except OcrTimeout:
        log.warning("page %d : délai de Tesseract dépassé, relecture simple", num)
    try:
        return img, words_from_tesseract(img, langs, timeout=OCR_TIMEOUT), 0, "tesseract"
    except OcrTimeout:
        log.warning("page %d : délai dépassé une seconde fois", num)
    words = words_from_textlayer(page, scale)
    if words:
        return img, words, 0, "textlayer"
    return img, [], 0, "none"


def load_pages(
    pdf_path: str | Path, out_dir: str | Path, dpi: int = DPI, progress: ProgressCb | None = None
) -> tuple[list[PageData], str]:
    """Extrait chaque page : image redressée (JPEG) + mots avec coordonnées.

    `progress(page_en_cours, nb_pages)` est appelé avant chaque page. Retourne (pages, moteur utilisé)."""
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    use_tess = tesseract_available()
    langs = _ocr_langs() if use_tess else ""
    engine = f"tesseract ({langs})" if use_tess else "couche texte du PDF (Tesseract absent)"
    pages: list[PageData] = []
    scale = dpi / 72.0
    # Le PDF est lu d'un bloc, puis ouvert DEPUIS LA MÉMOIRE : le lecteur ne tient ainsi aucun
    # fichier ouvert. Ouvert par son chemin, le fichier restait verrouillé sous Windows — à chaque
    # dossier analysé sans « with », et, même avec lui, quand l'ouverture d'un PDF illisible
    # échouait : le scan refusé ne pouvait alors plus être retiré du PC.
    contenu = Path(pdf_path).read_bytes()
    with pymupdf.open(stream=contenu, filetype="pdf") as doc:
        # le lecteur ouvre aussi d'autres formats (pages web, images, livres) : ici, des PDF seulement
        if not doc.is_pdf:
            raise ValueError("ce fichier n'est pas un PDF")
        if len(doc) > PAGES_MAX:
            raise ValueError(f"ce PDF compte {len(doc)} pages (au plus {PAGES_MAX}) : scannez le dossier en plusieurs fois")
        for idx, page in enumerate(doc):
            num = idx + 1
            if progress:
                progress(num, len(doc))
            t0 = time.monotonic()
            # Une page déclarée immense (plusieurs mètres de côté) demanderait des gigaoctets de
            # mémoire pour une seule image : ce n'est pas un scan, on s'arrête là.
            if page.rect.width * page.rect.height * scale * scale > PIXELS_MAX:
                raise ValueError(f"la page {num} de ce PDF est démesurée ({page.rect.width / 72 * 2.54:.0f} × {page.rect.height / 72 * 2.54:.0f} cm) : ce n'est pas un scan")
            img = render_page(page, dpi)
            rotation = 0
            if is_native_text_page(page):
                words = words_from_textlayer(page, scale)
                source = "textlayer"
            elif use_tess and ink_fraction(img) < BLANK_INK:
                # page blanche (verso, intercalaire) : rien à lire. L'OCR y trouvait des « mots »
                # dans le grain du papier, qui devenaient une pièce fantôme.
                words, source = [], "tesseract"
            elif use_tess:
                img, words, rotation, source = _ocr_page_robuste(page, img, langs, scale, num)
            else:
                words = words_from_textlayer(page, scale)
                source = "textlayer" if words else "none"
            image_path = out_dir / f"page-{num}.jpg"
            img.save(image_path, "JPEG", quality=JPEG_QUALITY, optimize=True)
            pages.append(
                PageData(
                    number=num,
                    width=img.width,
                    height=img.height,
                    rotation=rotation,
                    source=source,
                    words=words,
                    image=str(image_path),
                    kind="pieces" if words else "empty",
                )
            )
            log.info("page %d: %s, rotation %d°, %d mots, %.1f s", num, source, rotation, len(words), time.monotonic() - t0)
    return pages, engine
