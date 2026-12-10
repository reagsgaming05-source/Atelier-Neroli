'use strict';
/*
 * Le tout premier pas de Compta Blonay : sur le poste, on ouvre ; depuis le serveur, on passe
 * d'abord par une copie sur le poste (voir copie-locale.js).
 *
 * Ce processus-là copie et passe la main avant que Chromium ne démarre quoi que ce soit : aucune
 * page, aucun processus GPU, donc pas de bac à sable à lancer depuis le partage. L'application,
 * elle, est lancée depuis la copie, bac à sable compris.
 */
const { app, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn, spawnSync, execFileSync } = require('child_process');
const C = require('./copie-locale.js');

const DOSSIER = path.dirname(process.execPath);

// Un chemin \\SERVEUR\…, ou une lettre de lecteur que Windows dit réseau (« net use X: » répond
// pour un lecteur réseau et échoue pour un disque). La fenêtre de la commande est masquée et le
// temps borné : un serveur qui ne répond pas ne doit pas retenir l'ouverture.
function surLeReseau() {
  if (C.cheminReseau(DOSSIER)) return true;
  const lettre = C.lecteurADemander(DOSSIER, process.env.SystemDrive);
  if (!lettre) return false;
  try {
    // par son chemin complet : un « net » posé dans le dossier courant ne doit pas passer devant
    execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'net.exe'), ['use', `${lettre}:`], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'], timeout: 4000 });
    return true;
  } catch (e) { return false; }
}

// La seule fenêtre qu'on puisse montrer avant Chromium : une console. La première ouverture
// d'une version recopie quelque 350 Mo ; sans rien à l'écran, on double-cliquait une seconde fois.
// Un petit script .cmd, dans le dossier temporaire, affiche le message et se referme de lui-même
// quand le fichier « .fin » apparaît à côté de lui (ou au bout d'un quart d'heure), puis
// s'efface. Le refermer de l'extérieur, par son titre, ne marchait pas partout : sous Windows 11,
// la console s'ouvre souvent dans le Terminal, qui ne porte pas ce titre.
function annoncer() {
  try {
    const script = path.join(os.tmpdir(), `ComptaBlonay-preparation-${process.pid}.cmd`);
    const lignes = [
      '@echo off',
      'chcp 65001 >nul',
      'title Compta Blonay',
      'echo.',
      'echo   Préparation de Compta Blonay sur ce PC…',
      'echo   Première ouverture de cette version : cela peut prendre une minute.',
      'echo.',
      'echo   Compta Blonay s\'ouvrira tout seul. Ne le relancez pas.',
      'for /l %%i in (1,1,900) do (',
      '  if exist "%~dpn0.fin" goto fin',
      '  timeout /t 1 /nobreak >nul',
      ')',
      ':fin',
      'del "%~dpn0.fin" 2>nul',
      '(goto) 2>nul & del "%~f0"',
    ];
    fs.writeFileSync(script, lignes.join('\r\n') + '\r\n', 'utf8');
    // l'interpréteur par son chemin complet, les deux fois : un « cmd » posé dans le dossier courant
    // (celui du partage) ne doit pas passer devant
    const cmd = process.env.ComSpec || path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
    spawnSync(cmd, ['/d', '/c', `start "Compta Blonay" "${cmd}" /d /c "${script}"`],
      { windowsHide: true, stdio: 'ignore', windowsVerbatimArguments: true, timeout: 5000 });
    return script;
  } catch (e) { return null; }
}
function fermerAnnonce(script) {
  if (!script) return;
  try { fs.writeFileSync(script.replace(/\.cmd$/i, '.fin'), ''); } catch (e) { /* la console se fermera seule */ }
}

function lancerDepuisLaCopie() {
  const racine = path.join(process.env.LOCALAPPDATA || path.join(app.getPath('home'), 'AppData', 'Local'), C.RACINE);
  let versionTxt = '';
  try { versionTxt = fs.readFileSync(path.join(DOSSIER, 'version.txt'), 'utf8'); } catch (e) { /* sans fiche de version */ }
  let stat = null;
  try { stat = fs.statSync(process.execPath); } catch (e) { /* sans date */ }
  const cle = C.cleDeVersion(versionTxt, stat) || 'version-inconnue';

  const partir = (dossierLocal) => {
    const exe = path.join(dossierLocal, path.basename(process.execPath));
    // La copie retient d'où elle vient : ouverte un jour directement (la fenêtre épinglée à la
    // barre des tâches pointe sur elle), elle retrouve la caisse du serveur au lieu d'en ouvrir
    // une vide.
    try { fs.writeFileSync(path.join(dossierLocal, C.FICHIER_SERVEUR), DOSSIER, 'utf8'); } catch (e) { /* la variable suffit */ }
    // (depuis son propre dossier, pas depuis celui du partage où ce premier programme a été ouvert :
    // Windows cherche aussi dans le dossier courant ce qu'un programme charge)
    const enfant = spawn(exe, process.argv.slice(1), {
      detached: true, stdio: 'ignore', cwd: dossierLocal,
      env: Object.assign({}, process.env, { [C.ENV_PARTAGE]: DOSSIER }),
    });
    enfant.unref();
    C.nettoyer(racine, cle); // les versions d'avant, si plus rien ne les tient
    app.exit(0);
    process.exit(0); // avant « ready », par précaution
  };

  // Tout se fait avant que Chromium ne démarre : sans fenêtre ni processus GPU, ce processus-là
  // n'a pas besoin du bac à sable qui ne peut pas démarrer depuis un partage.
  let annonce = null;
  try {
    let dossierLocal;
    if (C.prete(racine, cle)) dossierLocal = path.join(racine, cle);
    else {
      annonce = annoncer();
      dossierLocal = C.copier(DOSSIER, racine, cle);
    }
    fermerAnnonce(annonce);
    partir(dossierLocal);
  } catch (e) {
    fermerAnnonce(annonce);
    // Une boîte de Windows a besoin de Chromium : on la montre sans bac à sable, ce processus
    // n'ouvrant aucune page.
    app.commandLine.appendSwitch('no-sandbox');
    app.disableHardwareAcceleration();
    app.whenReady().then(async () => {
      await dialog.showMessageBox({
        type: 'error', title: 'Compta Blonay', noLink: true,
        message: 'Compta Blonay n\u2019a pas pu être préparé sur ce PC.',
        detail: `Lancé depuis le serveur, Compta Blonay se recopie dans ${racine} avant de s\u2019ouvrir. Cette copie a échoué :\n${e && e.message ? e.message : String(e)}`
          + '\n\nVérifiez la place libre sur le disque, ou transmettez ce message au service informatique.',
      }).catch(() => {});
      app.exit(1);
    });
  }
}

if (C.doitCopier({ empaquetee: app.isPackaged, plateforme: process.platform, env: process.env, surLeReseau })) {
  lancerDepuisLaCopie();
} else {
  require('./main.js');
}
