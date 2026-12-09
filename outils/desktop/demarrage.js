/*
 * Le tout premier pas de l'application : sur le poste, on ouvre ; depuis un
 * serveur, on passe d'abord par une copie locale (voir copie-locale.js).
 *
 * Ce processus-là copie et passe la main avant que Chromium ne démarre quoi
 * que ce soit : aucune page, aucun processus GPU, donc pas de bac à sable à
 * lancer depuis le partage. L'application, elle, est lancée depuis la copie,
 * bac à sable compris.
 */
const { app, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn, execFileSync } = require('child_process');
const { cheminReseau, lecteurADemander } = require('./ou-ranger');
const { doitCopier, cleDeVersion, prete, copier, nettoyer, prendreLaMain, rendreLaMain, attendreLaCopie, ENV_PARTAGE } = require('./copie-locale');

const DOSSIER = path.dirname(process.execPath);

// La même détection que main.js : un chemin \\serveur\…, ou une lettre de
// lecteur que Windows dit réseau (« net use X: » répond).
function surLeReseau() {
  if (cheminReseau(DOSSIER)) return true;
  const lettre = lecteurADemander(DOSSIER, process.env.SystemDrive);
  if (!lettre) return false;
  try {
    execFileSync('net', ['use', lettre + ':'], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'], timeout: 4000 });
    return true;
  } catch (e) { return false; }
}

function versionPosee() {
  for (const f of [path.join(DOSSIER, 'version.json'), path.join(__dirname, 'app', 'construction.json')]) {
    try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { /* suivante */ }
  }
  return null;
}

// Pendant la copie, rien de Chromium ne peut s'afficher (pas de bac à sable
// depuis le partage) : le petit Ouvrir-les-PDF.exe, posé à côté, montre une
// fenêtre « Préparation de Blonay PDF… » qui se ferme d'elle-même quand
// l'application est là. Sans lui, la copie se fait quand même, en silence.
function montrerLaPreparation(dossierCopie) {
  const petit = path.join(DOSSIER, 'Ouvrir-les-PDF.exe');
  try {
    if (!fs.existsSync(petit)) return;
    spawn(petit, ['--preparation', dossierCopie], { detached: true, stdio: 'ignore' }).unref();
  } catch (e) { /* la copie se fait sans fenêtre */ }
}

function lancerDepuisLaCopie() {
  const racine = path.join(process.env.LOCALAPPDATA || path.join(app.getPath('home'), 'AppData', 'Local'), 'BlonayPDF', 'programme');
  let stat = null;
  try { stat = fs.statSync(process.execPath); } catch (e) { /* sans date */ }
  const cle = cleDeVersion(versionPosee(), stat) || 'version-inconnue';

  const partir = (dossierLocal) => {
    const exe = path.join(dossierLocal, path.basename(process.execPath));
    const enfant = spawn(exe, process.argv.slice(1), {
      detached: true, stdio: 'ignore',
      env: Object.assign({}, process.env, { [ENV_PARTAGE]: DOSSIER }),
    });
    enfant.unref();
    nettoyer(racine, cle); // les versions d'avant, si plus rien ne les tient
    app.exit(0);
    process.exit(0); // avant « ready », par précaution
  };

  // Tout se fait avant que Chromium ne démarre : sans fenêtre ni processus
  // GPU, ce processus-là n'a pas besoin du bac à sable qui ne peut pas
  // démarrer depuis un partage. La première ouverture d'une version prend donc
  // quelques secondes de plus (jusqu'à une minute sur un réseau lent), sous la
  // fenêtre « Préparation » d'Ouvrir-les-PDF.exe ; les suivantes partent tout
  // de suite.
  try {
    const ici = path.join(racine, cle);
    if (prete(racine, cle)) { partir(ici); return; }
    // Une seule copie à la fois sur le poste : un double-clic de plus pendant
    // qu'elle se fait l'attend, puis ouvre son document, au lieu d'en lancer
    // une seconde (voir prendreLaMain).
    for (let tour = 0; tour < 2; tour++) {
      if (prendreLaMain(racine, cle)) {
        montrerLaPreparation(ici);
        let fait;
        try { fait = copier(DOSSIER, racine, cle); } finally { rendreLaMain(racine, cle); }
        partir(fait);
        return;
      }
      if (attendreLaCopie(racine, cle)) { partir(ici); return; }
    }
    partir(copier(DOSSIER, racine, cle));
  } catch (e) {
    // Une boîte de Windows a besoin de Chromium : on la montre sans bac à
    // sable, ce processus n'ouvrant aucune page.
    app.commandLine.appendSwitch('no-sandbox');
    app.disableHardwareAcceleration();
    app.whenReady().then(async () => {
      await dialog.showMessageBox({
        type: 'error', title: 'Blonay PDF', noLink: true,
        message: 'Blonay PDF n\u2019a pas pu être préparé sur ce poste.',
        detail: 'Lancée depuis un serveur, l\u2019application se recopie dans ' + racine
          + ' avant de s\u2019ouvrir. Cette copie a échoué :\n' + (e && e.message ? e.message : String(e))
          + '\n\nVérifiez la place libre sur le disque, ou transmettez ce message au service informatique.',
      }).catch(() => {});
      app.exit(1);
    });
  }
}

if (doitCopier({ empaquetee: app.isPackaged, plateforme: process.platform, env: process.env, surLeReseau })) {
  lancerDepuisLaCopie();
} else {
  require('./main.js');
}
