"""Règles de calcul de la part à charge de l'État de Vaud.

* Récépissés, reçus de carte et pièces « taux de change » ne sont jamais des pièces
  remboursables (ils servent seulement à retrouver un montant CHF ou un taux).
* Billet avec tarifs par personne → **saisie directe** : pour chaque billet on retient
  au maximum N tarifs adultes (N = accompagnants titrés), d'abord les plein tarifs,
  ensuite les demi-tarifs.
* Facture / montant global (hébergement, hôtel, bus, activité au prix de groupe…) → **règle de
  trois** dans l'Excel : coût total × titrés / total participants (formule du modèle).
* Accompagnants invités (0.00) ou pièce sans tarif adulte → rien à charge de l'État ; si une
  telle pièce est retenue quand même, elle passe par la règle de trois sur son total.
* Dans l'Excel, une ligne en règle de trois porte la somme de ses pièces en H (« =300+150 ») et la
  règle de trois du modèle en I ; une ligne de billets laisse H vide et porte en I le détail des
  tarifs adultes retenus (« =ROUND(6*2.80+2*2.10,2) »), comme sur les décomptes faits à la main.
* Pièce en EUR → montant CHF imprimé sur la pièce, sinon taux de change du dossier.
* Le libellé contient toujours le détail du calcul.
"""
from __future__ import annotations

from collections import OrderedDict
from decimal import ROUND_HALF_UP, Decimal
from typing import Optional

from .models import (
    RUBRIQUE_CUISINIER,
    RUBRIQUE_VOITURE,
    RUBRIQUES_CAMP,
    RUBRIQUES_COURSE,
    DecompteRow,
    Dossier,
    FareLine,
    Piece,
    ResultatPiece,
)

NON_REMBOURSABLES = {
    "recepisse": "Récépissé (bulletin de versement) : pas une pièce justificative",
    "recu_carte": "Reçu de paiement par carte : seul le ticket fait foi",
    "taux_change": "Pièce « taux de change » : sert uniquement à la conversion",
}


def arrondi(x: float, pas: str = "0.01") -> float:
    """Arrondi comme l'Excel du décompte : ROUND(x;2) pour un pas de 0.01, MROUND(x;0.05) pour 0.05.

    Le nombre est lu à 15 chiffres significatifs, comme Excel et LibreOffice : 100.50 ÷ 20 vaut
    5.02499999999999946… en binaire, mais 5.025 pour eux comme pour la personne qui compte. Puis on
    arrondit au plus proche, la moitié vers le haut (loin de zéro). L'arrondi de Python (« au pair »,
    et sur le binaire) donnait 5.00 là où l'Excel écrit 5.05 : la page, la caisse et l'Excel ne
    tombaient plus sur le même total."""
    p = Decimal(pas)
    return float((Decimal(f"{x:.15g}") / p).quantize(Decimal(1), rounding=ROUND_HALF_UP) * p)


def rubriques_for(type_activite: str) -> list[str]:
    return RUBRIQUES_CAMP if type_activite == "camp" else RUBRIQUES_COURSE


# ancien nom d'une rubrique (décompte gardé sur ce PC avant le changement) → nom actuel
RUBRIQUES_RENOMMEES = {"Cuisinière": RUBRIQUE_CUISINIER}


def normalize_rubrique(rubrique: str, type_activite: str) -> str:
    allowed = rubriques_for(type_activite)
    rubrique = RUBRIQUES_RENOMMEES.get(rubrique, rubrique)
    if rubrique in allowed:
        return rubrique
    return "Autre"


def _mode_piece(p: Piece, rub: str) -> str:
    """Calcul d'une pièce : la voiture de camp se compte toujours en entier (règle confirmée)."""
    return "entier" if rub == RUBRIQUE_VOITURE else p.mode


def _montant_chf(p: Piece, dossier: Dossier) -> float:
    """Montant retenu d'une pièce en CHF, pour comparer des pièces entre elles (0 s'il est inconnu)."""
    montant = _montant_retenu(p)
    if montant is None:
        return 0.0
    if p.currency == "EUR":
        rate = _eur_rate_for(p, dossier)
        return montant * rate if rate else 0.0
    return montant


def _voiture_comptee(dossier: Dossier, pieces: list[Piece]) -> Optional[Piece]:
    """Une seule voiture de camp par décompte, même si plusieurs enseignant·e·s ont pris la leur : la
    plus chère, pour favoriser la commune (règle confirmée)."""
    voitures = [p for p in pieces if normalize_rubrique(p.rubrique, dossier.type_activite) == RUBRIQUE_VOITURE]
    return max(voitures, key=lambda p: _montant_chf(p, dossier)) if voitures else None


# ---------------------------------------------------------------------------
# Proposition initiale (une seule fois, après l'analyse)
# ---------------------------------------------------------------------------


def numeroter(dossier: Dossier) -> None:
    """Numéros proposés à l'analyse, dans l'ordre de lecture, mais seulement aux justificatifs.

    Un reçu de carte, un récépissé ou une pièce « taux de change » accompagne un ticket et n'a pas
    de numéro à lui sur le papier. Lui en donner un décalait tous les suivants (le kiosque devenait
    4 au lieu de 3), jusque dans les libellés de l'Excel qui servent à retrouver le papier. La
    personne corrige ensuite d'après les numéros écrits sur les tickets."""
    rang = 0
    for p in dossier.pieces:
        if p.kind in NON_REMBOURSABLES:
            p.numero = ""
        else:
            rang += 1
            p.numero = str(rang)


def propose(dossier: Dossier) -> None:
    """Fixe inclusion / mode / rubrique de chaque pièce selon les règles."""
    seen_totals: dict[tuple[str, float], str] = {}
    for p in dossier.pieces:
        p.rubrique = normalize_rubrique(p.rubrique, dossier.type_activite)
        if p.kind in NON_REMBOURSABLES:
            p.include = False
            p.mode = "prorata"
            p.exclusion_reason = NON_REMBOURSABLES[p.kind]
            continue
        adults = p.adult_fares()
        invites = [f for f in p.fares if f.category == "invite"]
        kids = [f for f in p.fares if f.category == "enfant"]
        if p.rubrique == RUBRIQUE_VOITURE:
            p.mode = "entier"
        elif p.rubrique == RUBRIQUE_CUISINIER:
            p.mode = "prorata"  # sa propre ligne, en règle de trois
        if p.mode == "entier" or p.rubrique == RUBRIQUE_CUISINIER:
            # dépense des seul·e·s enseignant·e·s, désignée à la lecture, ou voiture de camp : comptée
            # en entier ; salaire ou honoraires du cuisinier : partagés
            p.include = _montant_retenu(p) is not None
            p.exclusion_reason = None if p.include else "Montant total illisible : à saisir ou à exclure"
        elif adults:
            p.mode = "direct"
            p.include = True
            p.exclusion_reason = None
        elif invites:
            p.mode = "direct"
            p.include = False
            p.exclusion_reason = "Accompagnants invités (0.00) : rien à charge de l'État"
        elif kids:
            # pas de prix adulte connu : si la pièce est retenue malgré tout, règle de trois sur son total
            p.mode = "prorata"
            p.include = False
            p.exclusion_reason = "Aucun tarif adulte lu sur la pièce (seulement des élèves) : à vérifier"
        else:
            p.mode = "prorata"
            if p.total is None:
                p.include = False
                p.exclusion_reason = "Montant total illisible : à saisir ou à exclure"
            else:
                p.include = True
                p.exclusion_reason = None
        # Deux pièces du même montant. Ce peut être un vrai doublon — une lettre d'accompagnement
        # qui répète le montant de la facture —, mais aussi deux nuitées ou deux repas au même
        # prix : dans une auberge, quatre nuits font quatre fois la même somme. Les écarter d'office
        # faisait disparaître les trois quarts d'un hébergement sans rien dire, et une pièce écartée
        # ne se réclame pas toute seule. On les garde donc toutes, et on le signale : c'est la
        # personne qui tranche, la pièce en main.
        if p.include and p.mode == "prorata" and p.total is not None and p.kind in ("facture", "autre"):
            key = (p.currency or "CHF", round(p.total, 2))
            if key in seen_totals:
                jumelle = seen_totals[key]
                p.notes.append(
                    f"Même montant que le justificatif n° {jumelle} ({p.total:.2f}) : deux nuitées ou deux repas"
                    " au même prix, ou bien la même dépense comptée deux fois — à vérifier."
                )
                dossier.warnings.append(
                    f"Justificatifs n° {jumelle} et n° {p.numero} : même montant ({p.total:.2f}). Les deux sont"
                    " comptés ; décochez-en un s'il s'agit de la même dépense."
                )
            else:
                seen_totals[key] = p.numero
    if dossier.taux_eur_chf is None:
        for p in dossier.pieces:
            if p.rate:
                dossier.taux_eur_chf = p.rate
                break
    comptee = _voiture_comptee(dossier, [p for p in dossier.pieces if p.include])
    for p in dossier.pieces:
        if p.include and comptee is not None and p is not comptee and p.rubrique == RUBRIQUE_VOITURE:
            p.include = False
            p.exclusion_reason = (f"Voiture de camp : une seule par décompte, la plus chère est gardée "
                                  f"(n° {comptee.numero or '?'}, {_fmt(_montant_chf(comptee, dossier))})")


# ---------------------------------------------------------------------------
# Calcul des lignes (à chaque modification)
# ---------------------------------------------------------------------------


def _fmt(x: float) -> str:
    return f"{x:.2f}"


def nombre_court(x: float) -> str:
    """Un montant écrit comme dans les décomptes faits à la main : sans zéros inutiles, « 85.8 »,
    « 1450 », « 313.55 »."""
    texte = f"{x:.2f}".rstrip("0").rstrip(".")
    return "0" if texte in ("", "-0") else texte


def _taux(rate: float, montant_eur: float) -> str:
    """Taux écrit dans le libellé et la formule d'un tarif en EUR : 4 décimales, davantage s'il le
    faut pour qu'on retrouve, en recalculant à la main ou dans l'Excel, le montant compté au centime
    (taux imprimé 785.58 ÷ 850 = 0.924211… : 10 × 45.00 × 0.9242 = 415.89, mais 415.90 compté)."""
    for decimales in range(4, 11):
        texte = f"{rate:.{decimales}f}"
        if arrondi(montant_eur * float(texte)) == arrondi(montant_eur * rate):
            return texte
    return f"{rate:.10f}"


def _ordre_numero(numero: str) -> tuple:
    """Ordre des numéros de pièce : 2 avant 10, puis ceux qui ne sont pas des nombres (« ? » en fin)."""
    n = numero.strip()
    return (0, int(n), "") if n.isdigit() else (1, 0, n)


def _piece_label(numeros: list[str]) -> str:
    """Numéros des pièces tels qu'on les écrit sur un décompte : « Pce 1 », « Pces 1-3 », « Pces 3+20-28 »
    (une suite avec un tiret, des pièces séparées avec un « + », comme sur les décomptes faits à la main).

    Un numéro répété ne s'écrit qu'une fois : plusieurs tickets rangés sous la même pièce (les
    courses d'un camp sous « pce 1 ») donnaient « Pces 1, 1, 1 ». Les numéros sont dans l'ordre,
    « ? » (justificatif sans numéro) à la fin : « Pces 3, ?, 1 » ne se lisait pas."""
    uniques = sorted(dict.fromkeys(n.strip() for n in numeros), key=_ordre_numero)
    if not uniques:
        return ""
    if len(uniques) == 1:
        return f"Pce {uniques[0]}"
    morceaux: list[str] = []
    ints = [int(n) for n in uniques if n.isdigit()]
    i = 0
    while i < len(ints):
        j = i
        while j + 1 < len(ints) and ints[j + 1] == ints[j] + 1:
            j += 1
        morceaux.append(f"{ints[i]}-{ints[j]}" if j > i else str(ints[i]))
        i = j + 1
    morceaux += [n for n in uniques if not n.isdigit()]
    return "Pces " + "+".join(morceaux)


def _libelle(detail: str, numeros: list[str]) -> str:
    """Libellé d'une ligne : les numéros des pièces, puis le détail entre parenthèses, comme sur les
    décomptes faits à la main : « Pces 9-19 (306.36+695.08+…) », « Pce 2 (3.60+20.30) », « Pce 4 ».
    Les numéros d'abord : c'est par eux qu'on retrouve la pièce papier, et un libellé trop long pour
    la case se coupe à l'impression par la fin, pas par les numéros."""
    label = _piece_label(numeros)
    return f"{label} ({detail})" if detail else label


def _besoin_taux(piece: Piece) -> bool:
    """Pièce en EUR, ou billet dont un tarif adulte est en EUR (ticket lu en CHF qui porte aussi un
    prix en EUR) : sans taux, la part de l'État ne se calcule pas."""
    return piece.currency == "EUR" or (piece.mode == "direct" and any(f.currency == "EUR" for f in piece.adult_fares()))


def _chf_debite(piece: Piece, dossier: Dossier) -> bool:
    """Le montant CHF réellement payé est connu : imprimé sur la pièce, ou sur le relevé (reçu de
    carte) du même montant en EUR. Le libellé montre alors ce montant, sans conversion."""
    if piece.currency != "EUR" or piece.total is None:
        return False
    if piece.total_chf and piece.total:
        return True
    return any(o is not piece and o.currency == "EUR" and o.total and o.total == piece.total and o.total_chf for o in dossier.pieces)


def _eur_rate_for(piece: Piece, dossier: Dossier) -> Optional[float]:
    """Taux EUR→CHF applicable à une pièce : implicite (CHF imprimé), sinon pièce, sinon dossier."""
    if not _besoin_taux(piece):
        return None
    if piece.currency == "EUR" and piece.total_chf and piece.total:
        return piece.total_chf / piece.total
    if piece.rate:
        return piece.rate
    autres = [o for o in dossier.pieces if o is not piece]
    # D'abord le montant CHF réellement débité pour ce même montant en EUR : reçu de carte, relevé
    # bancaire (« EUR 325.00 au cours de 0.9287 … = 306.36 », frais compris). C'est lui que retient
    # un décompte fait à la main. Il passait après le premier taux venu : une pièce « taux de
    # change » placée plus haut dans le dossier l'emportait, et la facture était convertie à ce taux
    # au lieu du montant payé. (Deux totaux illisibles ne sont pas « le même montant » : sans ce
    # garde-fou, une division par None faisait échouer le recalcul et l'export.)
    if piece.currency == "EUR" and piece.total is not None:
        for other in autres:
            if other.currency == "EUR" and other.total and other.total == piece.total and other.total_chf:
                return other.total_chf / other.total
    # sinon le taux d'une pièce « taux de change » ou d'un reçu de carte
    for other in autres:
        if other.kind in ("recu_carte", "taux_change") and other.rate:
            return other.rate
    return dossier.taux_eur_chf


def take_adult_fares(fares: list[FareLine], n_titres: int) -> list[tuple[int, float, str]]:
    """Retient jusqu'à n_titres tarifs adultes par billet : plein tarifs d'abord, puis demi-tarifs.

    Une pièce qui détaille plusieurs trajets (FareLine.trajet) compte comme autant de billets : jusqu'à
    n_titres tarifs adultes sur chacun, comme sur les décomptes faits à la main (facture CFF d'un
    voyage de groupe : 2 × le tarif adulte de chaque trajet).

    Retourne [(quantité retenue, prix unitaire, devise)]."""
    taken: list[tuple[int, float, str]] = []
    for trajet in sorted({f.trajet for f in fares}):
        remaining = n_titres
        ordered = sorted((f for f in fares if f.trajet == trajet), key=lambda f: (0 if f.category == "plein" else 1, -f.unit_price))
        for f in ordered:
            if f.category not in ("plein", "demi") or remaining <= 0:
                continue
            q = min(f.qty, remaining)
            if q > 0:
                taken.append((q, f.unit_price, f.currency))
                remaining -= q
    return taken


def _ens(n: int) -> str:
    """« 2 enseignant·e·s titré·e·s », « 1 enseignant·e titré·e »."""
    return f"{n} enseignant·e·s titré·e·s" if n > 1 else f"{n} enseignant·e titré·e"


def _pluriel(n: int, mot: str) -> str:
    return f"{n} {mot}s" if n > 1 else f"{n} {mot}"


def _resultat_partage(chf: float, dossier: Dossier, avant: str = "") -> ResultatPiece:
    """Montant global partagé (règle de trois) : montant ÷ total des personnes pendant l'activité ×
    enseignant·e·s titré·e·s. L'Excel le calcule sur la ligne ; ici, pour ce seul justificatif."""
    eff = dossier.effectifs
    if eff.total == 0:
        return ResultatPiece(montant=None, texte=f"{avant}{_fmt(chf)} à partager : remplissez les effectifs (section 2).")
    part = chf / eff.total * eff.titres
    return ResultatPiece(montant=part, texte=f"{avant}{_fmt(chf)} ÷ {_pluriel(eff.total, 'personne')} × {_ens(eff.titres)} = {_fmt(part)}")


def _resultat_direct(taken: list[tuple[int, float, str]], rate: Optional[float], n: int, adultes_billet: int) -> ResultatPiece:
    """Tarifs adultes retenus sur un billet, et ce qui n'est pas pour l'État."""
    termes, montant = [], 0.0
    for q, unit, cur in taken:
        if cur == "EUR":
            termes.append(f"{q} × {_fmt(unit)} EUR × {rate:.4f}")
            montant += arrondi(q * unit * rate)
        else:
            termes.append(f"{q} × {_fmt(unit)}")
            montant += arrondi(q * unit)
    texte = f"{' + '.join(termes)} = {_fmt(montant)} · {_ens(n)}"
    retenus = sum(q for q, _, _ in taken)
    reste = adultes_billet - retenus
    if reste > 1:
        texte += f" ; {reste} autres tarifs adultes du billet ne sont pas pour l'État"
    elif reste == 1:
        texte += " ; 1 autre tarif adulte du billet n'est pas pour l'État"
    elif retenus < n:
        texte += f" ; seulement {_pluriel(retenus, 'tarif adulte')} sur le billet"
    return ResultatPiece(montant=arrondi(montant), texte=texte)


def _groupe(groups, rub: str, mode: str) -> dict:
    return groups.setdefault((rub, mode), {"numeros": [], "ids": [], "parts": OrderedDict(), "entiers": [], "amounts": [], "details": [], "deductions": [], "totals": []})


def _montant_retenu(p: Piece) -> Optional[float]:
    """Ce qui compte de la pièce, dans sa devise : la partie retenue (facture mixte), sinon le total."""
    return p.montant_retenu if p.montant_retenu is not None else p.total


def _en_chf(p: Piece, montant: float, rate: Optional[float], dossier: Dossier) -> tuple[float, str, bool]:
    """Montant retenu en CHF, son texte dans le libellé, et s'il montre une conversion.

    Pièce en EUR dont le montant CHF payé est connu (imprimé, relevé du même montant) et retenue en
    entier : ce montant, tel quel, comme à la main. Convertie au taux, ou retenue en partie : la
    conversion se voit, « 200x0.9231 » — au taux propre à la partie retenue s'il est saisi (le
    décompte fait à la main convertit la visite guidée à 0.9231, quand le débit de la carte, frais
    compris, donne 0.9201)."""
    if p.currency != "EUR":
        chf = arrondi(montant)
        return chf, nombre_court(chf), False
    if p.taux_retenu:
        return arrondi(montant * p.taux_retenu), f"{nombre_court(montant)}x{_taux(p.taux_retenu, montant)}", True
    chf = arrondi(montant * rate)
    partielle = p.montant_retenu is not None and (p.total is None or abs(p.montant_retenu - p.total) > 0.004)
    if _chf_debite(p, dossier) and not partielle:
        return chf, nombre_court(chf), False
    return chf, f"{nombre_court(montant)}x{_taux(rate, montant)}", True


def _taux_general(dossier: Dossier) -> Optional[float]:
    """Taux EUR → CHF du dossier : pièce « taux de change » ou reçu de carte, sinon le taux saisi."""
    for other in dossier.pieces:
        if other.kind in ("recu_carte", "taux_change") and other.rate:
            return other.rate
    return dossier.taux_eur_chf


def _deductions(p: Piece, rate: Optional[float], dossier: Dossier) -> Optional[list[tuple[str, float]]]:
    """Ce qu'on retire de la pièce : [(texte du libellé, montant CHF)], « -(12*0.9415) » ou « -12.5 ».
    None : une déduction en EUR sans taux (ni le sien, ni celui de la pièce ou du dossier)."""
    out = []
    for d in p.deductions:
        if not d.montant:
            continue  # ligne ajoutée à la page, montant pas encore tapé
        if d.devise == "EUR":
            taux = d.taux or (rate if p.currency == "EUR" else None) or _taux_general(dossier)
            if not taux:
                return None
            out.append((f"-({nombre_court(d.montant)}*{_taux(taux, d.montant)})", arrondi(d.montant * taux)))
        else:
            out.append((f"-{nombre_court(d.montant)}", arrondi(d.montant)))
    return out


def compute_rows(dossier: Dossier) -> None:
    n = dossier.effectifs.titres
    warnings = [w for w in dossier.warnings if not w.startswith("[calcul]")]
    if n == 0:
        warnings.append("[calcul] Aucun·e enseignant·e titré·e dans les effectifs : rien n'est à la charge de l'État.")
    # Ce que chaque justificatif retenu apporte, en clair. Le « 3 tarifs adultes sur le billet, 2
    # titrés retenus » était un avertissement, affiché en orange dans les effectifs, loin du billet
    # et comme un doute : c'est la règle appliquée normalement, et elle se lit sur le billet.
    resultats: dict[int, ResultatPiece] = {}
    groups: "OrderedDict[tuple[str, str], dict]" = OrderedDict()
    voiture = _voiture_comptee(dossier, [p for p in dossier.pieces if p.include])
    for p in dossier.pieces:
        if not p.include:
            continue
        # Sans numéro (reçu de carte compté malgré tout, justificatif ajouté à la main), « ? » :
        # le rang de lecture interne ne correspond à rien sur le papier, et pouvait même tomber sur
        # le numéro d'un autre justificatif (« Pces 2, 3, 3 »).
        num = p.numero or "?"
        if not p.numero:
            warnings.append("[calcul] Un justificatif compté est sans numéro : écrivez le n° inscrit sur le ticket (section 3).")
        rub = normalize_rubrique(p.rubrique, dossier.type_activite)
        if rub == RUBRIQUE_VOITURE and p is not voiture:
            warnings.append(f"[calcul] Justificatif n° {num} : une seule voiture de camp par décompte, la plus chère (n° {voiture.numero or '?'}) est comptée.")
            resultats[p.id] = ResultatPiece(texte=f"une seule voiture de camp par décompte : la plus chère, n° {voiture.numero or '?'}, est comptée.")
            continue
        rate = _eur_rate_for(p, dossier)
        # (un tarif en EUR sur un billet lu en CHF faisait échouer tout le recalcul : « Le calcul
        # n'a pas pu être refait », faute de taux pour le convertir)
        if _besoin_taux(p) and rate is None and not (p.currency == "EUR" and p.taux_retenu and _mode_piece(p, rub) != "direct"):
            warnings.append(f"[calcul] Justificatif n° {num} en EUR sans taux de change : non compté. Indiquez le taux EUR → CHF (section 2).")
            resultats[p.id] = ResultatPiece(texte="indiquez le taux EUR → CHF (section 2).")
            continue
        mode = _mode_piece(p, rub)
        if mode == "direct":
            taken = take_adult_fares(p.fares, n)
            adults_on_ticket = sum(f.qty for f in p.adult_fares())
            if taken or n == 0:
                g = _groupe(groups, rub, "direct")
                g["numeros"].append(num)
                g["ids"].append(p.id)
                for q, unit, cur in taken:
                    k = (unit, cur, rate if cur == "EUR" else None)
                    g["parts"][k] = g["parts"].get(k, 0) + q
                # coût total des billets (affiché à la page pour information ; la colonne H de l'Excel reste vide)
                if p.total is not None:
                    g["totals"].append(arrondi(p.total * rate) if p.currency == "EUR" else arrondi(p.total))
                resultats[p.id] = _resultat_direct(taken, rate, n, adults_on_ticket) if taken else ResultatPiece(montant=0.0, texte=f"{_ens(n)} : rien pour l'État.")
                continue
            # prix adulte inconnu : la pièce passe par la règle de trois sur son total (colonne H + formule)
            if p.total is None:
                # (sans être annoncée dans le libellé de la ligne, puisqu'elle ne compte pour rien)
                warnings.append(f"[calcul] Justificatif n° {num} : aucun tarif adulte retenu et total illisible : non compté.")
                resultats[p.id] = ResultatPiece(texte="aucun tarif adulte lu, et le total est illisible.")
                continue
            warnings.append(f"[calcul] Justificatif n° {num} : aucun tarif adulte lisible, son total ({_fmt(p.total)}) est partagé en règle de trois.")
            mode = "prorata"
        avant = "Aucun tarif adulte lisible, le total est partagé : " if mode != _mode_piece(p, rub) else ""
        montant = _montant_retenu(p)
        if montant is None:
            warnings.append(f"[calcul] Justificatif n° {num} : total illisible, non compté.")
            resultats[p.id] = ResultatPiece(texte="total illisible, à saisir ci-dessus.")
            continue
        deductions = _deductions(p, rate, dossier)
        if deductions is None:
            warnings.append(f"[calcul] Justificatif n° {num} : une déduction en EUR n'a pas de taux : non compté. Indiquez son taux.")
            resultats[p.id] = ResultatPiece(texte="une déduction en EUR attend son taux.")
            continue
        chf, texte, conversion = _en_chf(p, montant, rate, dossier)
        if p.currency == "EUR":
            avant += f"{_fmt(montant)} EUR = {_fmt(chf)} CHF ; "
        if p.montant_retenu is not None and p.total is not None and abs(p.montant_retenu - p.total) > 0.004:
            avant = f"partie retenue {_fmt(p.montant_retenu)} sur {_fmt(p.total)} {p.currency or 'CHF'} ; " + avant
        net = arrondi(chf - sum(m for _, m in deductions))
        if deductions:
            avant += f"{_fmt(chf)} moins {' et '.join(_fmt(m) for _, m in deductions)} retirés = {_fmt(net)} ; "
        if mode == "entier":
            # dépense des seul·e·s enseignant·e·s : comptée en entier, en saisie directe
            g = _groupe(groups, rub, "direct")
            g["numeros"].append(num)
            g["ids"].append(p.id)
            if n == 0:
                resultats[p.id] = ResultatPiece(montant=0.0, texte=f"{_ens(n)} : rien pour l'État.")
                continue
            formule = f"{_fmt(montant)} EUR*{_taux(p.taux_retenu or rate, montant)}" if conversion else _fmt(chf)
            formule += "".join(f" + -{_fmt(m)}" for _, m in deductions)
            # en saisie directe, les montants gardent leurs centimes, comme à la main : « Pce 2 (3.60+20.30) »
            libelle = (f"({texte})" if conversion else _fmt(chf)) + "".join(t for t, _ in deductions)
            g["entiers"].append((num, net, libelle, formule))
            resultats[p.id] = ResultatPiece(montant=net, texte=f"{avant}{_fmt(net)} en entier : dépense des enseignant·e·s seul·e·s")
            continue
        g = _groupe(groups, rub, "prorata")
        g["numeros"].append(num)
        g["ids"].append(p.id)
        g["amounts"].append(net)
        g["details"].append((num, texte, conversion, chf))
        # les déductions s'écrivent en fin de ligne, comme à la main : « …+101.75-(12*0.9415) »
        g["deductions"] += [(num, t, -m) for t, m in deductions]
        resultats[p.id] = _resultat_partage(net, dossier, avant)

    rows: list[DecompteRow] = []
    order = rubriques_for(dossier.type_activite)
    for (rub, mode), g in sorted(groups.items(), key=lambda kv: (order.index(kv[0][0]) if kv[0][0] in order else 99, 0 if kv[0][1] == "direct" else 1)):
        if not g["ids"]:
            continue
        if mode == "direct":
            terms, formules = [], []
            total = 0.0
            for (unit, cur, rate), q in g["parts"].items():
                if cur == "EUR":
                    chf = arrondi(q * unit * rate)
                    terms.append(f"{q}*{_fmt(unit)} EUR*{_taux(rate, q * unit)}")
                else:
                    chf = arrondi(q * unit)
                    terms.append(f"{q}*{_fmt(unit)}")
                formules.append(terms[-1])
                total += chf
            # montants comptés en entier, dans l'ordre des numéros : « Pce 2 (3.60+20.30) »
            for _, chf, texte, formule in sorted(g["entiers"], key=lambda x: _ordre_numero(x[0])):
                terms.append(texte)
                formules.append(formule)
                total += chf
            if not terms:
                continue
            # un seul montant entier, en francs : le libellé n'a pas à le répéter (« Pce 8 »)
            seul = not g["parts"] and len(g["entiers"]) == 1 and g["entiers"][0][2] == _fmt(g["entiers"][0][1])
            libelle = _libelle("" if seul else "+".join(terms), g["numeros"])
            cout_total = arrondi(sum(g["totals"])) if g["totals"] else None
            rows.append(DecompteRow(rubrique=rub, libelle=libelle, mode="direct", cout_total=cout_total, cout_direct=arrondi(total), pieces=g["ids"], formule=" + ".join(formules)))
        else:
            total = arrondi(sum(g["amounts"]))
            # Les montants dans l'ordre des numéros de pièce, comme les numéros du libellé : « Pces 2+4
            # (10.00+20.00) » donnait 10.00 à la pièce 2 alors qu'il était celui de la pièce 4.
            # Chaque montant garde son texte (une pièce en EUR convertie au taux montre sa conversion) :
            # les repérer par leur valeur ferait disparaître un montant égal par hasard à un autre.
            details = sorted(g["details"], key=lambda x: _ordre_numero(x[0]))
            deductions = sorted(g["deductions"], key=lambda x: _ordre_numero(x[0]))
            # une conversion parmi d'autres montants se met entre parenthèses : « 97.55+(200x0.9231) »,
            # et les déductions suivent, en fin de ligne : « …+101.75-(12*0.9415) »
            avec_detail = len(details) > 1 or any(conv for _, _, conv, _ in details) or bool(deductions)
            entre = len(details) > 1 or bool(deductions)
            detail = ("+".join(f"({t})" if conv and entre else t for _, t, conv, _ in details) + "".join(t for _, t, _ in deductions)) if avec_detail else ""
            montants = [m for *_, m in details] + [m for _, _, m in deductions]
            rows.append(DecompteRow(rubrique=rub, libelle=_libelle(detail, g["numeros"]), mode="prorata", cout_total=total, montants=montants, pieces=g["ids"]))
    dossier.rows = rows
    dossier.resultats = resultats
    dossier.warnings = warnings
    dossier.total = compute_total(dossier)


def row_amount_etat(row: DecompteRow, dossier: Dossier) -> float:
    """Montant à charge de l'État pour une ligne (colonne J), comme l'Excel le calcule."""
    if row.mode == "direct":
        return arrondi(row.cout_direct or 0.0)
    eff = dossier.effectifs
    if eff.total == 0 or row.cout_total is None:
        return 0.0
    # le montant tel que l'Excel l'écrit en H, au centime : un montant retouché à la main avec trois
    # décimales (10.045) était partagé tel quel ici, mais arrondi (10.05) dans l'Excel
    return arrondi(row.cout_total) / eff.total * eff.titres


def round_005(x: float) -> float:
    """Total arrondi à 0.05, comme MROUND(…;0.05) de l'Excel : 5.025 donne 5.05."""
    return arrondi(x, "0.05")


def compute_total(dossier: Dossier) -> float:
    return round_005(sum(row_amount_etat(r, dossier) for r in dossier.rows))
