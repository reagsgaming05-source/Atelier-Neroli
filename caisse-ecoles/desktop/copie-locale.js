'use strict';
/*
 * Lancé depuis le serveur, Compta Blonay s'ouvre depuis une copie sur le poste.
 *
 * Chromium protège chaque page dans un « bac à sable » : un processus à part, aux droits réduits.
 * Ce processus n'a pas accès au réseau de la session Windows : posé sur un partage
 * (\\SERVEUR\…, ou une lettre comme S:\), son propre exécutable lui est illisible. Il ne démarre
 * pas, Chromium réessaie puis abandonne (« GPU process isn't usable. Goodbye. ») et la fenêtre ne
 * s'ouvre jamais, sans un mot. C'est ce que vivait un double-clic sur ComptaBlonay.exe posé sur
 * le serveur — la même cause que pour Blonay PDF, reproduite sur un partage SMB dans la CI.
 *
 * Retirer le bac à sable ferait démarrer l'application, au prix de ce qui protège le poste. On
 * fait l'inverse : le programme (pas les données) est recopié une fois par version dans le profil
 * Windows de la personne, %LOCALAPPDATA%\ComptaBlonay-programme\<version>, et lancé de là, bac à
 * sable compris. Les données restent celles du serveur : la copie reçoit le chemin du dossier du
 * serveur (COMPTA_DOSSIER_PARTAGE) et y lit donnees.txt et la caisse. Une nouvelle version posée
 * sur le serveur donne une nouvelle copie au lancement suivant ; les anciennes sont retirées
 * quand plus rien ne les tient.
 *
 * Ce fichier ne touche pas à Electron : il décide et il copie, et s'éprouve sans Windows (voir
 * test/copie-locale.test.js).
 */
const path = require('path');
// Dans Electron, « fs » voit dans resources\app.asar un dossier, et le recopierait éclaté en
// mille fichiers : la copie ne démarrerait pas. « original-fs » est le système de fichiers tel
// quel ; hors d'Electron (les tests), c'est le fs ordinaire.
const fs = (() => { try { return require('original-fs'); } catch (e) { return require('fs'); } })();

// Ce qui reste sur le serveur : la caisse et le profil de l'ancienne façon (data), le réglage de
// l'emplacement des données, l'installation par poste et les zips de mise à jour. La copie les
// lit sur le serveur, dont elle reçoit le chemin.
// … et « serveur.txt » : c'est CE programme qui l'écrit dans la copie (demarrage.js). Un fichier de ce
// nom posé sur le serveur ne doit pas arriver sur les postes : il leur ferait prendre un autre dossier
// pour « le serveur », et donc une autre caisse.
const NE_PAS_COPIER = new Set(['data', 'donnees.txt', 'installation sur plusieurs pc', 'maj', 'serveur.txt']);
const COMPLETE = '.copie-complete';
const ENV_PARTAGE = 'COMPTA_DOSSIER_PARTAGE';
/** Dans la copie : le dossier du serveur d'où elle vient, pour qui l'ouvre sans passer par lui. */
const FICHIER_SERVEUR = 'serveur.txt';
/** Sous %LOCALAPPDATA% : à part de « ComptaBlonay », le dossier de l'installation par poste. */
const RACINE = 'ComptaBlonay-programme';

/**
 * Ce programme est-il la copie que demarrage.js pose sur le poste (…\ComptaBlonay-programme\<version>) ?
 * Elle seule a un « serveur.txt » digne de foi : partout ailleurs, un fichier de ce nom à côté du
 * programme n'a pas été écrit par lui.
 */
function copieDuPoste(programme, localAppData, win) {
  if (!programme || !localAppData) return false;
  const p = win ? path.win32 : path.posix;
  const norme = (x) => (win ? p.resolve(String(x)).toLowerCase() : p.resolve(String(x)));
  const racine = norme(p.join(String(localAppData), RACINE));
  return norme(programme).startsWith(racine + p.sep);
}

function aCopier(nom) {
  const n = String(nom).toLowerCase();
  if (NE_PAS_COPIER.has(n)) return false;
  if (/\.zip$/.test(n)) return false;
  return true;
}

/** Un chemin \\SERVEUR\partage\…, ou \\?\UNC\SERVEUR\… (mais pas \\?\C:\…, un disque local). */
function cheminReseau(p) {
  const s = String(p || '');
  if (/^\\\\\?\\UNC\\/i.test(s)) return true;
  return /^[\\/]{2}(?![?.][\\/])[^\\/]+[\\/][^\\/]+/.test(s);
}

/**
 * La lettre de lecteur à faire confirmer par Windows (« net use X: » répond pour un lecteur
 * réseau), ou null : pas de lettre, ou celle du disque système, qui n'est jamais un partage.
 */
function lecteurADemander(dossier, disqueSysteme) {
  const m = /^([A-Za-z]):[\\/]/.exec(String(dossier || ''));
  if (!m) return null;
  const lettre = m[1].toUpperCase();
  const sys = /^([A-Za-z]):?/.exec(String(disqueSysteme || 'C:'));
  if (sys && sys[1].toUpperCase() === lettre) return null;
  return lettre;
}

/**
 * Le nom du dossier de cette version, tiré de version.txt (« commit n°-de-construction date »,
 * écrit par la construction Windows) ; sinon la taille et la date de l'exécutable, qui changent
 * elles aussi à chaque version.
 */
function cleDeVersion(versionTxt, exe) {
  const propre = (s) => String(s).replace(/[^0-9A-Za-z]+/g, '').slice(0, 24);
  const champs = String(versionTxt || '').trim().split(/\s+/).filter(Boolean);
  if (champs.length >= 2) return `${propre(champs[0]).slice(0, 12)}-${propre(champs[1])}`;
  if (exe && exe.size && exe.mtimeMs) return `t${exe.size}-${Math.round(exe.mtimeMs)}`;
  return null;
}

/**
 * Faut-il passer par une copie locale ? Seulement l'application empaquetée, sous Windows, lancée
 * depuis un partage — et jamais la copie elle-même, qui porte le chemin du partage dans son
 * environnement. COMPTA_PAS_DE_COPIE la désactive (diagnostic).
 */
function doitCopier({ empaquetee, plateforme, env, surLeReseau }) {
  if (!empaquetee || plateforme !== 'win32') return false;
  if (env && (env[ENV_PARTAGE] || env.COMPTA_PAS_DE_COPIE)) return false;
  return !!surLeReseau();
}

const cible = (racine, cle) => path.join(racine, cle);
const prete = (racine, cle) => fs.existsSync(path.join(cible(racine, cle), COMPLETE));

/**
 * Copie le programme de `source` dans `racine/cle`, d'un bloc (avant que Chromium ne démarre quoi
 * que ce soit) : dans un dossier provisoire d'abord, renommé seulement une fois complet. Deux
 * lancements simultanés ne se gênent pas : le second trouve la place prise et s'en sert.
 * Rend le chemin du dossier prêt.
 */
function copier(source, racine, cle) {
  const fin = cible(racine, cle);
  if (prete(racine, cle)) return fin;
  fs.mkdirSync(racine, { recursive: true });
  const provisoire = `${fin}.partielle-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    for (const nom of fs.readdirSync(source)) {
      if (!aCopier(nom)) continue;
      fs.cpSync(path.join(source, nom), path.join(provisoire, nom), { recursive: true, force: true });
    }
    fs.writeFileSync(path.join(provisoire, COMPLETE), new Date().toISOString());
    try { fs.renameSync(provisoire, fin); } catch (e) {
      // Un autre lancement est arrivé le premier : sa copie vaut la nôtre.
      if (!prete(racine, cle)) {
        // Un reste d'une copie interrompue, sans la marque : on le remplace.
        fs.rmSync(fin, { recursive: true, force: true });
        fs.renameSync(provisoire, fin);
      }
    }
  } finally {
    try { fs.rmSync(provisoire, { recursive: true, force: true }); } catch (e) { /* déjà renommé */ }
  }
  return fin;
}

/**
 * Retire les copies des versions précédentes, et les restes de copies interrompues. Une version
 * encore ouverte se laisse : Windows refuse de renommer un dossier dont un fichier est en cours
 * d'utilisation, et c'est ce refus qu'on demande d'abord — jamais d'effacement à moitié sous une
 * application qui tourne.
 */
function nettoyer(racine, cleGardee) {
  let noms = [];
  try { noms = fs.readdirSync(racine); } catch (e) { return 0; }
  let partis = 0;
  for (const nom of noms) {
    if (nom === cleGardee) continue;
    const ici = path.join(racine, nom);
    // Une copie en cours sur un autre lancement : on n'y touche qu'une fois clairement abandonnée.
    if (nom.includes('.partielle-')) {
      let age = 0;
      try { age = Date.now() - fs.statSync(ici).mtimeMs; } catch (e) { continue; }
      if (age < 3600 * 1000) continue;
    }
    const aEffacer = `${ici}.a-effacer-${process.pid}`;
    try { fs.renameSync(ici, aEffacer); } catch (e) { continue; } // encore ouverte
    try { fs.rmSync(aEffacer, { recursive: true, force: true }); partis++; } catch (e) { /* plus tard */ }
  }
  return partis;
}

module.exports = { NE_PAS_COPIER, COMPLETE, ENV_PARTAGE, FICHIER_SERVEUR, RACINE, copieDuPoste, aCopier, cheminReseau, lecteurADemander, cleDeVersion, doitCopier, prete, copier, nettoyer };
