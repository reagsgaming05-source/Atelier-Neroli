/*
 * Le tout premier pas de l'application : sur le poste, on ouvre ; depuis un
 * serveur, on passe d'abord par une copie locale (voir copie-locale.js).
 *
 * Ce processus-là, quand il prépare la copie, n'ouvre aucune page : il ne fait
 * qu'afficher une boîte de Windows et copier des fichiers. Il peut donc se
 * passer du bac à sable sans rien exposer — c'est même la seule façon pour lui
 * de démarrer depuis un partage. L'application, elle, est lancée depuis la
 * copie, bac à sable compris.
 */
const { app, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn, execFileSync } = require('child_process');
const { cheminReseau, lecteurADemander } = require('./ou-ranger');
const { doitCopier, cleDeVersion, prete, copier, nettoyer, ENV_PARTAGE } = require('./copie-locale');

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
  };

  // Déjà copiée : on part tout de suite, sans rien afficher.
  if (prete(racine, cle)) { partir(path.join(racine, cle)); return; }

  app.commandLine.appendSwitch('no-sandbox');
  app.disableHardwareAcceleration();
  app.on('window-all-closed', () => {});
  app.whenReady().then(async () => {
    const fermer = new AbortController();
    dialog.showMessageBox({
      type: 'info', title: 'Blonay PDF', noLink: true, buttons: ['OK'], signal: fermer.signal,
      message: 'Préparation de Blonay PDF sur ce poste…',
      detail: 'Première ouverture de cette version depuis le serveur : le programme est recopié '
        + 'sur votre poste, une fois par version. Cela prend moins d\u2019une minute, puis '
        + 'l\u2019application s\u2019ouvre toute seule. Vos documents et vos données restent '
        + 'où ils sont.',
    }).catch(() => {});
    try {
      const d = await copier(DOSSIER, racine, cle);
      fermer.abort();
      partir(d);
    } catch (e) {
      fermer.abort();
      await dialog.showMessageBox({
        type: 'error', title: 'Blonay PDF', noLink: true,
        message: 'Blonay PDF n\u2019a pas pu être préparé sur ce poste.',
        detail: 'Lancée depuis un serveur, l\u2019application se recopie dans ' + racine
          + ' avant de s\u2019ouvrir. Cette copie a échoué :\n' + (e && e.message ? e.message : String(e))
          + '\n\nVérifiez la place libre sur le disque, ou transmettez ce message au service informatique.',
      }).catch(() => {});
      app.exit(1);
    }
  });
}

if (doitCopier({ empaquetee: app.isPackaged, plateforme: process.platform, env: process.env, surLeReseau })) {
  lancerDepuisLaCopie();
} else {
  require('./main.js');
}
