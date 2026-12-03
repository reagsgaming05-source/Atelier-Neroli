"""Corpus de dossiers scannés synthétiques, avec la vérité attendue pour chaque pièce.

Les vrais dossiers ne peuvent pas être dans le dépôt (données personnelles). Ce module
DESSINE des dossiers plausibles : le formulaire de la commune (cases cochées, effectifs,
dates, tableau des dépenses), des billets CFF, Mobilis, MOB et CGN, des tickets Coop,
Migros et de restaurant, des factures avec bulletin QR (auberge, hôtel, car, musée,
cuisinière), des reçus de carte, un ticket en EUR et son taux de change, avec les défauts
d'un vrai scan : page tournée, penchée, bruitée, page blanche, 200 dpi, pièce sur deux
pages, numéros de pièce écrits au stylo dans un coin.

Rien n'est versionné en binaire : les PDF sont produits à la demande (Pillow + PyMuPDF).
Noms de personnes fictifs uniquement (A. Berger, Ch. Dupraz, T. Morel, L. Duvernay,
S. Monod) ; les commerces et institutions sont inventés ou génériques.

    python -m tests.corpus_synthetique <dossier>      # écrit <nom>.pdf + verite.json

Chaque mot dessiné est aussi noté avec sa position (`Feuille.mots`) : c'est le texte qu'un
OCR parfait rendrait. Il sert au test rapide, sans Tesseract (`pages_sans_ocr`).
"""
from __future__ import annotations

import io
import json
import math
import random
import re
import sys
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Optional

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

DPI = 300  # résolution de dessin ; le scan peut être ramené à 200 dpi
ENCRE = (22, 22, 22)
ENCRE_PALE = (70, 70, 70)  # ticket thermique un peu passé
STYLO = (30, 45, 140)  # stylo bleu
PAPIER = (255, 255, 255)
THERMIQUE = (249, 248, 243)
CARTON = (250, 250, 247)


def mm(v: float) -> int:
    return int(round(v * DPI / 25.4))


def pt(v: float) -> float:
    return v * DPI / 72


# ---------------------------------------------------------------------------
# Polices : celles du système (Linux : DejaVu / Liberation ; Windows : Arial / Consolas),
# sinon la police intégrée à Pillow. Le corpus reste donc constructible partout.
# ---------------------------------------------------------------------------

POLICES = {
    "sans": ["DejaVuSans.ttf", "LiberationSans-Regular.ttf", "arial.ttf", "Arial.ttf", "FreeSans.ttf"],
    "sans-gras": ["DejaVuSans-Bold.ttf", "LiberationSans-Bold.ttf", "arialbd.ttf", "Arial Bold.ttf", "FreeSansBold.ttf"],
    "mono": ["DejaVuSansMono.ttf", "LiberationMono-Regular.ttf", "consola.ttf", "cour.ttf", "FreeMono.ttf"],
    "mono-gras": ["DejaVuSansMono-Bold.ttf", "LiberationMono-Bold.ttf", "consolab.ttf", "courbd.ttf", "FreeMonoBold.ttf"],
    "serif": ["DejaVuSerif.ttf", "LiberationSerif-Regular.ttf", "times.ttf", "FreeSerif.ttf"],
    "serif-gras": ["DejaVuSerif-Bold.ttf", "LiberationSerif-Bold.ttf", "timesbd.ttf", "FreeSerifBold.ttf"],
}
_polices: dict[tuple[str, float], ImageFont.FreeTypeFont] = {}


def police(style: str, taille: float) -> ImageFont.FreeTypeFont:
    cle = (style, taille)
    if cle not in _polices:
        px = max(6, int(round(pt(taille))))
        f = None
        for nom in POLICES[style]:
            try:
                f = ImageFont.truetype(nom, px)
                break
            except OSError:
                continue
        _polices[cle] = f or ImageFont.load_default(size=px)
    return _polices[cle]


# ---------------------------------------------------------------------------
# Feuille : une image + les mots dessinés (position exacte)
# ---------------------------------------------------------------------------


@dataclass
class Mot:
    x0: float
    y0: float
    x1: float
    y1: float
    text: str


class Feuille:
    def __init__(self, larg: int, haut: int, fond=PAPIER):
        self.img = Image.new("RGB", (larg, haut), fond)
        self.d = ImageDraw.Draw(self.img)
        self.mots: list[Mot] = []
        self.fond = fond

    @classmethod
    def a4(cls) -> "Feuille":
        return cls(mm(210), mm(297))

    @property
    def larg(self) -> int:
        return self.img.width

    @property
    def haut(self) -> int:
        return self.img.height

    def texte(self, x: float, y: float, s: str, taille: float = 10, style: str = "sans", align: str = "g", couleur=ENCRE) -> float:
        """Écrit `s` (haut de ligne en y) ; align g / d / c. Retourne la largeur."""
        f = police(style, taille)
        larg = f.getlength(s)
        if align == "d":
            x -= larg
        elif align == "c":
            x -= larg / 2
        self.d.text((x, y), s, font=f, fill=couleur, anchor="la")
        for m in re.finditer(r"\S+", s):
            off = f.getlength(s[: m.start()])
            l, t, r, b = f.getbbox(m.group(0), anchor="la")
            self.mots.append(Mot(x + off + l, y + t, x + off + r, y + b, m.group(0)))
        return larg

    def trait(self, x0, y0, x1, y1, ep: int = 3, couleur=ENCRE, tirets: bool = False) -> None:
        if not tirets:
            self.d.line([(x0, y0), (x1, y1)], fill=couleur, width=ep)
            return
        long = math.hypot(x1 - x0, y1 - y0)
        n = max(1, int(long // 30))
        for i in range(0, n, 2):
            a, b = i / n, min(1.0, (i + 1) / n)
            self.d.line([(x0 + (x1 - x0) * a, y0 + (y1 - y0) * a), (x0 + (x1 - x0) * b, y0 + (y1 - y0) * b)], fill=couleur, width=ep)

    def cadre(self, x0, y0, x1, y1, ep: int = 3, couleur=ENCRE) -> None:
        self.d.rectangle([x0, y0, x1, y1], outline=couleur, width=ep)

    def case(self, x, y, cote, cochee: bool, rng: random.Random) -> None:
        """Case à cocher ; cochée d'une croix au stylo."""
        self.cadre(x, y, x + cote, y + cote, ep=3)
        if cochee:
            self.manuscrit(x - cote * 0.05, y - cote * 0.1, "X", cote * 1.15, rng, note=False)

    def manuscrit(self, x, y, texte: str, haut: float, rng: random.Random, couleur=STYLO, cercle: bool = False, note: bool = True) -> tuple:
        """Chiffres écrits au stylo (tracés lissés, légèrement tremblés et penchés)."""
        ep = max(4, int(haut * 0.085))
        pente = rng.uniform(0.1, 0.25)
        cx = x
        tous: list[tuple[float, float]] = []
        for ch in texte:
            if ch == " ":
                cx += haut * 0.45
                continue
            larg = haut * (0.62 if ch not in "1.-" else 0.4)
            for trace in TRAITS.get(ch, []):
                pts = []
                for u, v in trace:
                    u += rng.uniform(-0.04, 0.04)
                    v += rng.uniform(-0.03, 0.03)
                    pts.append((cx + (u + (1 - v) * pente) * larg, y + v * haut))
                pts = _lisser(pts) if len(pts) > 2 else pts
                self.d.line(pts, fill=couleur, width=ep, joint="curve")
                for px_, py_ in (pts[0], pts[-1]):
                    self.d.ellipse([px_ - ep / 2, py_ - ep / 2, px_ + ep / 2, py_ + ep / 2], fill=couleur)
                tous += pts
            cx += larg + haut * rng.uniform(0.12, 0.2)
        if not tous:
            return (x, y, x, y)
        bx0 = min(p[0] for p in tous) - ep
        by0 = min(p[1] for p in tous) - ep
        bx1 = max(p[0] for p in tous) + ep
        by1 = max(p[1] for p in tous) + ep
        if cercle:
            m = haut * 0.25
            self.d.ellipse([bx0 - m, by0 - m, bx1 + m, by1 + m], outline=couleur, width=max(3, ep - 1))
        if note:
            self.mots.append(Mot(bx0, by0, bx1, by1, texte))
        return (bx0, by0, bx1, by1)

    def signature(self, x, y, larg, rng: random.Random) -> None:
        pts = [(x + larg * i / 14, y + rng.uniform(-1, 1) * mm(3) + (mm(2) if i % 3 == 0 else 0)) for i in range(15)]
        self.d.line(_lisser(pts, 3), fill=STYLO, width=5, joint="curve")

    def qr(self, x, y, cote, rng: random.Random) -> None:
        """Code QR suisse (motif aléatoire, repères aux coins, croix suisse au centre)."""
        n = 33
        m = cote / n
        for i in range(n):
            for j in range(n):
                if rng.random() < 0.48:
                    self.d.rectangle([x + i * m, y + j * m, x + (i + 1) * m, y + (j + 1) * m], fill=(0, 0, 0))
        for ci, cj in ((0, 0), (n - 7, 0), (0, n - 7)):
            self.d.rectangle([x + ci * m, y + cj * m, x + (ci + 7) * m, y + (cj + 7) * m], fill=(255, 255, 255))
            self.d.rectangle([x + ci * m, y + cj * m, x + (ci + 7) * m, y + (cj + 7) * m], outline=(0, 0, 0), width=int(m))
            self.d.rectangle([x + (ci + 2) * m, y + (cj + 2) * m, x + (ci + 5) * m, y + (cj + 5) * m], fill=(0, 0, 0))
        c = cote / 2
        s = cote * 0.15
        self.d.rectangle([x + c - s / 2, y + c - s / 2, x + c + s / 2, y + c + s / 2], fill=(0, 0, 0))
        b = s * 0.18
        self.d.rectangle([x + c - b, y + c - s * 0.32, x + c + b, y + c + s * 0.32], fill=(255, 255, 255))
        self.d.rectangle([x + c - s * 0.32, y + c - b, x + c + s * 0.32, y + c + b], fill=(255, 255, 255))

    def tampon(self, x, y, lignes: list[str], angle: float, couleur=(190, 40, 40)) -> None:
        """Tampon encreur (« PAYÉ ») posé de travers : il n'est pas noté dans les mots, l'OCR le lit mal."""
        f = police("sans-gras", 14)
        larg = int(max(f.getlength(l) for l in lignes) + mm(8))
        haut = int(len(lignes) * pt(14) * 1.3 + mm(6))
        t = Image.new("RGBA", (larg, haut), (0, 0, 0, 0))
        d = ImageDraw.Draw(t)
        d.rectangle([2, 2, larg - 3, haut - 3], outline=couleur + (200,), width=6)
        for i, l in enumerate(lignes):
            d.text((mm(4), mm(3) + i * pt(14) * 1.3), l, font=f, fill=couleur + (200,))
        t = t.rotate(angle, expand=True, resample=Image.BICUBIC)
        self.img.paste(t, (int(x), int(y)), t)

    def recadrer(self, haut: float) -> "Feuille":
        haut = int(min(self.haut, haut))
        self.img = self.img.crop((0, 0, self.larg, haut))
        self.d = ImageDraw.Draw(self.img)
        self.mots = [m for m in self.mots if m.y1 <= haut]
        return self

    def coller(self, autre: "Feuille", x: float, y: float, angle: float = 0.0, bord: bool = True) -> tuple:
        """Colle une pièce (ticket, billet) sur la feuille, éventuellement un peu de travers."""
        src = autre.img.copy()
        if bord:
            ImageDraw.Draw(src).rectangle([0, 0, src.width - 1, src.height - 1], outline=(205, 205, 205), width=3)
        mask = Image.new("L", src.size, 255)
        if angle:
            src = src.rotate(angle, expand=True, resample=Image.BICUBIC, fillcolor=self.fond)
            mask = mask.rotate(angle, expand=True, resample=Image.BICUBIC)
        self.img.paste(src, (int(x), int(y)), mask)
        a = math.radians(angle)
        cx0, cy0 = autre.larg / 2, autre.haut / 2
        cx1, cy1 = x + src.width / 2, y + src.height / 2
        for m in autre.mots:
            pts = []
            for px_, py_ in ((m.x0, m.y0), (m.x1, m.y0), (m.x0, m.y1), (m.x1, m.y1)):
                dx, dy = px_ - cx0, py_ - cy0
                pts.append((cx1 + dx * math.cos(a) + dy * math.sin(a), cy1 - dx * math.sin(a) + dy * math.cos(a)))
            self.mots.append(Mot(min(p[0] for p in pts), min(p[1] for p in pts), max(p[0] for p in pts), max(p[1] for p in pts), m.text))
        return (x, y, x + src.width, y + src.height)


TRAITS: dict[str, list[list[tuple[float, float]]]] = {
    "0": [[(0.55, 0.02), (0.2, 0.15), (0.08, 0.55), (0.3, 0.97), (0.7, 0.95), (0.92, 0.5), (0.8, 0.1), (0.5, 0.0)]],
    "1": [[(0.15, 0.3), (0.6, 0.0), (0.55, 1.0)]],
    "2": [[(0.12, 0.25), (0.35, 0.02), (0.72, 0.03), (0.88, 0.28), (0.7, 0.55), (0.1, 1.0), (0.95, 0.97)]],
    "3": [[(0.12, 0.1), (0.5, 0.0), (0.85, 0.18), (0.75, 0.42), (0.4, 0.5), (0.82, 0.62), (0.9, 0.85), (0.55, 1.0), (0.1, 0.9)]],
    "4": [[(0.66, 1.0), (0.68, 0.0), (0.05, 0.68), (0.95, 0.68)]],
    "5": [[(0.88, 0.0), (0.25, 0.02), (0.18, 0.45), (0.6, 0.38), (0.9, 0.62), (0.78, 0.93), (0.4, 1.0), (0.1, 0.88)]],
    "6": [[(0.8, 0.04), (0.45, 0.02), (0.15, 0.45), (0.15, 0.82), (0.45, 1.0), (0.8, 0.88), (0.82, 0.6), (0.5, 0.48), (0.18, 0.62)]],
    "7": [[(0.05, 0.02), (0.95, 0.02), (0.42, 1.0)], [(0.3, 0.5), (0.75, 0.5)]],
    "8": [[(0.5, 0.48), (0.15, 0.28), (0.3, 0.02), (0.72, 0.02), (0.85, 0.25), (0.5, 0.48), (0.12, 0.72), (0.3, 1.0), (0.72, 1.0), (0.88, 0.72), (0.5, 0.48)]],
    "9": [[(0.85, 0.3), (0.55, 0.5), (0.2, 0.4), (0.18, 0.12), (0.5, 0.0), (0.85, 0.12), (0.85, 0.5), (0.72, 1.0)]],
    "-": [[(0.1, 0.55), (0.85, 0.52)]],
    ".": [[(0.45, 0.92), (0.5, 0.97)]],
    "X": [[(0.0, 0.0), (1.0, 1.0)], [(1.0, 0.05), (0.0, 0.95)]],
}


def _lisser(pts, n: int = 2):
    for _ in range(n):
        q = [pts[0]]
        for a, b in zip(pts, pts[1:]):
            q.append((0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]))
            q.append((0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]))
        q.append(pts[-1])
        pts = q
    return pts


# ---------------------------------------------------------------------------
# Tickets (rouleau thermique, billet cartonné) : une colonne de lignes
# ---------------------------------------------------------------------------


class Ticket:
    def __init__(self, larg_mm: float, style: str = "mono", taille: float = 8.5, fond=THERMIQUE, encre=ENCRE, marge_mm: float = 4):
        self.f = Feuille(mm(larg_mm), mm(420), fond)
        self.style, self.taille, self.encre = style, taille, encre
        self.marge = mm(marge_mm)
        self.y = float(mm(marge_mm + 1))

    @property
    def larg(self) -> int:
        return self.f.larg

    def ligne(self, g: str = "", d: str = "", c: str = "", taille: Optional[float] = None, gras: bool = False, style: Optional[str] = None) -> None:
        t = taille or self.taille
        st = (style or self.style) + ("-gras" if gras else "")
        if c:
            self.f.texte(self.larg / 2, self.y, c, t, st, "c", self.encre)
        if g:
            self.f.texte(self.marge, self.y, g, t, st, "g", self.encre)
        if d:
            self.f.texte(self.larg - self.marge, self.y, d, t, st, "d", self.encre)
        self.y += pt(t) * 1.4

    def cols(self, items: list[tuple[float, str, str]], taille: Optional[float] = None, gras: bool = False) -> None:
        """Colonnes : (position 0..1 sur la largeur utile, texte, alignement g/d)."""
        t = taille or self.taille
        st = self.style + ("-gras" if gras else "")
        utile = self.larg - 2 * self.marge
        for pos, s, al in items:
            if s:
                self.f.texte(self.marge + pos * utile, self.y, s, t, st, al, self.encre)
        self.y += pt(t) * 1.4

    def saut(self, v_mm: float = 2) -> None:
        self.y += mm(v_mm)

    def trait(self) -> None:
        self.f.trait(self.marge, self.y + mm(1), self.larg - self.marge, self.y + mm(1), ep=2, couleur=self.encre, tirets=True)
        self.y += mm(3)

    def fin(self) -> Feuille:
        return self.f.recadrer(self.y + self.marge + mm(2))


# ---------------------------------------------------------------------------
# Vérité attendue
# ---------------------------------------------------------------------------


@dataclass
class PieceVraie:
    libelle: str
    kind: str  # billet / facture / recepisse / recu_carte / taux_change / autre
    total: Optional[float]
    devise: str = "CHF"
    tarifs: list = field(default_factory=list)  # [(catégorie, qté, prix)] — tous les tarifs par personne
    rubrique: str = ""
    mode: str = "prorata"
    compte: bool = True  # retenu dans le décompte ?
    numero: str = ""  # n° écrit au stylo ("" pour récépissé / reçu de carte / taux)
    taux: Optional[float] = None  # EUR → CHF applicable à la pièce
    zones: list = field(default_factory=list)  # [(page, (x0, y0, x1, y1) en fractions de la page droite)]

    @property
    def justificatif(self) -> bool:
        return self.kind not in ("recepisse", "recu_carte", "taux_change")


@dataclass
class PageScan:
    feuille: Feuille
    rotation: int = 0  # contenu tourné de 0 / 90 / 180 / 270° (sens horaire) au scan
    penche: float = 0.0  # degrés
    bruit: float = 0.0  # écart type du bruit gaussien
    dpi: int = 300
    ombre: bool = False  # bord gris du couvercle du scanner


@dataclass
class DossierSynth:
    nom: str
    type_activite: str
    classe: str
    activite: str
    date_debut: str
    date_fin: str
    effectifs: dict
    pages: list = field(default_factory=list)
    pieces: list = field(default_factory=list)

    def ajouter_page(self, feuille: Feuille, **defauts) -> int:
        self.pages.append(PageScan(feuille, **defauts))
        return len(self.pages)

    def piece(self, p: PieceVraie, page: int, bbox: tuple) -> PieceVraie:
        f = self.pages[page - 1].feuille
        p.zones.append((page, (bbox[0] / f.larg, bbox[1] / f.haut, bbox[2] / f.larg, bbox[3] / f.haut)))
        self.pieces.append(p)
        return p

    def verite(self) -> dict:
        d = {k: getattr(self, k) for k in ("nom", "type_activite", "classe", "activite", "date_debut", "date_fin", "effectifs")}
        d["pages"] = len(self.pages)
        d["pieces"] = [asdict(p) for p in self.pieces]
        return d


def _cat(libelle: str) -> str:
    n = libelle.lower()
    if "invit" in n or "gratuit" in n:
        return "invite"
    if any(k in n for k in ("jeune", "enfant", "élève", "elève", "eleve", "ecole", "école")):
        return "enfant"
    if "demi" in n:
        return "demi"
    return "plein"


def _f(v: float) -> str:
    return f"{v:.2f}"


def _fm(v: float, sep: str = "'") -> str:
    """1'155.00 (séparateur de milliers)."""
    ent, dec = f"{v:.2f}".split(".")
    groupes = []
    while len(ent) > 3:
        groupes.insert(0, ent[-3:])
        ent = ent[:-3]
    groupes.insert(0, ent)
    return sep.join(groupes) + "." + dec


def _eur(v: float) -> str:
    return f"{v:.2f}".replace(".", ",")


# ---------------------------------------------------------------------------
# Billets de transport
# ---------------------------------------------------------------------------


def billet_mobilis(titre: str, date: str, heures: tuple[str, str], zones: str, tarifs: list, encre=ENCRE) -> tuple[Feuille, PieceVraie]:
    total = round(sum(q * u for q, _, u in tarifs), 2)
    t = Ticket(72, "mono", 8.5, encre=encre)
    t.ligne(c="Mobilis", taille=14, gras=True, style="sans")
    t.ligne(c="Communauté tarifaire vaudoise", taille=6.5)
    t.saut(2)
    t.ligne(g=titre, gras=True)
    t.ligne(g=f"Valable: {date} {heures[0]} -")
    t.ligne(g=f"{date} {heures[1]}")
    t.ligne(g=f"Zones {zones}")
    t.saut(1.5)
    for q, lib, u in tarifs:
        t.ligne(g=f"{q} {lib}", d=f"CHF {_f(u)}")
    t.ligne(g=f"{sum(q for q, _, _ in tarifs)} Total")
    t.saut(1.5)
    t.ligne(g="2. Cl.", d=f"CHF {_f(total)}", taille=11, gras=True)
    t.saut(1.5)
    t.ligne(g="No article: 80186", taille=7)
    t.ligne(g="104 1277912978 03030956", taille=7)
    t.ligne(g="1352 incl. 8.10% TVA/MOB BAR", taille=7)
    vraie = PieceVraie(f"Mobilis {titre.lower()}", "billet", total, tarifs=[(_cat(l), q, u) for q, l, u in tarifs], rubrique="Transport", mode="direct")
    return t.fin(), vraie


def billet_cff_groupe(de: str, a: str, date: str, voyageurs: list, aller_retour: bool = True) -> tuple[Feuille, PieceVraie]:
    total = round(sum(q * u for q, _, u in voyageurs), 2)
    t = Ticket(150, "sans", 9, fond=CARTON, marge_mm=6)
    t.ligne(g="CFF SBB FFS", d="Billet de groupe", taille=12, gras=True)
    t.ligne(g="Voyage en groupe · Gruppenreise", taille=7.5)
    t.saut(2)
    t.ligne(g=f"De: {de}", d="2e classe")
    t.ligne(g=f"À: {a}", d="Aller et retour" if aller_retour else "Aller simple")
    t.ligne(g=f"Valable le {date}")
    t.saut(2)
    t.cols([(0, "Voyageurs", "g"), (0.72, "Prix unitaire", "d"), (1.0, "Montant", "d")], taille=8, gras=True)
    for q, lib, u in voyageurs:
        t.cols([(0, f"{q} {lib}", "g"), (0.72, f"CHF {_f(u)}", "d"), (1.0, f"CHF {_f(q * u)}", "d")])
    t.ligne(g=f"Nombre de voyageurs : {sum(q for q, _, _ in voyageurs)}")
    t.saut(1)
    t.ligne(g="Prix total", d=f"CHF {_f(total)}", taille=11, gras=True)
    t.saut(1)
    t.ligne(g="TVA 8.1% incluse · Billet No 4711-2026-118", taille=7)
    vraie = PieceVraie(f"CFF {de} – {a}", "billet", total, tarifs=[(_cat(l), q, u) for q, l, u in voyageurs], rubrique="Transport", mode="direct")
    return t.fin(), vraie


def billet_mob_groupe(trajet: str, date: str, voyageurs: list) -> tuple[Feuille, PieceVraie]:
    total = round(sum(q * u for q, _, u in voyageurs), 2)
    t = Ticket(80, "mono", 8.5)
    t.ligne(c="MOB GoldenPass", taille=12, gras=True, style="sans")
    t.ligne(c="Montreux Oberland Bernois", taille=7)
    t.saut(2)
    t.ligne(g=trajet)
    t.ligne(g=f"Voyage de groupe {date}")
    t.ligne(g="2e classe  Aller et retour")
    t.saut(1.5)
    for q, lib, u in voyageurs:
        t.cols([(0, f"{q} {lib}", "g"), (0.72, f"CHF {_f(u)}", "d"), (1.0, _f(q * u), "d")])
    t.ligne(g=f"{sum(q for q, _, _ in voyageurs)} Total")
    t.saut(1)
    t.ligne(g="Total", d=f"CHF {_f(total)}", gras=True, taille=10)
    t.ligne(g="TVA 8.1% incl.", taille=7)
    t.ligne(g="Merci de voyager avec le MOB", taille=7)
    vraie = PieceVraie(f"MOB {trajet}", "billet", total, tarifs=[(_cat(l) if "nseignant" not in l and "ccompagn" not in l else "plein", q, u) for q, l, u in voyageurs], rubrique="Transport", mode="direct")
    return t.fin(), vraie


def billet_cgn(trajet: str, date: str, voyageurs: list) -> tuple[Feuille, PieceVraie]:
    total = round(sum(q * u for q, _, u in voyageurs), 2)
    t = Ticket(95, "sans", 8.5, fond=CARTON, marge_mm=5)
    t.ligne(g="CGN", d="Billet collectif", taille=13, gras=True)
    t.ligne(g="Compagnie Générale de Navigation sur le lac Léman", taille=6.5)
    t.saut(2)
    t.ligne(g=trajet)
    t.ligne(g=f"Valable le {date}   2e classe")
    t.saut(1)
    for q, lib, u in voyageurs:
        t.cols([(0, f"{q} {lib}", "g"), (0.7, f"CHF {_f(u)}", "d"), (1.0, _f(q * u), "d")])
    t.saut(1)
    t.ligne(g="Total", d=f"CHF {_f(total)}", gras=True, taille=10)
    t.ligne(g="TVA 8.1% incluse", taille=7)
    vraie = PieceVraie(f"CGN {trajet}", "billet", total, tarifs=[(_cat(l), q, u) for q, l, u in voyageurs], rubrique="Transport", mode="direct")
    return t.fin(), vraie


def billet_remontees(nom: str, date: str, voyageurs: list) -> tuple[Feuille, PieceVraie]:
    total = round(sum(q * u for q, _, u in voyageurs), 2)
    t = Ticket(85, "sans", 8.5, fond=CARTON, marge_mm=5)
    t.ligne(c=nom, taille=12, gras=True)
    t.ligne(c="Ski · Luge · Randonnée", taille=7)
    t.saut(2)
    t.ligne(g="Billet", d=date)
    t.ligne(g="Forfait journalier groupe scolaire")
    t.saut(1)
    for q, lib, u in voyageurs:
        t.cols([(0, f"{q} {lib}", "g"), (0.68, f"CHF {_f(u)}", "d"), (1.0, _f(q * u), "d")])
    t.saut(1)
    t.ligne(g="Total CHF", d=_f(total), gras=True, taille=10)
    t.ligne(g="TVA 8.1% incl.", taille=7)
    vraie = PieceVraie(f"Forfaits de ski {nom}", "billet", total, tarifs=[(_cat(l), q, u) for q, l, u in voyageurs], rubrique="Activité", mode="direct")
    return t.fin(), vraie


# ---------------------------------------------------------------------------
# Tickets de caisse et reçus
# ---------------------------------------------------------------------------


def ticket_coop(lieu: str, date: str, articles: list, carte: bool) -> tuple[Feuille, PieceVraie]:
    total = round(sum(q * u for _, q, u in articles), 2)
    t = Ticket(72, "mono", 8)
    t.ligne(c="coop", taille=16, gras=True, style="sans")
    t.ligne(c="Pour moi et pour toi.", taille=7.5)
    t.ligne(c=f"Coop Supermarché {lieu}", taille=7.5)
    t.saut(2)
    t.cols([(0, "Article", "g"), (0.62, "Quant", "d"), (0.8, "Prix", "d"), (1.0, "Total", "d")], taille=7.5)
    t.trait()
    for nom, q, u in articles:
        t.cols([(0, nom, "g"), (0.62, str(q), "d"), (0.8, _f(u), "d"), (1.0, _f(q * u), "d")])
    t.trait()
    t.ligne(g="Total CHF", d=_f(total), taille=10, gras=True)
    if carte:
        t.ligne(g="Visa Debit", d=_f(total))
    else:
        donne = math.ceil(total / 10) * 10
        t.ligne(g="Espèces", d=_f(donne))
        t.ligne(g="Rendu monnaie", d=_f(donne - total))
    t.ligne(g=f"Supercard: {int(total)} superpoints", taille=7)
    t.saut(1)
    base = total / 1.026
    t.cols([(0, "TVA%", "g"), (0.45, "Base", "d"), (0.7, "TVA", "d"), (1.0, "Total", "d")], taille=7)
    t.cols([(0, "2.6", "g"), (0.45, _f(base), "d"), (0.7, _f(total - base), "d"), (1.0, _f(total), "d")], taille=7)
    t.saut(1)
    t.ligne(g="COOP SOCIETE COOPERATIVE, CHE-116.311.185 TVA", taille=6.5)
    t.ligne(g=f"Nombre d'articles achetés: {sum(q for _, q, _ in articles)}", taille=7)
    t.ligne(c="Merci pour votre achat!", taille=8)
    t.ligne(g=f"{date} 11:42  Caisse 3  Bon 0815", taille=7)
    return t.fin(), PieceVraie(f"Coop {lieu}", "billet", total, rubrique="Nourriture")


def ticket_migros(lieu: str, date: str, articles: list) -> tuple[Feuille, PieceVraie]:
    total = round(sum(q * u for _, q, u in articles), 2)
    t = Ticket(70, "mono", 8)
    t.ligne(c="MIGROS", taille=15, gras=True, style="sans")
    t.ligne(c=f"Migros {lieu}", taille=7.5)
    t.saut(2)
    t.ligne(g="Article", d="CHF", taille=7.5)
    for nom, q, u in articles:
        if q > 1:
            t.ligne(g=nom)
            t.ligne(g=f"   {q} x {_f(u)}", d=_f(q * u))
        else:
            t.ligne(g=nom, d=_f(u))
    t.trait()
    t.ligne(g="Total CHF", d=_f(total), taille=10, gras=True)
    donne = math.ceil(total / 10) * 10
    t.ligne(g="Espèces", d=_f(donne))
    t.ligne(g="Rendu monnaie", d=_f(donne - total))
    t.ligne(g=f"Cumulus: {int(total)} points", taille=7)
    t.ligne(g=f"TVA incl. 2.6%  {_f(total / 1.026)}  {_f(total - total / 1.026)}", taille=7)
    t.ligne(c="Merci de votre visite", taille=8)
    t.ligne(g=f"{date} 16:05  K004", taille=7)
    return t.fin(), PieceVraie(f"Migros {lieu}", "billet", total, rubrique="Nourriture")


def ticket_restaurant(nom: str, adresse: str, date: str, lignes: list, pourboire: float, carte: str = "Mastercard") -> tuple[Feuille, PieceVraie]:
    """Ticket de restaurant avec TVA incluse et pourboire ajouté : la vérité est le montant PAYÉ."""
    sous_total = round(sum(q * u for q, _, u in lignes), 2)
    paye = round(sous_total + pourboire, 2)
    t = Ticket(76, "mono", 8)
    t.ligne(c=nom, taille=10, gras=True, style="sans")
    t.ligne(c=adresse, taille=7)
    t.ligne(c="TVA CHE-123.456.789", taille=7)
    t.saut(2)
    t.ligne(g=f"Table 14   Couverts {sum(q for q, l, _ in lignes if 'enu' in l or 'lat' in l)}")
    t.ligne(g=f"{date}  12:31   Serveur: 3")
    t.trait()
    for q, lib, u in lignes:
        t.cols([(0, f"{q} {lib}", "g"), (0.72, _f(u), "d"), (1.0, _f(q * u), "d")])
    t.trait()
    t.ligne(g="Total CHF", d=_f(sous_total), gras=True, taille=9.5)
    t.ligne(g="TVA 8.1% incl.", d=_f(sous_total * 0.081 / 1.081), taille=7.5)
    t.ligne(g="Pourboire", d=_f(pourboire))
    t.ligne(g="Total payé CHF", d=_f(paye), gras=True, taille=9.5)
    t.ligne(g=f"Payé par: {carte}", taille=7.5)
    t.saut(1)
    t.ligne(c="Merci de votre visite!", taille=8)
    return t.fin(), PieceVraie(f"Restaurant {nom}", "billet", paye, rubrique="Nourriture")


def recu_carte(marchand: str, lieu: str, date: str, montant: float) -> tuple[Feuille, PieceVraie]:
    t = Ticket(62, "mono", 7.5)
    t.ligne(c="Worldline", taille=9, gras=True)
    t.ligne(c=marchand, taille=7.5)
    t.ligne(c=lieu, taille=7.5)
    t.saut(1.5)
    t.ligne(g="Terminal-ID: 31553636")
    t.ligne(g="Visa Debit")
    t.ligne(g="contactless")
    t.ligne(g="No de trans: 000123")
    t.ligne(g="AID: A0000000031010")
    t.ligne(g=date, d="11:43")
    t.saut(1)
    t.ligne(g="Montant achat", d=f"CHF {_f(montant)}")
    t.ligne(g="Total EFT", d=f"CHF {_f(montant)}", gras=True)
    t.ligne(g="Code d'autorisation: 873421")
    t.ligne(c="Copie client")
    return t.fin(), PieceVraie(f"Reçu de carte {marchand}", "recu_carte", montant, compte=False)


def ticket_eur_restaurant(nom: str, lieu: str, date: str, lignes: list) -> tuple[Feuille, PieceVraie]:
    total = round(sum(q * u for q, _, u in lignes), 2)
    t = Ticket(74, "mono", 8)
    t.ligne(c=nom, taille=10, gras=True, style="sans")
    t.ligne(c=lieu, taille=7)
    t.ligne(c="SIRET 000 000 000 00011", taille=7)
    t.saut(2)
    t.ligne(g=f"{date} 12:48   Table 6")
    t.trait()
    for q, lib, u in lignes:
        t.cols([(0, f"{q} {lib}", "g"), (0.72, _eur(u), "d"), (1.0, _eur(q * u), "d")])
    t.trait()
    t.ligne(g="TOTAL TTC", d=f"{_eur(total)} €", gras=True, taille=10)
    t.ligne(g="dont TVA 10%", d=f"{_eur(total / 11)} €", taille=7.5)
    t.ligne(g="CB", d=f"{_eur(total)} €")
    t.ligne(c="Merci de votre visite", taille=8)
    return t.fin(), PieceVraie(f"Restaurant {nom} (EUR)", "billet", total, devise="EUR", rubrique="Nourriture")


def recu_carte_change(marchand: str, lieu: str, date: str, eur: float, taux: float) -> tuple[Feuille, PieceVraie]:
    """Reçu de carte avec conversion au terminal : montant EUR, taux, contre-valeur CHF."""
    chf = round(eur * taux, 2)
    t = Ticket(62, "mono", 7.5)
    t.ligne(c="CARTE BANCAIRE", taille=8.5, gras=True)
    t.ligne(c=marchand, taille=7.5)
    t.ligne(c=lieu, taille=7.5)
    t.ligne(g="VISA")
    t.ligne(g="A0000000031010")
    t.ligne(g=f"LE {date.replace('.', '/')} A 13:24")
    t.saut(1)
    t.ligne(g="MONTANT EUR", d=_f(eur))
    t.ligne(g="Taux de change")
    t.ligne(g=f"1 EUR = {taux:.4f} CHF")
    t.ligne(g="MONTANT CHF", d=_f(chf), gras=True)
    t.ligne(c="TICKET CLIENT")
    t.ligne(c="A CONSERVER")
    return t.fin(), PieceVraie(f"Reçu de carte {marchand} (change)", "recu_carte", eur, devise="EUR", compte=False, taux=taux)


def bordereau_change(date: str, eur: float, taux: float) -> tuple[Feuille, PieceVraie]:
    chf = round(eur * taux, 2)
    t = Ticket(80, "sans", 8.5, fond=PAPIER)
    t.ligne(c="Bureau de change de la Gare", taille=9.5, gras=True)
    t.ligne(c="1800 Vevey", taille=7)
    t.saut(2)
    t.ligne(g="Achat de devises", gras=True)
    t.ligne(g=f"Date: {date}")
    t.ligne(g="Montant", d=f"EUR {_f(eur)}")
    t.ligne(g="Cours de change EUR/CHF", d=f"{taux:.4f}")
    t.ligne(g="Contre-valeur", d=f"CHF {_f(chf)}", gras=True)
    t.ligne(g="Commission", d="CHF 0.00")
    return t.fin(), PieceVraie("Bordereau de change", "taux_change", eur, devise="EUR", compte=False, taux=taux)


def ticket_eur_parc(nom: str, date: str, voyageurs: list) -> tuple[Feuille, PieceVraie]:
    total = round(sum(q * u for q, _, u in voyageurs), 2)
    t = Ticket(78, "sans", 8.5, fond=CARTON, marge_mm=5)
    t.ligne(c=nom, taille=11, gras=True)
    t.ligne(c="Billetterie groupes", taille=7)
    t.saut(1.5)
    t.ligne(g="Billet", d=date)
    for q, lib, u in voyageurs:
        t.cols([(0, f"{q} {lib}", "g"), (0.7, f"{_eur(u)} €", "d"), (1.0, f"{_eur(q * u)} €", "d")])
    t.ligne(g="Total", d=f"{_eur(total)} €", gras=True, taille=10)
    t.ligne(g="TVA 5,5% incluse", taille=7)
    return t.fin(), PieceVraie(f"{nom} (EUR)", "billet", total, devise="EUR", tarifs=[(_cat(l), q, u) for q, l, u in voyageurs], rubrique="Activité", mode="direct")


def quittance(nom: str, numero: str, date: str, objet: str, montant: float) -> tuple[Feuille, PieceVraie]:
    t = Ticket(100, "sans", 9, fond=PAPIER, marge_mm=6)
    t.ligne(g=nom, gras=True, taille=10.5)
    t.ligne(g="Case postale · 1874 Champéry", taille=7)
    t.saut(2)
    t.ligne(g=f"Quittance n° {numero}", gras=True)
    t.ligne(g=f"Date: {date}")
    t.ligne(g=objet)
    t.ligne(g="Montant reçu", d=f"CHF {_f(montant)}", gras=True)
    t.ligne(g="Payé comptant · merci", taille=7.5)
    return t.fin(), PieceVraie(f"{nom} {objet}", "autre", montant, rubrique="Activité")


# ---------------------------------------------------------------------------
# Factures A4 (avec bulletin QR)
# ---------------------------------------------------------------------------

DESTINATAIRE = ["Commune de Blonay - Saint-Légier", "Service des écoles", "Case postale 12", "1807 Blonay"]
IBAN_FICTIF = "CH44 3199 9123 0008 8901 2"


def bulletin_qr(f: Feuille, montant: float, creancier: list[str], rng: random.Random) -> tuple:
    """Bulletin de versement QR au bas de la page (105 mm). Retourne la zone (pixels)."""
    y0 = mm(192)
    f.trait(0, y0, f.larg, y0, ep=2, tirets=True)
    f.trait(mm(62), y0, mm(62), f.haut, ep=2, tirets=True)
    x = mm(5)
    y = y0 + mm(5)
    f.texte(x, y, "Récépissé", 11, "sans-gras")
    y += mm(7)
    f.texte(x, y, "Compte / Payable à", 6, "sans-gras")
    y += mm(3.5)
    for l in [IBAN_FICTIF] + creancier[:3]:
        f.texte(x, y, l, 8)
        y += mm(3.5)
    y += mm(2)
    f.texte(x, y, "Payable par", 6, "sans-gras")
    y += mm(3.5)
    for l in DESTINATAIRE[:1] + DESTINATAIRE[3:]:
        f.texte(x, y, l, 8)
        y += mm(3.5)
    y = y0 + mm(68)
    f.texte(x, y, "Monnaie", 6, "sans-gras")
    f.texte(x + mm(15), y, "Montant", 6, "sans-gras")
    f.texte(x, y + mm(4), "CHF", 8)
    f.texte(x + mm(15), y + mm(4), _fm(montant, " "), 8)
    f.texte(mm(57), y0 + mm(82), "Point de dépôt", 6, "sans-gras", "d")
    x = mm(67)
    y = y0 + mm(5)
    f.texte(x, y, "Section paiement", 11, "sans-gras")
    f.qr(x, y0 + mm(17), mm(46), rng)
    y = y0 + mm(68)
    f.texte(x, y, "Monnaie", 8, "sans-gras")
    f.texte(x + mm(15), y, "Montant", 8, "sans-gras")
    f.texte(x, y + mm(5), "CHF", 10)
    f.texte(x + mm(15), y + mm(5), _fm(montant, " "), 10)
    x = mm(118)
    y = y0 + mm(5)
    f.texte(x, y, "Compte / Payable à", 8, "sans-gras")
    y += mm(4.5)
    for l in [IBAN_FICTIF] + creancier[:3]:
        f.texte(x, y, l, 10)
        y += mm(4.5)
    y += mm(2)
    f.texte(x, y, "Informations supplémentaires", 8, "sans-gras")
    y += mm(4.5)
    f.texte(x, y, "Facture selon détail", 10)
    y += mm(6.5)
    f.texte(x, y, "Payable par", 8, "sans-gras")
    y += mm(4.5)
    for l in DESTINATAIRE[:1] + DESTINATAIRE[3:]:
        f.texte(x, y, l, 10)
        y += mm(4.5)
    return (0, y0, f.larg, f.haut)


def entete_facture(f: Feuille, emetteur: list[str], lieu_date: str, titre: str, concerne: str) -> float:
    y = mm(14)
    for i, l in enumerate(emetteur):
        f.texte(mm(20), y, l, 13 if i == 0 else 8.5, "sans-gras" if i == 0 else "sans")
        y += mm(7) if i == 0 else mm(4.2)
    y = mm(48)
    for l in DESTINATAIRE:
        f.texte(mm(118), y, l, 10)
        y += mm(5)
    y = mm(80)
    f.texte(mm(20), y, lieu_date, 10)
    y += mm(10)
    f.texte(mm(20), y, titre, 13, "sans-gras")
    y += mm(8)
    f.texte(mm(20), y, concerne, 10)
    return y + mm(12)


def table_facture(f: Feuille, y: float, entetes: list[str], lignes: list[list[str]], xs=(20, 128, 158, 190)) -> float:
    """Tableau à 4 colonnes : désignation (gauche) puis 3 colonnes alignées à droite."""
    for i, (x, e) in enumerate(zip(xs, entetes)):
        f.texte(mm(x), y, e, 9, "sans-gras", "g" if i == 0 else "d")
    y += mm(6)
    f.trait(mm(20), y, mm(190), y, ep=2)
    y += mm(3)
    for l in lignes:
        for i, (x, c) in enumerate(zip(xs, l)):
            if c:
                f.texte(mm(x), y, c, 10, "sans", "g" if i == 0 else "d")
        y += mm(6.5)
    f.trait(mm(20), y, mm(190), y, ep=2)
    return y + mm(3)


def facture_simple(emetteur: list[str], lieu_date: str, titre: str, concerne: str, lignes: list, total_lib: str,
                   pied: list[str], qr: bool, rng: random.Random, entetes=("Désignation", "Quantité", "Prix unit.", "Montant CHF"),
                   tva: str = "") -> tuple[Feuille, float, Optional[tuple]]:
    """Facture d'une page. `lignes` : [(désignation, qté, prix)] ou [(désignation, None, montant)]."""
    f = Feuille.a4()
    y = entete_facture(f, emetteur, lieu_date, titre, concerne)
    total = 0.0
    rows = []
    for lib, q, u in lignes:
        if q is None:
            total += u
            rows.append([lib, "", "", _fm(u)])
        else:
            total += q * u
            rows.append([lib, str(q), _f(u), _fm(q * u)])
    total = round(total, 2)
    y = table_facture(f, y, list(entetes), rows)
    y += mm(2)
    f.texte(mm(128), y, total_lib, 10.5, "sans-gras", "d")
    f.texte(mm(190), y, _fm(total), 10.5, "sans-gras", "d")
    y += mm(7)
    if tva:
        f.texte(mm(128), y, tva, 8.5, "sans", "d")
        y += mm(8)
    y += mm(4)
    for l in pied:
        f.texte(mm(20), y, l, 9)
        y += mm(5)
    zone_qr = bulletin_qr(f, total, emetteur, rng) if qr else None
    return f, total, zone_qr


# ---------------------------------------------------------------------------
# Formulaire de décompte de la commune
# ---------------------------------------------------------------------------


@dataclass
class Formulaire:
    type_activite: str  # course / camp
    activite: str
    classe: str
    responsable: str
    date_debut: str
    date_fin: str
    budget: float
    effectifs: dict  # eleves, enseignants_dgeo, enseignants_js, moniteurs_js, autres
    enseignants: str
    accompagnants_js: str = "–"
    autres_noms: str = "–"
    depenses: list = field(default_factory=list)  # (catégorie, descriptif, n° pièces, payé commune)
    manuscrit: bool = False  # effectifs écrits au stylo
    lieu_date: str = "Blonay, le 22.06.2026"


def formulaire(form: Formulaire, rng: random.Random, deux_pages: bool = False) -> list[Feuille]:
    f = Feuille.a4()
    x0 = mm(18)
    y = mm(14)
    f.texte(x0, y, "Commune de Blonay - Saint-Légier", 12, "sans-gras")
    f.texte(mm(192), y + mm(1), "Service des écoles", 9, "sans", "d")
    y += mm(10)
    f.texte(x0, y, "Formulaire de décompte camp & course pour les écoles de Blonay - St-Légier", 12.5, "sans-gras")
    y += mm(13)
    w = f.texte(x0, y, "Type d'activité :", 10)
    x = x0 + w + mm(5)
    for lib, cle in (("Course d'école", "course"), ("Camp", "camp"), ("Autre", "autre")):
        f.case(x, y + mm(0.3), mm(3.6), form.type_activite == cle, rng)
        x += mm(5.5)
        x += f.texte(x, y, lib, 10) + mm(9)
    y += mm(8)
    for lib, val in (
        ("Nom de l'activité :", form.activite),
        ("Classe(s) participante(s) :", form.classe),
        ("Responsable de l'activité et téléphone :", form.responsable),
        ("Dates : du", f"{form.date_debut} au {form.date_fin}"),
        ("Budget total accordé :", f"CHF {_fm(form.budget)}"),
    ):
        w = f.texte(x0, y, lib, 10)
        f.texte(x0 + w + mm(3), y, val, 10)
        y += mm(8)
    y += mm(3)
    f.texte(x0, y, "Nombre de participants", 10.5, "sans-gras")
    y += mm(8)
    e = form.effectifs
    acc = e["enseignants_dgeo"] + e["enseignants_js"] + e["moniteurs_js"] + e["autres"]
    rangs = [
        [(e["eleves"], "élèves"), (acc, "accompagnants"), (e["eleves"] + acc, "total participants")],
        [(e["enseignants_dgeo"], "enseignants DGEO"), (e["enseignants_js"], "enseignants avec J&S")],
        [(e["moniteurs_js"], "moniteurs J+S"), (e["autres"], "autres")],
    ]
    for i, rang in enumerate(rangs):
        x = x0
        if i == 1:
            x += f.texte(x0, y, "dont :", 10) + mm(3)
        elif i == 2:
            x = x0 + f.police_larg("dont :", 10) + mm(3)
        for val, lib in rang:
            f.cadre(x, y - mm(1), x + mm(10), y + mm(5.5), ep=3)
            if form.manuscrit:
                f.manuscrit(x + mm(1.5), y - mm(0.5), str(val), mm(5.2), rng)
            else:
                f.texte(x + mm(9), y, str(val), 10, "sans", "d")
            x += mm(12)
            x += f.texte(x, y, lib, 10) + mm(10)
        y += mm(9)
    y += mm(3)
    for lib, val in (
        ("Noms des enseignants :", form.enseignants),
        ("Noms des accompagnants J+S :", form.accompagnants_js),
        ("Noms et fonction (ex. parent) :", form.autres_noms),
    ):
        w = f.texte(x0, y, lib, 10)
        f.texte(x0 + w + mm(3), y, val, 10)
        y += mm(8)
    pages = [f]
    if deux_pages:
        f.texte(mm(105), mm(285), "1/2", 8, "sans", "c")
        f = Feuille.a4()
        pages.append(f)
        y = mm(20)
        f.texte(x0, y, "Formulaire de décompte camp & course (suite)", 11, "sans-gras")
        y += mm(12)
    else:
        y += mm(4)
    f.texte(x0, y, "Dépenses", 10.5, "sans-gras")
    y += mm(8)
    cols = [(x0, "", "g"), (mm(48), "Descriptif", "g"), (mm(100), "N° pièce", "g"), (mm(138), "Payées par l'enseignant", "d"),
            (mm(170), "Payées par la commune", "d"), (mm(194), "Coût total", "d")]
    # en-têtes en petit, sur une ligne (comme le formulaire de la commune)
    for x, lib, al in cols:
        if lib:
            f.texte(x, y, lib, 6.5, "sans-gras", al)
    y += mm(5)
    f.trait(x0, y, mm(194), y, ep=2)
    y += mm(2.5)
    total = 0.0
    for cat in ("Nourriture / boissons", "Hébergement", "Transport", "Divers"):
        rows = [d for d in form.depenses if d[0] == cat] or [(cat, "", "", None)]
        for i, (_, desc, pieces, montant) in enumerate(rows):
            if i == 0:
                f.texte(x0, y, cat, 8.5, "sans-gras")
            if desc:
                f.texte(mm(48), y, desc, 8.5)
            if pieces:
                if form.manuscrit:
                    f.manuscrit(mm(101), y - mm(0.5), pieces, mm(4), rng, note=True)
                else:
                    f.texte(mm(100), y, pieces, 8.5)
            if montant is not None:
                total += montant
                f.texte(mm(170), y, _fm(montant), 8.5, "sans", "d")
                f.texte(mm(194), y, _fm(montant), 8.5, "sans", "d")
            y += mm(6)
        f.trait(x0, y - mm(1), mm(194), y - mm(1), ep=1, couleur=(150, 150, 150))
    y += mm(1)
    f.texte(x0, y, "Total des dépenses", 9, "sans-gras")
    f.texte(mm(170), y, _fm(total), 9, "sans-gras", "d")
    f.texte(mm(194), y, _fm(total), 9, "sans-gras", "d")
    y += mm(7)
    f.texte(x0, y, "Total des recettes (participation des parents)", 9)
    y += mm(7)
    f.texte(x0, y, "Montant à rembourser par la DGEO", 9)
    y += mm(7)
    f.texte(x0, y, "Participation communale", 9)
    y += mm(11)
    w = f.texte(x0, y, "Annexes nécessaires :", 9)
    x = x0 + w + mm(4)
    for lib in ("pièces justificatives originales", "liste des participants"):
        f.case(x, y + mm(0.2), mm(3.2), True, rng)
        x += mm(5)
        x += f.texte(x, y, lib, 9) + mm(8)
    y += mm(12)
    f.texte(x0, y, f"Lieu et date : {form.lieu_date}", 9)
    w = f.texte(mm(112), y, "Signature enseignant-e :", 9)
    f.signature(mm(114) + w, y + mm(3), mm(35), rng)
    if deux_pages:
        f.texte(mm(105), mm(285), "2/2", 8, "sans", "c")
    return pages


def _police_larg(self: Feuille, s: str, taille: float, style: str = "sans") -> float:
    return police(style, taille).getlength(s)


Feuille.police_larg = _police_larg  # type: ignore[attr-defined]


# ---------------------------------------------------------------------------
# Mise en page : pièces collées sur une feuille A4, numéro écrit au stylo
# ---------------------------------------------------------------------------


def coller_numerote(page: Feuille, doc: Feuille, x_mm: float, y_mm: float, numero: str, rng: random.Random,
                    angle: float = 0.0, cercle: bool = False) -> tuple:
    """Colle `doc` et écrit son numéro au stylo dans le coin haut droit (sur la feuille)."""
    bbox = page.coller(doc, mm(x_mm), mm(y_mm), angle)
    if not numero:
        return bbox
    h = mm(rng.uniform(6, 8))
    nx = bbox[2] + mm(rng.uniform(2, 5))
    if nx + h * 0.8 * len(numero) > page.larg - mm(3):  # pas de place à droite : sur le ticket, en haut à droite
        nx = bbox[2] - mm(4) - h * 0.8 * len(numero)
    nb = page.manuscrit(nx, bbox[1] + mm(rng.uniform(0, 3)), numero, h, rng, cercle=cercle)
    return (min(bbox[0], nb[0]), min(bbox[1], nb[1]), max(bbox[2], nb[2]), max(bbox[3], nb[3]))


def numero_sur_page(page: Feuille, numero: str, rng: random.Random, coin: str = "hd") -> tuple:
    """N° de pièce écrit dans un coin d'une facture A4."""
    h = mm(rng.uniform(8, 10))
    x = page.larg - mm(30) if coin == "hd" else mm(10)
    return page.manuscrit(x, mm(rng.uniform(5, 9)), numero, h, rng, cercle=True)


PAGE_ENTIERE = (0, 0, mm(210), mm(297))


# ---------------------------------------------------------------------------
# Les dossiers
# ---------------------------------------------------------------------------

EFF = dict(eleves=0, enseignants_dgeo=0, enseignants_js=0, moniteurs_js=0, autres=0)


def _eff(**kw) -> dict:
    d = dict(EFF)
    d.update(kw)
    return d


def dossier_course_lavaux() -> DossierSynth:
    """Course d'école d'un jour, scan propre à 300 dpi : Mobilis aller-retour, musée au prix de
    groupe (facture + bulletin QR), Coop payé par carte avec son reçu de carte."""
    rng = random.Random(1)
    eff = _eff(eleves=19, enseignants_dgeo=2)
    D = DossierSynth("D1-course-lavaux", "course", "7P", "Course d'école à Lavaux", "12.06.2026", "12.06.2026", eff)
    form = Formulaire("course", D.activite, D.classe, "A. Berger, 021 000 00 00", D.date_debut, D.date_fin, 1200, eff,
                      "A. Berger, Ch. Dupraz",
                      depenses=[("Nourriture / boissons", "Pique-nique Coop", "4", 58.35),
                                ("Transport", "Mobilis aller et retour", "1-2", 184.80),
                                ("Divers", "Musée, visite guidée", "3", 210.00)])
    D.ajouter_page(formulaire(form, rng)[0])
    # page 2 : deux billets Mobilis côte à côte
    p = Feuille.a4()
    tarifs = [(1, "Prix entier", 8.40), (1, "demi-tarif", 4.20), (19, "Jeune 6-24.99", 4.20)]
    b1, v1 = billet_mobilis("Carte journalière de groupes", "12.06.2026", ("08:40", "23:59"), "70 72 74", tarifs)
    b2, v2 = billet_mobilis("Billet de groupes individuel", "12.06.2026", ("16:10", "18:10"), "70 72 74", tarifs)
    bb1 = coller_numerote(p, b1, 15, 25, "1", rng, angle=0.6)
    bb2 = coller_numerote(p, b2, 110, 30, "2", rng, angle=-0.8)
    n = D.ajouter_page(p)
    v1.numero, v2.numero = "1", "2"
    D.piece(v1, n, bb1)
    D.piece(v2, n, bb2)
    # page 3 : facture du musée au prix de groupe, avec bulletin QR
    f, total, zqr = facture_simple(
        ["Musée du Vieux-Pressoir", "Fondation du Vieux-Pressoir", "Route du Lac 8 · 1098 Epesses", "info@vieux-pressoir.example"],
        "Epesses, le 15.06.2026", "FACTURE N° 296-868", "Concerne : visite de la classe 7P du 12.06.2026",
        [("Visite guidée pour groupe scolaire, forfait", None, 150.00),
         ("Entrées classe (19 élèves et 2 accompagnants), forfait groupe", None, 60.00)],
        "Total CHF", ["Payable jusqu'au 15.07.2026, net.", "Avec nos remerciements."], True, rng,
        entetes=("Désignation", "", "", "Montant CHF"))
    zn = numero_sur_page(f, "3", rng)
    n = D.ajouter_page(f)
    D.piece(PieceVraie("Musée du Vieux-Pressoir (prix de groupe)", "facture", total, rubrique="Activité", numero="3"), n, (0, 0, f.larg, zqr[1]))
    D.piece(PieceVraie("Récépissé du musée", "recepisse", total, compte=False), n, zqr)
    # page 4 : ticket Coop payé par carte, et le reçu de carte agrafé à côté
    p = Feuille.a4()
    tc, vc = ticket_coop("Saint-Légier", "12.06.2026", [
        ("Pain paysan", 3, 3.20), ("Gruyère doux 250g", 2, 5.95), ("Jambon cuit", 2, 6.50),
        ("Prix Garantie Eau 1.5l", 6, 0.55), ("Pommes Gala 1kg", 2, 3.95), ("Chips nature", 3, 2.90),
        ("Thé froid citron 1.5l", 3, 1.95)], carte=True)
    vc.total = round(vc.total, 2)
    rc, vr = recu_carte("Coop Saint-Légier", "1806 St-Légier", "12.06.2026", vc.total)
    bc = coller_numerote(p, tc, 20, 20, "4", rng, angle=0.4)
    br = coller_numerote(p, rc, 120, 25, "", rng, angle=-1.0)
    n = D.ajouter_page(p)
    vc.numero = "4"
    D.piece(vc, n, bc)
    D.piece(vr, n, br)
    return D


def dossier_camp_leysin() -> DossierSynth:
    """Camp de 5 jours : facture de car, facture d'auberge sur deux pages avec bulletin QR,
    facture de cuisinière, tickets Migros et Coop (page tournée de 90°), page blanche, forfaits de ski.
    Quelques pages penchées de 2°."""
    rng = random.Random(2)
    eff = _eff(eleves=22, enseignants_dgeo=2, moniteurs_js=1, autres=1)
    D = DossierSynth("D2-camp-leysin", "camp", "8P", "Camp de ski à Leysin", "11.05.2026", "15.05.2026", eff)
    form = Formulaire("camp", D.activite, D.classe, "Ch. Dupraz, 021 000 00 01", D.date_debut, D.date_fin, 9000, eff,
                      "Ch. Dupraz, A. Berger", accompagnants_js="T. Morel", autres_noms="L. Duvernay (parent)",
                      depenses=[("Nourriture / boissons", "Cuisinière", "3", 845.00),
                                ("Nourriture / boissons", "Courses Migros et Coop", "4-5", 0.0),
                                ("Hébergement", "Auberge de jeunesse", "2", 0.0),
                                ("Transport", "Car aller et retour", "1", 1230.00),
                                ("Divers", "Forfaits de ski", "6", 0.0)])
    D.ajouter_page(formulaire(form, rng)[0])
    # facture du car (penchée)
    f, total, zqr = facture_simple(
        ["Cars du Haut-Lac SA", "Excursions et transports scolaires", "Z.I. En Bergère 4 · 1844 Villeneuve"],
        "Villeneuve, le 18.05.2026", "FACTURE N° 26-1187", "Transport en autocar Blonay – Leysin et retour (camp 8P)",
        [("Car 35 places, aller le 11.05.2026, forfait", None, 575.00), ("Car 35 places, retour le 15.05.2026, forfait", None, 575.00),
         ("Supplément attente chauffeur", None, 80.00)],
        "Total TTC CHF", ["TVA 8.1% incluse. Payable à 30 jours net.", "Nous vous remercions de votre confiance."], True, rng,
        entetes=("Désignation", "", "", "Montant CHF"))
    numero_sur_page(f, "1", rng)
    n = D.ajouter_page(f, penche=2.0)
    D.piece(PieceVraie("Cars du Haut-Lac (transport en car)", "facture", total, rubrique="Transport", numero="1"), n, (0, 0, f.larg, zqr[1]))
    D.piece(PieceVraie("Récépissé du car", "recepisse", total, compte=False), n, zqr)
    # facture de l'auberge sur deux pages
    em = ["Auberge de jeunesse Les Mélèzes", "Route de la Cergnaz 12 · 1854 Leysin", "Tél. 024 000 00 00"]
    lignes1 = [("Nuitées élèves (4 nuits)", 88, 32.00), ("Nuitées accompagnants (4 nuits)", 16, 38.00), ("Taxe de séjour", 104, 1.20),
               ("Location des draps", 26, 5.00)]
    lignes2 = [("Pension complète élèves", 88, 24.00), ("Pension complète accompagnants", 16, 28.00), ("Pique-nique du dernier jour", 26, 9.50)]
    f1 = Feuille.a4()
    y = entete_facture(f1, em, "Leysin, le 16.05.2026", "FACTURE N° 2026-0412", "Concerne : camp de ski classe 8P, du 11 au 15 mai 2026")
    rows1 = [[l, str(q), _f(u), _fm(q * u)] for l, q, u in lignes1]
    report = round(sum(q * u for _, q, u in lignes1), 2)
    y = table_facture(f1, y, ["Désignation", "Quantité", "Prix unit.", "Montant CHF"], rows1)
    f1.texte(mm(128), y + mm(3), "À reporter", 10, "sans", "d")
    f1.texte(mm(190), y + mm(3), _fm(report), 10, "sans", "d")
    f1.texte(mm(105), mm(285), "Page 1/2", 8, "sans", "c")
    numero_sur_page(f1, "2", rng)
    f2 = Feuille.a4()
    f2.texte(mm(20), mm(16), "Auberge de jeunesse Les Mélèzes", 10, "sans-gras")
    f2.texte(mm(20), mm(22), "Facture N° 2026-0412 (suite)", 10)
    y = mm(34)
    f2.texte(mm(128), y, "Report", 10, "sans", "d")
    f2.texte(mm(190), y, _fm(report), 10, "sans", "d")
    y += mm(8)
    rows2 = [[l, str(q), _f(u), _fm(q * u)] for l, q, u in lignes2]
    y = table_facture(f2, y, ["Désignation", "Quantité", "Prix unit.", "Montant CHF"], rows2)
    total = round(report + sum(q * u for _, q, u in lignes2), 2)
    f2.texte(mm(128), y + mm(3), "Total TTC CHF", 10.5, "sans-gras", "d")
    f2.texte(mm(190), y + mm(3), _fm(total), 10.5, "sans-gras", "d")
    f2.texte(mm(128), y + mm(10), "TVA 3.8% (hébergement) incluse", 8.5, "sans", "d")
    f2.texte(mm(20), y + mm(20), "Payable à 30 jours. Avec nos remerciements.", 9)
    zqr = bulletin_qr(f2, total, em, rng)
    f2.texte(mm(105), zqr[1] - mm(6), "Page 2/2", 8, "sans", "c")
    f2.tampon(mm(120), mm(150), ["PAYÉ", "le 02.06.2026"], 12)
    n1 = D.ajouter_page(f1)
    n2 = D.ajouter_page(f2, penche=-1.5)
    v = PieceVraie("Auberge Les Mélèzes (facture sur 2 pages)", "facture", total, rubrique="Hébergement", numero="2")
    D.piece(v, n1, PAGE_ENTIERE)
    v.zones.append((n2, (0, 0, 1, zqr[1] / f2.haut)))
    D.piece(PieceVraie("Récépissé de l'auberge", "recepisse", total, compte=False), n2, zqr)
    # facture de la cuisinière
    f = Feuille.a4()
    y = entete_facture(f, ["S. Monod", "Chemin des Fleurs 3", "1806 Saint-Légier"], "Saint-Légier, le 16.05.2026",
                       "Facture – cuisinière du camp", "Camp de ski de la classe 8P à Leysin, du 11 au 15 mai 2026")
    f.texte(mm(20), y, "Salaire de cuisinière : 5 jours à CHF 160.00", 10)
    f.texte(mm(190), y, "CHF 800.00", 10, "sans", "d")
    y += mm(7)
    f.texte(mm(20), y, "Frais de déplacement (train Saint-Légier – Leysin)", 10)
    f.texte(mm(190), y, "CHF 45.00", 10, "sans", "d")
    y += mm(9)
    f.texte(mm(20), y, "Total à payer", 10.5, "sans-gras")
    f.texte(mm(190), y, "CHF 845.00", 10.5, "sans-gras", "d")
    y += mm(14)
    f.texte(mm(20), y, f"Merci de verser le montant sur le compte {IBAN_FICTIF}.", 10)
    f.texte(mm(20), y + mm(14), "Avec mes remerciements,", 10)
    f.signature(mm(20), y + mm(26), mm(40), rng)
    numero_sur_page(f, "3", rng)
    n = D.ajouter_page(f, bruit=6)
    D.piece(PieceVraie("Cuisinière S. Monod", "facture", 845.00, rubrique="Cuisinière", numero="3"), n, PAGE_ENTIERE)
    # Migros + Coop côte à côte, page scannée de travers (90°)
    p = Feuille.a4()
    tm, vm = ticket_migros("Aigle", "11.05.2026", [("Pain mi-blanc 500g", 4, 2.40), ("M-Budget Eau minérale 6x1.5l", 3, 3.30),
                                                  ("Pâtes Spaghetti 1kg", 5, 2.10), ("Sauce tomate", 6, 1.85), ("Fromage râpé", 3, 3.60),
                                                  ("Bananes 1kg", 3, 2.95), ("Lait UHT 1l", 8, 1.45)])
    tc, vc = ticket_coop("Leysin", "13.05.2026", [("Riz long grain 1kg", 3, 2.95), ("Saucisses de veau", 6, 4.20), ("Carottes 1kg", 2, 2.10),
                                                 ("Yogourt nature", 12, 0.65), ("Chocolat au lait", 4, 2.30)], carte=False)
    bm = coller_numerote(p, tm, 15, 20, "4", rng, angle=0.5)
    bc = coller_numerote(p, tc, 112, 22, "5", rng, angle=-0.4)
    n = D.ajouter_page(p, rotation=90)
    vm.numero, vc.numero = "4", "5"
    D.piece(vm, n, bm)
    D.piece(vc, n, bc)
    # page blanche (verso scanné)
    D.ajouter_page(Feuille.a4(), bruit=8, ombre=True)
    # forfaits de ski
    p = Feuille.a4()
    bs, vs = billet_remontees("Télé-Mayen SA", "12.05.2026", [(22, "Enfant 6-15 ans", 18.00), (4, "Adulte", 32.00)])
    b = coller_numerote(p, bs, 30, 30, "6", rng, angle=1.2)
    n = D.ajouter_page(p, penche=-2.0)
    vs.numero = "6"
    D.piece(vs, n, b)
    return D


def dossier_course_evian() -> DossierSynth:
    """Course en France, scan à 200 dpi bruité : bateau CGN, restaurant payé en EUR avec reçu de
    carte et conversion (page à l'envers), retour en Mobilis."""
    rng = random.Random(3)
    eff = _eff(eleves=20, enseignants_dgeo=2, autres=1)
    D = DossierSynth("D3-course-evian", "course", "6P", "Course d'école à Évian", "18.06.2026", "18.06.2026", eff)
    form = Formulaire("course", D.activite, D.classe, "T. Morel, 021 000 00 02", D.date_debut, D.date_fin, 1500, eff,
                      "T. Morel, S. Monod", autres_noms="L. Duvernay (parent)",
                      depenses=[("Nourriture / boissons", "Restaurant à Évian (EUR)", "2", 276.05),
                                ("Transport", "Bateau CGN et Mobilis", "1, 3-4", 0.0)])
    D.ajouter_page(formulaire(form, rng)[0], dpi=200, bruit=5)
    p = Feuille.a4()
    bg, vg = billet_cgn("Vevey-Marché – Évian-les-Bains et retour", "18.06.2026",
                        [(20, "Enfant 6-16", 13.00), (2, "Adulte demi-tarif", 26.00), (1, "Adulte plein tarif", 52.00)])
    b = coller_numerote(p, bg, 25, 30, "1", rng, angle=-0.7)
    n = D.ajouter_page(p, dpi=200, bruit=5)
    vg.numero = "1"
    D.piece(vg, n, b)
    # restaurant en EUR + reçu de carte avec le taux, page scannée à l'envers
    p = Feuille.a4()
    taux = 0.9415
    te, ve = ticket_eur_restaurant("Brasserie du Quai", "74500 Évian-les-Bains", "18.06.2026",
                                   [(20, "Menu enfant", 9.50), (3, "Formule midi", 16.90), (23, "Eau minérale", 2.10), (3, "Café", 2.20)])
    rc, vr = recu_carte_change("BRASSERIE DU QUAI", "EVIAN", "18.06.26", ve.total, taux)
    be = coller_numerote(p, te, 20, 25, "2", rng, angle=0.8)
    br = coller_numerote(p, rc, 118, 30, "", rng, angle=-0.6)
    n = D.ajouter_page(p, rotation=180, dpi=200, bruit=5)
    ve.numero, ve.taux = "2", taux
    D.piece(ve, n, be)
    D.piece(vr, n, br)
    # retour en Mobilis : deux billets
    p = Feuille.a4()
    t3, v3 = billet_mobilis("Billet de groupes individuel", "18.06.2026", ("16:52", "18:52"), "70 71", [(1, "Prix entier", 3.60), (1, "demi-tarif", 1.80), (21, "Jeune 6-24.99", 1.80)], encre=ENCRE_PALE)
    t4, v4 = billet_mobilis("Billet de groupes individuel", "18.06.2026", ("17:20", "19:20"), "71 72", [(2, "demi-tarif", 2.10), (21, "Jeune 6-24.99", 2.10)], encre=ENCRE_PALE)
    b3 = coller_numerote(p, t3, 18, 22, "3", rng, angle=-0.5)
    b4 = coller_numerote(p, t4, 112, 26, "4", rng, angle=0.9)
    n = D.ajouter_page(p, dpi=200, bruit=5)
    v3.numero, v4.numero = "3", "4"
    D.piece(v3, n, b3)
    D.piece(v4, n, b4)
    return D


def dossier_course_rochers() -> DossierSynth:
    """Course d'un jour, formulaire rempli au stylo, scan bruité et penché de 3° : MOB, restaurant
    (TVA et pourboire), grille de quatre billets Mobilis numérotés par colonne, théâtre avec invités."""
    rng = random.Random(4)
    eff = _eff(eleves=24, enseignants_dgeo=1, enseignants_js=1, autres=1)
    D = DossierSynth("D4-course-rochers", "course", "5P-6P", "Course aux Rochers-de-Naye", "05.06.2026", "05.06.2026", eff)
    form = Formulaire("course", D.activite, D.classe, "L. Duvernay, 021 000 00 03", D.date_debut, D.date_fin, 1800, eff,
                      "L. Duvernay, Ch. Dupraz", autres_noms="S. Monod (parent)", manuscrit=True,
                      depenses=[("Nourriture / boissons", "Restaurant", "2", 0.0), ("Transport", "MOB, Mobilis", "1, 3-6", 0.0),
                                ("Divers", "Théâtre", "7", 0.0)])
    D.ajouter_page(formulaire(form, rng)[0], bruit=9, penche=0.8)
    p = Feuille.a4()
    bm, vm = billet_mob_groupe("Montreux - Rochers-de-Naye", "05.06.2026",
                               [(24, "Elèves", 9.00), (2, "Enseignants", 26.00), (1, "Accompagnateur", 26.00)])
    b = coller_numerote(p, bm, 30, 25, "1", rng, angle=0.7)
    n = D.ajouter_page(p, bruit=9)
    vm.numero = "1"
    D.piece(vm, n, b)
    p = Feuille.a4()
    tr, vr = ticket_restaurant("Café-Restaurant du Vieux-Port", "Place du Port 2, 1820 Montreux", "05.06.2026",
                               [(24, "Menu enfant", 14.50), (3, "Plat du jour", 21.00), (27, "Sirop maison", 3.20), (3, "Café", 4.20)], pourboire=6.40)
    b = coller_numerote(p, tr, 40, 30, "2", rng, angle=-0.5)
    n = D.ajouter_page(p, bruit=9, penche=3.0)
    vr.numero = "2"
    D.piece(vr, n, b)
    # quatre billets Mobilis en grille, numérotés par colonne (3 et 4 à gauche, 5 et 6 à droite)
    p = Feuille.a4()
    tarifs = [[(3, "Prix entier", 2.80), (24, "Jeune 6-24.99", 1.70)], [(3, "Prix entier", 2.80), (24, "Jeune 6-24.99", 1.70)],
              [(2, "Prix entier", 4.20), (1, "demi-tarif", 2.10), (24, "Jeune 6-24.99", 2.10)], [(3, "Prix entier", 4.20), (24, "Jeune 6-24.99", 2.10)]]
    pos = [(15, 15, "3"), (15, 150, "4"), (110, 15, "5"), (110, 150, "6")]
    vs = []
    for (x, y, num), tf in zip(pos, tarifs):
        t, v = billet_mobilis("Billet de groupes individuel", "05.06.2026", ("08:12", "10:12"), "70 72", tf)
        b = coller_numerote(p, t, x, y, num, rng, angle=rng.uniform(-1, 1))
        v.numero = num
        vs.append((v, b))
    n = D.ajouter_page(p, bruit=9, penche=-1.0)
    for v, b in sorted(vs, key=lambda vb: (vb[1][1] > mm(100), vb[1][0])):  # ordre de lecture
        D.piece(v, n, b)
    # théâtre : accompagnants invités
    f, total, zqr = facture_simple(
        ["Théâtre de la Grange", "Billetterie scolaire", "Rue du Théâtre 5 · 1820 Montreux"],
        "Montreux, le 08.06.2026", "Facture n°: 10223313", "Spectacle « Le Petit Prince », représentation scolaire du 05.06.2026",
        [("ECOLES 15,- groupe", 24, 15.00), ("INVITE MEDIATION", 3, 0.00)], "Total TTC CHF",
        ["Conditions de paiement : 30 jours net."], True, rng, entetes=("Catégories", "Qté", "Prix unitaire", "Montant TTC"))
    numero_sur_page(f, "7", rng)
    n = D.ajouter_page(f, bruit=9)
    D.piece(PieceVraie("Théâtre de la Grange (invités)", "facture", total, tarifs=[("enfant", 24, 15.0), ("invite", 3, 0.0)],
                       rubrique="Activité", mode="direct", compte=False, numero="7"), n, (0, 0, f.larg, zqr[1]))
    D.piece(PieceVraie("Récépissé du théâtre", "recepisse", total, compte=False), n, zqr)
    return D


def dossier_camp_champery() -> DossierSynth:
    """Camp de 3 jours, formulaire sur deux pages, scan à 200 dpi : facture d'hôtel avec bulletin QR,
    trois quittances de patinoire du même montant, billet CFF de groupe (page tournée de 270°),
    cuisinière, Coop payé par carte avec reçu."""
    rng = random.Random(5)
    eff = _eff(eleves=20, enseignants_dgeo=2, autres=2)
    D = DossierSynth("D5-camp-champery", "camp", "7P", "Camp vert à Champéry", "20.05.2026", "22.05.2026", eff)
    form = Formulaire("camp", D.activite, D.classe, "S. Monod, 021 000 00 04", D.date_debut, D.date_fin, 6000, eff,
                      "S. Monod, T. Morel", autres_noms="L. Duvernay, A. Berger (parents)",
                      depenses=[("Hébergement", "Hôtel du Col", "1", 2112.00), ("Transport", "CFF", "5", 0.0),
                                ("Nourriture / boissons", "Cuisinière, Coop", "6-7", 0.0), ("Divers", "Patinoire", "2-4", 288.00)])
    for fp in formulaire(form, rng, deux_pages=True):
        D.ajouter_page(fp, dpi=200)
    f, total, zqr = facture_simple(
        ["Hôtel du Col", "Hôtel · Dortoirs · Restaurant", "Route du Col 21 · 1874 Champéry"],
        "Champéry, le 23.05.2026", "Facture N° H-2026-0533", "Séjour de la classe 7P, du 20 au 22 mai 2026",
        [("Nuitées en dortoir élèves (2 nuits)", 40, 28.00), ("Chambres accompagnants 2 nuits", 8, 55.00),
         ("Petit-déjeuner", 48, 9.00), ("Taxe de séjour", 48, 2.50)],
        "Total CHF", ["TVA 3.8% incluse. Payable dans les 30 jours.", "Nous vous remercions de votre séjour."], True, rng)
    numero_sur_page(f, "1", rng)
    n = D.ajouter_page(f, dpi=200)
    D.piece(PieceVraie("Hôtel du Col", "facture", total, rubrique="Hébergement", numero="1"), n, (0, 0, f.larg, zqr[1]))
    D.piece(PieceVraie("Récépissé de l'hôtel", "recepisse", total, compte=False), n, zqr)
    p = Feuille.a4()
    for i, (y, num) in enumerate(((20, "2"), (95, "3"), (170, "4"))):
        q, v = quittance("Patinoire du Vallon", f"10{i + 4}", f"{20 + i}.05.2026", "Entrée groupe et location de patins", 96.00)
        b = coller_numerote(p, q, 30, y, num, rng, angle=rng.uniform(-0.8, 0.8))
        v.numero = num
        if i == 0:
            n = D.ajouter_page(p, dpi=200)
        D.piece(v, n, b)
    p = Feuille.a4()
    bt, vt = billet_cff_groupe("Blonay", "Champéry", "20.05.2026",
                               [(20, "Enfant 6-16 ans", 12.40), (2, "Adulte demi-tarif", 24.80), (2, "Adulte plein tarif", 49.60)])
    b = coller_numerote(p, bt, 25, 40, "5", rng, angle=0.4)
    n = D.ajouter_page(p, dpi=200, rotation=270)
    vt.numero = "5"
    D.piece(vt, n, b)
    f = Feuille.a4()
    y = entete_facture(f, ["S. Monod", "Chemin des Fleurs 3", "1806 Saint-Légier"], "Saint-Légier, le 23.05.2026",
                       "Facture cuisinière", "Camp vert de la classe 7P à Champéry, du 20 au 22 mai 2026")
    f.texte(mm(20), y, "Cuisinière, 3 jours à CHF 150.00", 10)
    f.texte(mm(190), y, "CHF 450.00", 10, "sans", "d")
    y += mm(9)
    f.texte(mm(20), y, "Total", 10.5, "sans-gras")
    f.texte(mm(190), y, "CHF 450.00", 10.5, "sans-gras", "d")
    numero_sur_page(f, "6", rng)
    n = D.ajouter_page(f, dpi=200)
    D.piece(PieceVraie("Cuisinière (camp vert)", "facture", 450.00, rubrique="Cuisinière", numero="6"), n, PAGE_ENTIERE)
    p = Feuille.a4()
    tc, vc = ticket_coop("Monthey", "20.05.2026", [("Lait entier 1l", 10, 1.60), ("Céréales", 4, 4.95), ("Confiture abricots", 3, 3.40),
                                                  ("Beurre 250g", 4, 3.95), ("Pain toast", 6, 2.80), ("Jus d'orange 1l", 8, 2.15),
                                                  ("Pommes 2kg", 3, 5.90)], carte=True)
    rc, vr = recu_carte("Coop Monthey", "1870 Monthey", "20.05.2026", vc.total)
    bc = coller_numerote(p, tc, 20, 20, "7", rng, angle=-0.6)
    br = coller_numerote(p, rc, 120, 120, "", rng, angle=0.8)
    n = D.ajouter_page(p, dpi=200)
    vc.numero = "7"
    D.piece(vc, n, bc)
    D.piece(vr, n, br)
    return D


def dossier_course_quinze_pages() -> DossierSynth:
    """Course d'un jour en 15 pages (mesure du temps) : grille Mobilis, CFF, Coop et Migros,
    restaurant, musée avec bulletin QR, car, facture d'activité sur deux pages, billet de parc en EUR
    et bordereau de change, reçu de carte, MOB sur une page tournée, théâtre, pages blanches."""
    rng = random.Random(6)
    eff = _eff(eleves=24, enseignants_dgeo=3)
    D = DossierSynth("D6-course-quinze-pages", "course", "8P", "Course d'école à Yvoire", "26.06.2026", "26.06.2026", eff)
    form = Formulaire("course", D.activite, D.classe, "A. Berger, 021 000 00 05", D.date_debut, D.date_fin, 2500, eff,
                      "A. Berger, T. Morel, Ch. Dupraz", depenses=[("Transport", "Mobilis, CFF, car, MOB", "1-5, 9, 13", 0.0),
                                                                  ("Nourriture / boissons", "Coop, Migros, restaurant", "6-8, 12", 0.0),
                                                                  ("Divers", "Musée, centre sportif, parc, théâtre", "10, 11, 14, 15", 0.0)])
    D.ajouter_page(formulaire(form, rng)[0], penche=1.0)
    D.ajouter_page(Feuille.a4(), bruit=6)  # verso blanc
    p = Feuille.a4()
    pos = [(15, 15, "1"), (110, 15, "2"), (15, 150, "3"), (110, 150, "4")]
    tfs = [[(3, "Prix entier", 2.80), (24, "Jeune 6-24.99", 1.70)], [(2, "Prix entier", 2.80), (1, "demi-tarif", 1.40), (24, "Jeune 6-24.99", 1.70)],
           [(3, "Prix entier", 4.20), (24, "Jeune 6-24.99", 2.10)], [(3, "demi-tarif", 2.10), (24, "Jeune 6-24.99", 2.10)]]
    vs = []
    for (x, y, num), tf in zip(pos, tfs):
        t, v = billet_mobilis("Billet de groupes individuel", "26.06.2026", ("07:45", "09:45"), "70 72 74", tf)
        b = coller_numerote(p, t, x, y, num, rng, angle=rng.uniform(-1, 1))
        v.numero = num
        vs.append((v, b))
    n = D.ajouter_page(p)
    for v, b in vs:
        D.piece(v, n, b)
    p = Feuille.a4()
    bt, vt = billet_cff_groupe("Vevey", "Genève-Aéroport", "26.06.2026", [(24, "Enfant 6-16 ans", 11.20), (3, "Adulte demi-tarif", 22.40)])
    b = coller_numerote(p, bt, 25, 30, "5", rng)
    n = D.ajouter_page(p, penche=2.5)
    vt.numero = "5"
    D.piece(vt, n, b)
    p = Feuille.a4()
    tc, vc = ticket_coop("Vevey", "26.06.2026", [("Petits pains", 27, 0.80), ("Jambon 200g", 4, 4.50), ("Eau minérale 50cl", 27, 0.70)], carte=False)
    tm, vm = ticket_migros("Vevey", "26.06.2026", [("Pommes 1kg", 3, 3.20), ("Biscuits", 4, 2.50), ("Sirop framboise", 2, 3.90)])
    b1 = coller_numerote(p, tc, 15, 20, "6", rng, angle=0.5)
    b2 = coller_numerote(p, tm, 112, 20, "7", rng, angle=-0.6)
    n = D.ajouter_page(p, bruit=5)
    vc.numero, vm.numero = "6", "7"
    D.piece(vc, n, b1)
    D.piece(vm, n, b2)
    p = Feuille.a4()
    tr, vr = ticket_restaurant("Restaurant du Port", "Port de Nyon, 1260 Nyon", "26.06.2026",
                               [(24, "Menu enfant", 13.50), (3, "Menu du jour", 19.50), (27, "Boisson", 3.50)], pourboire=4.50, carte="Visa")
    b = coller_numerote(p, tr, 50, 30, "8", rng, angle=0.3)
    n = D.ajouter_page(p)
    vr.numero = "8"
    D.piece(vr, n, b)
    f, total, zqr = facture_simple(
        ["Cars du Haut-Lac SA", "Excursions et transports scolaires", "Z.I. En Bergère 4 · 1844 Villeneuve"],
        "Villeneuve, le 29.06.2026", "FACTURE N° 26-1402", "Transport en autocar Genève – Yvoire – Blonay du 26.06.2026",
        [("Car 50 places, journée, forfait", None, 980.00)], "Total TTC CHF", ["TVA 8.1% incluse. Payable à 30 jours net."], True, rng,
        entetes=("Désignation", "", "", "Montant CHF"))
    numero_sur_page(f, "9", rng)
    n = D.ajouter_page(f)
    D.piece(PieceVraie("Cars du Haut-Lac (journée)", "facture", total, rubrique="Transport", numero="9"), n, (0, 0, f.larg, zqr[1]))
    D.piece(PieceVraie("Récépissé du car", "recepisse", total, compte=False), n, zqr)
    f, total, zqr = facture_simple(
        ["Musée du Léman (fictif)", "Quai Louis-Bonnard 8 · 1260 Nyon"],
        "Nyon, le 30.06.2026", "FACTURE N° 2026-77", "Visite de la classe 8P du 26.06.2026",
        [("Visite guidée groupe scolaire, forfait", None, 180.00)], "Total CHF", ["Payable jusqu'au 30.07.2026."], True, rng,
        entetes=("Désignation", "", "", "Montant CHF"))
    numero_sur_page(f, "10", rng)
    n = D.ajouter_page(f, penche=-2.0)
    D.piece(PieceVraie("Musée du Léman (forfait groupe)", "facture", total, rubrique="Activité", numero="10"), n, (0, 0, f.larg, zqr[1]))
    D.piece(PieceVraie("Récépissé du musée", "recepisse", total, compte=False), n, zqr)
    # facture d'activité sur deux pages (la seconde ne porte que la fin et le total)
    em = ["Centre sportif des Rives", "Allée des Sports 1 · 1260 Nyon"]
    f1 = Feuille.a4()
    y = entete_facture(f1, em, "Nyon, le 30.06.2026", "Facture N° CS-4410", "Journée sportive de la classe 8P, 26.06.2026")
    lignes1 = [("Location de la salle, demi-journée", None, 240.00), ("Initiation à l'escalade, moniteurs", None, 360.00)]
    lignes2 = [("Location du matériel", None, 90.00), ("Nettoyage", None, 40.00)]
    y = table_facture(f1, y, ["Désignation", "", "", "Montant CHF"], [[l, "", "", _fm(u)] for l, _, u in lignes1])
    report = sum(u for _, _, u in lignes1)
    f1.texte(mm(128), y + mm(3), "À reporter", 10, "sans", "d")
    f1.texte(mm(190), y + mm(3), _fm(report), 10, "sans", "d")
    f1.texte(mm(105), mm(285), "Page 1/2", 8, "sans", "c")
    numero_sur_page(f1, "11", rng)
    f2 = Feuille.a4()
    f2.texte(mm(20), mm(18), "Centre sportif des Rives – Facture N° CS-4410", 10)
    y = table_facture(f2, mm(30), ["Désignation", "", "", "Montant CHF"], [["Report", "", "", _fm(report)]] + [[l, "", "", _fm(u)] for l, _, u in lignes2])
    total = report + sum(u for _, _, u in lignes2)
    f2.texte(mm(128), y + mm(3), "Total CHF", 10.5, "sans-gras", "d")
    f2.texte(mm(190), y + mm(3), _fm(total), 10.5, "sans-gras", "d")
    f2.texte(mm(20), y + mm(15), "Payable à 30 jours net. Avec nos remerciements.", 9)
    f2.texte(mm(105), mm(285), "Page 2/2", 8, "sans", "c")
    n1 = D.ajouter_page(f1)
    n2 = D.ajouter_page(f2)
    v = PieceVraie("Centre sportif (facture sur 2 pages)", "facture", total, rubrique="Activité", numero="11")
    D.piece(v, n1, PAGE_ENTIERE)
    v.zones.append((n2, (0, 0, 1, 1)))
    # page 12 : petit achat au kiosque (numéro 12) et son reçu de carte
    p2 = Feuille.a4()
    tk = Ticket(64, "mono", 8)
    tk.ligne(c="Kiosque de la Gare", taille=9.5, gras=True)
    tk.ligne(c="1800 Vevey", taille=7)
    tk.saut(1)
    tk.ligne(g="Glaces", d="27 x 2.50")
    tk.ligne(g="Total CHF", d="67.50", gras=True)
    tk.ligne(g="TVA 8.1% incl.  Merci de votre visite", taille=6.5)
    tkf = tk.fin()
    rc, vrc = recu_carte("Kiosque de la Gare", "1800 Vevey", "26.06.2026", 67.50)
    bk = coller_numerote(p2, tkf, 20, 30, "12", rng)
    brc = coller_numerote(p2, rc, 110, 30, "", rng, angle=0.7)
    n = D.ajouter_page(p2, bruit=4)
    D.piece(PieceVraie("Kiosque de la Gare (glaces)", "billet", 67.50, rubrique="Nourriture", numero="12"), n, bk)
    D.piece(vrc, n, brc)
    # MOB sur une page tournée
    p3 = Feuille.a4()
    bm, vm = billet_mob_groupe("Montreux - Chamby", "26.06.2026", [(24, "Elèves", 4.60), (3, "Enseignants", 9.20)])
    b = coller_numerote(p3, bm, 40, 40, "13", rng, angle=0.5)
    n = D.ajouter_page(p3, rotation=90)
    vm.numero = "13"
    D.piece(vm, n, b)
    # parc en EUR + bordereau de change
    p = Feuille.a4()
    taux = 0.9480
    tp, vp = ticket_eur_parc("Jardin des Cinq Sens", "26.06.2026", [(24, "Enfant", 6.00), (3, "Adulte", 9.50)])
    bdc, vbdc = bordereau_change("25.06.2026", 300.00, taux)
    b1 = coller_numerote(p, tp, 20, 25, "14", rng, angle=-0.5)
    b2 = coller_numerote(p, bdc, 115, 30, "", rng, angle=0.6)
    n = D.ajouter_page(p)
    vp.numero, vp.taux = "14", taux
    D.piece(vp, n, b1)
    D.piece(vbdc, n, b2)
    f, total, zqr = facture_simple(
        ["Théâtre de la Grange", "Billetterie scolaire", "Rue du Théâtre 5 · 1820 Montreux"],
        "Montreux, le 29.06.2026", "Facture n°: 10224001", "Représentation scolaire du 26.06.2026",
        [("ECOLES 15,- groupe", 24, 15.00), ("INVITE MEDIATION", 3, 0.00)], "Total TTC CHF",
        ["Conditions de paiement : 30 jours net."], True, rng, entetes=("Catégories", "Qté", "Prix unitaire", "Montant TTC"))
    numero_sur_page(f, "15", rng)
    n = D.ajouter_page(f)
    D.piece(PieceVraie("Théâtre de la Grange (invités)", "facture", total, tarifs=[("enfant", 24, 15.0), ("invite", 3, 0.0)],
                       rubrique="Activité", mode="direct", compte=False, numero="15"), n, (0, 0, f.larg, zqr[1]))
    D.piece(PieceVraie("Récépissé du théâtre", "recepisse", total, compte=False), n, zqr)
    D.ajouter_page(Feuille.a4(), bruit=5)  # verso blanc en fin de dossier : 15 pages
    return D


DOSSIERS = [dossier_course_lavaux, dossier_camp_leysin, dossier_course_evian, dossier_course_rochers,
            dossier_camp_champery, dossier_course_quinze_pages]


def tous_les_dossiers() -> list[DossierSynth]:
    out = []
    for fn in DOSSIERS:
        d = fn()
        d.pieces.sort(key=lambda p: (p.zones[0][0], p.zones[0][1][1] > 0.45 and p.zones[0][1][3] - p.zones[0][1][1] < 0.6, p.zones[0][1][0]))
        out.append(d)
    return out


# ---------------------------------------------------------------------------
# Scan : défauts du scanner, puis PDF d'images (sans couche texte)
# ---------------------------------------------------------------------------


def scanner(page: PageScan, rng: random.Random) -> Image.Image:
    img = page.feuille.img.copy()
    if page.ombre:
        d = ImageDraw.Draw(img)
        d.rectangle([img.width - mm(6), 0, img.width, img.height], fill=(120, 120, 120))
    # grain du papier, poussières
    if page.bruit:
        bruit = Image.effect_noise(img.size, page.bruit).convert("RGB")
        img = ImageChops.add(img, bruit, scale=1.0, offset=-128)
        d = ImageDraw.Draw(img)
        for _ in range(int(page.bruit * 40)):
            x, y = rng.uniform(0, img.width), rng.uniform(0, img.height)
            r = rng.uniform(1, 3.5)
            d.ellipse([x - r, y - r, x + r, y + r], fill=(60, 60, 60))
    if page.penche:
        img = img.rotate(page.penche, resample=Image.BICUBIC, expand=False, fillcolor=(250, 250, 250))
    img = img.filter(ImageFilter.GaussianBlur(0.6))
    if page.dpi != DPI:
        img = img.resize((round(img.width * page.dpi / DPI), round(img.height * page.dpi / DPI)), Image.LANCZOS)
    if page.rotation:
        img = img.rotate(-page.rotation, expand=True)
    return img


def ecrire_pdf(dossier: DossierSynth, chemin: Path) -> Path:
    import pymupdf

    rng = random.Random(hash(dossier.nom) & 0xFFFF)
    doc = pymupdf.open()
    for page in dossier.pages:
        img = scanner(page, rng)
        buf = io.BytesIO()
        img.save(buf, "JPEG", quality=72)
        w_pt, h_pt = img.width / page.dpi * 72, img.height / page.dpi * 72
        pg = doc.new_page(width=w_pt, height=h_pt)
        pg.insert_image(pg.rect, stream=buf.getvalue())
    chemin.parent.mkdir(parents=True, exist_ok=True)
    doc.save(str(chemin), deflate=True)
    doc.close()
    return chemin


def pages_sans_ocr(dossier: DossierSynth, dossier_images: Optional[Path] = None):
    """Pages telles qu'un OCR parfait les rendrait (mots exacts, page droite, 300 dpi).

    Sans `dossier_images`, les pages n'ont pas d'image : rien n'est relu par Tesseract."""
    from decompte.models import PageData, Word

    pages = []
    for i, page in enumerate(dossier.pages, start=1):
        f = page.feuille
        image = ""
        if dossier_images is not None:
            dossier_images.mkdir(parents=True, exist_ok=True)
            image = str(dossier_images / f"page-{i}.jpg")
            f.img.save(image, "JPEG", quality=80)
        words = [Word(x0=m.x0, y0=m.y0, x1=m.x1, y1=m.y1, text=m.text, conf=95.0) for m in f.mots]
        pages.append(PageData(number=i, width=f.larg, height=f.haut, words=words, image=image, source="tesseract",
                              kind="pieces" if words else "empty"))
    return pages


def main(argv: list[str]) -> int:
    out = Path(argv[1] if len(argv) > 1 else "corpus")
    out.mkdir(parents=True, exist_ok=True)
    verite = {}
    for d in tous_les_dossiers():
        ecrire_pdf(d, out / f"{d.nom}.pdf")
        verite[d.nom] = d.verite()
        print(f"{d.nom}: {len(d.pages)} pages, {sum(1 for p in d.pieces if p.justificatif)} justificatifs")
    (out / "verite.json").write_text(json.dumps(verite, ensure_ascii=False, indent=1), encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
