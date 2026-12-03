"""Modèles de données partagés entre l'analyse, les règles, l'Excel et l'interface."""
from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, Field

# ---------------------------------------------------------------------------
# Géométrie / OCR
# ---------------------------------------------------------------------------

BBox = tuple[float, float, float, float]  # x0, y0, x1, y1 en pixels de l'image rendue


class Word(BaseModel):
    x0: float
    y0: float
    x1: float
    y1: float
    text: str
    conf: float = 100.0

    @property
    def cx(self) -> float:
        return (self.x0 + self.x1) / 2

    @property
    def cy(self) -> float:
        return (self.y0 + self.y1) / 2

    @property
    def h(self) -> float:
        return self.y1 - self.y0


class Line(BaseModel):
    """Une ligne de texte reconstruite à partir des mots alignés verticalement."""

    words: list[Word]
    text: str
    x0: float
    y0: float
    x1: float
    y1: float


class Block(BaseModel):
    """Une zone de page (candidate « pièce »)."""

    page: int  # numéro de page, base 1
    bbox: BBox
    lines: list[Line]

    @property
    def text(self) -> str:
        return "\n".join(l.text for l in self.lines)


PageKind = Literal["form", "pieces", "empty", "decompte"]


class PageData(BaseModel):
    number: int  # base 1
    width: int
    height: int
    rotation: int = 0  # rotation appliquée (degrés, sens horaire) pour redresser la page
    source: Literal["tesseract", "textlayer", "none"] = "none"
    words: list[Word] = Field(default_factory=list)
    image: str = ""  # chemin du JPEG rendu (redressé)
    kind: PageKind = "pieces"


# ---------------------------------------------------------------------------
# Pièces justificatives
# ---------------------------------------------------------------------------

FareCategory = Literal["plein", "demi", "enfant", "invite", "autre"]
Currency = Literal["CHF", "EUR"]
PieceKind = Literal["billet", "facture", "recepisse", "recu_carte", "taux_change", "autre"]
Mode = Literal["direct", "prorata"]
# Calcul d'une pièce : tarifs par personne (direct), montant partagé (prorata), ou montant entier
# (entier : une dépense des seul·e·s enseignant·e·s, « repas prof midi », voiture de camp). Une pièce
# « entier » donne une ligne en saisie directe dans l'Excel.
PieceMode = Literal["direct", "prorata", "entier"]

# La course d'école a droit à « Nourriture » comme le camp : un repas au restaurant ou de
# grosses courses pour la classe y vont, pas dans « Autre ». Le modèle n'impose rien —
# excel.py écrit le nom de la rubrique dans la colonne B, ligne par ligne.
RUBRIQUES_COURSE = ["Transport", "Activité", "Nourriture", "Autre"]
# Camp (règles confirmées) : « Cuisinier » a sa propre ligne, en règle de trois — son salaire et ses
# honoraires ; les achats de nourriture, même faits par lui, restent dans « Nourriture ». « Voiture de
# camp » : les frais de l'enseignant·e qui a pris sa propre voiture, comptés en entier, une seule par
# décompte. Ordre des lignes : celui des décomptes faits à la main.
RUBRIQUES_CAMP = ["Nourriture", "Hébergement", "Transport", "Voiture de camp", "Activité", "Autre", "Cuisinier"]
RUBRIQUE_CUISINIER = "Cuisinier"
RUBRIQUE_VOITURE = "Voiture de camp"


class FareLine(BaseModel):
    """Une ligne tarifaire par personne (ex. « 3 Prix entier CHF 2.80 »)."""

    label: str
    category: FareCategory = "autre"
    qty: int = 1
    unit_price: float = 0.0
    currency: Currency = "CHF"
    source_line: str = ""
    # Trajet de la pièce auquel appartient ce tarif. Une facture de voyage en groupe peut détailler
    # plusieurs trajets (« Tarif de groupe adultes 2 × 27.60 » à l'aller, puis au retour…) : chacun
    # est un billet, et l'on y retient jusqu'à N titré·e·s. 0 : la pièce n'est qu'un seul billet.
    trajet: int = 0

    @property
    def amount(self) -> float:
        return round(self.qty * self.unit_price, 2)


class Deduction(BaseModel):
    """Ce qu'on retire d'une pièce retenue : les entrées des seuls élèves comptées dans une facture
    (« 23 × 12 € + visite guidée 60 € »). Le décompte fait à la main l'écrit « -(12*0.9415) » à la
    fin du libellé et le soustrait dans la colonne H."""

    montant: Optional[float] = None  # dans la devise de la déduction (vide : pas encore saisi, ignorée)
    devise: Currency = "CHF"
    taux: Optional[float] = None  # EUR → CHF ; vide : le taux de la pièce, sinon celui du dossier
    motif: str = ""


class Piece(BaseModel):
    id: int  # ordre de lecture (1, 2, 3…) — proposé comme n° de pièce
    numero: str = ""  # n° de pièce affiché (modifiable)
    page: int
    bbox: BBox
    kind: PieceKind = "autre"
    vendor: str = ""
    date: Optional[str] = None
    currency: Optional[Currency] = None
    total: Optional[float] = None  # total dans la devise de la pièce
    total_chf: Optional[float] = None  # montant CHF trouvé sur la pièce (si EUR)
    rate: Optional[float] = None  # taux EUR→CHF trouvé sur la pièce
    fares: list[FareLine] = Field(default_factory=list)
    rubrique: str = "Autre"
    mode: PieceMode = "prorata"
    # Partie du total retenue, dans la devise de la pièce (None : tout le total). Une facture mixte ne
    # compte que pour ce qui concerne aussi les enseignant·e·s : la visite guidée (200 EUR) d'une
    # facture qui compte aussi les entrées des élèves (545 EUR).
    montant_retenu: Optional[float] = None
    # Taux EUR → CHF de la partie retenue, tel que le décompte fait à la main l'écrit : « (200x0.9231) ».
    # Vide : le taux de la pièce (montant débité ÷ total, taux imprimé, taux du dossier).
    taux_retenu: Optional[float] = None
    # Ce qu'on retire de la pièce : « -(12*0.9415) » en fin de libellé, soustrait dans la colonne H.
    deductions: list[Deduction] = Field(default_factory=list)
    include: bool = True
    exclusion_reason: Optional[str] = None
    notes: list[str] = Field(default_factory=list)
    text: str = ""

    def adult_fares(self) -> list[FareLine]:
        return [f for f in self.fares if f.category in ("plein", "demi")]


# ---------------------------------------------------------------------------
# Formulaire de couverture
# ---------------------------------------------------------------------------


class Effectifs(BaseModel):
    # Jamais négatifs : 2 titré·e·s et « -1 » élève faisaient un total d'une personne, et la règle de
    # trois réclamait alors à l'État le double du montant (100.00 ÷ 1 × 2 = 200.00).
    eleves: int = Field(default=0, ge=0)
    enseignants_dgeo: int = Field(default=0, ge=0)
    enseignants_js: int = Field(default=0, ge=0)
    moniteurs_js: int = Field(default=0, ge=0)
    autres: int = Field(default=0, ge=0)

    @property
    def titres(self) -> int:
        """Accompagnants titrés (part État) = enseignants DGEO + enseignants J&S."""
        return self.enseignants_dgeo + self.enseignants_js

    @property
    def non_titres(self) -> int:
        return self.moniteurs_js + self.autres

    @property
    def total(self) -> int:
        return self.eleves + self.titres + self.non_titres


class FormExpense(BaseModel):
    categorie: str = ""
    descriptif: str = ""
    pieces: str = ""
    paye_enseignant: Optional[float] = None
    paye_commune: Optional[float] = None
    cout_total: Optional[float] = None


# ---------------------------------------------------------------------------
# Lignes du décompte Excel
# ---------------------------------------------------------------------------


class DecompteRow(BaseModel):
    rubrique: str
    libelle: str
    mode: Mode
    cout_total: Optional[float] = None  # colonne H : montant global (règle de 3) ou coût total des billets (information)
    cout_direct: Optional[float] = None  # colonne I (saisie directe)
    formule: str = ""  # saisie directe : détail des tarifs retenus, écrit comme formule Excel (« 6*2.80 + 2*2.10 »)
    montants: list[float] = Field(default_factory=list)  # règle de trois : montants des pièces, écrits en H comme « =300+150 »
    pieces: list[int] = Field(default_factory=list)


class ResultatPiece(BaseModel):
    """Ce qu'un justificatif retenu apporte au décompte, écrit en clair sur sa fiche : la part de
    l'État ne se lisait autrement que dans une ligne qui regroupe plusieurs justificatifs."""

    montant: Optional[float] = None  # part de l'État pour ce justificatif (None : pas encore calculable, texte = ce qui manque)
    texte: str = ""  # « 2 × 4.20 = 8.40 · 2 enseignant·e·s titré·e·s », « 396.00 ÷ 23 personnes × 2 … = 34.43 »


class Dossier(BaseModel):
    id: str
    filename: str = ""
    numero: str = ""
    type_activite: Literal["course", "camp"] = "course"
    type_activite_texte: str = ""
    activite: str = ""
    classe: str = ""
    enseignant: str = ""
    telephone: str = ""
    date_debut: Optional[str] = None  # jj.mm.aaaa
    date_fin: Optional[str] = None
    date_decompte: Optional[str] = None  # date de signature écrite en bas de l'Excel (défaut : aujourd'hui)
    budget: Optional[float] = None
    effectifs: Effectifs = Field(default_factory=Effectifs)
    noms_enseignants: list[str] = Field(default_factory=list)
    noms_accompagnants: list[str] = Field(default_factory=list)
    form_expenses: list[FormExpense] = Field(default_factory=list)
    form_total: Optional[float] = None
    taux_eur_chf: Optional[float] = None
    pages: list[PageData] = Field(default_factory=list)
    pieces: list[Piece] = Field(default_factory=list)
    rows: list[DecompteRow] = Field(default_factory=list)
    resultats: dict[int, ResultatPiece] = Field(default_factory=dict)  # par id de pièce retenue
    total: float = 0.0
    warnings: list[str] = Field(default_factory=list)
    ocr_engine: str = ""
