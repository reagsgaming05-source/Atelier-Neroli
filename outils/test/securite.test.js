// Un PDF reçu par courriel ne doit jamais pouvoir agir sur le poste.
//
// Deux barrières, chacune tenue par un test :
// 1. la page ne compile jamais de code tiré d'un PDF : chaque appel à pdf.js
//    porte isEvalSupported: false, et la règle de sécurité des pages hors
//    ligne interdit eval ;
// 2. « Enregistrer » ne réécrit qu'un PDF que l'application a elle-même
//    ouvert ou enregistré, quoi que la page lui demande.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { SOURCE } = require('./aide');
const { registre, refusEcriture } = require('../desktop/ecriture-permise');

test('chaque ouverture par pdf.js interdit la compilation de code', () => {
  const appels = SOURCE.split('getDocument(').slice(1).map((s) => s.slice(0, s.indexOf('.promise')));
  assert.ok(appels.length >= 3, 'les appels à pdf.js sont trouvés (' + appels.length + ')');
  for (const a of appels) assert.match(a, /isEvalSupported: false/, 'getDocument(' + a);
});

test('la règle de sécurité des pages construites n\'autorise pas eval', () => {
  const build = fs.readFileSync(path.join(__dirname, '..', 'build.js'), 'utf8');
  const regle = build.slice(build.indexOf('const csp ='), build.indexOf("+ '\">\\n';"));
  assert.match(regle, /script-src/, 'la règle est trouvée');
  assert.doesNotMatch(regle, /(^|[^-])unsafe-eval/, 'pas de unsafe-eval (wasm-unsafe-eval, lui, ne permet que le moteur OCR)');
  assert.doesNotMatch(build, /(^|[^-])unsafe-eval/, 'unsafe-eval n\'apparaît nulle part dans build.js');
});

// ------------------------------------------------- où Enregistrer peut écrire
const W = 'C:\\Users\\secretariat\\Documents\\';
const surWindows = (connus, recents = [], presents = null) => {
  const r = registre(true);
  connus.forEach((c) => r.retenir(c));
  const existe = presents ? (c) => presents.includes(c) : () => true;
  return (c) => refusEcriture(c, { connu: r.connait, recents, existe, windows: true });
};

test('un PDF ouvert se réenregistre sur place', () => {
  assert.equal(surWindows([W + 'preavis.pdf'])(W + 'preavis.pdf'), '');
});

test('la casse et les détours du chemin ne trompent pas le registre', () => {
  const ecrire = surWindows([W + 'Preavis.pdf']);
  assert.equal(ecrire('c:\\users\\SECRETARIAT\\Documents\\preavis.PDF'), '');
  assert.equal(ecrire(W + 'brouillons\\..\\Preavis.pdf'), '');
});

test('un fichier jamais ouvert est refusé', () => {
  assert.match(surWindows([W + 'preavis.pdf'])(W + 'autre.pdf'), /pas été ouvert/);
});

test('le dossier Démarrage est refusé, quel que soit le nom', () => {
  const ecrire = surWindows([W + 'preavis.pdf']);
  const demarrage = 'C:\\Users\\secretariat\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\';
  assert.notEqual(ecrire(demarrage + 'x.cmd'), '');
  assert.notEqual(ecrire(demarrage + 'x.pdf'), '');
});

test('seul un PDF s\'écrit, même parmi les fichiers ouverts', () => {
  // Une image ouverte comme page ne se réécrit pas en place.
  assert.match(surWindows([W + 'scan.png'])(W + 'scan.png'), /seul un PDF/);
});

test('un chemin relatif ou vide est refusé', () => {
  const ecrire = surWindows([W + 'preavis.pdf']);
  assert.equal(ecrire('preavis.pdf'), 'chemin invalide');
  assert.equal(ecrire(''), 'chemin invalide');
  assert.equal(ecrire(42), 'chemin invalide');
  assert.equal(ecrire(W + 'preavis.pdf\0.cmd'), 'chemin invalide');
});

test('un fichier disparu demande « Enregistrer sous »', () => {
  assert.match(surWindows([W + 'preavis.pdf'], [], [])(W + 'preavis.pdf'), /Enregistrer sous/);
});

test('un document récupéré après plantage se réenregistre via les récents', () => {
  // Au relancement, le registre est vide : seule la liste des récents le connaît.
  assert.equal(surWindows([], [W + 'preavis.pdf'])(W + 'preavis.pdf'), '');
});

test('sous Linux, la casse compte', () => {
  const r = registre(false);
  r.retenir('/home/essai/a.pdf');
  const ecrire = (c) => refusEcriture(c, { connu: r.connait, existe: () => true, windows: false });
  assert.equal(ecrire('/home/essai/a.pdf'), '');
  assert.notEqual(ecrire('/home/essai/A.pdf'), '');
});
