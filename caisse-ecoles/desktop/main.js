/*
 * Compta Blonay – application fenêtrée (Electron) : une seule application pour les deux outils.
 *
 * La barre du haut de la fenêtre choisit l'outil. Caisse écoles est l'application autonome
 * (app/Caisse-ecoles.html, produite par `npm run build:public` dans le dossier parent). Décompte
 * DGEO est sa version portable (dossier decompte/ à côté de l'exécutable), démarrée en mode --web
 * dès l'ouverture, sur un port local libre, arrêtée avec la fenêtre, et posée dans l'espace
 * « Décompte DGEO » de la page Caisse écoles.
 * Les deux outils partagent le dossier de données `data/` à côté de l'exécutable et un pont :
 * chaque décompte terminé dans Décompte DGEO est proposé comme pièce DECOMPTE dans la caisse.
 * Rien n'est installé, rien n'est écrit dans le registre Windows, aucune connexion réseau
 * n'est ouverte vers l'extérieur.
 */
const { app, BrowserWindow, WebContentsView, Menu, dialog, shell, session, ipcMain, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const http = require('http');
const net = require('net');
const os = require('os');
const nativeOcr = require('./native-ocr.js');
const dgeoProxy = require('./dgeo-proxy.js');
const horsLigne = require('./hors-ligne.js');
const GF = require('./garde-fichiers.js');
const { creerVeille } = require('./veille.js');
const emplacement = require('./emplacement.js');
const RG = require('./rangement.js');
const signes = require('./decomptes-signes.js');
const { mettreAJourLanceur } = require('./lanceur.js');
const D = require('./dialogues.js');

const APP_TITLE = 'Compta Blonay';
const PORTABLE_DIR = path.dirname(process.execPath);
// Lancé depuis le serveur, ce programme est une copie posée sur le poste par demarrage.js (voir
// copie-locale.js) : PARTAGE_DIR est alors le dossier du programme sur le serveur, celui où se
// lisent donnees.txt et, par défaut, la caisse (son dossier « data »).
const PARTAGE_DIR = (() => {
  if (!app.isPackaged) return null;
  if (process.env.COMPTA_DOSSIER_PARTAGE) return process.env.COMPTA_DOSSIER_PARTAGE;
  // Ouverte directement (une fenêtre épinglée à la barre des tâches pointe sur la copie), la copie
  // retrouve le serveur dans serveur.txt, écrit par demarrage.js à chaque passage.
  // Seulement dans cette copie-là (…\ComptaBlonay-programme\<version>) : ailleurs, un « serveur.txt »
  // à côté du programme n'a pas été écrit par lui, et ferait prendre un autre dossier pour le serveur.
  const localAppData = process.env.LOCALAPPDATA || path.join(app.getPath('home'), 'AppData', 'Local');
  if (!require('./copie-locale.js').copieDuPoste(PORTABLE_DIR, localAppData, process.platform === 'win32')) return null;
  try { return fs.readFileSync(path.join(PORTABLE_DIR, 'serveur.txt'), 'utf8').trim() || null; } catch (e) { return null; }
})();
/** Source de l'emplacement des données quand ni donnees.txt ni COMPTA_DONNEES ne le fixent, programme lancé depuis le serveur. */
const SOURCE_PROGRAMME_SERVEUR = 'programme-serveur';

// Français, quelle que soit la langue de Windows. Les champs « date » ne sont pas dessinés par la
// page : Chromium les habille dans SA langue, et sur un poste en anglais le gabarit passe à
// « mm/dd/yyyy » — 03/09/2026 se lit alors 9 mars, et une date de pièce lue à l'envers ne se voit
// pas avant le bouclement. Vérifié en photographiant le champ avec et sans ce commutateur.
// (Le bouton des champs « fichier » reste « Choose File » : ce texte-là ne suit pas le réglage.)
// Le commutateur doit être posé avant que l'application ne soit prête.
app.commandLine.appendSwitch('lang', 'fr-CH');

// Rien ne sort du PC (voir hors-ligne.js) : première garde, les commutateurs de Chromium.
for (const [nom, valeur] of horsLigne.COMMUTATEURS) app.commandLine.appendSwitch(nom, valeur);
// Le serveur local de Décompte DGEO et sa passerelle n'écoutent que ce poste, mais tout programme
// du poste pourrait leur parler : seules les fenêtres de Compta Blonay connaissent ce jeton, tiré
// au hasard à chaque lancement, et la passerelle refuse qui ne le présente pas.
const nouveauJeton = () => require('crypto').randomBytes(24).toString('hex');
// (retiré à chaque démarrage de Décompte DGEO : un jeton vu par un imposteur ne sert plus ensuite)
let JETON = nouveauJeton();

// Dossier de données à côté de l'exécutable (version portable) ; sinon, dossier utilisateur.
let raisonDonneesAilleurs = '';
function setupUserData() {
  if (!app.isPackaged) return;
  if (PARTAGE_DIR) {
    // Le profil de Chromium reste sur le poste, et d'une version à l'autre (la copie du programme
    // change de dossier à chaque version) : deux PC sur un même profil se bloqueraient.
    const profil = path.join(process.env.LOCALAPPDATA || app.getPath('appData'), 'ComptaBlonay-profil');
    try { fs.mkdirSync(profil, { recursive: true }); app.setPath('userData', profil); } catch (e) { raisonDonneesAilleurs = `${profil} n'est pas inscriptible (${(e && e.code) || e})`; }
    return;
  }
  const dir = path.join(PORTABLE_DIR, 'data');
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
    app.setPath('userData', dir);
  } catch (e) {
    // Dossier non inscriptible : Program Files, ou un partage réseau où l'on n'a que la lecture.
    // On repart sur l'emplacement par défaut de Windows, et on retient POURQUOI : sans cette
    // raison, une application posée sur le serveur qui ne retrouve plus ses registres — ou qui
    // ne s'ouvre pas du tout, le verrou d'instance unique étant alors partagé avec une autre
    // copie — reste une énigme.
    raisonDonneesAilleurs = `${path.join(PORTABLE_DIR, 'data')} n'est pas inscriptible (${(e && e.code) || e})`;
  }
}
setupUserData();

// Les données de la caisse — registres, justificatifs, scans, décomptes — peuvent vivre ailleurs
// que le profil du poste : sur le serveur, désigné par « donnees.txt » à côté du programme (voir
// emplacement.js). Le profil, lui, reste toujours sur le poste : Chromium y verrouille ses
// fichiers, et le verrou d'instance unique y est rangé.
// En développement, le « programme » est celui d'Electron, dans node_modules : on lit alors
// donnees.txt dans le profil.
const DOSSIER_REGLAGE = () => (app.isPackaged ? (PARTAGE_DIR || PORTABLE_DIR) : app.getPath('userData'));
// Lancé depuis le serveur sans donnees.txt : la caisse est dans le dossier « data » du programme
// sur le serveur — celle de tous les postes qui l'ouvrent, comme la version d'un PC a la sienne
// à côté de son programme.
let donneesPartagees = emplacement.lireEmplacement(DOSSIER_REGLAGE(), process.env)
  || (PARTAGE_DIR ? { chemin: path.join(PARTAGE_DIR, 'data'), source: SOURCE_PROGRAMME_SERVEUR } : null);
/** Vrai si, le serveur ne répondant pas au démarrage, on travaille pour cette fois sur la caisse de ce PC. */
let caisseSeparee = false;
/** Racine des données de la caisse. */
const DONNEES = () => (donneesPartagees ? donneesPartagees.chemin : app.getPath('userData'));

/**
 * La construction d'où vient ce programme (version.txt, écrit par la construction Windows :
 * commit, n° de construction, date). C'est ce que le lanceur compare au serveur pour savoir s'il
 * doit recopier ; et c'est la réponse à « quelle version tourne sur ce poste ? ».
 */
function versionConstruite() {
  try { return fs.readFileSync(path.join(PORTABLE_DIR, 'version.txt'), 'utf8').trim().split(/\s+/).slice(0, 3).join(' '); } catch (e) { return ''; }
}

// Fichier de suivi technique du processus principal (data/caisse.log) : démarrage, erreurs,
// lecteur natif. Comme decompte.log de Décompte DGEO, pour comprendre un problème sur un poste.
// (Pas un « journal » pour la personne : le journal, c'est celui de la caisse.)
const FICHIER_SUIVI = () => path.join(app.getPath('userData'), 'caisse.log');
const SUIVI_MAX = 5 * 1024 * 1024;
function logLine(msg) {
  // une ligne par événement, sans caractère de contrôle : un texte venu d'une page ou d'un nom de
  // fichier ne peut pas y écrire de fausses lignes
  const line = `${new Date().toISOString()} ${GF.ligneDeSuivi(msg)}\n`;
  try {
    const f = FICHIER_SUIVI();
    // le fichier ne grossit pas sans fin : passé 5 Mo, il devient caisse.log.1 (un seul gardé)
    try { if (fs.statSync(f).size > SUIVI_MAX) fs.renameSync(f, `${f}.1`); } catch (e) { /* pas encore de fichier */ }
    fs.appendFileSync(f, line);
  } catch (e) { /* ignore */ }
  if (!app.isPackaged) process.stdout.write(line);
}
process.on('uncaughtException', (e) => { logLine(`ERREUR ${e && e.stack ? e.stack : e}`); });
process.on('unhandledRejection', (e) => { logLine(`ERREUR (promesse) ${e && e.stack ? e.stack : e}`); });

// Une seule instance de l'application. Un deuxième lancement ne s'ouvre pas : il réveille la
// fenêtre déjà ouverte (voir « second-instance » plus bas). Mais le verrou porte sur le DOSSIER DE
// DONNÉES, pas sur l'exécutable : deux copies dont les données atterrissent au même endroit — ce
// qui arrive dès qu'un `data/` n'est pas inscriptible — se le disputent, et la seconde se ferme
// sans un mot. On l'écrit au journal avant de partir : c'est la seule trace d'une application qui
// « ne se lance pas ».
if (!app.requestSingleInstanceLock()) {
  logLine(`démarrage abandonné : une autre instance tient déjà les données ${app.getPath('userData')}`
    + (raisonDonneesAilleurs ? ` — ${raisonDonneesAilleurs}` : ''));
  app.quit();
}

/** Fichier des noms de personnes (données personnelles, jamais dans le dépôt) posé à côté de l'exe. */
function namesFile() {
  const candidates = [path.join(PORTABLE_DIR, 'vocabulaire-noms.js'), path.join(DONNEES(), 'vocabulaire-noms.js'), path.join(app.getPath('userData'), 'vocabulaire-noms.js')];
  if (PARTAGE_DIR) candidates.unshift(path.join(PARTAGE_DIR, 'vocabulaire-noms.js'));
  if (!app.isPackaged) candidates.push(path.join(__dirname, '..', 'src', 'vocabulaire-noms.js'));
  return candidates.find((p) => fs.existsSync(p)) || null;
}

let mainWindow = null;
let caisseView = null;
let dgeoView = null;
let activeTab = 'caisse';
let dgeoEmbed = null; // zone (px CSS de la page Caisse écoles) où la page Décompte DGEO s'affiche, ou null
const TAB_H = 46; // hauteur de la barre du haut (shell.html)
/** La vue a-t-elle encore sa page ? Une fois fermée (voir fermerLesPages), `webContents` n'existe plus du tout. */
const vivante = (v) => !!(v && v.webContents && !v.webContents.isDestroyed());
/** L'espace ouvert dans la page, tel qu'elle l'annonce : { outil: 'caisse'|'dgeo', outilNom, espace }. */
let espaceOuvert = { outil: 'caisse', outilNom: 'Caisse écoles', espace: '' };

// La page Caisse écoles occupe toute la fenêtre sous la barre ; la page Décompte DGEO est posée
// par-dessus, dans la zone que la barre latérale lui réserve (espace « Décompte DGEO »).
function layoutViews() {
  if (!mainWindow) return;
  const [w, h] = mainWindow.getContentSize();
  if (caisseView) { caisseView.setBounds({ x: 0, y: TAB_H, width: w, height: Math.max(0, h - TAB_H) }); caisseView.setVisible(true); }
  if (dgeoView) {
    if (dgeoEmbed) {
      const z = vivante(caisseView) ? caisseView.webContents.getZoomFactor() : 1; // pendant la fermeture, la page peut déjà être partie
      const r = (v) => Math.max(0, Math.round(v * z));
      dgeoView.setBounds({ x: r(dgeoEmbed.x), y: TAB_H + r(dgeoEmbed.y), width: Math.max(1, r(dgeoEmbed.width)), height: Math.max(1, r(dgeoEmbed.height)) });
      dgeoView.setVisible(true);
    } else dgeoView.setVisible(false);
  }
  activeTab = dgeoEmbed ? 'dgeo' : 'caisse';
}

function caissePreferences() {
  return {
    preload: path.join(__dirname, 'preload.js'),
    contextIsolation: true,
    nodeIntegration: false,
    // dans le bac à sable de Chromium, comme les autres fenêtres : le script qui fait le pont
    // (preload.js) ne lit aucun fichier, il demande tout au programme
    sandbox: true,
    spellcheck: false,
    additionalArguments: [`--caisse-version=${app.getVersion()}`],
  };
}

/*
 * Taille et position de la fenêtre, retenues d'une fois à l'autre dans le profil du poste
 * (fenetre.json) : c'est un réglage de CE poste et de son écran, pas de la caisse partagée.
 */
const FICHIER_FENETRE = () => path.join(app.getPath('userData'), 'fenetre.json');
function lirePlacement() {
  let memo = null;
  try { memo = JSON.parse(fs.readFileSync(FICHIER_FENETRE(), 'utf8')); } catch (e) { /* première ouverture */ }
  let ecrans = [];
  try { ecrans = screen.getAllDisplays().map((d) => d.workArea); } catch (e) { /* ignore */ }
  return D.placementFenetre(memo, ecrans);
}
function retenirPlacement() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    // la taille « normale » seulement si la fenêtre est agrandie : sinon elle peut dater d'avant
    // un agrandissement que le système n'a jamais fait
    const agrandie = mainWindow.isMaximized();
    const b = agrandie ? mainWindow.getNormalBounds() : mainWindow.getBounds();
    fs.writeFileSync(FICHIER_FENETRE(), JSON.stringify({ x: b.x, y: b.y, width: b.width, height: b.height, agrandie }));
  } catch (e) { /* ignore */ }
}

function createWindow() {
  const place = lirePlacement();
  mainWindow = new BrowserWindow({
    width: place.width,
    height: place.height,
    ...(place.x != null ? { x: place.x, y: place.y } : {}),
    minWidth: 900,
    minHeight: 600,
    title: APP_TITLE,
    backgroundColor: '#1f4e79',
    show: false,
    icon: path.join(__dirname, 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'shell-preload.js'), contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  // La première fois, agrandie : à 1440 px, la fenêtre débordait d'un écran de portable et
  // n'utilisait qu'une partie d'un grand écran. Agrandie au moment de s'afficher seulement
  // (maximize() montrerait la fenêtre vide avant que la page soit prête).
  const montrer = () => {
    if (!mainWindow || mainWindow.isVisible()) return false;
    if (place.agrandie) mainWindow.maximize();
    mainWindow.show();
    return true;
  };
  // le titre suit l'espace ouvert (voir « app:espace »), pas le titre de la barre du haut
  mainWindow.on('page-title-updated', (ev) => ev.preventDefault());
  mainWindow.loadFile(path.join(__dirname, 'shell.html'));

  // Caisse écoles (application autonome)
  caisseView = new WebContentsView({ webPreferences: caissePreferences() });
  mainWindow.contentView.addChildView(caisseView);
  caisseView.webContents.loadFile(path.join(__dirname, 'app', 'Caisse-ecoles.html'));
  // Le rapport de contrôle s'ouvre dans une fenêtre de l'application (imprimable avec Ctrl+P)
  caisseView.webContents.setWindowOpenHandler(({ url }) => {
    // une page vide que la page remplit, ou un document qu'elle vient de fabriquer en mémoire —
    // jamais l'adresse d'un fichier : dans Electron, la page pourrait lire ce que la fenêtre affiche
    if (url === 'about:blank' || url === '' || url.startsWith('blob:')) {
      // rapport de contrôle, fiche PDF à imprimer (visionneuse PDF de Chromium, Ctrl+P), récapitulatifs.
      // La fiche ouverte d'office à l'enregistrement : une seule fenêtre, que la page réutilise sans
      // lui redonner la main (voir fenetreFiche dans saisie.js) — pour trente pièces à la suite, le
      // Ctrl+Entrée de la suivante partait sinon dans la fenêtre du PDF.
      return { action: 'allow', overrideBrowserWindowOptions: { width: 1000, height: 860, title: `${APP_TITLE} – document`, autoHideMenuBar: true, webPreferences: { contextIsolation: true, nodeIntegration: false, plugins: true, spellcheck: false } } };
    }
    logLine(`fenêtre refusée (rien ne sort du poste) : ${horsLigne.origineDe(url)}`);
    return { action: 'deny' };
  });
  // La page ne quitte jamais son fichier : un PDF lâché sur la fenêtre, ou un lien glissé dans
  // un document, l'aurait remplacée par autre chose.
  caisseView.webContents.on('will-navigate', (ev, url) => {
    const ici = caisseView.webContents.getURL().split('#')[0];
    if (String(url).split('#')[0] === ici) return;
    ev.preventDefault();
    logLine(`navigation refusée : ${horsLigne.origineDe(url)}`);
  });
  caisseView.webContents.once('did-finish-load', () => { if (montrer()) logLine('interface démarrée'); });

  // La veille ne tourne que quand la page peut répondre. C'est elle qui lit les piles : tant que
  // son code n'est pas en place, un scan qui lui serait confié partirait dans le vide, et le
  // fichier finirait dans « À revoir » au bout des dix minutes d'attente — alors qu'il n'a rien.
  // Laissé dans le dossier du copieur, il sera simplement pris au tour suivant.
  caisseView.webContents.on('did-finish-load', () => { caissePrete = true; demarrerVeille(); });
  // Seulement la page elle-même : « did-start-loading » se déclenche aussi pour un cadre interne,
  // et l'aperçu d'un PDF en est un — la veille se serait arrêtée au premier aperçu sans repartir.
  caisseView.webContents.on('did-start-navigation', (a, b, c, d) => {
    const principal = a && typeof a === 'object' && 'isMainFrame' in a ? a.isMainFrame : d; // deux signatures selon la version d'Electron
    if (!principal) return;
    caissePrete = false;
    if (veille) { veille.arreter(); logLine('veille en pause : la page se recharge'); }
  });

  // Décompte DGEO (serveur local embarqué, démarré avec l'application). Son préchargement ne fait
  // qu'une chose : des boîtes « OK / Annuler » en français (voir boites-preload.js).
  dgeoView = new WebContentsView({ webPreferences: { contextIsolation: true, nodeIntegration: false, spellcheck: false, preload: path.join(__dirname, 'boites-preload.js') } });
  mainWindow.contentView.addChildView(dgeoView);
  dgeoView.webContents.setWindowOpenHandler(({ url }) => { logLine(`fenêtre refusée (rien ne sort du poste) : ${horsLigne.origineDe(url)}`); return { action: 'deny' }; });
  // Le bouton « Relancer » des pages d'attente (dgeoPlaceholder) : une adresse qui ne mène nulle
  // part, interceptée ici. Le texte disait « Cliquez sur l'onglet », alors qu'il n'y a plus d'onglet.
  dgeoView.webContents.on('will-navigate', (ev, url) => {
    const u = String(url);
    if (u.startsWith(RELANCE_DGEO)) {
      ev.preventDefault();
      launchDgeo().catch((e) => logLine(`Décompte DGEO : ${(e && e.message) || e}`));
      return;
    }
    // la page de Décompte DGEO ne mène qu'à elle-même
    if ((dgeo.url && u.startsWith(dgeo.url)) || (dgeo.target && u.startsWith(dgeo.target))) return;
    ev.preventDefault();
    logLine(`navigation refusée : ${horsLigne.origineDe(u)}`);
  });
  // même aspect que Caisse écoles : thème (police, couleurs, arrondis) injecté dans la page de Décompte DGEO
  dgeoView.webContents.on('did-finish-load', () => {
    if (!dgeoView || !dgeo.url || !dgeoView.webContents.getURL().startsWith(dgeo.url)) return;
    // feuille ajoutée en fin de document pour passer après la feuille de style de Décompte DGEO
    const css = dgeoTheme();
    if (!css) return;
    dgeoView.webContents.executeJavaScript(`(function(){var s=document.getElementById('compta-theme')||document.createElement('style');s.id='compta-theme';s.textContent=${JSON.stringify(css)};document.documentElement.appendChild(s);})()`, true)
      .catch((e) => logLine(`thème DGEO : ${e.message}`));
  });
  // les décomptes signés revenus du copieur, au-dessus du dépôt du PDF (dgeo-signes.js)
  dgeoView.webContents.on('did-finish-load', () => {
    if (!dgeoView || !dgeo.url || !dgeoView.webContents.getURL().startsWith(dgeo.url)) return;
    let script = '';
    try { script = fs.readFileSync(path.join(__dirname, 'dgeo-signes.js'), 'utf8'); } catch (e) { logLine(`décomptes signés : ${e.message}`); return; }
    dgeoView.webContents.executeJavaScript(script, true).catch((e) => logLine(`décomptes signés : ${e.message}`));
  });
  dgeoView.webContents.loadURL(dgeoPlaceholder('Décompte DGEO', 'Démarrage de Décompte DGEO…', true));
  launchDgeo().catch((e) => logLine(`Décompte DGEO : ${(e && e.message) || e}`));

  // Une fiche non enregistrée (ou un décompte en cours) ne part pas sans qu'on l'ait dit.
  for (const [vue, nom] of [[caisseView, 'caisse'], [dgeoView, 'dgeo']]) {
    vue.webContents.on('will-prevent-unload', (ev) => {
      const r = dialog.showMessageBoxSync(mainWindow, D.boiteFermetureRefusee(nom));
      if (D.quitterMalgre(r)) { ev.preventDefault(); return; } // preventDefault : on passe outre, la page se ferme
      fermetureEnCours = false;
      app.isQuitting = false; // « Quitter » du menu est annulé lui aussi : l'application continue
    });
  }
  mainWindow.on('close', (ev) => {
    retenirPlacement();
    if (fermerLesPages()) ev.preventDefault();
  });
  mainWindow.on('resize', layoutViews);
  mainWindow.on('closed', () => { mainWindow = null; caisseView = null; dgeoView = null; });
  layoutViews();
  setTimeout(montrer, 4000);
}

/*
 * Fermer la fenêtre, c'est d'abord demander à chaque page si elle peut partir : une fiche à moitié
 * remplie (garde « beforeunload » de la page) ne doit pas disparaître en silence. Les vues posées
 * dans la fenêtre ne reçoivent pas cet avertissement d'elles-mêmes : on les ferme une à une en le
 * demandant (« will-prevent-unload » pose la question), et la fenêtre suit quand elles sont toutes
 * parties. Renvoie vrai tant qu'il faut retenir la fermeture de la fenêtre.
 */
let fermetureEnCours = false;
function fermerLesPages() {
  const ouverte = vivante;
  if (![caisseView, dgeoView].some(ouverte)) return false;
  if (fermetureEnCours) return true;
  fermetureEnCours = true;
  // une vue après l'autre : deux questions à la fois se recouvriraient
  const suivante = () => {
    const v = [caisseView, dgeoView].find(ouverte);
    if (!v) { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close(); return; }
    if (!v.ecouteFermeture) { v.ecouteFermeture = true; v.webContents.once('destroyed', () => { if (fermetureEnCours) suivante(); }); }
    v.webContents.close({ waitForBeforeUnload: true });
  };
  suivante();
  return true;
}

let dgeoThemeCss = null;
function dgeoTheme() {
  if (dgeoThemeCss != null) return dgeoThemeCss;
  try {
    const police = (f) => fs.readFileSync(path.join(__dirname, 'app', 'fonts', f)).toString('base64');
    const face = `@font-face{font-family:"IBM Plex Sans Variable";font-weight:100 700;font-display:swap;src:url(data:font/woff2;base64,${police('ibm-plex-sans-latin-wght-normal.woff2')}) format("woff2-variations")}\n`
      + `@font-face{font-family:"IBM Plex Mono";font-weight:400;font-display:swap;src:url(data:font/woff2;base64,${police('ibm-plex-mono-latin-400-normal.woff2')}) format("woff2")}\n`;
    dgeoThemeCss = face + fs.readFileSync(path.join(__dirname, 'dgeo-theme.css'), 'utf8');
  } catch (e) { logLine(`thème DGEO indisponible : ${e.message}`); dgeoThemeCss = ''; }
  return dgeoThemeCss;
}

// Adresse du bouton « Relancer » des pages d'attente : jamais chargée, interceptée par
// « will-navigate » (voir createWindow). Un domaine en .invalid n'existe nulle part.
const RELANCE_DGEO = 'http://relancer.compta-blonay.invalid/';
const echapper = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/**
 * Page affichée à la place de Décompte DGEO quand il démarre, s'est arrêté ou manque.
 * `opts.relancer` : texte d'un bouton qui le relance ; `opts.technique` : le détail, sur une petite
 * ligne à part, pour la personne qui s'occupe de l'informatique.
 */
function dgeoPlaceholder(title, message, spinner, opts) {
  const o = opts || {};
  const bouton = o.relancer ? `<p style="margin:18px 0 0"><a href="${RELANCE_DGEO}" style="display:inline-block;background:#2457d6;color:#fff;text-decoration:none;font-weight:600;padding:9px 18px;border-radius:8px">${echapper(o.relancer)}</a></p>` : '';
  const technique = o.technique ? `<p style="color:#94a3b8;font-size:12px;margin:18px 0 0;line-height:1.45">Pour la personne qui s'occupe de l'informatique : ${echapper(o.technique)} (détails : menu Aide, fichier de suivi technique).</p>` : '';
  const html = `<!doctype html><meta charset="utf-8"><title>${echapper(title)}</title><body style="font-family:'IBM Plex Sans Variable','Segoe UI',Arial,sans-serif;background:#f3eee4;color:#2a2620;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><div style="text-align:center;max-width:560px;background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:34px 40px;box-shadow:0 1px 2px rgba(15,23,42,.05)">${spinner ? '<div style="width:34px;height:34px;margin:0 auto 16px;border:3px solid #e2e8f0;border-top-color:#2457d6;border-radius:50%;animation:s 1s linear infinite"></div><style>@keyframes s{to{transform:rotate(360deg)}}</style>' : ''}<h2 style="margin:0 0 8px;font-size:18px;letter-spacing:-.01em">${echapper(title)}</h2><p style="color:#64748b;margin:0;line-height:1.5">${echapper(message)}</p>${spinner ? '<p style="color:#94a3b8;font-size:12.5px;margin:12px 0 0">Cela prend quelques secondes au premier lancement…</p>' : ''}${bouton}${technique}</div></body>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

/* ---------------- Décompte DGEO : serveur local embarqué ---------------- */
// Le dossier decompte/ (version portable de Décompte DGEO) est posé à côté de l'exécutable ;
// son serveur est lancé en mode --web sur un port libre et affiché dans l'espace « Décompte DGEO ».
// En développement : DECOMPTE_CMD (ex. « python -m decompte ») avec DECOMPTE_CWD.
const dgeo = { proc: null, url: null, target: null, proxy: null, status: 'off', starting: null, lastExcelId: null, lastExcelAt: 0 };

/**
 * État de la fenêtre pour la barre du haut (et le test de fumée). `active` : la page Décompte DGEO
 * est-elle posée à l'écran ; `outil` : l'outil de l'espace ouvert (le Récapitulatif des décomptes
 * appartient à Décompte DGEO sans afficher sa page) ; `donnees` : ce que la barre dit de
 * l'emplacement des données.
 */
function shellState() {
  return {
    active: activeTab, outil: espaceOuvert.outil, embedded: !!dgeoEmbed, dgeo: dgeo.status, hasDgeo: !!dgeoCommand(),
    decomptes: loadDecomptes().filter((d) => !d.saisi).length,
    donnees: D.etiquetteDonnees({ partage: !!donneesPartagees, chemin: DONNEES(), separee: caisseSeparee }),
  };
}
function pushShellState() {
  const st = shellState();
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('shell:state', st);
  notifyCaisse('shell:state', st);
}
function notifyCaisse(channel, payload) {
  if (vivante(caisseView)) caisseView.webContents.send(channel, payload);
}

function dgeoCommand() {
  if (process.env.DECOMPTE_CMD) {
    const parts = process.env.DECOMPTE_CMD.split(/\s+/);
    // chemin vers un fichier : vérifié tout de suite, pour dire « non inclus » plutôt que d'attendre
    // l'échec du lancement (un simple nom de commande est laissé au PATH)
    const cwd = process.env.DECOMPTE_CWD || PORTABLE_DIR;
    if (/[\\/]/.test(parts[0]) && !fs.existsSync(path.resolve(cwd, parts[0]))) { logLine(`DECOMPTE_CMD introuvable : ${parts[0]}`); return null; }
    return { cmd: parts[0], args: parts.slice(1), cwd };
  }
  const exe = path.join(PORTABLE_DIR, 'decompte', process.platform === 'win32' ? 'DecompteDGEO.exe' : 'DecompteDGEO');
  if (fs.existsSync(exe)) return { cmd: exe, args: [], cwd: path.dirname(exe) };
  return null;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const port = srv.address().port; srv.close(() => resolve(port)); });
    srv.on('error', reject);
  });
}

function httpOk(url) {
  return new Promise((resolve) => {
    const req = http.get(url, { headers: { 'X-Compta-Jeton': JETON } }, (res) => { res.resume(); resolve(res.statusCode === 200); });
    req.on('error', () => resolve(false));
    req.setTimeout(2000, () => { req.destroy(); resolve(false); });
  });
}

async function startDgeo() {
  if (dgeo.status === 'ready') return dgeo.url;
  if (dgeo.starting) return dgeo.starting.catch(() => null); // l'échec est signalé à l'appelant qui a lancé le démarrage
  dgeo.starting = (async () => {
    const c = dgeoCommand();
    if (!c) { dgeo.status = 'missing'; return null; }
    const port = await freePort();
    JETON = nouveauJeton();
    const dataDir = path.join(app.getPath('userData'), 'decompte');
    fs.mkdirSync(dataDir, { recursive: true });
    const args = c.args.concat(['--web', '--no-browser', '--host', '127.0.0.1', '--port', String(port)]);
    logLine(`Décompte DGEO : ${c.cmd} ${args.join(' ')}`);
    const env = Object.assign({}, process.env, { DECOMPTE_DATA: dataDir, PYTHONUNBUFFERED: '1', DECOMPTE_JETON: JETON });
    // Tesseract de Caisse écoles partagé si Décompte DGEO n'a pas le sien
    if (!env.TESSERACT_CMD && !fs.existsSync(path.join(path.dirname(c.cmd), 'tesseract'))) {
      const t = nativeOcr.detect(PORTABLE_DIR);
      if (t && t.cmd.includes(path.sep)) env.TESSERACT_CMD = t.cmd;
    }
    dgeo.status = 'starting';
    const child = spawn(c.cmd, args, { cwd: c.cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    dgeo.proc = child;
    child.stdout.on('data', (d) => logLine(`[dgeo] ${String(d).trim()}`));
    child.stderr.on('data', (d) => logLine(`[dgeo] ${String(d).trim()}`));
    // Arrêt du programme : la passerelle qui le précède est fermée avec lui, sinon un relancement
    // laisserait l'ancienne à l'écoute. Le garde « dgeo.proc !== child » laisse tranquille un
    // programme déjà relancé, et l'arrêt volontaire (stopDgeo) qui a déjà tout remis à zéro.
    const stopped = (title, detail, msg, opts) => {
      if (dgeo.proc !== child) return;
      logLine(msg);
      dgeo.proc = null;
      if (dgeo.proxy) { try { dgeo.proxy.close(); } catch (e) { /* ignore */ } dgeo.proxy = null; }
      dgeo.url = null; dgeo.target = null;
      dgeo.status = dgeo.status === 'ready' ? 'off' : 'failed';
      if (dgeoView && !app.isQuitting) dgeoView.webContents.loadURL(dgeoPlaceholder(title, detail, false, opts));
      pushShellState();
    };
    // « error » : le programme n'a pas pu être lancé (introuvable, droits refusés, DECOMPTE_CMD
    // erroné). « exit » n'est alors jamais émis : sans cet écouteur, Node arrête l'application et
    // l'attente ci-dessous tournerait 90 secondes dans le vide.
    child.on('error', (e) => stopped("Décompte DGEO n'a pas pu démarrer", "Le module Décompte DGEO n'a pas pu être lancé sur ce PC.", `Décompte DGEO : lancement impossible (${e.message})`, { relancer: 'Réessayer', technique: `lancement impossible (${e.message})` }));
    child.on('exit', (code) => stopped("Décompte DGEO s'est arrêté", "Le module Décompte DGEO s'est arrêté. Un décompte en cours, s'il y en avait un, est à reprendre.", `Décompte DGEO arrêté (code ${code})`, { relancer: 'Relancer Décompte DGEO', technique: `arrêt du programme (code ${code})` }));
    const url = `http://127.0.0.1:${port}/`;
    for (let i = 0; i < 180; i++) {
      if (!dgeo.proc) break;
      if (await httpOk(url + 'api/health')) {
        // passerelle devant Décompte DGEO : le dossier PDF est nettoyé (pièce comptable retirée) avant l'analyse
        dgeo.target = url;
        try {
          dgeo.proxy = await dgeoProxy.startProxy({ target: url, jeton: JETON, signes: signesPourLaPasserelle, clean: cleanDossierViaPage, onCleaned: (info) => notifyCaisse('dgeo:cleaned', info), onAnalysed: recordDossier, onSaved: (info) => recordDossier(info, true), log: logLine });
          dgeo.url = dgeo.proxy.url;
        } catch (e) { logLine(`passerelle Décompte DGEO indisponible (${e.message}) : accès direct`); dgeo.url = url; }
        dgeo.status = 'ready';
        logLine(`Décompte DGEO prêt : ${url} (affiché via ${dgeo.url})`);
        return dgeo.url;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    if (dgeo.status !== 'ready') dgeo.status = 'failed';
    return null;
  })();
  try { return await dgeo.starting; }
  catch (e) { dgeo.status = 'failed'; logLine(`Décompte DGEO : démarrage impossible (${(e && e.message) || e})`); return null; }
  finally { dgeo.starting = null; }
}

function stopDgeo() {
  if (dgeo.proxy) { try { dgeo.proxy.close(); } catch (e) { /* ignore */ } dgeo.proxy = null; }
  if (!dgeo.proc) return;
  try {
    // par son chemin complet : un « taskkill » posé dans le dossier courant ne doit pas passer devant
    if (process.platform === 'win32') spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(dgeo.proc.pid), '/T', '/F'], { windowsHide: true });
    else dgeo.proc.kill('SIGTERM');
  } catch (e) { /* ignore */ }
  dgeo.proc = null;
  dgeo.status = 'off';
}

/** Démarre Décompte DGEO (à l'ouverture de la fenêtre, ou pour le relancer) et affiche sa page. */
async function launchDgeo() {
  if (!dgeoCommand()) {
    dgeo.status = 'missing';
    if (dgeoView) dgeoView.webContents.loadURL(dgeoPlaceholder("Décompte DGEO n'est pas inclus", 'Le module Décompte DGEO manque dans le dossier du programme. Demandez à la personne qui a installé Compta Blonay de reprendre le zip complet depuis la page de téléchargement.', false, { technique: `dossier « decompte » absent à côté de ${path.basename(process.execPath)}` }));
    pushShellState();
    return null;
  }
  if (dgeo.status !== 'ready' && dgeoView) dgeoView.webContents.loadURL(dgeoPlaceholder('Décompte DGEO', 'Démarrage de Décompte DGEO…', true));
  pushShellState();
  const url = await startDgeo();
  if (!dgeoView) return url;
  if (url) { if (!dgeoView.webContents.getURL().startsWith(url)) dgeoView.webContents.loadURL(url); }
  else dgeoView.webContents.loadURL(dgeoPlaceholder('Décompte DGEO ne répond pas', "Le module Décompte DGEO n'a pas démarré.", false, { relancer: 'Réessayer', technique: 'le serveur local de Décompte DGEO ne répond pas' }));
  pushShellState();
  return url;
}

/** Ouvre un espace de la barre latérale de Caisse écoles (menu, raccourcis, anciens appels « onglet »). */
function openPanel(id) { notifyCaisse('app:panel', id); }
function showTab(name) { openPanel(name === 'dgeo' ? 'panelDgeo' : 'panelSaisie'); }

// La page Caisse écoles indique où afficher Décompte DGEO (espace ouvert) ou null (autre espace).
ipcMain.on('dgeo:embed', (ev, rect) => {
  dgeoEmbed = rect && typeof rect === 'object' ? { x: Number(rect.x) || 0, y: Number(rect.y) || 0, width: Number(rect.width) || 0, height: Number(rect.height) || 0 } : null;
  layoutViews();
  pushShellState();
  if (dgeoEmbed && dgeoView) {
    if (dgeo.status === 'ready') { if (!dgeoView.webContents.getURL().startsWith(dgeo.url)) dgeoView.webContents.loadURL(dgeo.url); }
    else if (dgeo.status !== 'starting') launchDgeo().catch((e) => logLine(`Décompte DGEO : ${(e && e.message) || e}`)); // non démarré, arrêté ou en échec : nouvel essai
  }
  // espace ouvert : l'état de la page est (re)donné aux raccourcis ; espace quitté : plus de suivi
  if (!!dgeoEmbed !== !!dgeoSuivi) { dgeoPageEtat = ''; suivreDgeo(); }
});
// bouton « Décompte DGEO » de la fiche : la page de Décompte DGEO elle-même
ipcMain.on('shell:tab', (ev, name) => { showTab(name === 'dgeo' ? 'dgeo' : 'caisse'); });
// barre du haut : l'outil, rouvert là où on l'avait laissé (c'est la page qui s'en souvient)
ipcMain.on('shell:outil', (ev, outil) => { notifyCaisse('app:outil', outil === 'dgeo' ? 'dgeo' : 'caisse'); });
// barre du haut : l'emplacement des données, expliqué dans « L'année → Où sont les données »
ipcMain.on('shell:donnees', () => { notifyCaisse('app:aller', { panel: 'panelAnnee', cible: 'carteEmplacement' }); });
// La page annonce l'espace ouvert : le titre de la fenêtre le dit (barre des tâches, Alt+Tab),
// et la barre du haut marque l'outil.
ipcMain.on('app:espace', (ev, info) => {
  const i = info && typeof info === 'object' ? info : {};
  espaceOuvert = { outil: i.outil === 'dgeo' ? 'dgeo' : 'caisse', outilNom: String(i.outilNom || ''), espace: String(i.espace || '') };
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setTitle(D.titreFenetre({ outil: espaceOuvert.outilNom, espace: espaceOuvert.espace }));
  pushShellState();
});
// le détail technique d'une erreur que la page a reçue en français (voir preload.js)
ipcMain.on('journal:erreur', (ev, texte) => { logLine(`erreur montrée à la page — ${String(texte).slice(0, 2000)}`); });
// La page est dans le bac à sable : c'est ici qu'une erreur est mise en français pour elle
// (« le serveur ne répond pas… »), et notée avec son détail technique.
ipcMain.on('erreur:expliquer', (ev, canal, message) => {
  let x;
  try { x = D.expliquerErreur(new Error(String(message == null ? '' : message).slice(0, 4000))); } catch (e) { x = { code: '', texte: 'erreur inconnue', technique: String(message || '') }; }
  logLine(`erreur montrée à la page — ${String(canal).slice(0, 60)} : ${String(x.technique).slice(0, 2000)}`);
  ev.returnValue = x;
});
// Les noms de personnes (vocabulaire-noms.js, à côté du programme ou dans les données) : lus ici
// comme des données, et donnés à la seule page de Caisse écoles.
ipcMain.on('noms:lire', (ev) => {
  let noms = null;
  try {
    const f = vivante(caisseView) && ev.sender.id === caisseView.webContents.id ? namesFile() : null;
    if (f) {
      // sa taille d'abord : le fichier peut être sur le partage, on ne charge pas n'importe quoi
      noms = fs.statSync(f).size <= D.NOMS_MAX ? D.lireNoms(fs.readFileSync(f, 'utf8')) : null;
      if (!noms) logLine('vocabulaire-noms.js : format non reconnu (ou fichier démesuré), fichier ignoré');
    }
  } catch (e) { logLine(`vocabulaire-noms.js illisible : ${e.message}`); noms = null; }
  ev.returnValue = noms;
});
// raccourcis de la barre latérale vers les sections de la page Décompte DGEO (ids de sa page)
ipcMain.on('dgeo:scroll', (ev, sectionId) => {
  if (!dgeoView || dgeo.status !== 'ready' || !/^[a-z-]{1,40}$/.test(String(sectionId))) return;
  dgeoView.webContents.executeJavaScript(`(function(){var el=document.getElementById(${JSON.stringify(String(sectionId))});if(el&&!el.hidden){el.scrollIntoView({behavior:'smooth',block:'start'});}else{window.scrollTo({top:0,behavior:'smooth'});}})()`, true).catch(() => {});
});
// État de la page Décompte DGEO pour ces raccourcis : un dossier est-il ouvert (sinon ses
// sections sont masquées et le raccourci ne menait nulle part), et quelle section est à l'écran
// (l'entrée active ne suivait pas le défilement). Demandé à la page tant que l'espace est affiché.
let dgeoSuivi = null;
let dgeoPageEtat = '';
function suivreDgeo() {
  if (dgeoSuivi) { clearInterval(dgeoSuivi); dgeoSuivi = null; }
  if (!dgeoEmbed || !dgeoView) return;
  const lire = `(function(){var ids=['sec-upload','sec-dossier','sec-pieces','sec-rows'];var d=document.getElementById('sec-dossier');var ouvert=!!d&&!d.hidden;var cur='sec-upload';for(var i=0;i<ids.length;i++){var e=document.getElementById(ids[i]);if(e&&!e.hidden&&e.getBoundingClientRect().top<=120)cur=ids[i];}if(ouvert&&window.innerHeight+window.scrollY>=document.documentElement.scrollHeight-4)cur='sec-rows';return {ouvert:ouvert,section:cur};})()`;
  dgeoSuivi = setInterval(() => {
    if (!dgeoView || dgeo.status !== 'ready' || !dgeo.url || !dgeoView.webContents.getURL().startsWith(dgeo.url)) return;
    dgeoView.webContents.executeJavaScript(lire, true).then((s) => {
      const k = JSON.stringify(s);
      if (k !== dgeoPageEtat) { dgeoPageEtat = k; notifyCaisse('dgeo:page', s); }
    }).catch(() => {});
  }, 500);
}
ipcMain.handle('shell:state', () => shellState());

/*
 * confirm() et alert() de la page, en français (voir boites-preload.js). La page attend la
 * réponse : elle arrive quand la boîte se ferme, sans bloquer le programme entre-temps (la veille
 * des scans et Décompte DGEO continuent).
 */
function repondreBoite(ev, options, valeur) {
  const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options))
    .then((r) => { ev.returnValue = valeur(r.response); })
    .catch(() => { ev.returnValue = false; });
}
ipcMain.on('boite:confirmer', (ev, texte) => repondreBoite(ev, D.boiteConfirmation(texte), (r) => r === 0));
ipcMain.on('boite:avertir', (ev, texte) => repondreBoite(ev, D.boiteAlerte(texte), () => true));

/* ---------------- Gardes sur le disque (voir garde-fichiers.js) ---------------- */
const WIN = process.platform === 'win32';
/**
 * Ouvre un DOSSIER dans l'Explorateur — jamais un fichier : Windows l'exécuterait (un « .cmd »
 * glissé à la place d'un dossier, ou à côté d'un dossier qui n'existe pas encore). Rend '' si
 * c'est fait, sinon ce qui cloche.
 */
function ouvrirDossier(chemin) {
  const p = String(chemin || '');
  try { fs.mkdirSync(p, { recursive: true }); } catch (e) { /* vu juste après */ }
  let st = null;
  try { st = fs.statSync(p); } catch (e) { st = null; }
  if (!p || !st || !st.isDirectory()) { logLine(`dossier non ouvert (introuvable, ou ce n'est pas un dossier) : ${p}`); return Promise.resolve('Ce dossier est introuvable.'); }
  return shell.openPath(p.endsWith(path.sep) ? p : p + path.sep);
}
/** Un fichier ordinaire : ni dossier, ni lien (un lien ferait lire ou déplacer autre chose). */
const fichierOrdinaire = (f) => { try { return fs.lstatSync(f).isFile(); } catch (e) { return false; } };
/** Lit un fichier ordinaire — jamais à travers un lien, qui ferait lire un fichier d'ailleurs ; null s'il n'y est pas. */
const lireOrdinaire = (f, encodage) => (fichierOrdinaire(f) ? fs.readFileSync(f, encodage) : null);
/**
 * Écrit un fichier de travail NEUF. Son nom se devine : un lien posé là d'avance ferait écrire
 * ailleurs. Un reste d'arrêt brutal (un fichier ordinaire) est retiré ; autre chose fait échouer.
 */
function ecrireTravail(tmp, texte) {
  let st = null;
  try { st = fs.lstatSync(tmp); } catch (e) { st = null; }
  if (st) { if (!st.isFile()) throw new Error(`« ${path.basename(tmp)} » n'est pas un fichier ordinaire`); fs.unlinkSync(tmp); }
  fs.writeFileSync(tmp, texte, { flag: 'wx' });
}
/** La copie de la veille d'un fichier .json (« .bak.json ») : jamais à travers un lien. */
function copieDeLaVeille(f) {
  if (!fichierOrdinaire(f)) return;
  const copie = f.replace(/\.json$/, '.bak.json');
  let st = null;
  try { st = fs.lstatSync(copie); } catch (e) { st = null; }
  if (st && !st.isFile()) { logLine(`copie de la veille non faite : ${path.basename(copie)} n'est pas un fichier ordinaire`); return; }
  fs.copyFileSync(f, copie);
}
/** Écrit un fichier ; s'il en remplace un, ce n'est qu'un fichier ordinaire. */
function ecrireOrdinaire(f, octets, options) {
  let st = null;
  try { st = fs.lstatSync(f); } catch (e) { st = null; }
  if (st && !st.isFile()) throw new Error(`« ${path.basename(f)} » existe déjà et n'est pas un fichier ordinaire`);
  fs.writeFileSync(f, octets, options);
}
// Ce que CE PC a accepté (garde-fichiers.js, creerPoste) : un dossier par usage, les dossiers de
// scans, les classeurs qu'il a enregistrés. Dans un dossier propre au poste, hors des données de
// la caisse : en version portable, les données sont à côté du programme, et ce fichier ne doit
// pas pouvoir être écrit par qui partage ou synchronise ce dossier.
const FICHIER_DU_POSTE = () => path.join((WIN && process.env.LOCALAPPDATA) || app.getPath('appData'), 'ComptaBlonay-poste', 'dossiers.json');
const poste = GF.creerPoste({
  lire: () => { try { return fs.readFileSync(FICHIER_DU_POSTE(), 'utf8'); } catch (e) { return null; } },
  ecrire: (texte) => { fs.mkdirSync(path.dirname(FICHIER_DU_POSTE()), { recursive: true }); fs.writeFileSync(FICHIER_DU_POSTE(), texte); },
  win: WIN,
});
// … pour la caisse ouverte : ce qui a été accepté pour celle du serveur ne vaut pas pour celle de
// ce PC (« travailler sur ce PC pour cette fois »), et n'est pas défait par elle
const posteIci = () => poste.pour(DONNEES());
/**
 * Accepter sur ce PC un dossier que les réglages partagés proposent : la personne le demande
 * (un bouton de la Boîte de réception), et répond à une boîte du programme qui montre l'adresse
 * en entier et dit ce qui s'y fera. « Non » par défaut. Jamais posée d'office : une proposition
 * reste une proposition tant que personne n'y touche.
 */
async function accepterDossier(question) {
  // Deux choses qu'une adresse ne dit pas d'elle-même : le serveur est-il de ceux que Compta Blonay
  // utilise déjà sur ce PC (un nom qui ressemble à celui du vrai serveur se voit mal), et ce PC
  // utilisait-il déjà un autre dossier pour cet usage ?
  const connus = new Set([GF.serveurDe(DONNEES()), GF.serveurDe(PORTABLE_DIR), GF.serveurDe(PARTAGE_DIR || ''), ...posteIci().serveurs()].filter(Boolean));
  const serveur = GF.serveurDe(question.chemin);
  const boite = D.boiteDossierPropose(Object.assign({}, question, { serveurNouveau: serveur && !connus.has(serveur) ? serveur : '' }));
  const r = mainWindow && !mainWindow.isDestroyed() ? await dialog.showMessageBox(mainWindow, boite) : await dialog.showMessageBox(boite);
  return !!r && r.response === D.REPONSE_UTILISER;
}

/* ---------------- Réglages (data/caisse/reglages.json) ---------------- */
const SETTINGS_FILE = () => path.join(REG_ROOT(), 'reglages.json');
const SETTINGS_DEFAULT = {
  dgeoSkipFirst: true,
  // Veille du dossier scanné. Une LISTE de dossiers, pas un chemin : un copieur sait souvent
  // envoyer vers plusieurs destinations (un bouton = un dossier), et cela ne coûte rien de plus.
  scanDossiers: [],
  scanActif: true,
  scanIntervalle: 5000,
  // Ranger sans demander. Décoché au départ, et c'est voulu : un classement qui se trompe une
  // fois sur dix coûte plus cher que pas de classement du tout.
  scanAuto: false,
};
// Ce fichier est sur le partage quand la caisse y est : d'autres peuvent l'écrire. On n'en garde
// que ce que l'application y met elle-même, dans sa forme (garde-fichiers.js, reglagesPropres),
// et un dossier qu'il désigne n'est qu'une proposition tant qu'il n'est pas accepté sur ce PC.
function loadSettings() {
  let brut = null;
  try { brut = JSON.parse(lireOrdinaire(SETTINGS_FILE(), 'utf8')); } catch (e) { brut = null; }
  return GF.reglagesPropres(brut, SETTINGS_DEFAULT, WIN);
}
function saveSettings(patchObj) {
  const s = GF.reglagesPropres(Object.assign(loadSettings(), patchObj || {}), SETTINGS_DEFAULT, WIN);
  fs.mkdirSync(REG_ROOT(), { recursive: true });
  fs.writeFileSync(SETTINGS_FILE(), JSON.stringify(s, null, 1));
  return s;
}
ipcMain.handle('settings:get', () => loadSettings());
// La page ne règle qu'une chose ici : la case « retirer la première page ». Aucun dossier.
ipcMain.handle('settings:set', (ev, patchObj) => saveSettings(patchObj && typeof patchObj === 'object' && typeof patchObj.dgeoSkipFirst === 'boolean' ? { dgeoSkipFirst: patchObj.dgeoSkipFirst } : {}));

/* ---------------- Veille du dossier scanné ---------------- */
/*
 * Le copieur dépose ses PDF dans un dossier du serveur ; la veille les y prend et les confie à la
 * page, qui a pdf.js, l'OCR et l'analyseur. Même mécanisme que le nettoyage des dossiers DGEO
 * ci-dessous : le processus principal ne lit aucun PDF lui-même.
 *
 * Le dossier de réception (les documents découpés, en attente de validation) vit avec les données
 * de la caisse : sur le serveur quand elles y sont, et tous les postes voient ce qui attend.
 */
const RECEPTION = () => path.join(REG_ROOT(), 'reception');
/**
 * Le dépôt de l'application : le dossier où le copieur envoie directement, sans qu'on ait rien à
 * régler dans l'application. Il vit dans les données, donc à côté de l'exécutable — et si le
 * dossier ComptaBlonay est posé sur le serveur, ce chemin EST une adresse du serveur, que le
 * copieur peut viser tel quel. Surveillé d'office, il ne se retire pas.
 *
 * Le nom est court, sans accent et sans espace : il finit tapé dans le carnet d'adresses du
 * copieur, et les vieux appareils y sont regardants. Il est à la racine des données plutôt que
 * sous caisse/ pour que l'adresse à donner soit la plus courte possible.
 */
const DEPOT = () => path.join(DONNEES(), 'Scans');
/** Une adresse que le copieur peut viser : \\serveur\partage\… */
const estReseau = (p) => /^\\\\[^\\]/.test(String(p || ''));
let veille = null;
/** La page Caisse écoles a fini de charger : elle écoute les scans entrants (voir reception.js). */
let caissePrete = false;
const scansEnCours = new Map();
let scanSeq = 0;

/** Confie un scan à la page et attend sa réponse. Sans page, le fichier n'est pas pris. */
function lireScanDansLaPage(nom, octets) {
  return new Promise((resolve) => {
    if (!vivante(caisseView) || !caissePrete) { resolve({ ok: false, raison: "l'application n'est pas encore prête" }); return; }
    const id = ++scanSeq;
    scansEnCours.set(id, resolve);
    caisseView.webContents.send('scan:entrant', { id, nom, octets, auto: loadSettings().scanAuto === true });
    // une pile de trente pages passée à l'OCR peut être longue : on laisse le temps, mais pas l'éternité
    setTimeout(() => {
      if (scansEnCours.delete(id)) resolve({ ok: false, raison: 'la lecture a dépassé dix minutes' });
    }, 600000);
  });
}
ipcMain.on('scan:resultat', (ev, r) => {
  if (!r || typeof r !== 'object') return;
  const resolve = scansEnCours.get(r.id);
  if (!resolve) return;
  scansEnCours.delete(r.id);
  resolve({ ok: !!r.ok, raison: String(r.raison || ''), nom: r.nom ? String(r.nom) : '' });
});

/** Le dépôt de l'application d'abord, puis les dossiers ajoutés à la main. */
function dossiersSurveilles() {
  const depot = DEPOT();
  try { fs.mkdirSync(depot, { recursive: true }); } catch (e) { /* signalé par la veille */ }
  return [{ chemin: depot, depot: true }].concat(dossiersAjoutes().suivis);
}
/**
 * Les dossiers de scans des réglages partagés : ceux que CE PC surveille (choisis ou acceptés
 * ici), et ceux qui ne sont que proposés (ajoutés depuis un autre poste, ou écrits dans le
 * fichier). Un dossier proposé n'est pas lu : la veille DÉPLACE les PDF qu'elle trouve, et la
 * page les range ensuite ailleurs.
 */
function dossiersAjoutes() {
  const depot = DEPOT();
  const tous = (loadSettings().scanDossiers || []).filter((d) => d && d.chemin && path.resolve(d.chemin) !== path.resolve(depot));
  // Ce que ce PC a accepté ne tombe que s'il l'oublie lui-même : rien de ce qu'on écrit dans le
  // fichier partagé ne retire un accord (un fichier vidé un instant ferait tout redemander à tout
  // le monde — le bon moment pour glisser une adresse qui ressemble à la vraie). Si un dossier
  // quitte la liste commune puis y revient, ce PC le suit de nouveau : c'est lui qui l'avait accepté.
  return { suivis: tous.filter((d) => posteIci().veilleSuit(d.chemin)), proposes: tous.filter((d) => !posteIci().veilleSuit(d.chemin)) };
}

function demarrerVeille() {
  const s = loadSettings();
  if (veille) veille.arreter();
  // appelée au chargement de la page, au changement de réglages et par « Regarder maintenant »
  if (!caissePrete) { logLine('veille en attente : la page Caisse écoles n\'est pas encore chargée'); return veille; }
  veille = creerVeille({
    dossiers: dossiersSurveilles,
    poste: os.hostname(),
    journal: logLine,
    traiter: ({ nom, octets }) => lireScanDansLaPage(nom, octets),
  });
  if (s.scanActif !== false) veille.demarrer(Number(s.scanIntervalle) || 5000);
  return veille;
}

ipcMain.handle('scan:etat', () => {
  const s = loadSettings();
  const depot = DEPOT();
  return Object.assign({
    depot,
    depotReseau: estReseau(depot),
    dossiers: dossiersAjoutes().suivis,
    // ajoutés ailleurs, pas encore acceptés sur ce PC : montrés, pas lus
    proposes: dossiersAjoutes().proposes,
    actif: s.scanActif !== false,
    auto: s.scanAuto === true,
    intervalle: s.scanIntervalle || 5000,
    reception: RECEPTION(),
  }, veille ? veille.etat() : { poste: os.hostname(), tours: 0, traites: 0, revoir: 0, erreurs: 0 }, {
    // « actif » ci-dessus est la case à cocher : ce que la personne a demandé. Celui-ci dit si la
    // veille tourne VRAIMENT — elle n'est mise en route qu'une fois la page capable de lire une
    // pile, et elle s'arrête le temps d'un rechargement.
    veilleEnMarche: !!(veille && veille.etat().actif),
  });
});
ipcMain.handle('scan:ouvrir-depot', () => ouvrirDossier(DEPOT()));
ipcMain.handle('scan:regler', (ev, patchObj) => {
  const p = patchObj && typeof patchObj === 'object' ? patchObj : {};
  const propre = {};
  // La page ne peut qu'OUBLIER un dossier que ce PC surveille : un dossier ne s'ajoute que par la
  // fenêtre de Windows (scan:choisir-dossier) ou en acceptant une proposition (scan:accepter).
  // Ceux que ce PC ne surveille pas restent tels quels pour les autres postes ; celui qu'on
  // oublie ici n'est plus accepté ici.
  if (Array.isArray(p.scanDossiers)) {
    const gardes = new Set(p.scanDossiers.map((d) => GF.cleDossier(d && d.chemin, WIN)));
    propre.scanDossiers = (loadSettings().scanDossiers || []).filter((d) => {
      if (!posteIci().veilleSuit(d.chemin)) return true; // pas surveillé ici : ce n'est pas à ce PC d'y toucher
      if (gardes.has(GF.cleDossier(d.chemin, WIN))) return true;
      posteIci().veilleOublier(d.chemin); // oublié ici : retiré de la liste, et plus accepté sur ce PC
      return false;
    });
  }
  if (typeof p.scanActif === 'boolean') propre.scanActif = p.scanActif;
  if (typeof p.scanAuto === 'boolean') propre.scanAuto = p.scanAuto;
  const s = saveSettings(propre);
  demarrerVeille();
  return s;
});
ipcMain.handle('scan:choisir-dossier', async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: 'Dossier où le copieur dépose ses scans',
    properties: ['openDirectory'],
    buttonLabel: 'Surveiller ce dossier',
  });
  if (r.canceled || !r.filePaths.length) return null;
  // choisi ici, dans la fenêtre de Windows : surveillé par ce PC, et inscrit par le programme
  const chemin = GF.cheminNet(r.filePaths[0], WIN);
  if (!chemin) throw new Error(`ce dossier ne peut pas être retenu : son adresse fait plus de ${GF.CHEMIN_MAX} caractères, ou contient un signe inhabituel (espace spéciale, lettre d'un autre alphabet…). Renommez-le, ou choisissez-en un autre`);
  const actuels = loadSettings().scanDossiers || [];
  if (!actuels.some((d) => GF.cleDossier(d.chemin, WIN) === GF.cleDossier(chemin, WIN))) {
    // La liste commune est bornée. Pleine, on fait de la place parmi les propositions que ce PC ne
    // suit pas (les plus anciennes d'abord) : dix adresses écrites dans le fichier partagé ne
    // doivent pas empêcher d'ajouter un vrai dossier. Si ce PC les surveille toutes, on le dit.
    let garder = actuels.slice();
    while (garder.length >= GF.DOSSIERS_MAX) {
      const i = garder.findIndex((d) => !posteIci().veilleSuit(d.chemin));
      if (i < 0) throw new Error(`ce PC surveille déjà ${GF.DOSSIERS_MAX} dossiers : oubliez-en un d'abord`);
      garder.splice(i, 1);
    }
    saveSettings({ scanDossiers: garder.concat([{ chemin }]) });
  }
  posteIci().veilleRetenir(chemin);
  logLine(`dossier de scans ajouté : ${chemin}`);
  demarrerVeille();
  return chemin;
});
// Un dossier de scans proposé par les réglages partagés (ajouté depuis un autre poste) : ce PC ne
// le surveille que si la personne le demande ici et le confirme, adresse sous les yeux.
ipcMain.handle('scan:accepter', async (ev, chemin) => {
  const cle = GF.cleDossier(chemin, WIN);
  const d = dossiersAjoutes().proposes.find((x) => GF.cleDossier(x.chemin, WIN) === cle);
  if (!d) return { accepte: false };
  if (!(await accepterDossier({ libelle: 'Scans du copieur', chemin: d.chemin, veille: true }))) return { accepte: false };
  // la liste a pu changer pendant que la question était posée : on n'accepte que ce qui a été montré
  if (!dossiersAjoutes().proposes.some((x) => x.chemin === d.chemin)) return { accepte: false };
  posteIci().veilleRetenir(d.chemin);
  logLine(`dossier de scans accepté sur ce poste : ${d.chemin}`);
  demarrerVeille();
  return { accepte: true, chemin: d.chemin };
});
/** Un tour tout de suite, sans attendre le minuteur (bouton « Regarder maintenant »). */
ipcMain.handle('scan:regarder', async () => {
  if (!veille) demarrerVeille();
  if (!veille) return { reserves: 0, attentes: 0, erreurs: ["l'application n'est pas encore prête"] };
  const r = await veille.tour();
  return { reserves: r.reserves.length, attentes: r.attentes.length, erreurs: r.erreurs.map((e) => e.message) };
});

/* La réception : les documents découpés, en attente de validation. */
const recOk = (id) => /^[A-Za-z0-9_-]{1,60}$/.test(String(id)) && !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(String(id));
ipcMain.handle('reception:deposer', (ev, id, fiche, octets) => {
  if (!recOk(id)) throw new Error('identifiant invalide');
  const dir = path.join(RECEPTION(), String(id));
  fs.mkdirSync(dir, { recursive: true });
  ecrireOrdinaire(path.join(dir, 'document.pdf'), Buffer.from(octets));
  ecrireOrdinaire(path.join(dir, 'fiche.json'), JSON.stringify(GF.ficheReception(fiche), null, 1));
  return true;
});
ipcMain.handle('reception:liste', () => {
  try {
    return fs.readdirSync(RECEPTION()).filter(recOk).map((id) => {
      try {
        const texte = lireOrdinaire(path.join(RECEPTION(), id, 'fiche.json'), 'utf8');
        if (texte == null) return { id, abime: true }; // pas de fiche, ou un lien à sa place
        // la fiche ramenée à sa forme (champs connus, typés), et l'identifiant du dossier — pas
        // celui qu'une fiche prétendrait
        return Object.assign(GF.ficheReception(JSON.parse(texte)), { id });
      } catch (e) { return { id, abime: true }; }
    });
  } catch (e) { return []; }
});
ipcMain.handle('reception:lire', (ev, id) => {
  if (!recOk(id)) throw new Error('identifiant invalide');
  const f = path.join(RECEPTION(), String(id), 'document.pdf');
  return lireOrdinaire(f);
});
ipcMain.handle('reception:retirer', (ev, id) => {
  if (!recOk(id)) throw new Error('identifiant invalide');
  fs.rmSync(path.join(RECEPTION(), String(id)), { recursive: true, force: true });
  return true;
});
ipcMain.handle('reception:ouvrir-dossier', () => ouvrirDossier(RECEPTION()));

/*
 * Le bac à courrier des décomptes : en plus d'être attaché à sa ligne du journal, un décompte
 * scanné est posé dans un dossier qu'on ouvre dans l'explorateur. La page dit où (voir pile.js) ;
 * ici on écrit, et on refuse tout ce qui sortirait des données de l'application — un chemin
 * venu de la page ne décide pas où l'on écrit sur le disque.
 */
const DECOMPTES = () => path.join(DONNEES(), 'Décomptes');
// La page ne désigne plus aucun dossier par son chemin : elle n'en fait ouvrir que deux, nommés
// ici. (Les anciennes commandes « poser » et « déplacer » acceptaient tout le dossier des données,
// réglages et journaux compris : elles ne servaient plus, elles sont retirées.)
ipcMain.handle('classement:ouvrir', (ev, sousDossier) => {
  if (sousDossier === 'Scans/à revoir') return ouvrirDossier(path.join(DEPOT(), 'à revoir'));
  if (!sousDossier) return ouvrirDossier(DECOMPTES());
  throw new Error('dossier refusé');
});

/* ---------------- Les quatre dossiers où ranger (rangement.js) ---------------- */
// Réglés une fois, dans reglages.json de la caisse (sur le serveur quand elle y est) : les mêmes
// pour tous les postes. Ce sont des dossiers que la personne a choisis dans la fenêtre de Windows,
// jamais un chemin venu de la page : la page ne désigne qu'une clé. Et un dossier choisi sur un
// AUTRE poste (ou écrit dans le fichier partagé) n'est suivi ici qu'une fois accepté sur ce PC :
// d'ici là, c'est le dossier habituel, dans les données de la caisse, qui sert.
const reglageRangement = () => loadSettings().rangement || {};
const usageRangement = (cle, annee) => (cle === 'faits' ? `rangement:faits:${annee}` : `rangement:${cle}`);
function dossierRangement(cle, annee) {
  const d = RG.dossier(reglageRangement(), DONNEES(), cle, annee);
  if (!d) return d;
  const usage = usageRangement(cle, annee);
  if (d.choisi && posteIci().suit(usage, d.chemin)) return d;
  // (l'accord donné sur ce PC pour un autre dossier reste : il ne tombe que si ce PC en choisit ou
  // en accepte un autre pour cet usage — voir dossiersAjoutes)
  if (!d.choisi) return d;
  // proposé par les réglages communs, pas accepté ici : le dossier habituel sert en attendant
  return Object.assign(RG.dossier({}, DONNEES(), cle, annee), { propose: d.chemin });
}
const anneeValide = (annee) => (Number.isInteger(Number(annee)) && Number(annee) > 1900 ? Number(annee) : null);
function dossierExige(cle, annee) {
  const d = dossierRangement(cle, anneeValide(annee));
  if (!d) throw new Error(`dossier inconnu : « ${cle} »`);
  return d;
}
const signesPourLaPasserelle = {
  dossiers: () => ({ Camp: dossierRangement('aFaireCamp').chemin, "Course d'école": dossierRangement('aFaireCourse').chemin }),
  lister() { return signes.lister(this.dossiers()); },
  chemin(genre, nom) { return signes.chemin(this.dossiers(), genre, nom); },
};
ipcMain.handle('rangement:etat', (ev, annee) => RG.CLES.map((cle) => Object.assign({ cle, libelle: RG.LIBELLES[cle] }, dossierRangement(cle, anneeValide(annee)))));
ipcMain.handle('rangement:choisir', async (ev, cle, annee) => {
  const d = dossierExige(cle, annee);
  const titre = RG.LIBELLES[cle] + (cle === 'faits' && anneeValide(annee) ? ` ${anneeValide(annee)}` : '');
  const r = await dialog.showOpenDialog(mainWindow, {
    title: `Dossier « ${titre} » — tapez l'adresse \\\\SERVEUR\\partage en haut si besoin`,
    defaultPath: d.choisi ? d.chemin : undefined,
    properties: ['openDirectory', 'createDirectory'],
    buttonLabel: 'Ranger ici',
  });
  if (r.canceled || !r.filePaths.length) return null;
  const chemin = GF.cheminNet(r.filePaths[0], WIN);
  if (!chemin) throw new Error(`ce dossier ne peut pas être retenu : son adresse fait plus de ${GF.CHEMIN_MAX} caractères, ou contient un signe inhabituel (espace spéciale, lettre d'un autre alphabet…). Renommez-le, ou choisissez-en un autre`);
  saveSettings({ rangement: RG.avecChoix(reglageRangement(), cle, anneeValide(annee), chemin) });
  posteIci().retenir(usageRangement(cle, anneeValide(annee)), chemin); // choisi ici, dans la fenêtre de Windows
  logLine(`rangement : « ${titre} » → ${chemin}`);
  return chemin;
});
// Le dossier que les réglages communs proposent pour cet usage (choisi depuis un autre poste) :
// ce PC ne le suit que si la personne le demande ici et le confirme, adresse sous les yeux.
ipcMain.handle('rangement:accepter', async (ev, cle, annee) => {
  const an = anneeValide(annee);
  const d = RG.dossier(reglageRangement(), DONNEES(), cle, an);
  if (!d || !d.choisi || posteIci().suit(usageRangement(cle, an), d.chemin)) return { accepte: false };
  const libelle = RG.LIBELLES[cle] + (cle === 'faits' && an ? ` ${an}` : '');
  if (!(await accepterDossier({ libelle, chemin: d.chemin, veille: false, ancien: posteIci().accepte(usageRangement(cle, an)) || '' }))) return { accepte: false };
  // le réglage a pu changer pendant que la question était posée : on n'accepte que ce qui a été montré
  const apres = RG.dossier(reglageRangement(), DONNEES(), cle, an);
  if (!apres || !apres.choisi || apres.chemin !== d.chemin) return { accepte: false };
  posteIci().retenir(usageRangement(cle, an), d.chemin);
  logLine(`rangement accepté sur ce poste : « ${libelle} » → ${d.chemin}`);
  return { accepte: true, chemin: d.chemin };
});
ipcMain.handle('rangement:ouvrir', (ev, cle, annee) => ouvrirDossier(dossierExige(cle, annee).chemin));
const A_FAIRE = ['aFaireCamp', 'aFaireCourse'];
// Le scan d'une pièce dans son dossier « à faire » : un second scan de la même pièce remplace le
// premier. Un PDF, dans l'un des deux dossiers « à faire », et rien d'autre.
ipcMain.handle('rangement:poser', (ev, cle, nom, octets, annee) => {
  if (!A_FAIRE.includes(cle)) throw new Error(`dossier refusé : « ${cle} »`);
  const d = dossierExige(cle, annee);
  fs.mkdirSync(d.chemin, { recursive: true });
  const f = path.join(d.chemin, GF.nomAdmis(nom, GF.PDF));
  ecrireOrdinaire(f, Buffer.from(octets));
  return f;
});
// La pile entière dans « Caisse commune », sous « PCE premier-dernier.pdf » : jamais par-dessus un autre fichier.
ipcMain.handle('rangement:pce', (ev, octets, nos) => {
  const d = dossierExige('caisseCommune');
  fs.mkdirSync(d.chemin, { recursive: true });
  const quand = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', 'h');
  const base = GF.nomAdmis(RG.nomPce(nos) || `PCE sans n° ${quand}.pdf`, GF.PDF);
  const nom = RG.nomLibre(d.chemin, base, fs.existsSync);
  const f = path.join(d.chemin, nom);
  fs.writeFileSync(f, Buffer.from(octets), { flag: 'wx' });
  logLine(`pile rangée dans Caisse commune : ${f}`);
  return { chemin: f, nom, dossier: d.chemin, choisi: d.choisi };
});
// « Fait » : le décompte passe de son dossier « à faire » à celui des décomptes faits de l'année.
ipcMain.handle('rangement:deplacer', (ev, deCle, versCle, nom, annee) => {
  // un seul chemin existe : d'un dossier « à faire » vers les décomptes faits ; un PDF, et un
  // fichier ordinaire (un dossier ou un lien du même nom ne se déplace pas)
  if (!A_FAIRE.includes(deCle) || versCle !== 'faits') throw new Error('déplacement refusé');
  const de = dossierExige(deCle, annee);
  const vers = dossierExige(versCle, annee);
  const propre = GF.nomAdmis(nom, GF.PDF);
  const source = path.join(de.chemin, propre);
  if (!fichierOrdinaire(source)) return { deplace: false, raison: 'absent' };
  fs.mkdirSync(vers.chemin, { recursive: true });
  const cible = path.join(vers.chemin, RG.nomLibre(vers.chemin, propre, fs.existsSync));
  try { fs.renameSync(source, cible); } catch (e) {
    if (e.code !== 'EXDEV') throw e; // deux partages différents : copier (jamais par-dessus), puis retirer
    fs.copyFileSync(source, cible, fs.constants.COPYFILE_EXCL);
    fs.unlinkSync(source);
  }
  return { deplace: true, chemin: cible, dossier: vers.chemin };
});
// Depuis la caisse (« Décomptes à faire ») : Décompte DGEO s'ouvre et lit ce décompte signé.
ipcMain.handle('dgeo:analyser-signe', async (ev, genre, nom) => {
  if (!signesPourLaPasserelle.chemin(genre, nom)) return { ok: false, raison: `« ${nom} » n'est pas dans le dossier des décomptes à faire (${genre}).` };
  showTab('dgeo');
  const url = await launchDgeo();
  if (!url || !vivante(dgeoView)) return { ok: false, raison: 'Décompte DGEO n\'a pas démarré.' };
  for (let i = 0; i < 60; i++) {
    const pret = await dgeoView.webContents.executeJavaScript('!!window.__comptaSignes', true).catch(() => false);
    if (pret) {
      const ok = await dgeoView.webContents.executeJavaScript(`window.__comptaSignes.analyser(${JSON.stringify(genre)}, ${JSON.stringify(nom)})`, true).catch(() => false);
      return ok ? { ok: true } : { ok: false, raison: 'Décompte DGEO n\'a pas pu ouvrir ce scan.' };
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return { ok: false, raison: 'La page de Décompte DGEO ne répond pas.' };
});
/* ---------------- Nettoyage du dossier DGEO par la page Caisse écoles ---------------- */
// La page a déjà pdf.js, pdf-lib et l'analyseur des pièces : la passerelle lui confie le dossier,
// elle retire les pages « PIÈCE COMPTABLE » et renvoie le PDF (src/dossier.js).
const pendingClean = new Map();
let cleanSeq = 0;
function cleanDossierViaPage(bytes, filename) {
  return new Promise((resolve) => {
    if (!vivante(caisseView)) { resolve(null); return; }
    const id = ++cleanSeq;
    pendingClean.set(id, resolve);
    caisseView.webContents.send('dgeo:clean', { id, bytes, filename, skipFirst: loadSettings().dgeoSkipFirst !== false });
    setTimeout(() => { if (pendingClean.delete(id)) { logLine('nettoyage du dossier : pas de réponse de la page, dossier transmis tel quel'); resolve(null); } }, 120000);
  });
}
ipcMain.on('dgeo:clean-result', (ev, r) => {
  if (!r || typeof r !== 'object') return;
  const resolve = pendingClean.get(r.id);
  if (!resolve) return;
  pendingClean.delete(r.id);
  resolve({ bytes: r.bytes ? Buffer.from(r.bytes) : null, removed: Array.isArray(r.removed) ? r.removed : [], total: Number(r.total) || 0, reason: String(r.reason || ''), supposee: !!r.supposee });
});

/* ---------------- Dossiers analysés par Décompte DGEO (formulaire affiché dans l'application) ---------------- */
// Chaque dossier analysé (réponse de Décompte DGEO) est résumé dans data/caisse/dossiers-dgeo.json :
// pages (dont le formulaire de couverture, image servie par Décompte DGEO) et champs lus.
const DOSSIERS_FILE = () => path.join(REG_ROOT(), 'dossiers-dgeo.json');
function loadDossiers() {
  // (une entrée qui n'est pas un objet — un « null » glissé dans le fichier partagé — faisait lever tout ce qui lit la liste)
  try { const a = JSON.parse(fs.readFileSync(DOSSIERS_FILE(), 'utf8')); return Array.isArray(a) ? a.filter((x) => x && typeof x === 'object' && !Array.isArray(x)) : []; } catch (e) { return []; }
}
const withBase = (d) => Object.assign({}, d, { base: dgeo.url || '' });
// suivi = décompte enregistré ou repris par la page (et non analysé) : le volet suit ses chiffres,
// l'heure d'analyse reste celle d'origine, et caisse.log n'en garde pas une ligne à chaque frappe
function recordDossier(info, suivi) {
  if (!info || !info.id) return;
  const list = loadDossiers();
  const old = list.find((d) => d.id === info.id);
  if (suivi && old && old.analysedAt) info = Object.assign({}, info, { analysedAt: old.analysedAt });
  const rest = list.filter((d) => d.id !== info.id);
  rest.unshift(info);
  fs.mkdirSync(REG_ROOT(), { recursive: true });
  fs.writeFileSync(DOSSIERS_FILE(), JSON.stringify(rest.slice(0, 30), null, 1));
  if (!suivi) logLine(`dossier analysé par Décompte DGEO : ${info.filename} – ${info.activite || '?'} ${info.classe || ''} – ${info.pages.length} page(s), formulaire : ${info.pages.filter((p) => p.kind === 'form').map((p) => p.number).join(', ') || 'non reconnu'}`);
  notifyCaisse('dgeo:analysed', withBase(info));
}
ipcMain.handle('dgeo:dossiers', () => loadDossiers().map(withBase));

/* ---------------- Pont Décompte DGEO → Caisse écoles ---------------- */
// Quand Décompte DGEO génère son fichier Excel (POST /api/excel sur son serveur local), le dossier
// envoyé par sa page est retenu dans data/caisse/decomptes-dgeo.json et proposé dans la fiche de
// saisie de la caisse comme pièce DECOMPTE pré-remplie (classe, période, enseignant-e, montants).
// Rien n'est modifié dans Décompte DGEO : la fenêtre observe seulement cette requête locale.
const DECOMPTES_FILE = () => path.join(REG_ROOT(), 'decomptes-dgeo.json');
function loadDecomptes() {
  try { const a = JSON.parse(fs.readFileSync(DECOMPTES_FILE(), 'utf8')); return Array.isArray(a) ? a.filter((x) => x && typeof x === 'object' && !Array.isArray(x)) : []; } catch (e) { return []; }
}
function saveDecomptes(list) {
  fs.mkdirSync(REG_ROOT(), { recursive: true });
  fs.writeFileSync(DECOMPTES_FILE(), JSON.stringify(list.slice(-50), null, 1));
}
function summarizeDossier(d) {
  const str = (v) => (v == null ? '' : String(v)).slice(0, 200);
  const num = (v) => (v == null || v === '' || isNaN(Number(v)) ? null : Number(v));
  return {
    id: str(d.id), numero: str(d.numero), filename: str(d.filename), type_activite: d.type_activite === 'camp' ? 'camp' : 'course',
    activite: str(d.activite), classe: str(d.classe), enseignant: str(d.enseignant), date_debut: str(d.date_debut), date_fin: str(d.date_fin), date_decompte: str(d.date_decompte),
    budget: num(d.budget), form_total: num(d.form_total), total: num(d.total),
    form_expenses: (Array.isArray(d.form_expenses) ? d.form_expenses : []).slice(0, 40).map((e) => ({ categorie: str(e && e.categorie), descriptif: str(e && e.descriptif), paye_enseignant: num(e && e.paye_enseignant), paye_commune: num(e && e.paye_commune), cout_total: num(e && e.cout_total) })),
    pieces: (Array.isArray(d.pieces) ? d.pieces : []).filter((p) => p && p.include !== false).length,
    capturedAt: new Date().toISOString(), saisi: false, pieceId: null, excel: null,
  };
}
function recordDecompte(d) {
  const s = summarizeDossier(d);
  if (!s.id) return;
  const list = loadDecomptes();
  // Un seul enregistrement par décompte : « dgeo:mark », « Ouvrir l'Excel » et le lien avec la pièce
  // comptable retrouvent le décompte par son identifiant. Un doublon (décompte refait après la
  // création de la pièce) les ferait travailler sur l'ancien enregistrement : le décompte resterait
  // « à saisir » pour toujours et « Créer la pièce » se répéterait.
  const i = list.findIndex((x) => x.id === s.id);
  if (i >= 0) {
    const old = list[i];
    s.excel = old.excel; s.excelPoste = old.excelPoste; s.saisi = old.saisi; s.pieceId = old.pieceId;
    // la page Caisse écoles le signale (totalPrecedent) : une ligne dans caisse.log ne se voyait pas
    if (old.saisi && old.total !== s.total) { s.totalPrecedent = old.total; logLine(`Décompte ${s.numero || s.id} refait (total ${old.total} → ${s.total}) alors que sa pièce comptable existe déjà : à vérifier.`); }
    list[i] = s;
  } else list.push(s);
  saveDecomptes(list);
  // le classeur enregistré juste après appartient à ce décompte-là (voir « will-download »)
  dgeo.lastExcelId = s.id; dgeo.lastExcelAt = Date.now();
  logLine(`Décompte DGEO terminé : ${s.numero || s.filename || s.id} – ${s.activite} ${s.classe} – total ${s.total}`);
  notifyCaisse('dgeo:new', s);
  pushShellState();
}
/*
 * Rien ne sort du PC (hors-ligne.js). Posé avant toute fenêtre, celle d'attente comprise.
 * Electron ne garde qu'un onBeforeRequest par session : celui-ci voit toutes les adresses,
 * refuse celles qui quitteraient le PC, puis passe la main à la passerelle DGEO.
 */
let passerelleDgeo = null;
function gardeHorsLigne() {
  const refuserSiSortante = horsLigne.couperInternet(session.defaultSession, logLine, { programme: __dirname, win: WIN });
  // sans filtre d'adresses : « <all_urls> » laisserait de côté les schémas qu'il ne connaît pas
  session.defaultSession.webRequest.onBeforeRequest((details, cb) => {
    if (refuserSiSortante(details)) { cb({ cancel: true }); return; }
    if (passerelleDgeo) passerelleDgeo(details);
    cb({});
  });
  // Aucune permission (caméra, micro, position, notifications…), sauf les deux dont la page de
  // Caisse écoles a besoin.
  const estLaCaisse = (wc) => !!wc && vivante(caisseView) && wc.id === caisseView.webContents.id;
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(horsLigne.permissionAccordee(permission, estLaCaisse(wc))));
  session.defaultSession.setPermissionCheckHandler((wc, permission) => horsLigne.permissionAccordee(permission, estLaCaisse(wc)));
}
function setupDgeoBridge() {
  const bodies = new Map();
  const filter = { urls: ['http://127.0.0.1/*'] };
  // Le jeton accompagne les requêtes vers Décompte DGEO et sa passerelle, et elles seules :
  // même poste ET même port (« 127.0.0.1:4212 » n'est pas « 127.0.0.1:42121 »).
  const origine = (x) => { try { return new URL(String(x)).origin; } catch (e) { return ''; } };
  // … et seulement pour qui en a l'usage : la page de Décompte DGEO elle-même, et — pour la page de
  // la caisse — la seule chose qu'elle y prend, l'image d'une page de dossier. Une page de la caisse
  // détournée ne peut donc rien ÉCRIRE dans Décompte DGEO, ni y lire autre chose que ces images.
  session.defaultSession.webRequest.onBeforeSendHeaders(filter, (details, cb) => {
    if (GF.jetonPourDgeo(details, { dgeo: [dgeo.url, dgeo.target], vueDgeo: vivante(dgeoView) ? dgeoView.webContents.id : null, vueCaisse: vivante(caisseView) ? caisseView.webContents.id : null })) details.requestHeaders['X-Compta-Jeton'] = JETON;
    else delete details.requestHeaders['X-Compta-Jeton']; // jamais celui qu'une page aurait posé elle-même
    cb({ requestHeaders: details.requestHeaders });
  });
  const isExcel = (details) => vivante(dgeoView) && details.webContentsId === dgeoView.webContents.id && details.method === 'POST' && /\/api\/excel(\?|$)/.test(details.url);
  // appelé par le seul onBeforeRequest de la session (voir gardeHorsLigne)
  passerelleDgeo = (details) => {
    if (isExcel(details) && Array.isArray(details.uploadData) && details.uploadData.length) {
      try { bodies.set(details.id, Buffer.concat(details.uploadData.map((u) => (u.bytes ? Buffer.from(u.bytes) : Buffer.alloc(0)))).toString('utf8')); } catch (e) { logLine(`pont DGEO : ${e.message}`); }
    }
  };
  session.defaultSession.webRequest.onCompleted(filter, (details) => {
    const body = bodies.get(details.id);
    if (body == null) return;
    bodies.delete(details.id);
    if (details.statusCode !== 200) return;
    try { const d = JSON.parse(body); if (d && typeof d === 'object') recordDecompte(d); } catch (e) { logLine(`pont DGEO : dossier illisible (${e.message})`); }
  });
  session.defaultSession.webRequest.onErrorOccurred(filter, (details) => { bodies.delete(details.id); });
}
ipcMain.handle('dgeo:list', () => loadDecomptes());
ipcMain.handle('dgeo:mark', (ev, id, info) => {
  const list = loadDecomptes();
  const d = list.find((x) => x.id === String(id));
  if (!d) return false;
  if (info && typeof info === 'object') { if ('saisi' in info) d.saisi = !!info.saisi; if ('pieceId' in info) d.pieceId = info.pieceId ? String(info.pieceId) : null; }
  saveDecomptes(list);
  pushShellState();
  return true;
});
ipcMain.handle('dgeo:forget', (ev, id) => { saveDecomptes(loadDecomptes().filter((x) => x.id !== String(id))); pushShellState(); return true; });
// true si le fichier s'ouvre ; sinon { message } : la liste des décomptes est partagée, mais le
// fichier a pu être enregistré sur un autre poste
ipcMain.handle('dgeo:open-excel', (ev, id) => {
  const d = loadDecomptes().find((x) => x.id === String(id));
  // Le chemin vient de la liste PARTAGÉE des décomptes, que d'autres peuvent écrire. On n'ouvre
  // qu'un classeur sans macros (.xlsx), fichier ordinaire, et seulement s'il a été enregistré
  // depuis ce PC ou s'il est dans un dossier de la caisse admis ici : un chemin glissé dans la
  // liste ne fait ni lancer un programme, ni contacter un serveur inconnu.
  const f = d && typeof d.excel === 'string' ? d.excel : '';
  // (« enregistré depuis ce poste » est écrit dans la liste, donc falsifiable : c'est le fichier
  // propre au poste qui dit ce que ce PC a enregistré. Et l'adresse doit être entière, dans sa forme
  // finale : « //serveur/… » passerait pour un chemin local et ferait contacter ce serveur. Rien sur
  // son alphabet : un classeur porte le nom d'une personne, on vérifie OÙ il est.)
  const entier = GF.cheminEntier(f, WIN);
  const connu = !!entier && (GF.estDans(DONNEES(), f, WIN) || posteIci().couvre(f) || poste.fichierConnu(f));
  if (connu && /\.xlsx$/i.test(f) && fichierOrdinaire(f)) { shell.openPath(f); return true; }
  return { message: D.messageExcelIntrouvable({ chemin: d && d.excel, poste: d && d.excelPoste, ici: os.hostname(), horsCaisse: !!f && !connu }) };
});

// Téléchargement (si la boîte « Enregistrer sous » du navigateur n'est pas disponible) :
// toujours demander où enregistrer, jamais en silence dans « Téléchargements ».
function setupDownloads() {
  session.defaultSession.on('will-download', (ev, item, wc) => {
    // le filtre de la boîte suit le type du fichier (classeur, PDF, sauvegarde), sinon Windows
    // ajouterait « .xlsx » à un PDF dont on retape le nom
    const name = item.getFilename();
    const ext = (/\.([a-z0-9]+)$/i.exec(name) || [])[1];
    const KNOWN = { xlsx: 'Classeur Excel', xlsm: 'Classeur Excel', pdf: 'Document PDF', json: 'Sauvegarde (JSON)', html: 'Page HTML', csv: 'Fichier CSV', jpg: 'Image JPEG', jpeg: 'Image JPEG', png: 'Image PNG' };
    const filters = [];
    if (ext && KNOWN[ext.toLowerCase()]) filters.push({ name: KNOWN[ext.toLowerCase()], extensions: [ext.toLowerCase()] });
    filters.push({ name: 'Tous les fichiers', extensions: ['*'] });
    // Le fichier Excel d'un décompte, quand les données sont partagées : dans le dossier
    // « Décomptes » du serveur, pour que « Ouvrir l'Excel » marche aussi depuis le poste d'une
    // collègue (dans les Documents d'un PC, il n'est visible que de ce PC).
    const duDecompte = !!(vivante(dgeoView) && wc && wc.id === dgeoView.webContents.id);
    let dossier = app.getPath('documents');
    const commune = !duDecompte ? dossierRangement('caisseCommune') : null;
    if (commune && commune.choisi) dossier = commune.chemin;
    if (duDecompte && donneesPartagees) { try { fs.mkdirSync(DECOMPTES(), { recursive: true }); dossier = DECOMPTES(); } catch (e) { /* les Documents, à défaut */ } }
    item.setSaveDialogOptions({
      title: 'Enregistrer le fichier',
      defaultPath: path.join(dossier, name),
      filters,
    });
    // fichier Excel d'un décompte DGEO : son emplacement est retenu avec le décompte (pont)
    if (duDecompte) {
      item.once('done', (e, state) => {
        if (state !== 'completed') return;
        const list = loadDecomptes();
        // le décompte que Décompte DGEO vient de produire (pont « /api/excel »), et non le dernier
        // de la liste : avec deux décomptes en attente, refaire l'Excel du plus ancien écrivait son
        // emplacement sur le plus récent
        const fresh = dgeo.lastExcelId && Date.now() - (dgeo.lastExcelAt || 0) < 5 * 60 * 1000 ? list.find((x) => x.id === dgeo.lastExcelId) : null;
        const d = fresh || list.slice().reverse().find((x) => !x.saisi);
        if (d) { d.excel = item.getSavePath(); d.excelPoste = os.hostname(); poste.retenirFichier(d.excel); saveDecomptes(list); notifyCaisse('dgeo:new', d); }
      });
    }
  });
}

function zoomActive(delta) {
  const v = activeTab === 'dgeo' ? dgeoView : caisseView;
  if (!v) return;
  const wc = v.webContents;
  wc.setZoomFactor(delta === 0 ? 1 : Math.min(2, Math.max(0.5, wc.getZoomFactor() + delta)));
  layoutViews();
}

/**
 * Le mode d'emploi livré avec le programme. Sur un PC installé depuis le serveur, le dossier du
 * programme est caché dans le profil Windows : sans ce menu, personne ne le retrouve.
 */
function ouvrirModeEmploi() {
  // LISEZMOI.txt : le nom qu'il porte dans le zip (voir la construction) ; les deux autres servent
  // quand l'application est lancée depuis le dépôt
  const f = [path.join(PORTABLE_DIR, 'LISEZMOI.txt'), path.join(PORTABLE_DIR, 'LISEZMOI-portable.txt'), path.join(__dirname, 'build', 'LISEZMOI-portable.txt')].find((p) => fs.existsSync(p));
  if (f) { shell.openPath(f); return; }
  dialog.showMessageBox(mainWindow, { type: 'info', title: APP_TITLE, message: "Le mode d'emploi est introuvable", detail: `Il devrait se trouver à côté du programme : ${path.join(PORTABLE_DIR, 'LISEZMOI.txt')}.`, buttons: ['OK'], noLink: true });
}

function aPropos() {
  const names = namesFile();
  const t = nativeOcr.detect(PORTABLE_DIR);
  const { message, detail } = D.texteAPropos({
    construction: versionConstruite(),
    donnees: DONNEES(),
    partage: !!donneesPartagees,
    programme: PORTABLE_DIR,
    suivi: FICHIER_SUIVI(),
    noms: names,
    tesseract: t ? `${t.version}${t.legacy ? ' + moteur historique' : ''}` : 'non trouvé (dossier tesseract/ absent)',
    dgeo: dgeoCommand() ? (dgeo.status === 'ready' ? `en service (${dgeo.url})` : dgeo.status === 'starting' ? 'démarrage…' : 'inclus, arrêté') : 'non inclus',
    electron: process.versions.electron,
    chromium: process.versions.chrome,
  });
  dialog.showMessageBox(mainWindow, { type: 'info', title: `À propos de ${APP_TITLE}`, message, detail, buttons: ['OK'], noLink: true });
}

function buildMenu() {
  const template = [
    {
      label: 'Fichier',
      submenu: [
        // « journaux » : ceux de la caisse, un par année (le fichier de suivi technique est dans le menu Aide)
        { label: 'Ouvrir le dossier des données (journaux, justificatifs, scans)', click: () => ouvrirDossier(DONNEES()) },
        { type: 'separator' },
        { label: 'Quitter', accelerator: 'Alt+F4', role: 'quit' },
      ],
    },
    {
      label: 'Affichage',
      // « Recharger l'application » n'y est plus : c'était un outil de mise au point, qui effaçait
      // une fiche en cours de saisie.
      submenu: [
        { label: 'Agrandir', accelerator: 'CmdOrCtrl+=', click: () => zoomActive(0.1) },
        { label: 'Réduire', accelerator: 'CmdOrCtrl+-', click: () => zoomActive(-0.1) },
        { label: 'Taille normale', accelerator: 'CmdOrCtrl+0', click: () => zoomActive(0) },
        { type: 'separator' },
        { label: 'Plein écran', role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Espaces',
      submenu: [
        { label: 'Caisse écoles', enabled: false },
        { label: 'Saisie des pièces', accelerator: 'CmdOrCtrl+1', click: () => openPanel('panelSaisie') },
        { label: 'Pièces scannées', accelerator: 'CmdOrCtrl+2', click: () => openPanel('panelScan') },
        { label: 'Boîte de réception', accelerator: 'CmdOrCtrl+3', click: () => openPanel('panelReception') },
        { label: 'Compter la caisse', accelerator: 'CmdOrCtrl+4', click: () => openPanel('panelCaisse') },
        { label: "L'année", accelerator: 'CmdOrCtrl+5', click: () => openPanel('panelAnnee') },
        { label: 'Listes (comptes, classes, noms)', accelerator: 'CmdOrCtrl+6', click: () => openPanel('panelDonnees') },
        { type: 'separator' },
        { label: 'Décompte DGEO', enabled: false },
        { label: 'Décompte DGEO', accelerator: 'CmdOrCtrl+7', click: () => openPanel('panelDgeo') },
        { label: 'Récapitulatif des décomptes', accelerator: 'CmdOrCtrl+8', click: () => openPanel('panelRecap') },
      ],
    },
    {
      label: 'Aide',
      submenu: [
        { label: "Mode d'emploi", accelerator: 'F1', click: ouvrirModeEmploi },
        { label: 'Où sont mes données ?', click: () => notifyCaisse('app:aller', { panel: 'panelAnnee', cible: 'carteEmplacement' }) },
        { type: 'separator' },
        { label: "Pour l'informatique : fichier de suivi technique (caisse.log)", click: () => shell.openPath(FICHIER_SUIVI()) },
        { type: 'separator' },
        { label: `À propos de ${APP_TITLE}`, click: aPropos },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.on('second-instance', () => {
  if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); }
  // encore au démarrage (serveur qui tarde, question posée) : on montre où l'on en est
  else if (attente && !attente.isDestroyed()) { attente.show(); attente.focus(); }
});

/* ---------------- Registre des pièces : fichiers de l'application ---------------- */
// data/caisse/<année>/registre.json et data/caisse/<année>/pieces/<id>/<justificatif>
const REG_ROOT = () => path.join(DONNEES(), 'caisse');
const yearOk = (y) => /^\d{4}$/.test(String(y));
const idOk = (id) => /^[A-Za-z0-9_-]{1,40}$/.test(String(id)) && !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(String(id));
// Un nom de fichier venu de la page n'est qu'un nom, jamais un chemin (garde-fichiers.js). Pour
// ÉCRIRE, il faut en plus qu'il soit d'un genre que l'application produit (GF.nomAdmis).
const safeName = GF.nomPropre;
function regDir(y) { return path.join(REG_ROOT(), String(y)); }
ipcMain.handle('files:dir', () => REG_ROOT());

/* ---------------- Où vivent les données (voir emplacement.js) ---------------- */
function relancer() {
  // après la réponse à la page, pour qu'elle ait le temps d'afficher ce qu'on lui dit
  setTimeout(() => { app.relaunch(); app.exit(0); }, 600);
}
/*
 * Un poste installé depuis le serveur (« Installer sur ce PC ») reçoit à chaque lancement le
 * donnees.txt du dossier du programme sur le serveur (voir build/lanceur.cmd) : un
 * emplacement choisi ici ne tiendrait que jusqu'au lancement suivant. « Ce poste ne les verra
 * plus » était faux. Vrai seulement si le serveur a bien un donnees.txt (sinon le lanceur garde
 * celui du poste) ; un serveur qui ne répond pas dans les 3 s ne bloque rien.
 */
async function emplacementFixeParLeServeur() {
  if (!app.isPackaged || !D.installeDepuisServeur({ localAppData: process.env.LOCALAPPDATA, programme: PORTABLE_DIR, existe: fs.existsSync, sep: path.sep })) return false;
  let serveur = '';
  try { serveur = fs.readFileSync(path.join(process.env.LOCALAPPDATA, 'ComptaBlonay-serveur.txt'), 'utf8').trim(); } catch (e) { return false; }
  if (!serveur) return false;
  const essai = fs.promises.access(path.join(serveur, emplacement.FICHIER)).then(() => true, () => false);
  return Promise.race([essai, new Promise((r) => setTimeout(() => r(false), 3000))]);
}
/** Pourquoi l'emplacement ne se change pas d'ici (texte montré dans « Où sont les données »), ou ''. */
async function emplacementBloque() {
  if (caisseSeparee) {
    return "Pour cette fois, Compta Blonay travaille sur la caisse de ce PC : le dossier des données du serveur ne répondait pas au démarrage. "
      + "Ce qui est saisi ici n'apparaîtra pas chez les collègues. Au prochain lancement, Compta Blonay cherchera de nouveau le serveur.";
  }
  if (donneesPartagees && donneesPartagees.source === SOURCE_PROGRAMME_SERVEUR) {
    return "Compta Blonay est ouvert depuis le serveur : la caisse est dans le dossier « data » du programme, sur le serveur, "
      + "la même pour tous les postes qui l'ouvrent de là. Pour la mettre ailleurs, posez un fichier donnees.txt à côté du programme sur le serveur.";
  }
  if (await emplacementFixeParLeServeur()) {
    return "Sur ce PC, l'emplacement des données est repris à chaque lancement du dossier du programme sur le serveur (fichier donnees.txt) : "
      + "c'est ce fichier du serveur qu'il faut changer, et tous les postes suivront.";
  }
  return '';
}
ipcMain.handle('donnees:etat', async () => {
  const note = await emplacementBloque();
  return {
    partage: !!donneesPartagees,
    chemin: DONNEES(),
    source: donneesPartagees ? donneesPartagees.source : null,
    poste: app.getPath('userData'),
    reglage: path.join(DOSSIER_REGLAGE(), emplacement.FICHIER),
    // posé par l'informatique (variable d'environnement) ou par le serveur : ce n'est pas à l'écran de le changer
    modifiable: !note && (!donneesPartagees || donneesPartagees.source === emplacement.FICHIER),
    separee: caisseSeparee,
    note,
  };
});
ipcMain.handle('donnees:choisir', async () => {
  if (donneesPartagees && donneesPartagees.source === 'COMPTA_DONNEES') return { change: false, erreur: 'L\'emplacement est fixé par l\'informatique (COMPTA_DONNEES).' };
  const bloque = await emplacementBloque();
  if (bloque) return { change: false, erreur: bloque };
  const r = await dialog.showOpenDialog(mainWindow, {
    title: 'Dossier des données partagées — tapez l\'adresse \\\\SERVEUR\\partage en haut',
    properties: ['openDirectory', 'createDirectory'],
    buttonLabel: 'Mettre les données ici',
  });
  if (r.canceled || !r.filePaths.length) return { change: false };
  const cible = r.filePaths[0];
  const courant = DONNEES();
  if (path.resolve(cible) === path.resolve(courant)) return { change: false, erreur: 'Ce sont déjà les données utilisées.' };
  const v = await emplacement.verifierDossier(cible);
  if (!v.ok) {
    logLine(`dossier des données refusé : ${cible} — ${v.raison}`);
    return { change: false, erreur: `Ce dossier n'est pas utilisable : ${D.expliquerErreur(v.raison, { reseau: estReseau(cible) }).texte}.` };
  }
  // une caisse sans aucune pièce (laissée par « Partir de zéro ») ne compte pas : on peut encore emporter
  const dejaUneCaisse = emplacement.caisseEnUsage(cible);
  let copie = null;
  if (!dejaUneCaisse && fs.existsSync(path.join(courant, 'caisse'))) {
    const q = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      title: APP_TITLE,
      message: 'Emporter les journaux de ce PC dans ce dossier ?',
      detail: 'Le dossier choisi ne contient pas encore de caisse.\n\n'
        + '« Emporter » y copie les journaux, les justificatifs, les scans et les décomptes de ce PC : c\'est ce qu\'il faut la première fois. '
        + 'Rien n\'est retiré de ce PC.\n\n« Partir de zéro » laisse le dossier vide : les journaux de ce PC n\'y seront pas. '
        + 'Tant qu\'aucune pièce n\'y est saisie, vous pourrez encore les emporter (« Revenir aux données de ce PC », puis « Mettre les données sur le serveur… »).',
      buttons: ['Emporter', 'Partir de zéro', 'Annuler'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    if (q.response === 2) return { change: false };
    if (q.response === 0) {
      try { copie = await emplacement.copierSiVide(courant, cible); }
      catch (e) {
        logLine(`copie des données vers ${cible} : ${(e && e.message) || e}`);
        return { change: false, erreur: `La copie a échoué, rien n'a été changé : ${D.expliquerErreur(e, { reseau: estReseau(cible) }).texte}.` };
      }
    }
  }
  try { emplacement.ecrireEmplacement(DOSSIER_REGLAGE(), cible); }
  catch (e) { return { change: false, erreur: `Impossible d'écrire ${emplacement.FICHIER} à côté du programme (${(e && e.code) || e}). Le programme est-il dans un dossier protégé ?` }; }
  logLine(`données déplacées vers ${cible}${copie && copie.copie ? ` (copié : ${copie.dossiers.join(', ')})` : ''}${dejaUneCaisse ? ' (caisse existante reprise)' : ''}`);
  // La copie a pu durer une minute : on dit ce qui est parti AVANT de redémarrer, au lieu d'un
  // message de 0,6 s et d'une ligne dans le journal technique.
  if (copie && copie.copie) {
    await dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: APP_TITLE,
      message: 'Données emportées sur le serveur',
      detail: `Dans ${cible}, l'application a copié ${emplacement.resumeCopie(copie)}.\n\nRien n'a été retiré de ce PC. Compta Blonay va redémarrer sur ce dossier.`,
      buttons: ['OK'],
      noLink: true,
    });
  }
  relancer();
  return { change: true, chemin: cible, dejaUneCaisse, copie };
});
ipcMain.handle('donnees:ouvrir', () => ouvrirDossier(DONNEES()));
ipcMain.handle('donnees:local', async () => {
  if (!donneesPartagees || donneesPartagees.source !== emplacement.FICHIER) return { change: false };
  if (await emplacementBloque()) return { change: false };
  // La question est posée ICI, par le programme : une page trompée ne peut pas faire quitter la
  // caisse du serveur à ce PC sans que la personne l'ait voulu.
  // (une boîte à elle, « rester » par défaut : elle ne ressemble pas aux « OK / Annuler » qu'une page
  // peut faire défiler avant, et une touche Entrée donnée par réflexe ne quitte pas le serveur)
  const { reponseRevenir, ...boite } = D.boiteRetourAuPoste();
  if (dialog.showMessageBoxSync(mainWindow, boite) !== reponseRevenir) return { change: false };
  emplacement.ecrireEmplacement(DOSSIER_REGLAGE(), null);
  logLine(`retour aux données du poste : ${app.getPath('userData')}`);
  relancer();
  return { change: true };
});
ipcMain.handle('files:years', () => {
  try {
    return fs.readdirSync(REG_ROOT()).filter((d) => yearOk(d) && fs.existsSync(path.join(REG_ROOT(), d, 'registre.json'))).map(Number).sort();
  } catch (e) { return []; }
});
ipcMain.handle('files:load', (ev, y) => {
  if (!yearOk(y)) throw new Error('année invalide');
  const f = path.join(regDir(y), 'registre.json');
  return lireOrdinaire(f, 'utf8');
});
/*
 * Enregistrement du registre, avec un contrôle pour les données partagées.
 *
 * `attendu` est le texte que la page croit trouver sur le disque (null : l'année ne devrait pas
 * encore exister ; absent : ne rien vérifier — une restauration voulue). Si un autre poste a écrit
 * entre-temps, on n'écrase pas : on rend ce qu'il a écrit, et la page fusionne (registre.js).
 * Le contrôle se fait juste avant le renommage, pour que la fenêtre où deux postes pourraient
 * encore se croiser ne dure que quelques millisecondes.
 */
ipcMain.handle('files:save', (ev, y, text, attendu) => {
  if (!yearOk(y)) throw new Error('année invalide');
  const dir = regDir(y);
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, 'registre.json');
  const tmp = `${f}.${os.hostname().replace(/[^A-Za-z0-9_-]/g, '_')}.${process.pid}.tmp`; // un fichier de travail par poste
  try {
    ecrireTravail(tmp, String(text));
    if (attendu !== undefined) {
      const actuel = lireOrdinaire(f, 'utf8');
      if (actuel !== null && actuel !== attendu) {
        logLine(`registre ${y} : modifié par un autre poste depuis sa lecture — fusion`);
        return { conflit: true, disque: actuel };
      }
    }
    copieDeLaVeille(f);
    fs.renameSync(tmp, f);
    return true;
  } finally {
    // le fichier de travail contient tout le registre : il ne reste pas derrière une erreur
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (e) { /* ignore */ }
  }
});
ipcMain.handle('files:attach', (ev, y, id, name, bytes) => {
  if (!yearOk(y) || !idOk(id)) throw new Error('identifiant invalide');
  const dir = path.join(regDir(y), 'pieces', String(id));
  fs.mkdirSync(dir, { recursive: true });
  // un justificatif (PDF, JPG, PNG) ou une copie de sécurité : rien d'autre ne s'écrit ici
  let n = GF.nomAdmis(name, GF.JUSTIFICATIFS);
  const ext = path.extname(n); const stem = n.slice(0, n.length - ext.length);
  const buf = Buffer.from(bytes);
  // jamais par-dessus un fichier : si un autre poste vient de prendre ce nom, on prend le suivant
  for (let k = 1; ; k++) {
    try { fs.writeFileSync(path.join(dir, n), buf, { flag: 'wx' }); break; } catch (e) {
      if (e.code !== 'EEXIST' || k > 500) throw e;
      n = `${stem} (${k})${ext}`;
    }
  }
  return { name: n, size: buf.length };
});
ipcMain.handle('files:read', (ev, y, id, name) => {
  if (!yearOk(y) || !idOk(id)) throw new Error('identifiant invalide');
  const f = path.join(regDir(y), 'pieces', String(id), safeName(name));
  return fichierOrdinaire(f) ? fs.readFileSync(f) : null;
});
ipcMain.handle('files:remove', (ev, y, id, name) => {
  if (!yearOk(y) || !idOk(id)) throw new Error('identifiant invalide');
  const f = path.join(regDir(y), 'pieces', String(id), safeName(name));
  if (fichierOrdinaire(f)) fs.unlinkSync(f);
  return true;
});
ipcMain.handle('files:open-dir', () => ouvrirDossier(REG_ROOT()));

// Carnet des données (espace « Données ») : les listes tenues à la main — comptes, classes, noms,
// objets, types. Un seul fichier à côté des registres, qui ne dépend d'aucune année et que la
// mise à jour de l'exécutable ne touche pas.
const CARNET = () => path.join(REG_ROOT(), 'donnees.json');
ipcMain.handle('files:load-carnet', () => {
  try { return lireOrdinaire(CARNET(), 'utf8'); } catch (e) { return null; }
});
ipcMain.handle('files:save-carnet', (ev, text) => {
  fs.mkdirSync(REG_ROOT(), { recursive: true });
  const f = CARNET();
  const tmp = f + '.tmp';
  try {
    ecrireTravail(tmp, String(text));
    // la copie de la veille reste : un carnet écrasé par erreur se rattrape
    copieDeLaVeille(f);
    fs.renameSync(tmp, f);
    return true;
  } finally {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (e) { /* ignore */ }
  }
});

// Troisième lecteur (Tesseract natif) au service de la page
ipcMain.handle('ocr:info', () => {
  const t = nativeOcr.detect(PORTABLE_DIR);
  logLine(t ? `Tesseract natif : ${t.version} (${t.cmd})${t.legacy ? ' + moteur historique' : ''}` : 'Tesseract natif : non trouvé');
  return t ? { available: true, version: t.version, legacy: t.legacy, cmd: t.cmd } : { available: false };
});
ipcMain.handle('ocr:recognize', (ev, png, opts) => nativeOcr.recognize(png, opts, PORTABLE_DIR));

/*
 * Une petite fenêtre pendant qu'on attend le serveur. Un serveur éteint fait attendre Windows
 * jusqu'à 15 s (voir emplacement.js), avant et après chaque « Réessayer » : sans elle, rien ne
 * s'affichait, on double-cliquait de nouveau, et la seconde ouverture se fermait sans un mot.
 * Elle sert aussi de fenêtre aux questions du démarrage (sinon posées sur un bureau vide).
 */
let attente = null;
function montrerAttente(titre, texte) {
  if (!attente || attente.isDestroyed()) {
    attente = new BrowserWindow({
      width: 540, height: 230, resizable: false, maximizable: false, fullscreenable: false, show: false,
      title: APP_TITLE, backgroundColor: '#f4f6fa', autoHideMenuBar: true, webPreferences: { spellcheck: false },
      icon: path.join(__dirname, 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    });
    attente.setMenuBarVisibility(false);
    attente.once('ready-to-show', () => { if (attente && !attente.isDestroyed()) attente.show(); });
  }
  const html = `<!doctype html><meta charset="utf-8"><title>${APP_TITLE}</title><body style="font-family:'Segoe UI',Arial,sans-serif;background:#f3eee4;color:#2a2620;margin:0;padding:26px 30px"><h2 style="margin:0 0 10px;font-size:17px">${echapper(titre)}</h2><p style="margin:0;color:#475569;line-height:1.5;white-space:pre-line">${echapper(texte)}</p></body>`;
  attente.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
}
function fermerAttente() { if (attente && !attente.isDestroyed()) attente.destroy(); attente = null; }

/** La caisse gardée sur ce PC (son profil) : l'année la plus récente et son nombre de pièces, ou null. */
function caisseLocale() {
  const racine = path.join(app.getPath('userData'), 'caisse');
  let annees = [];
  try {
    annees = fs.readdirSync(racine).filter(yearOk).map((a) => {
      try {
        const r = JSON.parse(fs.readFileSync(path.join(racine, a, 'registre.json'), 'utf8'));
        return { annee: Number(a), pieces: Array.isArray(r.pieces) ? r.pieces.length : 0 };
      } catch (e) { return null; }
    }).filter(Boolean);
  } catch (e) { /* aucune caisse sur ce PC */ }
  return D.resumeCaisse(annees);
}

/**
 * Les données partagées sont-elles joignables ? Sinon, on ne s'ouvre pas sur autre chose.
 *
 * Retomber en silence sur les données du poste serait pire que tout : on saisirait dans un
 * registre à part, qui ne rejoindrait jamais celui du serveur — deux caisses pour une. La personne
 * choisit donc : réessayer (le serveur démarrait, le réseau revenait), quitter, ou travailler pour
 * cette fois sur la caisse de ce PC, après avoir lu ce qu'elle contient et ce que deviendra ce
 * qu'elle y saisit.
 *
 * « Pour cette fois » : donnees.txt n'est plus effacé. L'ancien « Revenir aux données de ce PC »
 * l'effaçait, et sur un PC installé depuis le serveur le lanceur le remettait au démarrage
 * suivant : les pièces saisies la veille « disparaissaient » dans une caisse que plus rien
 * n'ouvrait. Désormais le poste revient de lui-même au serveur, et l'écran le dit tout le temps
 * (barre du haut en orange).
 */
async function assurerDonnees() {
  if (!donneesPartagees) return true;
  const chemin = donneesPartagees.chemin;
  for (;;) {
    // la petite fenêtre ne s'ouvre que si la réponse tarde : un serveur qui répond ne fait rien clignoter
    const minuteur = setTimeout(() => montrerAttente('Connexion au dossier des données…', `${chemin}\n\nSi le serveur est éteint, Compta Blonay le dira dans 15 secondes au plus.`), 700);
    const v = await emplacement.verifierDossier(chemin);
    clearTimeout(minuteur);
    if (v.ok) { logLine(`données partagées joignables : ${chemin}`); return true; }
    logLine(`données partagées injoignables : ${chemin} — ${v.raison}`);
    montrerAttente('Le dossier des données ne répond pas', `${chemin}\n\nRépondez à la question affichée.`);
    const raison = D.expliquerErreur(v.raison, { reseau: estReseau(chemin) }).texte;
    let choix;
    for (;;) {
      choix = (await dialog.showMessageBox(attente, D.boiteDossierInjoignable({ chemin, raison, separeePossible: true }))).response;
      if (choix !== 2) break;
      const c = await dialog.showMessageBox(attente, D.boiteCaisseSeparee(caisseLocale()));
      if (c.response === 1) break; // sinon : retour à la première question
    }
    if (choix === 0) continue;
    if (choix === 2) {
      logLine(`serveur injoignable : pour cette fois, caisse de ce poste (${app.getPath('userData')}) ; donnees.txt reste en place`);
      donneesPartagees = null;
      caisseSeparee = true;
      return true;
    }
    app.quit();
    return false;
  }
}

/*
 * Les fenêtres qu'une page ouvre (« – document » : une fiche à imprimer, un rapport) ne montrent
 * que ce que la page leur a donné : une page vide qu'elle remplit, ou un document fabriqué en
 * mémoire. Elles ne mènent nulle part ailleurs, et n'ouvrent rien à leur tour. La page de Caisse
 * écoles et celle de Décompte DGEO ont leurs propres règles (voir createWindow).
 */
app.on('web-contents-created', (ev, wc) => {
  const vueConnue = () => (vivante(caisseView) && wc === caisseView.webContents) || (vivante(dgeoView) && wc === dgeoView.webContents);
  wc.setWindowOpenHandler(({ url }) => { logLine(`fenêtre refusée (ouverte depuis une autre fenêtre) : ${horsLigne.origineDe(url)}`); return { action: 'deny' }; });
  const garder = (e, url) => {
    if (vueConnue()) return;
    const u = String(url);
    if (u === 'about:blank' || u.startsWith('blob:')) return;
    e.preventDefault();
    logLine(`navigation refusée dans une fenêtre de document : ${horsLigne.origineDe(u)}`);
  };
  wc.on('will-navigate', garder);
  wc.on('will-redirect', garder);
  // aucune page dans la page d'un autre genre (« <webview> ») : rien ne s'en sert
  wc.on('will-attach-webview', (e) => e.preventDefault());
});

app.whenReady().then(async () => {
  gardeHorsLigne();
  logLine(`${APP_TITLE} ${app.getVersion()} – Electron ${process.versions.electron} – ${process.platform} – construction : ${versionConstruite() || '?'} – exécutable : ${PORTABLE_DIR} – profil : ${app.getPath('userData')} – données : ${DONNEES()}${donneesPartagees ? ` (${donneesPartagees.source})` : ''}`);
  if (raisonDonneesAilleurs) logLine(`données hors du dossier de l'application : ${raisonDonneesAilleurs}`);
  if (PARTAGE_DIR) logLine(`lancé depuis le serveur : ${PARTAGE_DIR} (programme recopié sur ce poste : ${PORTABLE_DIR})`);
  if (!(await assurerDonnees())) return;
  setupDownloads();
  setupDgeoBridge();
  buildMenu();
  createWindow();
  // la petite fenêtre d'attente s'efface quand la vraie s'affiche
  if (attente) { mainWindow.once('show', fermerAttente); if (mainWindow.isVisible()) fermerAttente(); }
  // la veille démarre quand la page Caisse écoles a fini de charger (voir createWindow) : après la
  // fenêtre, pour qu'un partage injoignable ne retienne pas l'ouverture, et jamais avant que la
  // page puisse répondre — sinon le premier scan du matin part « à revoir » sans avoir été lu
  // Le lanceur des postes installés avant le sous-dossier « Installation sur plusieurs PC » ne se
  // met plus à jour lui-même (voir lanceur.js) : on le remplace, une fois qu'il a fini de tourner.
  setTimeout(() => {
    try {
      if (mettreAJourLanceur({ localAppData: process.env.LOCALAPPDATA, dossierProgramme: PORTABLE_DIR }) === 'remplace') {
        logLine('lanceur du poste remplacé par celui du programme (Installation sur plusieurs PC\\lanceur.cmd)');
      }
    } catch (e) { logLine(`lanceur du poste non remplacé : ${e.message}`); }
  }, 15000);
});

app.on('window-all-closed', () => app.quit());
// La veille et Décompte DGEO ne s'arrêtent qu'une fois les fenêtres vraiment fermées : « Quitter »
// peut encore être annulé par la question sur une fiche non enregistrée.
app.on('before-quit', () => { app.isQuitting = true; });
app.on('will-quit', () => { if (veille) veille.arreter(); stopDgeo(); });
