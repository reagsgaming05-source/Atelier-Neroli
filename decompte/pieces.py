"""Analyse d'un bloc de texte : type de pièce, fournisseur, date, devise, tarifs, total."""
from __future__ import annotations

import itertools
import re
from dataclasses import dataclass
from typing import Optional

from .models import Block, Currency, FareLine, Piece
from .textutils import AMOUNT_RE, normalize, parse_amount, recoller_decimales

# ---------------------------------------------------------------------------
# Montants
# ---------------------------------------------------------------------------

# la devise est un mot à elle : « Monnayeur 80,00 CHF » n'est pas en euros (« Monnay-eur »), ni
# « 4.50 Frites » en francs
CURRENCY_BEFORE_RE = re.compile(r"(?<![A-Za-zÀ-ÿ])(CHF|SFr|Fr|frs?|EUR|€)[.:\-]?\s*$", re.I)
CURRENCY_AFTER_RE = re.compile(r"^\s*(CHF|SFr|Fr|frs?|EUR|€)(?![A-Za-zÀ-ÿ])", re.I)
DATE_RE = re.compile(r"\b(\d{1,2})[./](\d{1,2})[./](\d{2}|\d{4})\b")
RATE_RE = re.compile(
    r"(?:taux(?: de change)?|kurs|wechselkurs|rate|cours|eur\s*/\s*chf|1\s*(?:eur|€)\s*=)\D{0,12}(\d[.,]\d{3,6})",
    re.I,
)


@dataclass
class Amount:
    value: float
    currency: Optional[Currency]
    line_index: int
    text: str


def _currency_of(token: str) -> Optional[Currency]:
    t = token.lower().rstrip(".")
    if t in ("chf", "sfr", "fr", "frs"):
        return "CHF"
    if t in ("eur", "€"):
        return "EUR"
    return None


# Montant entier collé à sa devise : « TOTAL 300 EUR », « CHF 15 », « € 92 ». Sans décimales, il
# n'était pas lu : la facture d'un atelier à 300 EUR prenait pour total un autre nombre de la page.
INT_AMOUNT_RE = re.compile(
    r"(?:(?<=\b(?:CHF|EUR|SFr))|(?<=€)|(?<=\bFr\.))\s?(\d{1,3}(?:['’]\d{3})+|\d{1,5})(?![\d.,:/'’])"
    r"|(?<![\d.,:/\-'’])(\d{1,3}(?:['’]\d{3})+|\d{1,5})(?=\s?(?:CHF|EUR|€)(?![A-Za-z]))",
)
# Capital social d'une société, imprimé en en-tête de facture (« Cap. Sociale € 15.600,00 ») :
# jamais le montant d'une pièce.
CAPITAL_RE = re.compile(r"cap(?:itale?|\.)\s*soci|capital social|capitale versato|stammkapital|aktienkapital", re.I)


def find_amounts(lines: list[str]) -> list[Amount]:
    out: list[Amount] = []
    for i, line in enumerate(lines):
        if CAPITAL_RE.search(line):
            line = line[: CAPITAL_RE.search(line).start()]
        elif i > 0 and CAPITAL_RE.search(lines[i - 1]) and len(re.sub(r"[\d\s.,'’€:]|CHF|EUR", "", line)) <= 3:
            continue  # « Cap. Sociale » puis, seul sur la ligne suivante, « € 15.600,00 »
        decimaux = [(m.start(), m.end()) for m in AMOUNT_RE.finditer(line)]
        for m in INT_AMOUNT_RE.finditer(line):
            if any(a <= m.start() < b or a < m.end() <= b for a, b in decimaux):
                continue
            g = m.group(1) or m.group(2)
            cur = _currency_of(re.search(r"CHF|EUR|SFr|Fr|€", line[max(0, m.start() - 4): m.end() + 5]).group(0))
            try:
                out.append(Amount(parse_amount(g), cur, i, line))
            except ValueError:
                pass
        for m in AMOUNT_RE.finditer(line):
            cur = None
            before = CURRENCY_BEFORE_RE.search(line[: m.start()])
            after = CURRENCY_AFTER_RE.search(line[m.end():])
            if before:
                cur = _currency_of(before.group(1))
            elif after:
                cur = _currency_of(after.group(1))
            try:
                out.append(Amount(parse_amount(m.group(0)), cur, i, line))
            except ValueError:
                continue
    return out


# ---------------------------------------------------------------------------
# Type de pièce
# ---------------------------------------------------------------------------

KIND_KEYWORDS: dict[str, list[str]] = {
    "billet": [
        "mobilis", "billet", "ticket", "fahrkarte", "tageskarte", "carte journaliere", "cff", "sbb", "ffs",
        "zones", "2. cl", "1. cl", "prix entier", "demi-tarif", "halbtax", "jeune 6-24", "aller", "retour",
        "einfach", "gruppen", "groupe", "entree", "eintritt", "admission", "tarif", "adulte", "enfant",
        "enseignant", "accompagnat", "mob ", "goldenpass", "golden pass", "montreux oberland", "voyage de groupe",
    ],
    "facture": [
        "facture", "rechnung", "invoice", "fattura", "debiteur", "payable jusqu", "echeance", "fallig",
        "conditions de paiement", "total ttc", "montant ttc", "total net", "total facture", "no facture",
        "n° facture", "facture n", "nous vous prions d'effectuer", "avec nos remerciements",
    ],
    "recepisse": [
        "recepisse", "empfangsschein", "ricevuta", "section paiement", "zahlteil", "point de depot",
        "annahmestelle", "bulletin de versement", "einzahlungsschein", "payable par", "zahlbar durch",
        "compte / payable a", "konto / zahlbar an", "compte/payable a", "monnaie montant", "wahrung betrag",
    ],
    "recu_carte": [
        "quittance", "kartenzahlung", "maestro", "mastercard", "visa", "twint", "postfinance card", "debit",
        "code d'autorisation", "aid:", "terminal", "no de trans", "trx", "emv", "contactless", "sans contact",
        "kaufbetrag", "montant achat", "purchase", "total eft", "signature du titulaire", "copie client",
        "kundenbeleg", "carte de credit", "carte de debit", "payment receipt", "recu de paiement",
        "recu carte", "carte bancaire", "worldline", "six payment", "sumup",
    ],
    "taux_change": ["taux de change", "exchange rate", "wechselkurs", "kurs", "cours du", "1 eur", "eur/chf", "eur ="],
    # Ticket de caisse d'un magasin. Il porte la liste des articles, la TVA et les formules de fin
    # de ticket — un reçu de carte seul n'a rien de tout cela, il ne prouve que le paiement.
    # C'est ce qui les sépare : payé par carte, un ticket de caisse porte AUSSI « visa », « debit »
    # et « contactless », et passait alors pour un reçu de carte, donc exclu du décompte. Or c'est
    # lui la pièce justificative : le reçu de carte, lui, ne dit pas ce qui a été acheté.
    "ticket_caisse": [
        "articles achetes", "nombre d'articles", "nb d'articles", "anzahl artikel", "total articles",
        "merci pour votre achat", "merci de votre visite", "merci et a bientot", "vielen dank",
        "prix garantie", "cumulus", "supercard", "superpunkte", "m-budget", "sous-total",
        "tva", "mwst", "taux tva", "tva incl", "iva", "rendu monnaie", "especes", "article quant",
    ],
}

RUBRIQUE_KEYWORDS: dict[str, list[str]] = {
    "Transport": [
        "mobilis", "cff", "sbb", "ffs", "train", "bus", "car ", "autocar", "tl ", "tpg", "mob ", "cgn", "bateau",
        "telecabine", "funiculaire", "remontees", "telepherique", "telesiege", "parking", "essence", "carburant",
        "billet de groupe", "zones", "postauto", "carpostal", "vmcv", "transports", "chemin de fer",
        "tageskarte", "fahrkarte", "gruppenbillett", "bls", "rhb", "navette", "peage", "vignette", "aller",
    ],
    "Activité": [
        "musee", "museum", "theatre", "spectacle", "entree", "eintritt", "visite", "guidee", "atelier", "cinema",
        "zoo", "piscine", "patinoire", "ski", "forfait", "bowling", "laser", "escape", "accrobranche", "alimentarium",
        "chaplin", "papiliorama", "aquatis", "technorama", "swissminiatur", "verkehrshaus", "aquarium", "parc",
        "billetterie", "fondation", "exposition", "concert", "opera", "opéra", "stade", "match", "location",
        "animation", "moniteur", "guide", "cours", "initiation", "grottes", "mines", "chateau", "abbaye",
        "projection", "film", "visita", "guidata", "museo", "ingresso", "biglietto d'ingresso", "planetari",
    ],
    "Nourriture": [
        "restaurant", "migros", "coop", "denner", "aldi", "lidl", "boulangerie", "pique-nique", "repas", "menu",
        "cafe", "pizza", "kebab", "mcdonald", "burger", "boisson", "snack", "kiosque", "epicerie", "alimentation",
        "landi", "volg", "prix garantie", "buvette", "cantine", "traiteur", "brasserie", "auberge", "pain",
        "sandwich", "glace", "eau", "jus", "nourriture", "food", "lebensmittel", "manor food", "aligro",
        "ristorante", "trattoria", "osteria", "pizzeria", "gelateria", "cremeria", "panificio", "forno", "bar",
        "pasticceria", "collation", "croissant", "couverts", "espresso",
    ],
    "Hébergement": [
        "hotel", "hostel", "nuitee", "nuit", "chalet", "colonie", "centre de vacances", "gite", "logement",
        "taxe de sejour", "camping", "cabane", "dortoir", "hebergement", "unterkunft", "jugendherberge",
        "pension", "sejour", "auberge de jeunesse", "nuitees", "ostello", "albergo", "pernottament", "alloggio",
        "acompte hebergement",
    ],
}

VENDOR_SKIP = re.compile(
    r"^(billet|ticket|valable|zones?|facture|factu|rechnung|invoice|date|datum|no|n°|tel|www|http|page|seite|"
    r"recepisse|récépissé|quittance|copie|debiteur|débiteur|client|kunde|annee|année|numero|numéro|monsieur|madame|"
    r"concerne|carte|karte)\b",
    re.I,
)


# ---------------------------------------------------------------------------
# Relevés et confirmations de paiement (PostFinance, e-finance, application de la banque)
# ---------------------------------------------------------------------------
# Dans un vrai dossier, chaque ticket payé par carte est suivi du « Justificatif comptable »
# PostFinance de son débit, et chaque facture de l'ordre e-finance et du relevé de compte qui la
# paient. Ce ne sont pas des pièces de plus — mais ils donnent le montant CHF réellement débité
# d'une pièce en EUR (« EUR 325.00 au cours de 0.9287 + 1.5 % de frais = 306.36 »). Lus comme des
# pièces, ils comptaient chaque dépense deux fois, et un relevé de compte apportait son solde
# (489'358.96) au décompte.

RELEVE_FORTS = [
    "justificatif comptable", "impression directe depuis e-finance", "confirmation de paiement e-finance",
    "details de la transaction", "apple pay achat", "monnaie du compte",
]
RELEVE_MOTS = [
    "paiement international (sepa)", "montant du versement", "montant de debit", "montant du debit",
    "compte de debit", "date de comptabilisation", "frais de traitement", "donneur d'ordre", "credit groupe",
    "e-finance", "postfinance", "cours de change", "date d'execution", "numero e-finance", "solde",
    "reference de l'expediteur", "compte beneficiaire", "banque beneficiaire",
]


def is_releve(text_norm: str) -> bool:
    if any(k in text_norm for k in RELEVE_FORTS):
        return True
    return sum(1 for k in RELEVE_MOTS if k in text_norm) >= 3


@dataclass
class Operation:
    """Un paiement en EUR lu sur un relevé : montant EUR, taux, montant CHF débité."""

    eur: float
    chf: float
    taux: Optional[float]
    exact: bool  # CHF = EUR × taux (+ frais) au centime près : les trois nombres se confirment
    calcule: bool  # CHF non imprimé : calculé avec le taux


RATE_ANY_RE = re.compile(r"(?<![\d.,])((?:0|1)[.,]\d{4,8})(?!\d)")


def _taux(line: str) -> list[float]:
    out = []
    for r in RATE_ANY_RE.findall(line):
        v = float(r.replace(",", "."))
        if 0.5 < v < 1.5:
            out.append(v)
    return out


def operations_releve(lines: list[str]) -> list[Operation]:
    """Paiements en EUR d'un relevé, avec leur débit en CHF (frais de traitement compris).

    Les trois nombres (EUR, taux, CHF) se contrôlent l'un l'autre : un chiffre mal lu par l'OCR
    (« 276.93 » pour 276.03) donne une opération « non exacte », qui passe après une exacte."""
    # « EUR -18.50 » (application de la banque) : le signe moins empêchait de voir le montant ;
    # « CHF 1'481:37 » : deux-points lu à la place du point par l'OCR
    lines = [re.sub(r"(?<=\d['’]\d{3}):(?=\d{2}\b)", ".", re.sub(r"(?<=[A-Za-z€] )-\s?(?=\d)", "", l)) for l in lines]
    lines = [re.sub(r"(\d[.,]\d)[OoCc](?=\s|$)", r"\g<1>0", l) for l in lines]  # « 1 482.5C » : 0 lu comme C
    norm = [normalize(l) for l in lines]
    tous_taux = sorted({t for l in lines for t in _taux(l)})
    ops: list[Operation] = []
    for i, line in enumerate(lines):
        m = re.search(r"\beur\b|€", norm[i])
        if not m or re.search(r"\b1[.,]00\s*=", line):
            continue
        pos = line.lower().find("eur")
        # le montant EUR suit le mot « EUR » (« EUR 325.00 au cours de… ») ou précède « € »
        eur_vals = [a.value for a in find_amounts([line[pos:]])] if pos >= 0 else []
        if not eur_vals:
            eur_vals = [a.value for a in find_amounts([line]) if a.currency == "EUR"]
        if not eur_vals:
            continue
        e = eur_vals[0]
        if e <= 0 or any(abs(o.eur - e) < 0.005 for o in ops):
            continue
        lo, hi = max(0, i - 3), min(len(lines), i + 5)
        proches = [t for j in sorted(range(lo, hi), key=lambda j: abs(j - i)) for t in _taux(lines[j])]
        taux = proches[0] if proches else (tous_taux[0] if len(tous_taux) == 1 else None)
        frais = 1.015 if any("frais de traitement" in norm[j] for j in range(lo, hi)) else 1.0
        cands = [
            a.value for j in range(lo, hi) for a in find_amounts([lines[j]])
            if a.currency != "EUR" and abs(a.value - e) > 0.005 and a.value > 0.1 * e
        ]
        if taux:
            attendu = e * taux * frais
            best = min(cands, key=lambda c: abs(c - attendu)) if cands else None
            if best is not None and abs(best - attendu) <= max(0.02, 0.01 * attendu):
                ops.append(Operation(e, best, taux, abs(best - attendu) <= 0.015, False))
            else:
                ops.append(Operation(e, round(attendu, 2), taux, False, True))
        else:
            dans = [c for c in cands if 0.85 <= c / e <= 1.05]
            if len(set(dans)) == 1:
                ops.append(Operation(e, dans[0], None, False, False))
    return ops


# ---------------------------------------------------------------------------
# Voyage de groupe CFF (« Détails des coûts », trajet par trajet)
# ---------------------------------------------------------------------------
# Le récapitulatif des CFF détaille chaque trajet : « De: Brig À: Milano Centrale … CHF296.70 »,
# puis « Tarif de groupe adultes 2 CHF27.60 ». Le décompte fait à la main retient, trajet par
# trajet, les tarifs adultes des enseignant·e·s (2 × 27.60 + 2 × 23.30 + …), et seulement les
# trajets du montant facturé (« facturé le 18.12.25 CHF1441.20 ») : les cartes journalières des
# trajets en Suisse sont « facturées deux mois avant », ce sont d'autres pièces.

TRAJET_RE = re.compile(r"^\s*de\s*:\s*(.+?)\s+[aà]\s*:\s*(.+?)(?:\s+total parcours.*)?$")
TARIF_GROUPE_RE = re.compile(r"(adulte|enfant|jeune|gratuit)\w*\D*?(?:(\d{1,3})\s*)?chf\s?(\d+[.,]\d{2})")


@dataclass
class VoyageGroupe:
    facture: Optional[float]
    fares: list
    trajets: list  # (départ, arrivée, jour.mois)


def est_recap_voyage(text_norm: str) -> bool:
    return "voyages de groupe" in text_norm and ("details des couts" in text_norm or "total parcours" in text_norm)


def suite_recap_voyage(text_norm: str) -> bool:
    premiere = text_norm.strip().split("\n", 1)[0]
    return bool(TRAJET_RE.match(premiere)) or "total parcours" in text_norm or "facture le" in text_norm or "voyages de groupe" in text_norm


def lire_voyage_groupe(lines: list[str]) -> Optional[VoyageGroupe]:
    norm = [normalize(l) for l in lines]
    trajets: list[dict] = []
    facture = frais = None
    for n in norm:
        m = TRAJET_RE.match(n)
        if m:
            trajets.append({"de": m.group(1).strip(), "a": m.group(2).strip(), "partiel": None, "jour": "", "fares": []})
            continue
        mf = re.search(r"facture\w*\s+le\s+[\d.]+\s+chf\s?(\d[\d',]*[.,]\d{2})", n)
        if mf:
            facture = parse_amount(mf.group(1))
            continue
        mr = re.search(r"frais de reservation\s+chf\s?(\d[\d',]*[.,]\d{2})", n)
        if mr:
            frais = parse_amount(mr.group(1))
            continue
        if not trajets:
            continue
        t = trajets[-1]
        if "heure de d" in n:
            md = re.search(r"(\d{1,2})\.(\d{1,2})\.\d{4}", n)
            if md and not t["jour"]:
                t["jour"] = f"{int(md.group(1))}.{int(md.group(2))}"
            mp = re.search(r"chf\s?(\d[\d',]*[.,]\d{2})", n)
            if mp:
                t["partiel"] = parse_amount(mp.group(1))
            continue
        mt = TARIF_GROUPE_RE.search(n)
        if mt and "classe" in n:
            cat = {"adulte": "plein", "enfant": "enfant", "jeune": "enfant", "gratuit": "invite"}[mt.group(1)]
            q = int(mt.group(2)) if mt.group(2) else (0 if cat == "invite" else 1)
            t["fares"].append((cat, q, parse_amount(mt.group(3)), lines[norm.index(n)]))
    if not trajets:
        return None
    retenus = list(range(len(trajets)))
    if facture is not None:
        partiels = [(i, t["partiel"]) for i, t in enumerate(trajets) if t["partiel"] is not None]
        for k in range(len(partiels), 0, -1):
            trouve = None
            for combo in itertools.combinations(partiels, k):
                s = sum(p for _, p in combo)
                if abs(s - facture) <= 0.05 or (frais is not None and abs(s + frais - facture) <= 0.05):
                    trouve = [i for i, _ in combo]
                    break
            if trouve:
                retenus = trouve
                break
    fares = []
    for rang, i in enumerate(retenus, start=1):
        t = trajets[i]
        for cat, q, u, src in t["fares"]:
            fares.append(FareLine(label=f"{t['de']} → {t['a']} : {cat}", category=cat, qty=q, unit_price=u, source_line=src, trajet=rang))
    return VoyageGroupe(facture, fares, [(trajets[i]["de"], trajets[i]["a"], trajets[i]["jour"]) for i in retenus])


# Documents joints au dossier qui ne sont pas des dépenses : rien à compter.
HORS_DEPENSE = [
    (("demande de remboursement",), "Demande de remboursement : elle reprend des tickets comptés un par un, ce n'est pas une pièce de plus"),
    (("piece comptable", "avance"), "Pièce comptable d'avance : une avance n'est pas une dépense"),
    (("piece comptable",), "Pièce comptable (écriture de la caisse, décompte ou avance) : jamais une dépense"),
    (("pcecomptable",), "Pièce comptable (écriture de la caisse, décompte ou avance) : jamais une dépense"),
    (("caisse de classe",), "Caisse de classe (recettes) : pas une dépense"),
    (("coordinate bonifico",), "Coordonnées bancaires pour un virement : pas une pièce de plus"),
    (("riepilogo di viaggio",), "Liste des voyageurs : annexe d'un billet, pas une pièce de plus"),
    (("modalita di utilizzo",), "Conditions générales : annexe, pas une pièce de plus"),
    (("conditions generales",), "Conditions générales : annexe, pas une pièce de plus"),
]


def motif_hors_depense(text_norm: str) -> Optional[str]:
    for mots, motif in HORS_DEPENSE:
        if all(m in text_norm for m in mots):
            return motif
    return None


PAGE_SUITE_RE = re.compile(r"\b(?:page|pagina|seite|p\.)\s*(\d{1,2})\s*(?:/|de|di|sur|von|of)\s*(\d{1,2})\b")


def est_suite(text_norm: str) -> bool:
    """Page 2 (ou plus) d'un document de plusieurs pages : « Page 2/2 », « Pagina 2 di 3 »,
    « Facture n° … (suite) », « Report 3'678.80 »."""
    for m in PAGE_SUITE_RE.finditer(text_norm):
        k, n = int(m.group(1)), int(m.group(2))
        if 2 <= k <= n:
            return True
    return bool(re.search(r"\(suite\)|^report\b|\nreport\b|\bubertrag\b|\briporto\b", text_norm))


def classify_kind(text_norm: str) -> tuple[str, dict[str, int]]:
    sc = {k: sum(1 for kw in kws if kw in text_norm) for k, kws in KIND_KEYWORDS.items()}
    if is_releve(text_norm):
        return "recu_carte", sc
    if ("monnaie montant" in text_norm or "wahrung betrag" in text_norm) and sc["facture"] == 0 and sc["billet"] == 0:
        return "recepisse", sc  # morceau de bulletin QR détaché (« Monnaie Montant CHF 101.75 »)
    if re.search(r"\w*ntant residuel|achat de devises|vente de devises|change de devises", text_norm):
        return "taux_change", sc  # change d'argent (quittance de la Poste « montant résiduel EUR … CHF »)
    if ("section paiement" in text_norm or "zahlteil" in text_norm) and ("monnaie" in text_norm or "payable par" in text_norm) and sc["facture"] < 2:
        return "recepisse", sc  # partie paiement d'un bulletin QR, séparée de son récépissé
    if ("recepisse" in text_norm or "empfangsschein" in text_norm) and ("section paiement" in text_norm or "zahlteil" in text_norm) and sc["facture"] < 2:
        # Bulletin QR seul : son « Informations supplémentaires : Facture selon détail » en faisait une
        # facture, comptée en plus de la vraie.
        return "recepisse", sc
    if sc["facture"] >= 2:
        return "facture", sc
    # Le ticket de caisse d'abord : payé par carte, il porte les mots de la carte en plus des
    # siens, et la règle « recu_carte >= 3 » plus bas l'excluait du décompte. Deux signes suffisent
    # (les articles, la TVA, la formule de remerciement), parce qu'une pièce écartée à tort se
    # perd en silence, alors qu'un reçu de carte gardé à tort se voit et se décoche.
    if sc["ticket_caisse"] >= 2:
        return "billet", sc
    if sc["billet"] >= 2 and sc["recu_carte"] < 2:
        return "billet", sc
    if sc["recu_carte"] >= 3:
        return "recu_carte", sc
    if sc["billet"] >= 1 and sc["recu_carte"] < 2 and sc["recepisse"] < 3:
        return "billet", sc
    if sc["recepisse"] >= 2 and sc["facture"] == 0 and sc["billet"] == 0:
        return "recepisse", sc
    if sc["recu_carte"] >= 2:
        return "recu_carte", sc
    if sc["facture"] >= 1:
        return "facture", sc
    if sc["recepisse"] >= 2:
        return "recepisse", sc
    if sc["taux_change"] >= 1:
        return "taux_change", sc
    return "autre", sc


def _kw_re(kw: str) -> re.Pattern:
    """Mot-clé court cherché comme mot entier : « jus » se trouvait dans « payable jusqu'au » de
    chaque facture et « eau » dans « bureau » — autant de points pour « Nourriture » ; « opera »
    dans « COOP SOCIETE COOPERATIVE » faisait d'un ticket Coop une « Activité »."""
    k = kw.strip()
    if len(k) <= 3:
        return re.compile(r"\b" + re.escape(k) + r"\b")
    if len(k) <= 5:
        return re.compile(r"\b" + re.escape(k))  # début de mot : « nuit » → « nuitées », pas « cooperative »
    return re.compile(re.escape(kw))


_RUBRIQUE_RX = {rub: [_kw_re(k) for k in kws] for rub, kws in RUBRIQUE_KEYWORDS.items()}
CUISINIER_SALAIRE_RE = re.compile(r"salaire|honoraire|indemnit|jours? a |journee|remuneration|lohn")
COURSES_RE = re.compile(r"courses|achats?\b|denrees|ticket de caisse|supermarche|epicerie|migros|coop|denner|aldi|lidl")
VOITURE_RE = re.compile(
    r"indemnite kilometrique|frais kilometriques|\d+\s?km\s?(?:a|x|×|@)|kilometres? parcourus|vehicule prive|propre voiture"
    r"|voiture privee|frais de voiture|voiture de camp"
)
AGENCE_RE = re.compile(r"facilitation|frais d'organisation|frais organisation|agence de voyage|voyage d'etude")


def guess_rubrique(text_norm: str, kind: str) -> str:
    # Règle confirmée (R5) : le salaire et les honoraires du cuisinier ou de la cuisinière ont leur
    # propre ligne, « Cuisinier » (règle de trois) ; ses achats de nourriture restent dans
    # « Nourriture ». Le mot tranche avant le décompte des autres : une facture de cuisinière qui
    # parle aussi du chalet ou des nuitées aurait fini dans « Hébergement ».
    # « cuisine » seul ne suffit pas : c'est la pièce, pas la personne.
    if "cuisinier" in text_norm:  # attrape aussi « cuisinière » une fois les accents retirés
        if kind == "billet" or COURSES_RE.search(text_norm) and not CUISINIER_SALAIRE_RE.search(text_norm):
            return "Nourriture"  # ticket de caisse, courses faites par le cuisinier
        return "Cuisinier"
    if AGENCE_RE.search(text_norm):  # frais d'agence (« facilitation voyage d'étude ») : règle R8
        return "Activité"
    if VOITURE_RE.search(text_norm):  # R6 : l'enseignant·e a pris sa propre voiture (km, indemnité)
        return "Voiture de camp"
    # « Merci de votre visite » au bas d'un ticket de caisse n'est pas une visite guidée
    text_norm = re.sub(r"(?:merci|thank you|danke)[^.!\n]{0,20}visite?", " ", text_norm)
    best, best_score = "Autre", 0
    # TVA au taux réduit (2,6 %) : nourriture et boissons sans alcool. « 2 BOL SIGNATURE » (un
    # poke) n'a aucun mot-clé de la liste, mais sa TVA dit ce que c'est.
    tva_reduite = bool(re.search(r"\b2[.,]60?\s?%", text_norm))
    for rub, rxs in _RUBRIQUE_RX.items():
        score = sum(1 for rx in rxs if rx.search(text_norm)) + (2 if rub == "Nourriture" and tva_reduite else 0)
        if score > best_score:
            best, best_score = rub, score
    if best == "Autre" and kind == "billet":
        return "Transport"
    return best


# ---------------------------------------------------------------------------
# Lignes tarifaires
# ---------------------------------------------------------------------------

FARE_CATEGORIES: list[tuple[str, re.Pattern]] = [
    ("invite", re.compile(r"invit|inv[il1]t|gratuit|offert|\bfree\b|\bfrei\b|kostenlos|mediation", re.I)),
    ("enfant", re.compile(r"jeune|enfant|\bkind|ecole|ecoles|eleve|etudiant|student|junior|scolaire|schuler|\b6-(?:24|16|15)|\bado\b", re.I)),
    ("demi", re.compile(r"demi(?!-?\s?journ)|1/2|½|halbtax|\bhalb|reduit|ermassigt|ermaessigt|\bred\.|\babo\b|\bag\b", re.I)),
    ("plein", re.compile(r"prix entier|plein tarif|tarif entier|adulte|adult|erwachsen|\bentier\b|\bnormal\b|\bstandard\b|\bplein\b", re.I)),
]

# « enseignant », « accompagnateur », « maître » : tarifs adultes des billets de groupe (MOB, CFF,
# TL…). Ces mots sont trop courants pour être reconnus n'importe où : une facture adressée « à
# l'attention de l'enseignant responsable » n'est pas une ligne tarifaire.
STAFF_RE = re.compile(r"accompagnat|acc\.|enseignant|maitre|maitresse|professeur|\bprof\b|lehrer|lehrperson|begleit", re.I)
STAFF_LABEL_MAX = 40

ETRANGER_EUR_RE = re.compile(r"\bimponibile\b|\bfattura\b|partita iva|\bp\.\s?iva\b|\biban:?\s?it\d|\bsiret\b|\bnetto a pagare\b|\btotale documento\b")
FORFAIT_RE = re.compile(r"\bforfait|\bpauschal|\bflat rate|\bforfettari")
TOTAL_COUNT_RE = re.compile(r"^\s*(\d{1,3})\s+(total|tot\.?)\s*$", re.I)
QTY_PREFIX_RE = re.compile(r"^\s*(\d{1,3})\s*[xX×]?\s+(?=[A-Za-zÀ-ÿ])")
QTY_MIDDLE_RE = re.compile(r"(?:^|\s)(\d{1,3})\s*[xX×]\s*(?=\d)")
QTY_AFTER_LABEL_RE = re.compile(r"[A-Za-zÀ-ÿ)]\s+(\d{1,3})\s+(?=\d)")


def fare_label(line: str) -> str:
    """Intitulé d'une ligne tarifaire : la ligne sans les montants, la devise ni la quantité."""
    label = AMOUNT_RE.sub(" ", line)
    label = re.sub(r"\b(CHF|SFr|Fr|frs?|EUR)\b[.:]?|€", " ", label, flags=re.I)
    label = re.sub(r"^\s*\d{1,3}\s*[xX×]?\s+", "", label)
    return re.sub(r"\s+", " ", label).strip(" -:|")


def _staff_fare_line(line: str, piece_total: Optional[float]) -> bool:
    """« 2 Enseignants CHF 8.40 » est une ligne tarifaire ; « À l'attention de l'enseignant
    responsable CHF 250.00 » est une phrase de facture.

    La longueur de l'intitulé ne sépare pas les deux : « 3 Accompagnants / Begleitpersonen »
    est long et « Facture enseignant responsable » est court. On regarde donc la structure :
    une quantité écrite sur la ligne, ou bien un montant qui n'est pas le total de la pièce
    (c'est-à-dire un prix unitaire, et non la somme à payer)."""
    if QTY_PREFIX_RE.match(line) or QTY_MIDDLE_RE.search(line) or QTY_AFTER_LABEL_RE.search(line):
        return True
    label = fare_label(line)
    if len(label) > STAFF_LABEL_MAX:
        return False
    # Intitulé qui n'est (presque) que le mot de fonction — « Enseignant », « Enseignants »,
    # « Begleitperson » : ligne tarifaire, même seule et même pour le montant total de la pièce
    # (billet d'un seul adulte). « Facture enseignant responsable », lui, garde des mots autour.
    if len(re.sub(r"[^a-z]", "", STAFF_RE.sub(" ", normalize(label)))) <= 4:
        return True
    if piece_total is None:
        return True
    return all(abs(a.value - piece_total) > 0.011 for a in find_amounts([line]))


def fare_category(label: str, piece_total: Optional[float] = None) -> str:
    n = normalize(label)
    for cat, rx in FARE_CATEGORIES:
        if rx.search(n):
            return cat
    if STAFF_RE.search(n) and _staff_fare_line(label, piece_total):
        return "plein"
    return "autre"


def parse_fare_line(line: str, default_currency: Currency, piece_total: Optional[float]) -> Optional[FareLine]:
    parsed = parse_fare_line_ex(line, default_currency, piece_total)
    return parsed[0] if parsed else None


def parse_fare_line_ex(
    line: str, default_currency: Currency, piece_total: Optional[float]
) -> Optional[tuple[FareLine, list[float]]]:
    """Reconnaît « 3 Prix entier CHF 2.80 », « ECOLES 15,-groupe 38 15,00 570,00 », « Erwachsene 2 x 12.40 »…"""
    if FORFAIT_RE.search(normalize(line)):
        # « Visite guidée pour groupe scolaire, forfait 150.00 » : un prix de groupe, pas un tarif par
        # personne. Lu comme tarif « enfant », il écartait la facture du musée comme « seulement des élèves ».
        return None
    cat = fare_category(line, piece_total)
    if cat == "autre":
        return None
    amounts = find_amounts([line])
    if not amounts:
        return None
    qty: Optional[int] = None
    uncertain = False
    m = QTY_PREFIX_RE.match(line) or QTY_MIDDLE_RE.search(line) or QTY_AFTER_LABEL_RE.search(line)
    if m:
        qty = int(m.group(1))
    if qty is None:
        qty, uncertain = 1, True
    values = [a.value for a in amounts]
    currency = next((a.currency for a in amounts if a.currency), None) or default_currency
    unit: Optional[float] = None
    # deux montants dont l'un = qté × l'autre → (unitaire, total de ligne)
    for i, u in enumerate(values):
        for j, t in enumerate(values):
            if i != j and abs(u * qty - t) < 0.011:
                unit = u
                break
        if unit is not None:
            break
    if unit is None:
        if len(values) >= 2 and qty > 1 and abs(values[-1] / qty - values[-2]) < 0.011:
            unit = values[-2]
        elif len(values) == 1:
            v = values[0]
            unit = v if piece_total is None or v * qty <= piece_total + 0.011 else round(v / qty, 2)
        else:
            unit = values[0]
    label = fare_label(line)
    fare = FareLine(label=label or cat, category=cat, qty=qty, unit_price=unit, currency=currency, source_line=line)
    if uncertain:
        fare.label += " (quantité illisible)"
    return fare, values


def parse_fares(lines: list[str], currency: Currency, total: Optional[float]) -> tuple[list[FareLine], list[str]]:
    """Toutes les lignes tarifaires d'une pièce, avec choix de l'interprétation la plus cohérente.

    Une ligne « 3 Prix entier CHF 2.80 » peut donner un prix unitaire (2.80) ou un total de
    ligne (2.80 pour 3 personnes). On retient l'interprétation dont la somme retombe sur le
    total de la pièce, sinon le prix unitaire (usage des billets suisses)."""
    notes: list[str] = []
    parsed: list[tuple[FareLine, list[float]]] = []
    for l in lines:
        if TOTAL_COUNT_RE.match(l):
            continue
        p = parse_fare_line_ex(l, currency, total)
        if p:
            parsed.append(p)
    fares = [f for f, _ in parsed]
    if not fares:
        return fares, notes
    if total is not None:
        def total_of(fs: list[FareLine]) -> float:
            return round(sum(f.amount for f in fs), 2)

        if abs(total_of(fares) - total) > 0.011:
            alt: list[FareLine] = []
            for f, values in parsed:
                g = f.model_copy()
                if len(values) == 1 and f.qty > 1:
                    g.unit_price = round(values[0] / f.qty, 2)
                alt.append(g)
            if abs(total_of(alt) - total) <= 0.011:
                fares = alt
        note = solve_adult_quantities(fares, total, _total_count(lines))
        if note:
            notes.append(note)
    notes += _reconcile_count(fares, lines)
    if total is not None and abs(sum(f.amount for f in fares) - total) > 0.011 and any(f.category in ("plein", "demi") for f in fares):
        notes.append(f"Somme des lignes tarifaires ({sum(f.amount for f in fares):.2f}) ≠ total lu ({total:.2f}) : à vérifier")
    return fares, notes


def _total_count(lines: list[str]) -> Optional[int]:
    total_count = None
    for l in lines:
        m = TOTAL_COUNT_RE.match(l)
        if m:
            total_count = int(m.group(1))
    return total_count


def solve_adult_quantities(fares: list[FareLine], total: Optional[float], total_count: Optional[int]) -> Optional[str]:
    """Corrige les quantités des lignes adultes mal lues grâce aux deux contraintes du billet :
    nombre de personnes (« 43 Total ») et montant total. Ex. « Ks Prix entier 4.20 » + « 4 demi-tarif 2.10 »
    + 39 jeunes 2.10 = 96.60 pour 43 personnes ⇒ 3 plein tarifs + 1 demi-tarif."""
    adults = [f for f in fares if f.category in ("plein", "demi")]
    others = [f for f in fares if f.category not in ("plein", "demi")]
    if not adults or len(adults) > 3 or total is None or any(f.unit_price <= 0 for f in adults):
        return None
    if abs(sum(f.amount for f in fares) - total) <= 0.011 and not any("illisible" in f.label for f in adults):
        return None
    rest_amount = round(total - sum(f.amount for f in others), 2)
    rest_count = (total_count - sum(f.qty for f in others)) if total_count is not None else None
    if rest_amount < -0.011 or (rest_count is not None and rest_count < 0):
        return None
    max_q = rest_count if rest_count is not None else int(rest_amount / min(f.unit_price for f in adults) + 1)
    max_q = max(0, min(max_q, 60))
    solutions = []
    for combo in itertools.product(range(max_q + 1), repeat=len(adults)):
        if rest_count is not None and sum(combo) != rest_count:
            continue
        if abs(sum(q * f.unit_price for q, f in zip(combo, adults)) - rest_amount) > 0.011:
            continue
        solutions.append(combo)
    if not solutions:
        return None

    def cost(c: tuple[int, ...]) -> int:
        return sum(abs(q - f.qty) for q, f in zip(c, adults) if "illisible" not in f.label)

    best = min(solutions, key=cost)
    if sum(1 for c in solutions if cost(c) == cost(best)) > 1:
        return None
    changes, confirmed = [], []
    for q, f in zip(best, adults):
        label = f.label.replace(" (quantité illisible)", "")
        if q != f.qty:
            changes.append(f"« {label} » : {f.qty} → {q}")
        elif "illisible" in f.label:
            confirmed.append(f"« {label} » = {q}")
        f.qty = q
        f.label = label
    if not changes and not confirmed:
        return None
    basis = f"{total_count} personnes et " if total_count is not None else ""
    parts = []
    if changes:
        parts.append("corrigées : " + ", ".join(changes))
    if confirmed:
        parts.append("quantité illisible déduite : " + ", ".join(confirmed))
    return f"Quantités adultes d'après le billet ({basis}total {total:.2f}) — " + " ; ".join(parts)


def _reconcile_count(fares: list[FareLine], lines: list[str]) -> list[str]:
    """Si une ligne « 41 Total » donne le nombre de personnes, on corrige une quantité illisible."""
    notes: list[str] = []
    total_count = None
    for l in lines:
        m = TOTAL_COUNT_RE.match(l)
        if m:
            total_count = int(m.group(1))
    if total_count is None:
        return notes
    uncertain = [f for f in fares if "illisible" in f.label]
    known = sum(f.qty for f in fares if "illisible" not in f.label)
    if len(uncertain) == 1 and total_count - known >= 1:
        f = uncertain[0]
        f.qty = total_count - known
        f.label = f.label.replace(" (quantité illisible)", "")
        notes.append(f"Quantité de « {f.label} » déduite du total de personnes ({total_count}) : {f.qty}")
    return notes


# ---------------------------------------------------------------------------
# Analyse d'un bloc
# ---------------------------------------------------------------------------

TOTAL_LINE_RE = re.compile(r"total|a payer|à payer|zu zahlen|gesamt|somme|montant du|net", re.I)
AMOUNT_LINE_RE = re.compile(r"montant|betrag|summe|prix|preis", re.I)


def find_vendor(lines: list[str]) -> str:
    for l in lines[:8]:
        t = l.strip(" .:-|=_")
        letters = re.sub(r"[^A-Za-zÀ-ÿ]", "", t)
        if len(letters) < 3 or len(letters) < 0.5 * len(t.replace(" ", "")):
            continue
        if VENDOR_SKIP.match(t) or re.search(r":\s*\d", t):
            continue
        return t[:60]
    return ""


def find_date(text: str) -> Optional[str]:
    m = DATE_RE.search(text)
    if not m:
        return None
    d, mo, y = int(m.group(1)), int(m.group(2)), m.group(3)
    if not (1 <= d <= 31 and 1 <= mo <= 12):
        return None
    if len(y) == 2:
        y = "20" + y
    return f"{d:02d}.{mo:02d}.{y}"


EQUIVALENT_EURO_RE = re.compile(r"\beuros?\b|\beur\b|€")
RENDU_RE = re.compile(r"\b(?:monnayeur|rendu|a rendre|monnaie rendue|ruckgeld|wechselgeld|gegeben)\b")


def pick_total(amounts: list[Amount], lines: list[str], currency: Currency) -> Optional[float]:
    """Total de la pièce : ligne « Total » d'abord, puis « Montant », puis montant avec devise
    hors lignes tarifaires, puis maximum."""
    # « Monnayeur 80.00 », « Rendu -43.40 » : l'argent donné à la caisse et la monnaie rendue ne
    # sont jamais le montant de la pièce (un ticket de 36.60 était lu 80.00)
    same = [a for a in amounts if a.currency in (None, currency) and not RENDU_RE.search(normalize(lines[a.line_index]))]
    if currency == "CHF":
        # « Total Euro 0.890 13.85 » : l'équivalent en euros d'un ticket en francs, pas son total
        same = [a for a in same if not EQUIVALENT_EURO_RE.search(normalize(lines[a.line_index]))] or same
    if not same:
        return None

    def is_fare(a: Amount) -> bool:
        return fare_category(lines[a.line_index]) != "autre"

    def sous_total(a: Amount) -> bool:
        """Montant seul sur la ligne qui suit « TOTALE GENERALE : » (l'étiquette sans montant)."""
        if len(re.sub(r"[\d\s.,'’€$:-]|CHF|EUR", "", lines[a.line_index])) > 3:
            return False
        for j in (a.line_index - 1, a.line_index - 2):  # « TOTALE GENERALE : » / « S.E. & O. » / « 276,00 »
            if j >= 0 and TOTAL_LINE_RE.search(lines[j]) and not any(b.line_index == j for b in amounts):
                return True
            if j >= 0 and any(b.line_index == j for b in amounts):
                return False
        return False

    tiers = [
        [a for a in same if (TOTAL_LINE_RE.search(lines[a.line_index]) and not TOTAL_COUNT_RE.match(lines[a.line_index]) or sous_total(a)) and not is_fare(a)],
        [a for a in same if AMOUNT_LINE_RE.search(lines[a.line_index]) and not is_fare(a)],
        [a for a in same if a.currency == currency and not is_fare(a)],
        [a for a in same if not is_fare(a)],
        same,
    ]
    for tier in tiers:
        if tier:
            return max(a.value for a in tier)
    return None


def analyse_block(block: Block, piece_id: int) -> Piece:
    lines = [recoller_decimales(l.text) for l in block.lines]
    text = "\n".join(lines)
    norm = normalize(text)
    kind, _scores = classify_kind(norm)
    amounts = find_amounts(lines)
    has_eur = any(a.currency == "EUR" for a in amounts) or bool(re.search(r"\b(eur|euro)\b|€", norm))
    has_chf = any(a.currency == "CHF" for a in amounts)
    etranger = not has_eur and not has_chf and bool(amounts) and bool(ETRANGER_EUR_RE.search(norm))
    if etranger:
        # facture italienne sans signe monétaire (« Imponibile … 700,00 », IBAN IT…) : des euros
        has_eur = True
    currency: Currency = "EUR" if has_eur and not has_chf else "CHF"
    if has_eur and has_chf:
        # devise du total = celle de la ligne « total » si elle existe, sinon EUR (pièce étrangère)
        tot_lines = [a for a in amounts if a.currency and TOTAL_LINE_RE.search(lines[a.line_index])]
        # « TOTAL CHF 1239.00 » puis « EURO 1239.00 » (l'équivalent affiché) : le CHF imprimé sur une
        # ligne de total l'emporte ; le ticket était lu en EUR, converti une seconde fois.
        currency = "CHF" if any(a.currency == "CHF" for a in tot_lines) else (tot_lines[-1].currency if tot_lines else "EUR")
    total = pick_total(amounts, lines, currency) if amounts else None
    fares, notes = parse_fares(lines, currency, total)
    if etranger:
        notes.append("Pièce étrangère sans devise imprimée : lue en EUR, à vérifier.")
    total_chf = None
    rate = None
    if currency == "EUR":
        chf = [a for a in amounts if a.currency == "CHF" and not RENDU_RE.search(normalize(lines[a.line_index]))]
        if chf:
            total_chf = max(a.value for a in chf)
        m = RATE_RE.search(text)
        if m:
            try:
                rate = float(m.group(1).replace(",", "."))
            except ValueError:
                rate = None
        if total_chf is None and rate is None:
            notes.append("Pièce en EUR : montant CHF ou taux de change à préciser")
        elif total_chf is not None and kind not in ("recu_carte", "taux_change") and not is_releve(norm):
            # Souvent écrit à la main dans un cadre (« 306.36 CHF ») : l'OCR le lit mal (« 296.03 »
            # pour 276.03), et rien ne le contrôle. On le garde, mais on le montre.
            notes.append(f"Montant CHF lu sur la pièce : {total_chf:.2f} (souvent écrit à la main) : vérifiez-le.")
    if kind == "taux_change" and not amounts:
        kind = "autre"
    rubrique = guess_rubrique(norm, kind)
    if fares and rubrique in ("Hébergement", "Nourriture") and kind != "recu_carte":
        # Règles : hébergement et nourriture se partagent en règle de trois. Lus comme des tarifs,
        # « Nuitées accompagnants 16 × 38.00 » faisait payer à l'État 2 nuitées au lieu de sa part
        # des 4 nuits, et « 23 Menu enfant » seul écartait le repas comme « seulement des élèves ».
        notes.append(
            "Prix par personne lus (" + " ; ".join(f"{f.qty} × {f.unit_price:.2f} {f.label}" for f in fares[:4])
            + f") : {rubrique.lower()} partagé(e) en règle de trois sur le total."
        )
        fares = []
    piece = Piece(
        id=piece_id,
        numero=str(piece_id),
        page=block.page,
        bbox=block.bbox,
        kind=kind,  # type: ignore[arg-type]
        vendor=find_vendor(lines),
        date=find_date(text),
        currency=currency if amounts else None,
        total=total,
        total_chf=total_chf,
        rate=rate,
        fares=fares,
        rubrique=rubrique,
        notes=notes,
        text=text,
    )
    return piece
