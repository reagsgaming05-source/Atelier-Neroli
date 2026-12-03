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


def has_amount(text: str) -> bool:
    return AMOUNT_RE.search(text) is not None
