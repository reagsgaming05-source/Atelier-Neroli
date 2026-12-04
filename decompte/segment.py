"""Découpage d'une page en lignes de texte puis en blocs (pièces candidates).

Plusieurs tickets sont souvent collés sur une même feuille A4 (grille 2×2, rangée de 3…).
Algorithme :
1. Découpage XY récursif sur les mots : on coupe aux bandes vides verticales
   (colonnes) puis horizontales, ce qui isole chaque ticket — mais coupe aussi
   parfois un ticket en deux (grand blanc entre les tarifs et le total).
2. Fusion : une région qui ne commence pas par un en-tête de pièce (mot-clé connu
   ou en-tête répété sur la page, ex. « Mobilis » ×4) est rattachée à la région
   située juste au-dessus dans la même colonne.
3. Les régions sans aucun montant (adresse, numéro manuscrit…) sont rattachées
   à leur voisine.
"""
from __future__ import annotations

import re
import statistics

from .models import BBox, Block, Line, PageData, Word
from .textutils import AMOUNT_RE, normalize, recoller_decimales

# En-têtes typiques de début de pièce (normalisés : minuscules, sans accents)
HEADER_KEYWORDS = [
    "mobilis", "cff", "sbb", "ffs", "mob ", "tpg", "tl ", "vmcv", "cgn", "postauto", "carpostal",
    "billet", "ticket", "fahrkarte", "tageskarte", "carte journaliere", "carte journaliere",
    "facture", "rechnung", "invoice", "fattura", "quittance", "recu", "receipt", "kassenbon",
    "recepisse", "empfangsschein", "section paiement", "zahlteil", "bulletin de versement",
    "coop", "migros", "denner", "aldi", "lidl", "landi", "volg", "manor",
]
RECEIPT_SPLIT_KEYWORDS = ["recepisse", "empfangsschein", "section paiement", "zahlteil", "ricevuta"]

MIN_COLUMN_WIDTH_RATIO = 0.22  # une colonne doit faire ≥ 22 % de la largeur de la région
NUMERO_SEUL_RE = re.compile(r"\W{0,2}\d{1,3}\W{0,2}")  # « 3 », « (12) » : n° de pièce écrit à la main
MAX_VERTICAL_MERGE_FACTOR = 24.0  # blanc maximal (en hauteurs de mot) pour rattacher un bas de pièce


# ---------------------------------------------------------------------------
# Lignes
# ---------------------------------------------------------------------------


def median_height(words: list[Word]) -> float:
    hs = [w.h for w in words if w.h > 0]
    if not hs:
        return 20.0
    return float(statistics.median(hs))


def _overlap_x(a: Word, b: Word) -> float:
    inter = min(a.x1, b.x1) - max(a.x0, b.x0)
    if inter <= 0:
        return 0.0
    return inter / max(1.0, min(a.x1 - a.x0, b.x1 - b.x0))


def build_lines(words: list[Word], y_tol: float | None = None) -> list[Line]:
    """Regroupe les mots dont les centres verticaux sont proches, triés de gauche à droite."""
    if not words:
        return []
    h = median_height(words)
    tol = y_tol if y_tol is not None else 0.55 * h
    lines: list[list[Word]] = []
    for w in sorted(words, key=lambda w: (w.cy, w.x0)):
        placed = False
        for line in lines:
            ref = statistics.mean(x.cy for x in line)
            if abs(w.cy - ref) <= tol and not any(_overlap_x(w, x) > 0.5 for x in line):
                line.append(w)
                placed = True
                break
        if not placed:
            lines.append([w])
    out: list[Line] = []
    for line in lines:
        line.sort(key=lambda w: w.x0)
        out.append(
            Line(
                words=line,
                text=" ".join(w.text for w in line),
                x0=min(w.x0 for w in line),
                y0=min(w.y0 for w in line),
                x1=max(w.x1 for w in line),
                y1=max(w.y1 for w in line),
            )
        )
    out.sort(key=lambda l: (l.y0, l.x0))
    return out


# ---------------------------------------------------------------------------
# Découpage XY
# ---------------------------------------------------------------------------


def _full_extent_gaps(intervals: list[tuple[float, float]], min_gap: float) -> list[tuple[float, float]]:
    """Intervalles vides entre des segments 1-D (union), de largeur ≥ min_gap."""
    if not intervals:
        return []
    ivs = sorted(intervals)
    merged = [list(ivs[0])]
    for a, b in ivs[1:]:
        if a <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], b)
        else:
            merged.append([a, b])
    return [(a1, b0) for (a0, a1), (b0, b1) in zip(merged, merged[1:]) if b0 - a1 >= min_gap]


def _split_at(words: list[Word], gaps: list[tuple[float, float]], axis: int) -> list[list[Word]]:
    cuts = sorted((g[0] + g[1]) / 2 for g in gaps)
    parts: list[list[Word]] = [[] for _ in range(len(cuts) + 1)]
    for w in words:
        c = w.cx if axis == 0 else w.cy
        parts[sum(1 for cut in cuts if c > cut)].append(w)
    return [p for p in parts if p]


def _bbox_words(words: list[Word]) -> BBox:
    return (min(w.x0 for w in words), min(w.y0 for w in words), max(w.x1 for w in words), max(w.y1 for w in words))


def _absorber_etroites(parts: list[list[Word]], width: float) -> list[list[Word]]:
    """Un n° de pièce écrit à la main entre deux tickets collés côte à côte forme à lui seul une
    « colonne » étroite. La règle qui refuse les colonnes étroites (pour ne pas séparer une colonne
    de prix) refusait alors toute la découpe : les deux tickets ne faisaient qu'une pièce. Une partie
    étroite de trois mots au plus rejoint sa voisine la plus proche."""
    def large(p: list[Word]) -> bool:
        b = _bbox_words(p)
        return (b[2] - b[0]) >= MIN_COLUMN_WIDTH_RATIO * width or len(p) > 3

    larges = [p for p in parts if large(p)]
    if len(larges) < 2 or len(larges) == len(parts):
        return parts
    out = [list(p) for p in larges]
    for p in parts:
        if large(p):
            continue
        b = _bbox_words(p)

        def dist(q: list[Word]) -> float:
            c = _bbox_words(q)
            return max(0.0, c[0] - b[2], b[0] - c[2])

        min(out, key=dist).extend(p)
    return out


def _colonne_de_prix(gauche: list[Word], droite: list[Word], h: float) -> bool:
    """La partie droite n'est que la colonne des prix de la partie gauche : ses lignes sont alignées
    à droite et chacune a sa ligne d'intitulé à gauche, à la même hauteur. Coupé là, un billet CFF
    de groupe perdait ses tarifs (« 20 Enfant 6-16 ans » à gauche, « CHF 12.40 » à droite) et passait
    en règle de trois sans rien dire. Deux tickets collés côte à côte, eux, ont chacun leur marge
    gauche (lignes alignées à gauche)."""
    lignes_d = [l for l in build_lines(droite) if not NUMERO_SEUL_RE.fullmatch(l.text)]
    lignes_g = build_lines(gauche)
    if not lignes_d or not lignes_g:
        return False

    def meme_hauteur(d: Line, g: Line) -> bool:
        # Centres proches, ou lignes qui se recouvrent : les chiffres d'une police comme Arial
        # montent plus haut que « Total » ou « Enfant », et un scan penché décale aussi un montant
        # de son intitulé. Comparer les seuls centres coupait alors un billet de sa colonne de prix.
        if abs((d.y0 + d.y1) / 2 - (g.y0 + g.y1) / 2) < 0.5 * h:
            return True
        commun = min(d.y1, g.y1) - max(d.y0, g.y0)
        return commun >= 0.4 * min(d.y1 - d.y0, g.y1 - g.y0)

    alignees = sum(1 for l in lignes_d if any(meme_hauteur(l, g) for g in lignes_g))
    if len(lignes_d) < 3:
        # « Montant reçu … CHF 96.00 » : le montant seul, à la hauteur de son intitulé
        return alignees == len(lignes_d) and sum(len(l.words) for l in lignes_d) <= 6 and any(AMOUNT_RE.search(l.text) for l in lignes_d)
    x1s = sorted(l.x1 for l in lignes_d)
    x0s = sorted(l.x0 for l in lignes_d)
    # plus de la moitié des lignes finissent au même endroit (à 1 hauteur de mot près)
    fin_commune = max(sum(1 for x in x1s if abs(x - r) < h) for r in x1s)
    debut_commun = max(sum(1 for x in x0s if abs(x - r) < h) for r in x0s)
    return alignees >= 0.7 * len(lignes_d) and fin_commune >= 0.5 * len(lignes_d) and fin_commune > debut_commun


def _sans_colonnes_de_prix(parts: list[list[Word]], h: float) -> list[list[Word]]:
    out: list[list[Word]] = []
    for p in parts:
        if out and _colonne_de_prix(out[-1], p, h):
            out[-1] = out[-1] + p
        else:
            out.append(p)
    return out


def xy_cut(words: list[Word], h: float) -> list[list[Word]]:
    if len(words) < 2:
        return [words]
    x0, y0, x1, y1 = _bbox_words(words)
    width = max(1.0, x1 - x0)
    xgaps = _full_extent_gaps([(w.x0, w.x1) for w in words], 3.0 * h)
    if xgaps:
        parts = _sans_colonnes_de_prix(_absorber_etroites(_split_at(words, xgaps, axis=0), width), h)
        # on refuse de séparer une simple colonne de prix : chaque colonne doit être large
        if len(parts) > 1 and all((_bbox_words(p)[2] - _bbox_words(p)[0]) >= MIN_COLUMN_WIDTH_RATIO * width for p in parts):
            return [r for p in parts for r in xy_cut(p, h)]
    ygaps = _full_extent_gaps([(w.y0, w.y1) for w in words], 2.5 * h)
    if ygaps:
        return [r for p in _split_at(words, ygaps, axis=1) for r in xy_cut(p, h)]
    return [words]


# ---------------------------------------------------------------------------
# Fusion des régions en pièces
# ---------------------------------------------------------------------------


def _is_header_line(text: str, repeated: set[str]) -> bool:
    n = normalize(text)
    if not n:
        return False
    # Même normalisation que _repeated_first_lines et _is_ticket_header : le numéro manuscrit au
    # bout de la ligne (« Auberge du Lac 3 ») doit être retiré avant la comparaison. Sans cela les
    # quatre reçus étaient bien comptés comme quatre en-têtes, puis fondus en une seule pièce.
    if re.sub(r"\s*\d+$", "", n) in repeated:
        return True
    n_pad = n + " "
    if any(n_pad.startswith(k) for k in HEADER_KEYWORDS):
        return True
    return any(k in n_pad for k in RECEIPT_SPLIT_KEYWORDS)


def _repeated_first_lines(firsts: list[str]) -> set[str]:
    """Premières lignes répétées sur la page (ex. « Mobilis » ×4) = en-têtes de pièces.

    Un pied de billet répété (« 2. Cl. », « CHF 73.00 ») ne compte pas : il faut une
    ligne qui commence par une lettre, contient des lettres et aucun montant."""
    counts: dict[str, int] = {}
    for f in firsts:
        f = re.sub(r"\s*\d+$", "", normalize(f))  # « Mobilis 3 » (numéro manuscrit) → « mobilis »
        if len(f) >= 3 and f[0].isalpha() and len(re.sub(r"[^a-z]", "", f)) >= 3 and not AMOUNT_RE.search(f):
            counts[f] = counts.get(f, 0) + 1
    return {f for f, n in counts.items() if n >= 2}


def _x_overlap(a: BBox, b: BBox) -> float:
    inter = min(a[2], b[2]) - max(a[0], b[0])
    if inter <= 0:
        return 0.0
    return inter / max(1.0, min(a[2] - a[0], b[2] - b[0]))


def _v_overlap(a: BBox, b: BBox) -> float:
    inter = min(a[3], b[3]) - max(a[1], b[1])
    if inter <= 0:
        return 0.0
    return inter / max(1.0, min(a[3] - a[1], b[3] - b[1]))


class _Region:
    def __init__(self, page: int, lines: list[Line]):
        self.page = page
        self.lines = lines

    @property
    def bbox(self) -> BBox:
        return (
            min(l.x0 for l in self.lines), min(l.y0 for l in self.lines),
            max(l.x1 for l in self.lines), max(l.y1 for l in self.lines),
        )

    @property
    def first_text(self) -> str:
        """Première ligne qui dit ce qu'est la pièce : le n° écrit à la main au-dessus de l'en-tête
        (« 2 », « (3) ») ne compte pas, sinon « Patinoire du Vallon » n'était plus vu comme un
        en-tête et trois quittances fondaient en une seule pièce."""
        for l in self.lines:
            if not NUMERO_SEUL_RE.fullmatch(l.text):
                return l.text
        return self.lines[0].text if self.lines else ""

    @property
    def has_amount(self) -> bool:
        return any(AMOUNT_RE.search(l.text) for l in self.lines)

    def absorb(self, other: "_Region") -> None:
        self.lines = sorted(self.lines + other.lines, key=lambda l: (l.y0, l.x0))


def _nearest_above(target: _Region, pool: list[_Region], h: float) -> _Region | None:
    tb = target.bbox
    best, best_gap = None, None
    for r in pool:
        rb = r.bbox
        if _x_overlap(rb, tb) < 0.5:
            continue
        gap = tb[1] - rb[3]
        if gap < -h or gap > MAX_VERTICAL_MERGE_FACTOR * h:
            continue
        if best_gap is None or gap < best_gap:
            best, best_gap = r, gap
    return best


def _nearest_neighbour(target: _Region, pool: list[_Region], h: float) -> _Region | None:
    tb = target.bbox
    best, best_d = None, None
    for r in pool:
        rb = r.bbox
        if _x_overlap(rb, tb) < 0.3 and _v_overlap(rb, tb) < 0.3:
            continue
        d = max(0.0, tb[1] - rb[3], rb[1] - tb[3]) + max(0.0, tb[0] - rb[2], rb[0] - tb[2])
        if d > MAX_VERTICAL_MERGE_FACTOR * h:
            continue
        if best_d is None or d < best_d:
            best, best_d = r, d
    return best


def _reading_order(regions: list[_Region]) -> list[_Region]:
    """Ordre de lecture : bandes horizontales de haut en bas, de gauche à droite dans une bande."""
    remaining = sorted(regions, key=lambda r: (r.bbox[1], r.bbox[0]))
    ordered: list[_Region] = []
    while remaining:
        head = remaining[0]
        band = [r for r in remaining if _v_overlap(r.bbox, head.bbox) > 0.3]
        band.sort(key=lambda r: r.bbox[0])
        ordered.extend(band)
        remaining = [r for r in remaining if r not in band]
    return ordered


TICKET_HEADER_KEYWORDS = [
    "mobilis", "cff", "sbb", "ffs", "mob ", "tpg", "tl ", "vmcv", "cgn", "postauto", "carpostal",
    "billet", "ticket", "fahrkarte", "tageskarte", "carte journaliere", "quittance", "recu", "receipt",
    "kassenbon", "coop", "migros", "denner", "aldi", "lidl", "landi", "volg", "manor",
]


def _is_ticket_header(text: str, repeated: set[str]) -> bool:
    n = normalize(text)
    if not n:
        return False
    if re.sub(r"\s*\d+$", "", n) in repeated:
        return True
    n_pad = n + " "
    return any(n_pad.startswith(k) for k in TICKET_HEADER_KEYWORDS)


def _is_receipt_start(text: str) -> bool:
    n = normalize(text) + " "
    return any(k in n for k in RECEIPT_SPLIT_KEYWORDS)


def _merge_regions(regions: list[_Region], repeated: set[str], h: float) -> list[_Region]:
    """Page de billets collés : chaque en-tête ouvre une pièce, le reste est rattaché au-dessus."""
    blocks: list[_Region] = []
    for r in regions:
        if not _is_header_line(r.first_text, repeated):
            above = _nearest_above(r, blocks, h)
            if above is not None:
                above.absorb(r)
                continue
        blocks.append(r)
    with_amount = [b for b in blocks if b.has_amount]
    if with_amount:
        for b in [b for b in blocks if not b.has_amount]:
            target = _nearest_neighbour(b, with_amount, h)
            if target is not None:
                target.absorb(b)
                blocks.remove(b)
            elif sum(len(l.words) for l in b.lines) < 3:
                blocks.remove(b)
    return blocks


def _single_document(page: int, regions: list[_Region]) -> list[_Region]:
    """Page d'une seule pièce (facture, lettre…) : un bloc, plus le récépissé QR séparé s'il y en a un."""
    if not regions:
        return []
    y_min = min(r.bbox[1] for r in regions)
    y_max = max(r.bbox[3] for r in regions)
    split_at = None
    for i, r in enumerate(regions):
        if _is_receipt_start(r.first_text) and r.bbox[1] > y_min + 0.4 * (y_max - y_min):
            split_at = i
            break
    if split_at is None or split_at == 0:
        return [_Region(page, sorted([l for r in regions for l in r.lines], key=lambda l: (l.y0, l.x0)))]
    head = _Region(page, sorted([l for r in regions[:split_at] for l in r.lines], key=lambda l: (l.y0, l.x0)))
    tail = _Region(page, sorted([l for r in regions[split_at:] for l in r.lines], key=lambda l: (l.y0, l.x0)))
    return [head, tail]


def _segment_column(page: int, words: list[Word], h: float, repeated: set[str]) -> list[_Region]:
    regions = [_Region(page, build_lines(ws)) for ws in xy_cut(words, h)]
    regions = _reading_order([r for r in regions if r.lines])
    n_headers = sum(1 for r in regions if _is_ticket_header(r.first_text, repeated))
    if n_headers <= 1:
        return _single_document(page, regions)
    return _merge_regions(regions, repeated, h)


def _top_columns(words: list[Word], h: float) -> list[list[Word]]:
    """Colonnes de premier niveau (bandes vides sur toute la hauteur) : pièces collées côte à côte."""
    x0, y0, x1, y1 = _bbox_words(words)
    width = max(1.0, x1 - x0)
    gaps = _full_extent_gaps([(w.x0, w.x1) for w in words], 3.0 * h)
    if not gaps:
        return [words]
    parts = _sans_colonnes_de_prix(_absorber_etroites(_split_at(words, gaps, axis=0), width), h)
    if all((_bbox_words(p)[2] - _bbox_words(p)[0]) >= MIN_COLUMN_WIDTH_RATIO * width for p in parts):
        return parts
    return [words]


def _scinder_jumeaux(b: _Region, h: float) -> list[_Region]:
    """Deux billets identiques collés côte à côte (deux cartes journalières), sous une note écrite
    à la main qui les couvre tous deux : aucune bande verticale vide ne les sépare, et ils ne
    faisaient qu'une pièce (deux « Prix entier » de trop, ou un seul billet compté). Quand le même
    en-tête de billet apparaît deux fois à la même hauteur, côte à côte, on coupe entre les deux."""
    # deux billets, donc deux totaux (« 25 Total » … « 25 Total ») ; un en-tête répété seul (« Billetterie
    # scolaire » en tête de facture et dans son bulletin QR) ne suffit pas
    if sum(1 for l in b.lines if re.search(r"\btotal\b", normalize(l.text))) < 2:
        return [b]
    entetes = [l for l in b.lines if any((re.sub(r"^\W+", "", normalize(l.text)) + " ").startswith(k) for k in TICKET_HEADER_KEYWORDS)]
    for a in entetes:
        for c in entetes:
            if c is a or c.x0 <= a.x1 or abs(c.y0 - a.y0) > 3 * h:
                continue
            if re.sub(r"^\W+", "", normalize(a.text))[:12] != re.sub(r"^\W+", "", normalize(c.text))[:12]:
                continue
            coupe = (a.x1 + c.x0) / 2
            mots = [w for l in b.lines for w in l.words]
            gauche = [w for w in mots if w.cx < coupe]
            droite = [w for w in mots if w.cx >= coupe]
            if len(gauche) >= 5 and len(droite) >= 5:
                return [_Region(b.page, build_lines(gauche)), _Region(b.page, build_lines(droite))]
    return [b]


TOTAL_TICKET_RE = re.compile(r"^\W*total\s+(?:chf|fr\.?|sfr|eur)\s*(\d[\d'’]*[.,]\d{2})\b")


def _ligne_imprimee(l: Line) -> bool:
    """Ligne vraiment imprimée, pas le bruit d'un logo ou d'un tampon (« ee ane ae ne ma »)."""
    if not l.words:
        return False
    conf = sum(w.conf for w in l.words) / len(l.words)
    return conf >= 60 and bool(re.search(r"[A-Za-zÀ-ÿ]{3,}|\d", l.text))


def _scinder_empiles(b: _Region, h: float) -> list[_Region]:
    """Deux tickets collés l'un sous l'autre dans la même colonne, sans en-tête connu (un bar à
    poke, puis une pizzeria) : ils ne faisaient qu'une pièce, au total du premier, et le second
    disparaissait. Deux lignes « Total CHF » de montants différents, séparées par un grand blanc
    (le bruit d'un logo ne compte pas) : on coupe dans ce blanc."""
    lignes = sorted(b.lines, key=lambda l: (l.y0, l.x0))
    totaux = []
    for i, l in enumerate(lignes):
        m = TOTAL_TICKET_RE.match(normalize(recoller_decimales(l.text)))
        if m:
            totaux.append((i, m.group(1)))
    for (i, a), (j, c) in zip(totaux, totaux[1:]):
        if a == c:
            continue
        solides = [k for k in range(i, j + 1) if _ligne_imprimee(lignes[k])]
        ecarts = [(lignes[k2].y0 - lignes[k1].y1, k1, k2) for k1, k2 in zip(solides, solides[1:])]
        if not ecarts:
            continue
        ecart, k1, k2 = max(ecarts)
        if ecart < 5 * h:
            continue
        coupe = (lignes[k1].y1 + lignes[k2].y0) / 2
        haut = [l for l in lignes if l.y0 < coupe]
        bas = [l for l in lignes if l.y0 >= coupe]
        if haut and bas:
            return [_Region(b.page, haut)] + _scinder_empiles(_Region(b.page, bas), h)
    return [b]


def segment_page(page: PageData) -> list[Block]:
    words = page.words
    if not words:
        return []
    h = median_height(words)
    # en-têtes répétés sur toute la page (ex. « Mobilis » ×4), calculés une fois
    all_regions = [_Region(page.number, build_lines(ws)) for ws in xy_cut(words, h)]
    repeated = _repeated_first_lines([r.first_text for r in all_regions if r.lines])
    blocks: list[_Region] = []
    for col in _top_columns(words, h):
        blocks.extend(_segment_column(page.number, col, h, repeated))
    blocks = [s for b in blocks if b.lines for s in _scinder_jumeaux(b, h)]
    blocks = _reading_order([b for b in blocks if b.lines])
    # après l'ordre de lecture : les deux tickets empilés restent dans l'ordre du papier, de haut en bas
    blocks = [s for b in blocks for s in _scinder_empiles(b, h)]
    return [Block(page=page.number, bbox=b.bbox, lines=b.lines) for b in blocks]


def page_text(page: PageData) -> str:
    return "\n".join(l.text for l in build_lines(page.words))
