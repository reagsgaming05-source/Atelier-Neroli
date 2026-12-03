# Décompte DGEO — courses d'école & camps (Blonay – St-Légier)

Logiciel local qui lit un dossier de décompte scanné (formulaire + toutes les pièces
justificatives), repère ce qui concerne les **accompagnants titrés** et remplit
automatiquement le fichier Excel « Décompte DGEO » (part à rembourser à la commune
par l'État de Vaud), avec le détail du calcul dans chaque libellé.

**Application fenêtrée autonome** : aucune donnée n'est envoyée sur Internet, aucun
navigateur n'est utilisé (interface native embarquée, lecture des scans par Tesseract OCR).

## Version portable Windows (recommandée) — aucune installation

1. Téléchargez **`DecompteDGEO-windows.zip`** depuis la page *Releases* du dépôt
   (version « Décompte DGEO — Windows portable »).
2. Décompressez le zip où vous voulez (Bureau, Documents, clé USB…).
3. Double-cliquez sur **`DecompteDGEO.exe`** : la fenêtre de l'application s'ouvre.

Python, l'interface et Tesseract OCR (avec les langues français / allemand / anglais) sont
**inclus dans le dossier** : rien à installer, rien n'est écrit dans le registre ni dans
*Program Files*, aucun navigateur n'est sollicité. Les dossiers analysés vont dans le
sous-dossier `data/` à côté de l'exécutable (avec le journal `decompte.log`).

Au premier lancement, Windows SmartScreen peut afficher « Windows a protégé votre
ordinateur » (exécutable non signé) : cliquez sur *Informations complémentaires* puis
*Exécuter quand même*. Si un antivirus bloque le fichier, ajoutez le dossier en exception.

L'exécutable est construit automatiquement par GitHub Actions
(`.github/workflows/build-windows.yml`) : PyInstaller + l'installateur Tesseract
d'UB Mannheim extrait avec 7-Zip + `fra`/`deu` de `tessdata_fast`, puis testé
(`build/smoke_test.py`) avant publication.

## Installation depuis les sources (Windows)

1. **Python 3.10 ou plus récent** : <https://www.python.org/downloads/windows/> — cochez
   « *Add python.exe to PATH* » pendant l'installation.
2. **Tesseract OCR** (lecture des scans) : installateur Windows
   <https://github.com/UB-Mannheim/tesseract/wiki> — pendant l'installation, dans
   *Additional language data*, cochez **French** (et *German* si vous avez des tickets
   en allemand). Si Tesseract n'est pas dans le PATH, définissez la variable
   d'environnement `TESSERACT_CMD` (chemin de `tesseract.exe`), ou copiez son dossier
   sous le nom `tesseract/` à côté de `run.bat` : il est détecté automatiquement.
3. Téléchargez ce dépôt (bouton *Code → Download ZIP*) et décompressez-le.
4. Double-cliquez sur **`run.bat`** : la première fois, l'environnement Python et les
   dépendances s'installent (une minute), puis la fenêtre de l'application s'ouvre.

### macOS / Linux

```bash
brew install tesseract tesseract-lang      # macOS (Homebrew)
# ou : sudo apt install tesseract-ocr tesseract-ocr-fra tesseract-ocr-deu   (Debian/Ubuntu)
./run.sh
```

Mode serveur local (interface dans le navigateur, optionnel) : `./run.sh --web --port 9000`.

## Utilisation

1. **Ouvrez le PDF** du dossier complet (formulaire de décompte de la commune + pièces
   numérotées) avec le bouton « Ouvrir un dossier PDF… ». Le type (course d'école / camp)
   est détecté ; vous pouvez le changer dans l'onglet 1.
2. **Dossier & effectifs** : les champs lus sur le formulaire sont pré-remplis (classe,
   enseignant-e, activité, dates, nombre d'élèves, enseignants DGEO…). Les champs
   manuscrits sont souvent illisibles : **c'est vous qui fixez les effectifs**.
   La **date du décompte** (écrite en bas du fichier Excel, à côté de « Date : ») est
   pré-remplie à la date du jour et se choisit avec le calendrier.
   - *Acc. titrés* (part État, colonne F) = enseignants DGEO + enseignants J&S.
   - *Acc. non titrés* (colonne D) = moniteurs J+S + autres accompagnants.
3. **Pièces** : chaque pièce détectée s'affiche avec son aperçu (cliquez pour voir la page
   entière et le texte lu), son type, son total, ses tarifs par personne, sa rubrique et
   son mode de calcul. Corrigez ce qui doit l'être, cochez/décochez les pièces à retenir.
4. **Lignes du décompte** : les lignes Excel sont recalculées à chaque modification
   (libellé avec le détail du calcul, montants, total arrondi à 0.05). Vous pouvez
   retoucher un libellé ou un montant ; « Recalculer » régénère tout depuis les pièces.
5. **Générer le fichier Excel** : le modèle officiel (course ou camp) est rempli avec ses
   formules (règle de trois `H/G11×F11`, total `MROUND(…, 0.05)`), nommé d'après le
   n° de dossier (ex. `ANS100325.xlsx`). Comme sur les décomptes faits à la main, une ligne
   en règle de trois porte en colonne H la somme de ses pièces (`=300.00+150.00`) et la règle de
   trois du modèle en colonne I ; une ligne de billets laisse H vide et porte en I le détail des
   tarifs adultes retenus (`=ROUND(6*2.80+2*2.10,2)`). Dans le tableau
   des lignes, la colonne *Calcul* permet de passer une ligne de l'un à l'autre.

Les PDF analysés et les images de pages sont conservés dans le dossier `data/` (local).

## À quoi sert ce décompte

La commune paie la sortie ou le camp, enseignant-e-s compris. Mais la commune n'est pas
l'employeur des enseignant-e-s : c'est l'État. Ce décompte chiffre donc **ce qu'ont coûté les
enseignant-e-s de l'État pendant l'activité**, et c'est cette part-là que l'État rembourse à la
commune. Les élèves et les accompagnant-e-s non titrés restent à la charge de la commune.

C'est ce qui explique le reste : pourquoi on ne retient que les *accompagnants titrés*, pourquoi
un billet de groupe se découpe en tarifs adultes, et pourquoi une facture globale se partage au
prorata du nombre de personnes.

## Règles appliquées

| Situation | Traitement |
|---|---|
| Récépissé (bulletin de versement QR), reçu de carte, pièce « taux de change » | **Jamais** retenus comme pièce (seul le ticket / la facture fait foi). Ils servent uniquement à retrouver un montant CHF ou un taux. |
| Billet avec tarifs par personne (ex. Mobilis « 3 Prix entier CHF 2.80 », MOB « 2 enseignants demi-tarif ») | **Saisie directe** (colonne I, écrite comme formule du détail) : pour chaque billet on retient au plus *N titrés* tarifs adultes, **d'abord les plein tarifs, puis les demi-tarifs** — un enfant a forcément un demi-tarif, donc le plein tarif d'un billet est celui d'un adulte ; s'il reste un-e titré-e à couvrir, on prend ensuite un demi-tarif. La colonne H reste vide, comme sur les décomptes faits à la main. Libellé : `Pces 1-4 (6*2.80+6*4.20+2*2.10)`. |
| Facture / montant global (bus, hôtel, auberge de jeunesse, musée ou activité au prix de groupe…) : le prix adulte n'est pas connu | **Règle de trois** (colonne H + formule du modèle) : montant ÷ total des personnes pendant l'activité × enseignant-e-s titré-e-s. Libellé : `Pce 2` ou `Pces 2-3 (300+150)`, les montants sans zéros inutiles comme à la main. |
| Accompagnants invités à 0.00 (ex. « INVITE MEDIATION ») ou aucun tarif adulte sur la pièce | Rien à charge de l'État : pièce exclue avec motif (modifiable). Retenue quand même, elle passe par la règle de trois sur son total (jamais une ligne vide). |
| Ce qui ne concerne que les élèves (pique-nique, repas de midi, collations « pour les élèves ») | Exclu : décochez la pièce. |
| Facture mixte (visite guidée + entrées des seuls élèves) | Seule la partie qui concerne aussi les enseignant·e·s compte : « Ne retenir qu'une partie… » donne le *montant retenu* de la pièce (la visite guidée), en règle de trois, avec son propre taux en EUR : `(200x0.9231)` dans le libellé. Ou bien « Retirer un montant… » enlève de la pièce ce qui ne concerne que les élèves (montant, devise, taux, motif) : `-(12*0.9415)` en fin de libellé, soustrait dans la colonne H. Comme à la main : `Pces 3+20-28 (97.55+276.03+(200x0.9231)+…+313.55+101.75-(12*0.9415))`, H = `=97.55+276.03+184.62+…+101.75-11.3`. |
| Dépense des seul·e·s enseignant·e·s (« repas prof midi ») — à confirmer | Comptée en entier, en saisie directe (calcul « montant entier ») : `Pce 2 (3.60+20.30)`. |
| Pièce en EUR | Montant CHF imprimé sur la pièce s'il existe, sinon taux d'une pièce « taux de change » / reçu de carte du dossier, sinon taux saisi dans l'interface. Un montant CHF connu (imprimé, ou débité sur le relevé du même montant) est écrit tel quel ; converti au taux, le libellé montre la conversion (`Pce 4 (45x0.9500)`). |
| Deux pièces de même montant | **Les deux sont comptées**, avec un avertissement sur la pièce et sur le dossier. Ce n'est pas forcément un doublon : quatre nuits dans une auberge font quatre fois la même somme. Écarter la seconde d'office faisait disparaître les trois quarts d'un hébergement sans rien dire, et une pièce écartée ne se réclame pas toute seule. S'il s'agit bien de la même dépense (lettre d'accompagnement qui répète une facture), décochez-en une. |
| **Nourriture**, course d'école comprise | Rubrique *Nourriture*, en règle de trois — jamais *Autre*. Un repas au restaurant ou de grosses courses pour la classe y ont leur place. Un petit achat (bonbons, goûter) ne vaut la peine que s'il pèse — de l'ordre d'une centaine de francs pour une vingtaine d'élèves ; en dessous, décochez-le. |
| **Cuisinier** (camp) | Son salaire et ses honoraires : sa propre ligne *Cuisinier*, en règle de trois. Les achats de nourriture, même faits par lui, restent dans *Nourriture*. La cuisine d'un chalet, elle, reste de l'hébergement. |
| **Voiture de camp** | Ce que l'enseignant·e a payé en prenant sa propre voiture : sa propre ligne *Voiture de camp*, en saisie directe, montant entier. **Une seule par décompte**, même si plusieurs enseignant·e·s ont pris leur voiture : la plus chère est gardée, pour favoriser la commune ; les autres sont exclues avec ce motif. |
| Rubriques | Course d'école : Transport / Activité / **Nourriture** / Autre. Camp : Nourriture / Hébergement / Transport / Voiture de camp / Activité / Autre / Cuisinier. Seules les rubriques utilisées apparaissent dans l'Excel, comme dans les décomptes établis à la main. Le modèle n'impose pas cette liste : `excel.py` écrit le nom de la rubrique dans la colonne B, ligne par ligne. |

Le logiciel corrige aussi les quantités mal lues sur un billet grâce au nombre de personnes
(« 43 Total ») et au montant total du billet (ex. `Ks Prix entier 4.20` + `4 demi-tarif 2.10`
+ 39 jeunes ⇒ 3 plein tarifs + 1 demi-tarif).

## Limites connues

- L'écriture manuscrite (effectifs, n° de pièces écrits à la main) n'est pas lue de façon
  fiable : **les effectifs se saisissent à la main**, toujours, quoi que le formulaire ait donné.
  Tout le calcul en dépend — sans accompagnant titré, la part de l'État vaut zéro.
- Le libellé de chaque ligne commence par les numéros des pièces (`Pce 1`, `Pces 1-3`, `Pces 3+20-28`), puis le
  détail entre parenthèses, comme sur les décomptes faits à la main : c'est ce
  qui permet de retrouver la pièce papier depuis le décompte.
- Un scan de mauvaise qualité peut donner un texte incomplet ; le total lu et les tarifs
  sont modifiables, et une pièce manquante peut être ajoutée à la main.
- Les décomptes déjà établis joints au PDF (page « Décompte DGEO ») sont ignorés.

## Développement

```bash
python -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt
python -m pytest            # tests unitaires (les tests sur vrais dossiers sont sautés sans PDF dans tests/fixtures/)
python -m decompte          # application fenêtrée (python -m decompte --web : serveur local)
pyinstaller build/decompte.spec --noconfirm   # dossier portable dist/DecompteDGEO/ (ajouter tesseract/ à côté)
python build/smoke_test.py  # test de fumée contre un serveur lancé
```

Structure : `decompte/ocr.py` (rendu + OCR + orientation) → `segment.py` (découpage des
pièces) → `forms.py` (formulaire) / `pieces.py` (tickets, factures) → `rules.py` (règles
de calcul) → `excel.py` (modèles `templates/`) ; `gui.py` (application fenêtrée Tkinter) ;
`app.py` + `static/` (interface web optionnelle, `--web`).
