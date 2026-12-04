"""Utilitaires texte partagés : normalisation et reconnaissance des montants."""
from __future__ import annotations

import re
import unicodedata

# 73.00 · 1'155.00 · 1 155,00 · 15.- · 0,00  — mais ni dates (10.03.2025), ni heures (09:12),
# ni pourcentages (8.10%), ni « 6-24.99 », ni codes « 0220.09/43 ».
# Aussi les factures étrangères : « € 1.606,00 » (Italie, France) et « 2,883.00 » (CFF, Rail
# Europe) : le séparateur des milliers y est le point, ou la virgule. Sans eux, le total d'une
# facture d'auberge italienne n'était pas un montant du tout.
AMOUNT_RE = re.compile(
    r"(?<![\d.,:\-/])(\d{1,3}(?:\.\d{3})+,\d{2}|\d{1,3}(?:,\d{3})+\.\d{2}|(?:\d{1,3}(?:['’ ]\d{3})+|\d+)(?:[.,](\d{2})|[.,]-))"
    r"(?![\d.,/]?\d)(?!\s*%)"
)


def normalize(text: str) -> str:
    text = unicodedata.normalize("NFKD", text)
    text = "".join(c for c in text if not unicodedata.combining(c))
    return re.sub(r"\s+", " ", text).strip().lower()


def parse_amount(s: str) -> float:
    s = s.strip().replace("'", "").replace("’", "").replace(" ", "")
    s = re.sub(r"[.,]-$", ".00", s)
    if "." in s and "," in s:  # 1.606,00 ou 2,883.00 : le dernier séparateur est la virgule décimale
        dec = "," if s.rfind(",") > s.rfind(".") else "."
        s = s.replace("." if dec == "," else ",", "")
    s = s.replace(",", ".")
    return round(float(s), 2)


# Ticket lu par l'OCR : « 12. 30 », « 36, 60 » (le séparateur décimal suivi d'une espace) ou
# « Total 36 60 » (séparateur perdu). Le montant n'était pas lu, ou deux nombres à la place : le
# total d'un ticket de bar devenait celui d'une autre ligne. Recollé seulement en fin de ligne
# (ou juste avant le montant de fin de ligne), jamais dans une date (« 29. 05. 26 »).
DECIMALES_DECOLLEES_RE = re.compile(
    r"(?<!\d[.,]\s)(?<![\d.,])(\d{1,5})([.,]) (\d{2})(?=\s*(?:CHF|EUR|Fr\.?)?\s*$|\s+-?\d+[.,]\d{2}\s*$)"
)
TOTAL_SANS_SEPARATEUR_RE = re.compile(r"^(\W*total\w*\W*(?:CHF|EUR|Fr\.?)?\s*)(\d{1,5}) (\d{2})\s*$", re.I)


# Montant CHF écrit à la main au bas d'une facture étrangère : « CHF 92 6S » pour 92.65 (le point
# perdu, le 5 lu « S »). Lu 92.00, il passait pour le montant débité.
MANUSCRIT_DECIMALES_RE = re.compile(r"(\b(?:CHF|Fr\.?)\s*)(\d{1,4}) ([0-9OoSsIl]{2})\s*$")
_CHIFFRES_LUS = str.maketrans("OoSsIl", "005511")


def _decimales_manuscrites(m: re.Match) -> str:
    dec = m.group(3)
    if not re.search(r"\d", dec):
        return m.group(0)
    return f"{m.group(1)}{m.group(2)}.{dec.translate(_CHIFFRES_LUS)}"


def recoller_decimales(line: str) -> str:
    line = DECIMALES_DECOLLEES_RE.sub(r"\1\2\3", line)
    line = MANUSCRIT_DECIMALES_RE.sub(_decimales_manuscrites, line)
    return TOTAL_SANS_SEPARATEUR_RE.sub(r"\1\2.\3", line)


def has_amount(text: str) -> bool:
    return AMOUNT_RE.search(text) is not None
