/*
 * Exécuté avant les scripts de la page. Fournit à l'application :
 *  - window.CaisseVocabNoms : les noms de personnes lus dans le fichier vocabulaire-noms.js posé
 *    à côté de l'exécutable (facultatif, données personnelles jamais publiées) ;
 *  - window.CaisseDesktop  : informations sur l'application fenêtrée ;
 *  - confirm() et alert() en français.
 *
 * La page tourne dans le bac à sable de Chromium : ce script ne lit aucun fichier et ne charge
 * aucun autre module que celui d'Electron. Tout ce qui touche au disque est demandé au programme
 * (main.js), qui vérifie chaque demande.
 */
const { contextBridge, ipcRenderer, webFrame } = require('electron');

// Boîtes « OK / Annuler » en français : le même pont que boites-preload.js (Décompte DGEO), repris
// ici parce qu'un script du bac à sable ne peut pas en charger un autre.
contextBridge.exposeInMainWorld('CaisseBoites', {
  confirmer: (texte) => ipcRenderer.sendSync('boite:confirmer', String(texte)) === true,
  avertir: (texte) => { ipcRenderer.sendSync('boite:avertir', String(texte)); },
});
webFrame.executeJavaScript(`(function () {
  var B = window.CaisseBoites;
  if (!B) return;
  window.confirm = function (m) { return B.confirmer(m == null ? '' : String(m)); };
  window.alert = function (m) { B.avertir(m == null ? '' : String(m)); };
})();`);

/**
 * Un appel au programme dont l'erreur est dite en français. Sans cela, la page affichait telle
 * quelle « Error invoking remote method 'files:save': Error: ENOENT: no such file or directory,
 * open '\\SERVEUR\…\registre.json.SECRETARIAT-PC.4312.tmp' ». La cause va à la personne (« le
 * serveur ne répond pas… »), le détail technique au fichier de suivi (caisse.log).
 */
function invoke(canal, ...args) {
  return ipcRenderer.invoke(canal, ...args).catch((e) => {
    // le programme l'explique (dialogues.js) et la note dans le fichier de suivi
    const x = ipcRenderer.sendSync('erreur:expliquer', canal, String((e && e.message) || e)) || {};
    const err = new Error(x.texte || 'erreur inconnue');
    err.code = x.code;
    err.technique = x.technique;
    throw err;
  });
}

// Les noms de personnes : le programme lit le fichier (comme des données, jamais comme du code —
// voir dialogues.js, lireNoms) et n'en donne que le contenu ; null s'il n'y en a pas.
let names = null;
try { names = ipcRenderer.sendSync('noms:lire') || null; } catch (e) { names = null; }
if (names) contextBridge.exposeInMainWorld('CaisseVocabNoms', names);
const verArg = process.argv.find((a) => a.startsWith('--caisse-version='));
contextBridge.exposeInMainWorld('CaisseDesktop', { version: verArg ? verArg.slice('--caisse-version='.length) : '', electron: process.versions.electron, namesLoaded: !!names, bacASable: process.sandboxed === true });

// Troisième lecteur : Tesseract natif, via le processus principal
contextBridge.exposeInMainWorld('CaisseNative', {
  ocrInfo: () => invoke('ocr:info'),
  // png : Uint8Array ; opts : { psm, oem, dpi } ; renvoie [{ text, conf, x0, y0, x1, y1 }]
  ocrRecognize: (png, opts) => invoke('ocr:recognize', png, opts),
});

// Registre des pièces : fichiers de l'application (data/caisse/<année>/), voir main.js
contextBridge.exposeInMainWorld('CaisseFiles', {
  dir: () => invoke('files:dir'),
  years: () => invoke('files:years'),
  load: (year) => invoke('files:load', year),
  // `attendu` : le texte que la page croit trouver sur le disque ; si un autre poste a écrit
  // entre-temps, on reçoit { conflit, disque } au lieu d'un écrasement (voir registre.js)
  save: (year, text, attendu) => invoke('files:save', year, text, attendu),
  attach: (year, id, name, bytes) => invoke('files:attach', year, id, name, bytes),
  read: (year, id, name) => invoke('files:read', year, id, name).then((b) => (b ? new Uint8Array(b) : null)),
  remove: (year, id, name) => invoke('files:remove', year, id, name),
  openDir: () => invoke('files:open-dir'),
  // carnet des données : les listes tenues à la main (espace « Données »)
  loadCarnet: () => invoke('files:load-carnet'),
  saveCarnet: (text) => invoke('files:save-carnet', text),
});

// Où vivent les données de la caisse : sur ce PC, ou sur le serveur (voir emplacement.js).
// (« CaisseDonnees » est déjà le carnet des listes, src/donnees.js : ne pas le recouvrir)
contextBridge.exposeInMainWorld('CaisseEmplacement', {
  etat: () => invoke('donnees:etat'),
  choisir: () => invoke('donnees:choisir'),
  local: () => invoke('donnees:local'),
  ouvrir: () => invoke('donnees:ouvrir'),
});

// Veille du dossier scanné : le copieur y dépose ses PDF, l'application les y prend (voir
// veille.js et main.js). La page reçoit les octets, découpe la pile aux codes QR et range.
contextBridge.exposeInMainWorld('CaisseScan', {
  etat: () => invoke('scan:etat'),
  regler: (patchObj) => invoke('scan:regler', patchObj),
  choisirDossier: () => invoke('scan:choisir-dossier'),
  regarder: () => invoke('scan:regarder'),
  ouvrirDepot: () => invoke('scan:ouvrir-depot'),
  // le processus principal confie un scan complet ; la page répond par scan:resultat
  onEntrant: (cb) => ipcRenderer.on('scan:entrant', (ev, d) => cb(d)),
  resultat: (r) => ipcRenderer.send('scan:resultat', r),
  // documents découpés en attente de validation, gardés dans les données de l'application
  deposer: (id, fiche, octets) => invoke('reception:deposer', id, fiche, octets),
  liste: () => invoke('reception:liste'),
  lire: (id) => invoke('reception:lire', id).then((b) => (b ? new Uint8Array(b) : null)),
  retirer: (id) => invoke('reception:retirer', id),
  ouvrirDossier: () => invoke('reception:ouvrir-dossier'),
  // le dossier « à revoir » des scans (ou, sans argument, celui des décomptes) : les deux seuls
  // que la page fait ouvrir par leur nom
  ouvrirClassement: (sousDossier) => invoke('classement:ouvrir', sousDossier),
  // les quatre dossiers où ranger (voir rangement.js) : Caisse commune, décomptes à faire
  // (camps, courses d'école), décomptes faits de l'année
  rangement: (annee) => invoke('rangement:etat', annee),
  choisirRangement: (cle, annee) => invoke('rangement:choisir', cle, annee),
  ouvrirRangement: (cle, annee) => invoke('rangement:ouvrir', cle, annee),
  ranger: (cle, nom, octets, annee) => invoke('rangement:poser', cle, nom, octets, annee),
  rangerPce: (octets, nos) => invoke('rangement:pce', octets, nos),
  // un dossier réglé depuis un autre PC : ce PC ne s'en sert qu'accepté ici (le programme pose la
  // question, adresse en entier) ; rend { accepte, chemin }
  accepterRangement: (cle, annee) => invoke('rangement:accepter', cle, annee),
  accepterDossier: (chemin) => invoke('scan:accepter', chemin),
  deplacerRangement: (deCle, versCle, nom, annee) => invoke('rangement:deplacer', deCle, versCle, nom, annee),
});

// Pont Décompte DGEO → Caisse écoles : décomptes terminés (Excel généré dans Décompte DGEO),
// proposés dans la fiche comme pièce DECOMPTE pré-remplie ; voir main.js.
contextBridge.exposeInMainWorld('CaisseDgeo', {
  // un décompte signé des dossiers « à faire » : ouvert dans Décompte DGEO et donné à lire
  analyserSigne: (genre, nom) => invoke('dgeo:analyser-signe', genre, nom),
  list: () => invoke('dgeo:list'),
  mark: (id, info) => invoke('dgeo:mark', id, info),
  forget: (id) => invoke('dgeo:forget', id),
  // true si le fichier s'ouvre ; sinon { message } qui dit pourquoi (autre poste, fichier déplacé)
  openExcel: (id) => invoke('dgeo:open-excel', id),
  show: () => ipcRenderer.send('shell:tab', 'dgeo'),
  state: () => invoke('shell:state'),
  onNew: (cb) => ipcRenderer.on('dgeo:new', (ev, d) => cb(d)),
  // affichage de la page Décompte DGEO dans l'espace de la barre latérale : zone { x, y, width, height } (px CSS) ou null
  embed: (rect) => ipcRenderer.send('dgeo:embed', rect),
  onState: (cb) => ipcRenderer.on('shell:state', (ev, s) => cb(s)),
  onPanel: (cb) => ipcRenderer.on('app:panel', (ev, id) => cb(id)),
  scrollTo: (sectionId) => ipcRenderer.send('dgeo:scroll', sectionId),
  // état de la page : { ouvert (un dossier est affiché), section (à l'écran) }, pour ces raccourcis
  onPage: (cb) => ipcRenderer.on('dgeo:page', (ev, s) => cb(s)),
  // nettoyage du dossier PDF avant Décompte DGEO (la page retire les pages « PIÈCE COMPTABLE »)
  onClean: (cb) => ipcRenderer.on('dgeo:clean', (ev, req) => cb(req)),
  cleanResult: (r) => ipcRenderer.send('dgeo:clean-result', r),
  onCleaned: (cb) => ipcRenderer.on('dgeo:cleaned', (ev, info) => cb(info)),
  // dossiers analysés par Décompte DGEO (formulaire de couverture affiché à côté)
  dossiers: () => invoke('dgeo:dossiers'),
  onAnalysed: (cb) => ipcRenderer.on('dgeo:analysed', (ev, d) => cb(d)),
  settings: () => invoke('settings:get'),
  setSettings: (patchObj) => invoke('settings:set', patchObj),
});

// La fenêtre autour de la page : l'espace ouvert donne le titre de la fenêtre et l'outil marqué
// dans la barre du haut ; la barre du haut (et le menu Aide) peuvent à leur tour ouvrir un outil
// ou un endroit précis de la page. Voir main.js.
contextBridge.exposeInMainWorld('CaisseFenetre', {
  espace: (info) => ipcRenderer.send('app:espace', info),
  onOutil: (cb) => ipcRenderer.on('app:outil', (ev, outil) => cb(outil)),
  onAller: (cb) => ipcRenderer.on('app:aller', (ev, cible) => cb(cible)),
});
