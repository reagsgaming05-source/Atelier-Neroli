# Atelier-Neroli

## Blonay PDF — un logiciel PDF complet dans le navigateur

`outils/blonay-pdf.html` est un fichier HTML autonome qui offre les fonctions
d'un logiciel PDF professionnel. Tout le traitement se fait sur l'ordinateur de
l'utilisateur : aucun fichier n'est envoyé sur un serveur.

### Organiser

- ouvrir un ou plusieurs PDF (bouton « Ouvrir » ou glisser-déposer) ;
- réorganiser les pages en les faisant glisser, ou en tapant directement le
  numéro de la position voulue sous la page ;
- déplacer une sélection de pages d'un bloc vers un numéro précis ;
- retirer, dupliquer, pivoter des pages ; retirer un document entier ;
- fusionner plusieurs documents, chaque page gardant la couleur de son origine ;
- insérer des pages vierges (A4, A5, A3, Letter, Legal, portrait ou paysage) ;
- convertir des images JPEG, PNG et WebP en pages ;
- détecter et retirer les pages vides d'un document scanné, après vérification
  page par page ;
- diviser le document : une page par fichier, par lots ou par plages, réunis
  dans une archive ZIP ;
- redimensionner toutes les pages à un format standard avec marge.

### Modifier

L'éditeur de page (double-clic sur une page) permet de corriger le texte
existant, d'ajouter du texte, de surligner, d'encadrer, de dessiner à main
levée, de signer, d'insérer une image et de caviarder. Chaque annotation se
déplace, se redimensionne et se supprime.

La correction du texte repère les lignes de la page et les encadre. Un clic
reprend la ligne telle quelle, avec sa taille, sa police approchée, la couleur
de son encre et celle de son fond, toutes deux relevées sur la page. Le texte
saisi remplace l'ancien, recouvert. Une case permet d'effacer réellement le
texte d'origine : la page concernée est alors convertie en image à l'export,
faute de quoi l'ancien texte resterait retrouvable par copier-coller.

- filigrane : texte, police, taille, angle, couleur, opacité, au centre ou en
  mosaïque ;
- en-tête et pied de page sur six zones, avec les codes `{p}`, `{n}`, `{date}`,
  `{file}` et `{bates}` ;
- numérotation des pages, y compris la numérotation Bates avec préfixe.

### Formulaires

Les champs d'un PDF de formulaire (texte, cases à cocher, listes, choix) sont
détectés et remplissables. Les valeurs peuvent rester modifiables ou être
aplaties. Si les pages sont réorganisées ou fusionnées, l'aplatissement est
appliqué automatiquement pour conserver les valeurs saisies.

### Exporter

- le PDF complet, ou seulement les pages sélectionnées ;
- les pages en images PNG ou JPEG (72, 150 ou 300 ppp) ;
- le texte du document en fichier `.txt` ;
- une version allégée : les pages sont converties en images, avec comparaison
  des tailles avant et après.

### Protéger

- mot de passe d'ouverture et mot de passe propriétaire, chiffrement AES-256 ;
- autorisations : impression, copie, modification, annotation, remplissage des
  formulaires, réorganisation ;
- aplatissement des champs de formulaire ;
- caviardage réel : le texte caviardé est retiré du flux de la page, qui reste
  vectorielle quand sa police le permet ; sinon la page est convertie en image, ce
  qui supprime définitivement le texte masqué.

Les PDF protégés par mot de passe peuvent être ouverts : le mot de passe est
demandé à l'ouverture.

### Document

- propriétés : titre, auteur, sujet, mots-clés ;
- recherche de texte dans toutes les pages, avec extrait et accès direct à la
  page trouvée ; **remplacer partout** (chaque bloc est corrigé comme dans
  l'éditeur, le texte d'origine effacé du fichier) et **caviarder partout** ;
- **copier un tableau vers Excel** : les colonnes sont repérées d'après les
  blancs qui traversent les lignes, le résultat se colle dans Excel (Ctrl+V,
  une cellule par colonne) ou s'enregistre en CSV ;
- **reconnaître le texte (OCR)** d'un scan, en français et en allemand,
  entièrement sur le poste : le texte sert à la recherche, au remplacement,
  au tableau et à la correction dans l'éditeur, et repart dans le PDF exporté,
  invisible mais sélectionnable et cherchable ;
- **corriger un mot sur un scan à l'identique** : une fois la page reconnue,
  le mot corrigé est recomposé avec les lettres du scan lui-même (même ligne,
  sinon même corps et même graisse ailleurs sur la page), la suite de la ligne
  glisse avec ses propres pixels, et le reste de la page ne bouge pas ; une
  lettre absente de la page est dessinée dans la police la plus proche, calée
  sur la hauteur et le trait mesurés ;
- **comparer deux versions** : pages côte à côte, mots retirés et ajoutés
  en couleur, page par page.

### Ce que la version 2 ajoute

Dix ajouts, choisis pour le travail de bureau au quotidien :

1. **Reconnaissance de texte (OCR)** locale, français et allemand, scans
   cherchables à l'export.
2. **Dossier de pièces** : chaque document devient une pièce numérotée —
   sommaire, intercalaires « Pièce n° », mention sur chaque page, pagination
   continue, un signet par pièce.
3. **Rechercher, remplacer partout, caviarder partout.**
4. **Copier un tableau vers Excel.**
5. **Tampons** (Reçu le, Payé, Copie conforme, Visé, Approuvé…) avec la date
   du jour, tampons personnels et **signatures mémorisés** sur le poste
   (dossier `data/`, jamais dans un PDF sans les y poser).
6. **Traiter plusieurs fichiers** : pages vides, compression, numérotation,
   protection, images en PDF, séparer, extraire le texte — en série, sans
   toucher au document ouvert ; résultats dans une archive ZIP.
7. **Vrais commentaires PDF** : surlignages, cadres, dessins, textes libres
   et tampons partent avec leur apparence en annotations que le destinataire
   retrouve, déplace ou retire dans Acrobat — ou figés dans la page, au choix
   (outil Aplatir).
8. **Comparer deux versions.**
9. **Signets** : le plan du document, repris du PDF ouvert, complété, exporté ;
   **lecture deux pages côte à côte**.
10. **Onglets** : plusieurs documents dans une fenêtre (Ctrl+T, Ctrl+W,
    Ctrl+Tab), une page se glisse d'un onglet à l'autre. « Ouvrir » ouvre à
    part ; « Ajouter au document » combine.

### Et depuis

Ce qu'une relecture complète du logiciel a fait ajouter ensuite :

- **Enregistrer** (Ctrl+S) réécrit le fichier ouvert, dans l'application Windows,
  après une confirmation la première fois pour chaque fichier ; **Enregistrer
  sous…** (Ctrl+Maj+S) crée un nouveau fichier. *Fichier › Récents* rouvre les
  derniers documents, et la page d'accueil les liste.
- **Récupération après plantage** : le travail en cours est mis de côté dans
  `data/recuperation/` quelques secondes après chaque changement, effacé à
  l'enregistrement ou à la fermeture voulue ; s'il en reste au lancement
  suivant, l'application propose de le récupérer, modifications comprises.
- **Sélection de texte en mode Lire**, copier-coller compris, sur un PDF
  texte comme sur un scan reconnu.
- **Caviardage et effacement sans convertir la page en image** : le texte
  visé est retiré du flux de la page, qui reste vectorielle (texte net,
  fichier léger). Si une image passe sous le rectangle, **seule cette
  image est refaite** — avec la zone peinte dans ses pixels mêmes — et non
  la page entière : sur un scan reconnu, le texte invisible de l'OCR reste
  donc sélectionnable partout, sauf sous le rectangle, où le mot est retiré
  du fichier lui aussi. La page n'est convertie en image que si le contenu
  masqué ne se laisse pas retoucher autrement (image posée de travers ou
  servant à plusieurs endroits, dégradé, police illisible) ; le journal le
  dit alors.
- **Un PDF piégé ne peut rien exécuter** : pdf.js est appelé partout avec
  `isEvalSupported: false` (il dessine les polices sans compiler de code tiré
  du document, ce qui ferme la faille CVE-2024-4367 de la version 3.11 embarquée,
  y compris sur la page en ligne qui n'a pas de règle de sécurité), et les pages
  hors ligne interdisent `eval`. Dans l'application Windows, **« Enregistrer »
  ne réécrit qu'un PDF que l'application a elle-même ouvert ou enregistré**
  (`outils/desktop/ecriture-permise.js`) : même une page détournée ne pourrait
  pas déposer un fichier ailleurs sur le poste. `outils/test/securite.test.js`
  et le test de fumée le vérifient.
- **Commentaires déjà présents** dans un PDF reçu : listés, et retirés d'un
  clic (outil Commentaires).
- **Annuler** une longue opération (OCR, lot, assemblage) : bouton en bas,
  ou Échap.
- **Journal** : ce qui a été contourné pendant une opération (police
  illisible, lien perdu, commentaire ignoré…) n'est plus silencieux ; un
  bouton en bas de la fenêtre l'ouvre.
- **Comparer** : reconnaissance à la demande quand une version est un scan,
  et une vue « aspect » qui marque en rouge ce qui change à l'image.
- **Rechercher** (Ctrl+F) : le panneau flotte à côté du document au lieu de
  le masquer, chaque occurrence est **surlignée sur la page**, Entrée ou
  *Suivant* passe à la suivante (Maj+Entrée à la précédente), et l'option
  **mot entier** évite qu'« aire » trouve « affaire ».
- **Menus contextuels** : clic droit sur une page (pivoter, modifier,
  signet, copier le texte, dupliquer, extraire, supprimer) et sur un onglet
  (enregistrer, enregistrer sous, nouvel onglet, fermer, fermer les autres).
- **Tableau vers Excel sur plusieurs pages** d'un coup, les lignes se
  suivent, et les **montants deviennent des nombres** (1'234.50 → 1234.50,
  monnaie et espaces retirés, séparateur décimal au choix) : Excel les
  additionne sans retouche.
- **Reconnaissance de texte** : le temps restant est annoncé pendant le
  travail.
- **Impression** : qualité au choix (fine 300 ppp, normale 200, rapide 150).
  Le document part en images : c'est ce qui permet d'envoyer directement à
  l'imprimante sans autre fenêtre, et Chromium ne sait pas imprimer un PDF
  en vectoriel depuis une application ; à 300 ppp, la différence ne se voit
  pas sur papier.

## Les deux fichiers

| Fichier | Poids | Internet |
| --- | --- | --- |
| `outils/blonay-pdf.html` | 0,5 Mo | requis à l'ouverture, pour charger pdf.js, pdf-lib, JSZip et, à la demande, le moteur OCR |
| `outils/blonay-pdf-hors-ligne.html` | 9 Mo | aucun : les bibliothèques, le moteur OCR et les modèles français et allemand sont inclus dans le fichier |

Les deux fichiers offrent les mêmes fonctions. La version hors ligne convient
aux postes sans accès internet ou derrière un filtrage strict (c'est elle que
l'application Windows embarque). Les deux utilisent les polices du système
(Segoe UI sous Windows) : aucune police n'est téléchargée.

Les deux sont produits à partir d'une source unique par `outils/build.js`.

## Utilisation

1. Télécharger l'un des deux fichiers.
2. L'ouvrir avec un navigateur récent (Chrome, Edge, Firefox ou Safari) en
   double-cliquant dessus.
3. Ouvrir ses PDF, travailler, puis cliquer sur « Exporter le PDF », en bas de
   la colonne de gauche.

Toutes les actions sont écrites en mots dans la colonne de gauche (onglet
*Actions*), rangées par famille : *Document*, *Pages*, *Protéger*, *Signer et
annoter*, *Chercher*, *Envoyer*. La reconnaissance de texte (OCR) se lance
depuis *Chercher › Reconnaître le texte* : elle tourne sur le poste, rien
n'est envoyé.

## Version portable Windows (recommandée) — application fenêtrée, aucune installation

1. Téléchargez **`BlonayPDF-windows.zip`** depuis la page *Releases* du dépôt (version
   « Blonay PDF — Windows portable (dernière version) »).
2. Décompressez le zip où vous voulez (Bureau, Documents, clé USB…).
3. Double-cliquez sur **`BlonayPDF.exe`** : la fenêtre de l'application s'ouvre.

Tout est inclus dans le dossier : rien à installer, rien n'est écrit dans le registre ni dans
*Program Files*, aucun navigateur n'est sollicité, aucune donnée ne quitte le PC. Les réglages
mémorisés (vue, zoom, thème, taille des vignettes) vont dans le sous-dossier `data/` à côté de
l'exécutable.

**Ce que `data/` contient est en clair, sans mot de passe** : tampons, signatures manuscrites,
fichiers récents, et le travail mis de côté pour la récupération — qui contient une copie des
documents ouverts. Quiconque ouvre la session Windows, ou récupère la clé USB si l'application
y tourne, peut lire ces documents et reposer la signature mémorisée sur un PDF. Le chiffrer
n'y changerait rien tant que la clé dort à côté : ce qui protège ici, c'est la session
Windows. D'où trois consignes, reprises dans le `LISEZMOI-portable.txt` livré avec le dossier :
verrouiller sa session en quittant son bureau, ne pas mémoriser sa signature sur un poste
partagé ou une clé qui circule (la tracer au moment de signer, sans cocher « Mémoriser »), et
se servir de *Fichier › Ouvrir le dossier des données* pour vider ce qu'on ne veut pas y
laisser.

La fenêtre a son menu — *Fichier* (Ouvrir, Récents, Ajouter au document, Nouvelle fenêtre,
Enregistrer, Enregistrer sous…, Imprimer, dossier des données), *Affichage* (Lire, Organiser,
zoom, thème, plein écran), *Outils*, *Aide* (raccourcis, à propos). « Enregistrer » (Ctrl+S)
réécrit le fichier ouvert, après confirmation la première fois pour chaque fichier ;
« Enregistrer sous… » (Ctrl+Maj+S) ouvre la boîte de Windows. Le travail en cours est mis de
côté dans `data/recuperation/` quelques secondes après chaque changement et effacé à
l'enregistrement : après un arrêt brutal, il est proposé au lancement suivant. « Imprimer »
connaît vos imprimantes et envoie directement —
imprimante choisie, recto verso, copies, couleur ou noir et blanc, livret, plusieurs pages par
feuille, papier, échelle (ajuster, taille réelle, réduire les pages hors format, pourcentage),
orientation, source de papier selon le format de la page — sans autre fenêtre. Chaque page du
document donne exactement une feuille : aucune page blanche ne s'intercale. Le papier part sous
son nom (A4, A3, Letter…), pour que le pilote garde le bon bac et le recto verso ; un document
aux formats mêlés part en un envoi par suite de pages de même format. « Propriétés… », à côté
de l'imprimante, ouvre directement les préférences d'impression de son pilote (bac, qualité,
finition), sans passer par la fenêtre d'impression de Windows ; ce qui est choisi dans
l'application (recto verso, copies, couleur, papier) reste prioritaire.

Chaque PDF double-cliqué s'ouvre par défaut dans **sa propre fenêtre**, comme dans Acrobat :
deux documents ouverts depuis le bureau restent deux documents. Cela fait deux façons d'en
ouvrir plusieurs — fenêtres depuis le bureau, onglets depuis l'application — et on peut s'y
perdre : *Fichier › Toujours ouvrir en onglet* range les doubles-clics dans la fenêtre déjà
ouverte, et le réglage est retenu dans `data/`. Les combiner en un seul document reste un
choix à part : *Fichier › Ajouter au document…*, ou le bouton « Ajouter un document ».
Fermer avec des modifications non enregistrées demande d'abord confirmation.

L'ancienne version (avant les dix ajouts de la version 2) reste disponible telle quelle dans
la release **« Blonay PDF — version 1 »** (`BlonayPDF-v1-windows.zip`) : si quelque chose
ne va pas dans la nouvelle, décompressez celle-là à côté et continuez. Le zip est celui publié
le 14 septembre 2026, construit depuis le commit `0ed7dac` ; le tag git `blonaypdf-v1` que
l'action de release a créé pointe, lui, sur `main`, et le jeton du workflow n'a pas le droit de
le déplacer. Pour le remettre d'équerre depuis un poste qui a les droits :
`git push --force origin 0ed7dac09ea1b2ac101842bb5de278607ef82a0e:refs/tags/blonaypdf-v1`.

Au premier lancement sur un PC personnel, Windows SmartScreen peut afficher « Windows a
protégé votre ordinateur » (exécutable non signé) : cliquez sur *Informations complémentaires*
puis *Exécuter quand même*.

### Sur les PC d'une administration (postes verrouillés, sans droits d'administrateur)

Là où un service informatique gère les postes, rien ne se contourne : c'est lui qui autorise
l'application. Le zip contient pour lui `POUR-LE-SERVICE-INFORMATIQUE.txt`
(`outils/desktop/build/`) : ce que le logiciel fait sur un poste (aucune connexion à
Internet, aucun installateur, les seuls programmes qu'il lance), et deux façons de le mettre
à disposition.

- **Recommandée : un partage en lecture seule.** Un seul dossier sur un partage interne,
  en lecture et exécution pour tout le monde et en modification pour la personne qui gère
  l'application, une règle AppLocker / App Control de chemin sur ce dossier, et un raccourci
  par GPO. Personne d'autre ne pouvant y déposer de fichier, la règle n'ouvre la porte à
  rien d'autre. Chacune a ses données dans son profil Windows.
- **Ou une copie locale poussée par les outils du service** (Intune en application Win32,
  Configuration Manager) dans `C:\Program Files\BlonayPDF` : une simple copie de dossier,
  chaque version comme une nouvelle révision du paquet.

**Depuis un partage, l'application s'ouvre depuis une copie sur le poste.** Le bac à sable
de Chromium (le processus aux droits réduits qui isole chaque page) ne peut pas lire son
exécutable sur un partage réseau : lancé de là, le processus GPU échoue neuf fois
(`GPU process launch failed: error_code=18`), puis Chromium abandonne
(`GPU process isn't usable. Goodbye.`) et la fenêtre ne s'ouvre jamais, sans message. Plutôt
que de retirer le bac à sable, `outils/desktop/demarrage.js` (le point d'entrée) recopie le
programme, sans `data` ni les zips, dans `%LOCALAPPDATA%\BlonayPDF\programme\<commit-date>`
— une fois par version, dans un dossier provisoire renommé une fois complet — puis lance cette
copie en lui passant le chemin du partage (`BLONAY_DOSSIER_PARTAGE`) : données, comptes et
mises à jour restent ceux du partage. Seul ce processus de copie, qui n'ouvre aucune page, se
passe du bac à sable, et il copie avant que Chromium ne démarre (pas de processus GPU, donc
pas de fenêtre : la première ouverture d'une version est seulement plus lente). La copie passe
par `original-fs` : le `fs` d'Electron voit dans `app.asar` un dossier et le recopierait
éclaté, ce qui a fait échouer le premier essai en CI. Les copies des versions précédentes sont retirées quand Windows accepte
de renommer leur dossier, c'est-à-dire quand plus rien ne les tient. La décision et la copie
sont dans `outils/desktop/copie-locale.js` (`outils/test/copie-locale.test.js`) ; la CI crée
un vrai partage SMB et vérifie que la fenêtre s'ouvre par `\\localhost\blonay` puis par
une lettre de lecteur, puis joue une mise à jour de bout en bout sur un partage : ancienne
version ouverte depuis le partage, `Mettre-a-jour.cmd` lancé depuis le partage, nouvelle
version rouverte depuis une nouvelle copie, ancienne copie retirée, données du partage
intactes. Conséquence pour le service informatique : la règle d'exécution doit
couvrir aussi `%LOCALAPPDATA%\BlonayPDF\programme` (voir la fiche).

**Double-clic sur un PDF depuis un partage : `Ouvrir-les-PDF.exe`.** Choisi comme application
par défaut, `BlonayPDF.exe` du partage (plus de 150 Mo) était relancé en entier depuis le
réseau à chaque double-clic, rien que pour passer la main à la copie du poste, puis celle-ci
redemandait `net use` : plusieurs secondes par document. Le dossier livré contient donc un petit
lanceur, `Ouvrir-les-PDF.exe` (quelques Ko, source `outils/desktop/lanceur/Ouvrir-les-PDF.cs`,
compilé par la CI avec le `csc` du .NET Framework 4 présent sur tout Windows), à choisir comme
application par défaut : il lit `version.json` sur le partage, calcule le même nom de version
que `cleDeVersion`, et si la copie complète est là, la lance avec le document et
`BLONAY_DOSSIER_PARTAGE` ; sinon il passe par `BlonayPDF.exe`, qui recopie. La copie lancée
pour un partage ne redemande plus `net use` (`lanceeDepuisUnPartage`). Il n'écrit rien (ni
registre ni fichier) et n'ouvre aucune connexion. `outils/test/copie-locale.test.js` vérifie
qu'il suit les mêmes règles que `copie-locale.js` ; la CI Windows met de côté le
`BlonayPDF.exe` du partage et vérifie qu'un double-clic par le lanceur ouvre bien le document
depuis la copie, puis qu'un second PDF est passé à l'application déjà ouverte, puis que sans
copie le lanceur passe par le serveur.

**Une seule copie à la fois, et une fenêtre d'attente.** La copie d'une nouvelle version
(environ 300 Mo) ne montrait rien ; chaque clic de plus en lançait une seconde, en parallèle,
jusqu'à saturer le poste et le réseau (« rien ne s'ouvre » après une mise à jour). Désormais
le lancement qui copie prend un verrou (`<version>.verrou`, créé de façon atomique, repris
au bout d'un quart d'heure si un poste a été éteint en pleine copie) ; les autres attendent
la copie puis ouvrent leur document (`prendreLaMain`, `attendreLaCopie`). Pendant la copie,
`Ouvrir-les-PDF.exe --preparation <copie>` montre « Préparation de Blonay PDF sur ce poste… »
(fenêtre Windows Forms : rien de Chromium ne peut s'afficher à ce moment-là), qui se ferme
d'elle-même quand l'application est là. La CI clique quatre fois de suite sur un partage et
vérifie qu'une seule copie se fait, que la fenêtre d'attente se montre et que le document
s'ouvre.

Pour les mises à jour sur le partage, la personne qui gère vérifie l'empreinte SHA-256 du
zip (publiée dans la release, `BlonayPDF-windows.zip.sha256.txt`, et relue par la CI après
envoi), pose le zip à côté de `BlonayPDF.exe` et accepte la mise à jour ; tout le monde a la
nouvelle version en rouvrant. L'application essaie vraiment d'écrire dans son dossier avant
de proposer quoi que ce soit (sous Windows, `fs.access` ne voit pas les droits d'un partage) :
qui n'en a pas le droit ne se voit rien proposer au lancement, et *Aide › Rechercher une mise
à jour* lui dit que ce n'est pas à elle de l'installer (`quoiFaire` et `peutEcrireDans` dans
`outils/desktop/version-posee.js`, éprouvés par `outils/test/maj.test.js`). Le même essai
réel décide si `data` est inscriptible, et donc si les données vont dans le profil Windows.

L'exécutable est construit automatiquement par GitHub Actions
(`.github/workflows/build-blonaypdf-windows.yml`) à chaque poussée : suite de bout en bout sur
Linux (Chromium, page hors ligne), puis tests unitaires,
construction de la page autonome, empaquetage Electron (`outils/desktop/`), test de fumée de
l'exécutable (fenêtre, menu, ouverture d'un PDF, imprimantes, Enregistrer sous, Enregistrer sur
place après confirmation, récupération du travail après un arrêt brutal, seconde instance), puis
publication du zip dans la pré-release à tag fixe `blonaypdf-windows-latest`.

### Mettre à jour

Posez le zip téléchargé à côté de `BlonayPDF.exe`, ou dans un sous-dossier `maj`. Au
lancement suivant, l'application lit la fiche de version que le zip porte à sa racine
(`version.json`), la compare à la sienne, et propose de se mettre à jour : elle se ferme,
`Mettre-a-jour.cmd` remplace ses fichiers sans toucher à `data`, puis la rouvre.
*Aide › Rechercher une mise à jour* pose la question à la demande. Rien n'est téléchargé et
aucune connexion n'est ouverte : c'est la personne qui apporte le zip.

Sur un partage, l'application est ouverte depuis plusieurs postes à la fois. Windows
verrouille alors les fichiers en cours d'utilisation, et `tasklist` du poste qui met à jour
ne voit pas les autres : chaque instance laisse donc un jeton daté dans `data`, et la mise à
jour refuse tant qu'un autre poste travaille — en le nommant. Un jeton oublié par un poste
éteint brutalement cesse de compter au bout de deux minutes.

La lecture du zip ne le décompresse pas : un zip se lit par la fin, où un index dit où
trouver chaque fichier, et seule `version.json` est extraite — quelques centaines d'octets
sur cent vingt mégaoctets. `outils/desktop/version-posee.js` porte cette lecture et la
décision, éprouvées sans Windows ni fenêtre (`outils/test/maj.test.js`) ; `maj-test.js` rejoue
les cinq situations sur l'exécutable empaqueté (dont un dossier fermé en écriture), et la CI vérifie que la fiche se lit dans
l'archive que `Compress-Archive` vient d'écrire.

### Utilisation

- **La fenêtre** : à gauche, la colonne *Actions* — tout ce que l'application sait faire,
  en mots, par famille (Document, Pages, Protéger, Signer et annoter, Chercher, Envoyer) ;
  les onglets *Documents* et *Plan* à côté ; le nom du fichier et « Enregistrer » en bas.
  Au-dessus du document, *Lire* ou *Organiser*, une phrase sur ce qu'on peut faire, la page
  et le zoom.
- **Ouvrir** : *Fichier › Ouvrir* (Ctrl+O, dans un nouvel onglet), glisser-déposer dans la
  fenêtre, ou double-clic sur un PDF (nouvelle fenêtre). *Fichier › Ajouter au document*
  (Ctrl+Maj+O) combine plusieurs documents, qui se fusionnent à l'export.
- **Onglets** : Ctrl+T nouvel onglet, Ctrl+W fermer, Ctrl+Tab suivant ; une page glissée sur
  un autre onglet y déménage.
- **Lire** (Ctrl+1) : le document page à page ou deux pages côte à côte, zoom de 50 à 400 %
  (Ctrl + molette, Ctrl +/−, Ctrl 0 pour la page entière), signets (volet *Plan*, Ctrl+B),
  recherche, remplacement et caviardage (Ctrl+F). Les pages sont dessinées à la finesse
  de l'écran, zoom de Windows compris (125 %, 150 %…), et restent nettes à 400 % ; à
  l'ouverture, la page sous les yeux arrive d'abord, les suivantes ensuite.
- **Organiser** (Ctrl+2) : glisser les pages, sélection au lasso, pivoter, supprimer, dupliquer,
  insérer des pages vierges, retirer les pages vides d'un scan, diviser, redimensionner.
- **Corriger et annoter** : *Caviarder*, *Signer*, *Surligner* et *Tamponner* ouvrent l'éditeur
  sur la page en cours, l'outil déjà pris ; double-clic sur une page l'ouvre aussi — correction du texte en
  place, texte, surlignage, cadres, dessin, tampons, signature (mémorisable), image,
  caviardage, champs à remplir. Les annotations partent en vrais commentaires PDF.
- **Outils** (menu) : reconnaître le texte (OCR, temps restant annoncé), comparer deux
  versions, copier un tableau vers Excel (plusieurs pages, montants en nombres), constituer
  un dossier de pièces, traiter plusieurs fichiers.
- **Clic droit** sur une page ou sur un onglet : les gestes courants, sans la barre d'outils.
- **Enregistrer** (Ctrl+S) : réécrit le fichier ouvert. **Enregistrer sous…** (Ctrl+Maj+S) : le
  PDF assemblé dans un nouveau fichier, avec ou sans aplatissement, mot de passe possible.
- **Imprimer** (Ctrl+P) : pages, livret, plusieurs pages par feuille, papier, échelle,
  orientation, imprimante et ses propriétés, recto verso, copies, couleur ; aperçu en direct,
  et ce qui sort est ce que montre l'aperçu, une feuille par page.

### Développement

```bash
cd outils
npm ci                # (aucune dépendance de la page elle-même)
npm run libs          # pdf.js, pdf-lib, JSZip, tesseract.js et les modèles fra/deu depuis npm, dans outils/libs/
npm test              # tests unitaires (node --test), sous Windows comme sous Linux
npm run build         # src/ → blonay-pdf.html, hors-ligne, docs/, lanceur/, pour-les-collegues/
npm run icones        # src/marque.svg → les PNG et les .ico du site, d'Electron et du lanceur
cd desktop
npm ci
npm start             # la fenêtre, depuis les sources
npm run smoke         # test de fumée (Playwright pilote Electron)
npm run dist:win      # dossier portable dist/win-unpacked (BlonayPDF.exe)
cd ../test-e2e
npm ci
npx playwright install chromium
npm test              # suite de bout en bout (Chromium sur la page hors ligne)
```

Si le navigateur ne peut pas être téléchargé sur le poste, `BLONAY_CHROMIUM=/chemin/vers/chromium`
indique celui qui est déjà là.

`outils/src/` est la seule source, et **la seule chose versionnée**. L'application y vit en
morceaux : `page.html` (l'ossature et quatre repères), `style.css`, `marque.svg`, et trente et un modules
`NN-nom.js` lus dans l'ordre de leurs numéros — `00-socle` et `05-etat` d'abord, puis la
lecture et les vignettes, l'écriture dans les flux PDF et l'assemblage, les outils un par un
(OCR, comparaison, dossier de pièces, lots, recherche, tableau vers Excel), l'éditeur de page,
et `99-init` qui met tout en marche. `assembler.js` les recolle en une page unique — une
substitution de texte, sans reformatage ni réordonnancement.

Le fichier d'un seul tenant faisait 11 876 lignes : on ne pouvait plus en ouvrir un bout sans
charger le reste, et deux corrections éloignées se gênaient. Le découpage n'a pas changé un
octet du livrable — le recollage a été comparé caractère pour caractère au fichier d'avant — et
`outils/test/assemblage.test.js` garde la couture : repères consommés, page complète, modules
numérotés sans doublon, script recollé qui s'analyse d'un bloc.

La marque est dessinée une seule fois, dans `src/marque.svg` : une feuille de papier, son coin
replié et un signet posé dessus, en rouge. `assembler.js` en pose le tracé dans la page — les
deux tuiles, celle de la barre d'outils et celle de l'écran de démarrage, y renvoient par
`<use>`, et l'icône d'onglet est le même fichier encodé dans la page, sans quoi elle ne
suivrait pas la page hors ligne qu'on envoie seule. `npm run icones` en tire le reste : les
trois icônes du site installable, celle de la fenêtre Electron, celles du lanceur, et les deux
`.ico` posés sur les exécutables Windows, chaque taille dessinée à sa taille plutôt que réduite
depuis une grande — à 16 pixels, cela se voit. Ces neuf fichiers-là sont commités : ils servent
avant que quoi que ce soit ne soit construit, `electron-builder` veut son `.ico` et le lanceur
Go veut le sien. Le dessin vivait auparavant en trois exemplaires qui n'avaient aucune raison
de concorder ; un test de `outils/test/` vérifie maintenant qu'il n'y en a qu'un.

`build.js` en tire les cinq versions livrées (page CDN, page hors ligne, `docs/` du site, page
du lanceur, dossier `pour-les-collegues/`), dont aucune n'est commitée. Elles pèsent 28 Mo à
elles toutes : les garder dans le dépôt ajoutait autant à l'historique à chaque changement de la
source, et une copie faite à la main finissait toujours par dater — celle de
`pour-les-collegues/` avait quatre jours de retard. `npm run build` les remet en une seconde ;
la CI et Vercel les construisent eux-mêmes.

Les tests de `outils/test/` valident le code réellement livré, extrait de la source recollée.
Ceux de `outils/test-e2e/` pilotent l'application entière dans Chromium, sur la page hors ligne
et donc sans réseau : ils tiennent les promesses qu'une relecture ne suffit pas à garantir — un
mot caviardé qui quitte vraiment le fichier, un sommaire de dossier à jour dans le PDF
enregistré, un lien interne qui suit sa page. Ils tournent sur Linux à chaque poussée, et la
version Windows n'est empaquetée que s'ils passent.

**Vitesse.** `node outils/desktop/mesure-vitesse.js [BlonayPDF.exe]` chronomètre le premier
lancement (dossier sans `data/`), les lancements suivants, et l'ouverture au double-clic d'un
document de 250 pages et d'un scan de 20 pages A4 à 300 dpi, fabriqués sur place avec des mots
inventés. La CI Windows mesure ainsi chaque version et celle publiée avant elle, sur la même
machine, et range les deux tableaux dans le résumé de l'exécution. Ce qui a été gagné, et
qu'un test tient désormais : la fenêtre se montre dès que la page est lue (elle attendait le
premier dessin complet), le document du double-clic se lit sans retenir la fenêtre, `net use`
n'est plus lancé pour le disque système, les formats de pages sont lus avant d'afficher (plus de
page peinte deux fois), les pages se peignent une à une en commençant par celle sous les yeux,
et pdf-lib ne relit plus un document qui n'a pas de formulaire. Les pages loin de la vue
rendent leur image, ce qui permet de les dessiner à la finesse exacte de l'écran
(`test-e2e/ouverture.spec.js`, `test-e2e/nettete.spec.js`).

Le lanceur Go en un seul fichier (`outils/application/lanceur/`, fenêtre WebView2, 4 Mo) reste
disponible en solution de repli : `sh outils/application/lanceur/construire.sh`.

## L'installer comme une vraie application

Le dossier `docs/` contient la même application, accompagnée d'un manifeste, de
ses icônes et d'un cache hors ligne. Servi par une adresse en https, il devient
installable : le navigateur propose « Installer Blonay PDF », et l'application
apparaît dans le menu Démarrer avec son icône, dans sa propre fenêtre, sans
onglet ni barre d'adresse. Après la première ouverture, elle fonctionne sans
connexion.

| Fichier | Rôle |
| --- | --- |
| `index.html` | l'application complète |
| `manifest.webmanifest` | nom, icône, fenêtre autonome |
| `sw.js` | cache hors ligne |
| `icon-192.png`, `icon-512.png`, `icon.svg` | icônes, tirées de `outils/src/marque.svg` |

### Mise en ligne avec Vercel

Le fichier `vercel.json` à la racine dit à Vercel de construire le site avant de le servir
(`npm --prefix outils ci`, puis `npm run libs && npm run build`) et de publier le `docs/` ainsi
produit : la page du site n'est donc plus dans le dépôt, elle est refaite à chaque déploiement
depuis `outils/src/`. Le fichier indique aussi quoi servir : rien à
configurer, rien à installer.

1. ouvrir https://vercel.com et se connecter avec son compte GitHub
2. Add New, Project, puis importer le dépôt `Atelier-Neroli`
3. Deploy

Vercel sert le dossier `docs/` et attribue une adresse en https du type
`atelier-neroli.vercel.app`. Chaque envoi de code met le site à jour.

Vercel déploie la branche par défaut du dépôt. Tant que le travail vit sur une
autre branche, il faut soit la fusionner dans `main`, soit, dans Vercel,
Settings, Git, Production Branch, choisir cette branche.

### Mise en ligne avec GitHub Pages

Le dépôt étant public, quatre étapes suffisent, sans rien installer :

1. ouvrir https://github.com/reagsgaming05-source/Atelier-Neroli/settings/pages
2. Source : « Deploy from a branch »
3. Branch : la branche qui contient ce dossier, dossier `/docs`, puis Save
   (GitHub Pages accepte n'importe quelle branche, pas seulement `main`)
4. après une minute, l'adresse https://reagsgaming05-source.github.io/Atelier-Neroli/
   sert l'application

Cette adresse se partage : chaque personne l'ouvre, clique sur « Installer »
dans son navigateur, et l'application s'ajoute à son menu Démarrer. Rien n'est
installé au sens administrateur, et aucun compte n'est demandé.

L'application peut aussi être déposée sur un serveur interne : le dossier `docs/`
se copie tel quel, aucune configuration n'est nécessaire.

## Le donner à quelqu'un d'autre

Le dossier `outils/pour-les-collegues/` est prêt à être transmis tel quel, par
clé USB, partage réseau ou archive ZIP. Il contient :

| Fichier | Rôle |
| --- | --- |
| `blonay-pdf.html` | l'outil complet, hors ligne |
| `Blonay-PDF-Windows.cmd` | ouvre l'outil dans une fenêtre d'application |
| `Blonay-PDF-Mac.command` | la même chose sur Mac |
| `LISEZ-MOI.txt` | mode d'emploi en trois lignes |

Le destinataire double-clique sur le lanceur de son système : l'outil s'ouvre
dans une fenêtre sans onglet ni barre d'adresse. Les lanceurs ne font que
démarrer le navigateur déjà présent sur la machine, avec l'option `--app`.
Rien n'est installé, aucun compte n'est nécessaire, aucune donnée ne sort du
poste. Un double-clic sur le fichier HTML seul fonctionne aussi, dans un
onglet ordinaire.

Sur Mac, le premier lancement demande un clic droit puis Ouvrir, parce que le
fichier n'est pas signé.

## L'ouvrir comme une application, sans rien installer

### Windows, avec un raccourci

1. Enregistrer `blonay-pdf-hors-ligne.html` dans ses documents.
2. Clic droit sur le Bureau, Nouveau, Raccourci.
3. Saisir cette cible, en remplaçant le chemin par le sien :

   ```
   msedge --app="file:///C:/Users/VOTRE-NOM/Documents/blonay-pdf-hors-ligne.html"
   ```

   Avec Chrome, remplacer `msedge` par `chrome`. Si le nom seul est refusé,
   utiliser le chemin complet du navigateur, par exemple
   `"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"`.
4. Nommer le raccourci « Blonay PDF ».

Le double-clic ouvre une fenêtre sans onglet ni barre d'adresse. Le raccourci
s'épingle à la barre des tâches. Rien n'est installé sur le poste et aucun
droit administrateur n'est nécessaire.

### Depuis le navigateur

Sur une page ouverte, Edge propose « Installer ce site en tant qu'application »
dans le menu `…`, section Applications. Chrome propose la même chose dans
`⋮`, « Diffuser, enregistrer et partager », « Installer la page en tant
qu'application ». Un raccourci est créé et la page s'ouvre dans sa propre
fenêtre. C'est une fonction du navigateur, pas une installation de logiciel.

## Raccourcis clavier

| Touche | Action |
| --- | --- |
| Clic | Sélectionner ou désélectionner une page |
| Maj + clic | Sélectionner une plage de pages |
| Double-clic | Ouvrir l'éditeur de page |
| Chiffre | Déplacer la page vers ce numéro |
| Ctrl + A | Tout sélectionner |
| Ctrl + O | Ouvrir des fichiers |
| Ctrl + S | Enregistrer (application : réécrit le fichier ouvert ; navigateur : exporter) |
| Ctrl + Maj + S | Enregistrer sous… |
| Ctrl + F | Rechercher (mot entier, occurrences surlignées) |
| Entrée / Maj + Entrée | Occurrence suivante / précédente |
| Clic droit | Menu de la page, ou de l'onglet |
| Ctrl + Z / Ctrl + Y | Annuler / Rétablir |
| Suppr | Retirer les pages sélectionnées |
| R / Maj + R | Pivoter à droite / à gauche |
| Alt + ← / → | Décaler la page d'une position |
| ? | Afficher tous les raccourcis |

## Pages vides

La détection mesure l'encre de chaque page sur un rendu réduit, bords ignorés
pour écarter les ombres de scanner, et ne compte que les groupes de pixels
sombres, ce qui élimine les poussières isolées. Une page n'est retenue que si
elle ne contient aucun texte et que cette mesure reste sous le seuil choisi.

Les seuils viennent de mesures : une page réellement vide, y compris un verso
de scan bruité ou marqué par l'ombre du bord, mesure zéro ; un simple tampon de
deux centimètres mesure déjà un dixième de pourcent. Trois sensibilités sont
proposées, la plus tolérante restant six fois sous ce tampon.

Rien n'est supprimé sans votre accord : les pages détectées sont présentées
avec leur aperçu et leur mesure, cochées, et vous décochez celles à garder.

Vérifié sur un document d'épreuve de six pages comportant une page blanche, un
verso bruité, une page marquée par l'ombre du bord, une page portant un simple
tampon et une page portant deux mots : les trois premières sont détectées, les
deux dernières non, et le résultat reste le même une fois le document converti
en images, sans aucune couche de texte.

## Confidentialité

Les documents ne quittent pas l'ordinateur. Ils sont lus, modifiés et
réassemblés par le navigateur, en mémoire. Il n'y a ni envoi, ni compte, ni
cookie, ni mesure d'audience, ni identifiant. Le seul stockage est celui des
préférences d'affichage, sous les clés `blonay-theme` et `blonay-zoom`.

Ce n'est pas une promesse mais une contrainte : les fichiers livrés portent une
politique de sécurité qui interdit au navigateur toute connexion sortante.
Vérification faite dans Chromium, sur la version hors ligne, en tentant
délibérément six sorties depuis la page :

| Tentative | Résultat |
| --- | --- |
| `fetch` vers un serveur distant | refusée, `connect-src` |
| `navigator.sendBeacon` | refusée, `connect-src` |
| WebSocket | refusée, `connect-src` |
| script tiers | refusé, `script-src-elem` |
| pixel de traçage | refusé, `img-src` |
| cadre distant | refusé, `frame-src` |

Le même audit, mené pendant un parcours complet (ouverture, annotation,
caviardage, filigrane, mot de passe, export, extraction de texte, recherche),
ne relève aucune requête sortante, aucun cookie, aucune base de données créée.

La version hébergée porte la même politique, élargie au strict nécessaire pour
servir ses propres fichiers. L'hébergeur voit la demande de la page, comme tout
serveur web, jamais les documents traités.

## Mode d'emploi en PDF

Un manuel pour le secrétariat — la première connexion, puis le tour de
l'application — se fabrique d'une commande :

```bash
cd outils && npm run guide          # poste avec écran
xvfb-run npm run guide              # Linux sans écran
```

Deux temps. `guide/captures.js` ouvre l'application, y fait les gestes d'une
utilisatrice et photographie chaque écran ; `guide/guide.html` est ensuite
imprimé en PDF par Chromium. Les captures ne sont donc ni dessinées ni
retouchées : une qui ne correspond plus au logiciel se voit à la relecture, et
le guide se refait quand l'interface bouge. Le document qui pose dans les
captures est fabriqué par `guide/exemple.js`, porte EXEMPLE en filigrane et ne
contient aucune donnée réelle.

Les captures et le PDF ne sont pas versionnés, comme les pages construites.

## Sobriété de l'interface

L'interface évite les marques qui trahissent une application générée plutôt
que dessinée pour son usage, et tient le style validé : peu de couleurs
tirées d'objets réels (blanc cassé, encre noire, vert forêt pour agir, rouge
pour ce qui reste à faire), angles droits, actions « en feuille », grands
chiffres en condensé, listes à filets, ombre longue réservée aux pages, noir
assumé pour ce qui est choisi. `outils/test/sobriete.test.js` vérifie chaque
règle dans la source :

1. aucune police téléchargée (ni Google Fonts, ni Geist, ni Inter) : la seule
   police ajoutée, Barlow Condensed, est dans la page ;
2. pas de titre en serif décoratif dans les fenêtres ou l'écran d'accueil ;
3. pas de petites capitales espacées (« DOCUMENTS OUVERTS ») : on serre les
   titres, on n'espace jamais les lettres ;
4. pas d'effet de verre dépoli ;
5. pas de dégradé ni de lueur sur les fonds ;
6. plat partout : seule la page du document porte une ombre longue, comme une
   feuille posée sur la table ; le reste n'a qu'une ombre courte, ou aucune ;
7. des angles droits (2 px) pour la structure ; la « feuille », un coin sur
   deux arrondi, pour les actions et pour elles seules ;
8. pas de pastille teintée ni de point lumineux à halo ;
9. une seule animation, la roue d'attente (plus de vignettes qui « se posent ») ;
10. rien ne saute ni ne grossit au survol ou au clic ;
11. pas de logo qui « respire » pendant le chargement ;
12. pas de halo coloré autour des boutons et des champs ;
13. la barre des actions sur la sélection est noire et posée dans la page,
    au-dessus de la barre d'état : ni pilule flottante, ni bouton recouvert ;
14. pas d'illustration de feuilles en éventail sur l'écran vide ;
15. pas de texte publicitaire (« Réorganisez, retirez, pivotez… ») ;
16. aucun emoji ;
17. les chiffres courants dans la police du système, les grands (page, zoom,
    sélection) en Barlow Condensed, jamais en chasse fixe ;
18. pas de barre de couleur sur le côté des messages ;
19. des icônes d'outils d'une seule couleur ;
20. des tailles de texte en pixels entiers, 11 px au moins ;
21. le thème clair s'en tient à la palette validée, sans vert sauge, sans
    orange, sans le bleu d'avant ;
22. des listes à filets : un trait noir de 2 px en haut, un filet fin entre
    les lignes ;
23. du noir pour ce qui est choisi (Lire ou Organiser, l'outil de l'éditeur),
    une bordure noire de 2 px pour les boutons secondaires ;
24. des titres gras et serrés ;
25. toutes les actions écrites en mots dans la colonne de gauche, ouverte la
    première ; « Exporter » en bas de la colonne, sous le nom du fichier ;
26. la marque au vert forêt de l'application.

Barlow Condensed (graisses 600 et 700, © 2017 The Barlow Project Authors) est
sous licence SIL Open Font License 1.1 : les fichiers et la licence sont dans
`outils/src/polices/`, et chaque page livrée porte la licence en clair à côté
de la police.

## Tests

Le comportement est vérifié dans Chromium : réorganisation, rotation avec
géométrie des annotations sur pages pivotées, caviardage, filigrane,
numérotation Bates, formulaires, chiffrement, division, export images et texte,
compression, redimensionnement, thèmes clair et sombre, affichage sur
téléphone, détection des pages vides et correction du texte existant.
106 vérifications, toutes au vert. La version hors ligne est testée en plus
avec tout accès réseau coupé.
