/*
 * Lancée depuis un serveur, l'application s'ouvre depuis une copie sur le poste.
 *
 * Chromium protège chaque page dans un « bac à sable » : un processus à part,
 * aux droits réduits, qui ne peut ni lire ni écrire ailleurs que ce qu'on lui
 * passe. C'est ce qui empêche un PDF piégé de toucher au poste. Mais ce
 * processus aux droits réduits n'a pas non plus accès au réseau de la session
 * Windows : posé sur un partage (\\serveur\…, ou une lettre comme S:\), son
 * propre exécutable lui est illisible. Il ne démarre pas, Chromium réessaie
 * neuf fois et abandonne — « GPU process isn't usable. Goodbye. » — et la
 * fenêtre ne s'ouvre jamais, sans un mot.
 *
 * Retirer le bac à sable ferait démarrer l'application, au prix de ce qui
 * protège le poste. On fait l'inverse : le programme (pas les données) est
 * recopié une fois par version dans le profil Windows de la personne,
 * %LOCALAPPDATA%\BlonayPDF\programme\<version>, et lancé de là, bac à sable
 * compris. Les données, les comptes, les marqueurs et les mises à jour restent
 * ceux du partage : la copie reçoit le chemin du partage et y travaille comme
 * avant. Une nouvelle version posée sur le partage donne une nouvelle copie au
 * lancement suivant ; les anciennes sont retirées quand plus rien ne les tient.
 *
 * Ce fichier ne touche pas à Electron : il décide et il copie, et s'éprouve
 * sans Windows (voir outils/test/copie-locale.test.js).
 */
const path = require('path');
// Dans Electron, « fs » voit dans resources\app.asar un dossier, et le
// recopierait éclaté en mille fichiers : l'application copiée ne démarrerait
// pas. « original-fs » est le système de fichiers tel quel ; hors d'Electron
// (les tests), c'est le fs ordinaire.
const fs = (() => { try { return require('original-fs'); } catch (e) { return require('fs'); } })();

// Ce qui reste sur le partage : les données de chacune, les zips de mise à
// jour, et ce qu'on écrit à côté pour régler l'application. La copie lit tout
// cela sur le partage, dont elle reçoit le chemin.
const NE_PAS_COPIER = new Set(['data', 'maj', 'comptes.txt', 'donnees-par-utilisateur.txt']);
const COMPLETE = '.copie-complete';
const ENV_PARTAGE = 'BLONAY_DOSSIER_PARTAGE';

function aCopier(nom) {
  const n = String(nom).toLowerCase();
  if (NE_PAS_COPIER.has(n)) return false;
  if (/^blonaypdf.*\.zip$/i.test(n)) return false;
  if (n.startsWith('.ouvert-') || n.startsWith('.blonay-essai-')) return false;
  return true;
}

/**
 * Le nom du dossier de cette version. Le commit et la date de construction
 * quand la fiche de version est là ; sinon la taille et la date de
 * l'exécutable, qui changent elles aussi à chaque version.
 */
function cleDeVersion(version, exe) {
  const propre = (s) => String(s).replace(/[^0-9A-Za-z]+/g, '').slice(0, 24);
  if (version && version.commit && version.date) return propre(version.commit) + '-' + propre(version.date);
  if (exe && exe.size && exe.mtimeMs) return 't' + exe.size + '-' + Math.round(exe.mtimeMs);
  return null;
}

/**
 * Faut-il passer par une copie locale ? Seulement l'application empaquetée,
 * sous Windows, lancée depuis un partage — et jamais la copie elle-même, qui
 * porte le chemin du partage dans son environnement.
 */
function doitCopier({ empaquetee, plateforme, env, surLeReseau }) {
  if (!empaquetee || plateforme !== 'win32') return false;
  if (env && (env[ENV_PARTAGE] || env.BLONAY_DOSSIER_APP || env.BLONAY_PAS_DE_COPIE)) return false;
  return !!surLeReseau();
}

/**
 * La copie a été lancée pour un partage : le lanceur (demarrage.js, ou le petit
 * Ouvrir-les-PDF.exe) ne lui passe le chemin du partage que dans ce cas. Elle
 * n'a donc pas à redemander à Windows si son dossier est sur le réseau
 * (« net use », jusqu'à quelques secondes à chaque double-clic). Le dossier
 * d'essai des tests (BLONAY_DOSSIER_APP) garde la main.
 */
function lanceeDepuisUnPartage(env) {
  return !!(env && env[ENV_PARTAGE] && !env.BLONAY_DOSSIER_APP);
}

const cible = (racine, cle) => path.join(racine, cle);

// Une seule copie à la fois sur un poste. Sans cela, chaque double-clic
// pendant une copie (qui ne montre rien et prend jusqu'à une minute) en
// lançait une autre, complète, en parallèle : trois clics, trois fois 300 Mo
// tirés du serveur, un poste et un réseau saturés, l'explorateur figé, et
// l'impression que l'application ne démarre plus.
const VERROU = '.verrou';
const VERROU_PERIME = 15 * 60 * 1000; // une copie arrêtée net (poste éteint) ne bloque pas
const verrou = (racine, cle) => path.join(racine, cle + VERROU);

/** Prend la main pour copier cette version. Faux si un autre lancement copie déjà. */
function prendreLaMain(racine, cle, maintenant = Date.now()) {
  fs.mkdirSync(racine, { recursive: true });
  const v = verrou(racine, cle);
  for (let essai = 0; essai < 2; essai++) {
    try { fs.mkdirSync(v); return true; } // atomique : un seul y arrive
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let age = 0;
      try { age = maintenant - fs.statSync(v).mtimeMs; } catch (e2) { continue; } // vient de partir
      if (age < VERROU_PERIME) return false;
      try { fs.rmSync(v, { recursive: true, force: true }); } catch (e2) { return false; }
    }
  }
  return false;
}
function rendreLaMain(racine, cle) {
  try { fs.rmSync(verrou(racine, cle), { recursive: true, force: true }); } catch (e) { /* déjà rendu */ }
}
const copieEnCours = (racine, cle) => fs.existsSync(verrou(racine, cle));

const dormir = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/**
 * Attend la copie qu'un autre lancement est en train de faire. Rend vrai
 * quand elle est prête, faux si elle a été abandonnée (plus de verrou, pas de
 * copie complète) ou trop longue : on la reprend alors soi-même.
 */
function attendreLaCopie(racine, cle, { delaiMax = VERROU_PERIME, pas = 500 } = {}) {
  const fin = Date.now() + delaiMax;
  while (Date.now() < fin) {
    if (prete(racine, cle)) return true;
    if (!copieEnCours(racine, cle)) return prete(racine, cle);
    dormir(pas);
  }
  return prete(racine, cle);
}
const prete = (racine, cle) => fs.existsSync(path.join(cible(racine, cle), COMPLETE));

/**
 * Copie le programme de `source` dans `racine/cle`, d'un bloc et sans attendre
 * (avant que Chromium ne démarre quoi que ce soit) : dans un dossier
 * provisoire d'abord, renommé seulement une fois complet. Deux lancements
 * simultanés ne se gênent pas : le second trouve la place prise et s'en sert.
 * Rend le chemin du dossier prêt.
 */
function copier(source, racine, cle) {
  const fin = cible(racine, cle);
  if (prete(racine, cle)) return fin;
  fs.mkdirSync(racine, { recursive: true });
  const provisoire = fin + '.partielle-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  try {
    for (const nom of fs.readdirSync(source)) {
      if (!aCopier(nom)) continue;
      fs.cpSync(path.join(source, nom), path.join(provisoire, nom), { recursive: true, force: true });
    }
    fs.writeFileSync(path.join(provisoire, COMPLETE), new Date().toISOString());
    try { fs.renameSync(provisoire, fin); }
    catch (e) {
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
 * Retire les copies des versions précédentes, et les restes de copies
 * interrompues. Une version encore ouverte se laisse : Windows refuse de
 * renommer un dossier dont un fichier est en cours d'utilisation, et c'est ce
 * refus qu'on demande d'abord — jamais d'effacement à moitié sous une
 * application qui tourne.
 */
function nettoyer(racine, cleGardee) {
  let noms = [];
  try { noms = fs.readdirSync(racine); } catch (e) { return 0; }
  let partis = 0;
  for (const nom of noms) {
    if (nom === cleGardee) continue;
    const ici = path.join(racine, nom);
    // Une copie en cours sur un autre lancement : on n'y touche qu'une fois
    // clairement abandonnée.
    if (nom.includes('.partielle-') || nom.endsWith(VERROU)) {
      let age = 0;
      try { age = Date.now() - fs.statSync(ici).mtimeMs; } catch (e) { continue; }
      if (age < 3600 * 1000) continue;
    }
    const aEffacer = ici + '.a-effacer-' + process.pid;
    try { fs.renameSync(ici, aEffacer); } catch (e) { continue; } // encore ouverte
    try { fs.rmSync(aEffacer, { recursive: true, force: true }); partis++; } catch (e) { /* plus tard */ }
  }
  return partis;
}

module.exports = { NE_PAS_COPIER, COMPLETE, ENV_PARTAGE, VERROU, prendreLaMain, rendreLaMain, copieEnCours, attendreLaCopie, aCopier, cleDeVersion, doitCopier, lanceeDepuisUnPartage, prete, copier, nettoyer };
