"""Le cuisinier ne compte pas dans le total des personnes de la règle de trois (règle confirmée).

Le formulaire de la commune le range sous « autres », avec « Noms et fonction (ex. cuisinier) ».
Total des personnes = enseignant·e·s + élèves + accompagnant·e·s non titré·e·s, sans le cuisinier."""
from pathlib import Path

from decompte.forms import parse_form
from tests.test_lecture_dossier_reel import page

STATIC = Path(__file__).resolve().parents[1] / "decompte" / "static"
NOTE = "cuisinier·ère lu·e sous « autres » : pas compté·e dans le total des personnes"


def formulaire(ligne_autres: str) -> list[str]:
    return [
        "Formulaire de décompte camp & course pour les écoles de Blonay - St-Légier",
        "Type d'activité: Camp Nom de l'activité : Camp de ski",
        "Classe(s) participante(s): 8P2 Dates : du 09.02.26 Budget total accordé par la",
        "au 13.02.26 selon le projet de sortie : 9000.00",
        "Nombre de participants 20 élèves 2 enseignants DGEO Noms des enseignants : A. Berger, T. Morel",
        "5 accompagnants enseignants avec J&S Noms des enseignants :",
        "moniteurs J+S Noms des accompagnants J +S:",
        ligne_autres,
        "DEPENSES Descriptif Payées par l'enseignant-e Payées par la commune Coût total",
        "Hébergement Chalet des Alpes 1 2400.00",
        "Total des dépenses 2400.00",
    ]


def test_cuisiniere_sous_autres_ne_compte_pas_dans_le_total():
    """« 3 autres : L. Duvernay (parent), S. Monod (cuisinière) » : 2 non titré·e·s, pas 3 ; le total
    des personnes passe de 25 à 24, et la personne le voit dans une note."""
    f = parse_form([page(1, formulaire("3 autres Noms et fonction (ex. cuisinier): L. Duvernay (parent), S. Monod (cuisinière), Ch. Dupraz aide"))])
    eff = f["effectifs"]
    assert (eff.eleves, eff.titres, eff.autres, eff.total) == (20, 2, 2, 24)
    assert NOTE in f["warnings"]
    # l'écart avec « 3 accompagnants » vient du cuisinier, pas d'une mauvaise lecture : pas d'alerte
    assert not any("répartition lue" in w for w in f["warnings"])


def test_exemple_imprime_ex_cuisinier_n_est_pas_une_personne():
    """L'exemple imprimé « (ex. cuisinier) », même mal lu, ne retire personne."""
    for ligne in ("1 autres Noms et fonction (ex. cuisinier): L. Duvernay maman",
                  "1 autres Noms et fonction (ex, culsinier): L. Duvernay maman"):
        f = parse_form([page(1, formulaire(ligne))])
        assert f["effectifs"].autres == 1, ligne
        assert NOTE not in f["warnings"]


def test_page_champ_autres_dit_sans_le_cuisinier():
    js = (STATIC / "app.js").read_text(encoding="utf-8")
    assert 'effField("Autres accompagnant·e·s", "autres", "(parents, aides…, sans le cuisinier)")' in js
