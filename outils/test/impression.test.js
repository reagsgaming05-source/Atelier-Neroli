// L'impression directe de l'application Windows : ce que la fenêtre
// d'impression demande devient les réglages remis au pilote.
const test = require('node:test');
const assert = require('node:assert/strict');
const { papierPour, optionsImpression, commandeProprietes } = require('../desktop/impression');

test('le papier part sous son nom quand il en a un, quelle que soit l\'orientation', () => {
  assert.equal(papierPour(209.9, 297), 'A4');
  assert.equal(papierPour(297, 209.9), 'A4');
  assert.equal(papierPour(297, 420), 'A3');
  assert.equal(papierPour(148.2, 210), 'A5');
  assert.equal(papierPour(215.9, 279.4), 'Letter');
  assert.equal(papierPour(215.9, 355.6), 'Legal');
});

test('un format sans nom part à sa taille exacte, en microns', () => {
  assert.deepEqual(papierPour(176.6, 247.1), { width: 176600, height: 247100 });
  assert.equal(papierPour(0, 297), null);
});

test('recto verso, copies, couleur et imprimante passent au pilote, toujours sans fenêtre', () => {
  const o = optionsImpression({ imprimante: 'Bureau RDC', duplex: 'longEdge', copies: 3, couleur: 'gris', paysage: false, largeurMm: 209.9, hauteurMm: 297 });
  assert.equal(o.silent, true);
  assert.equal(o.deviceName, 'Bureau RDC');
  assert.equal(o.duplexMode, 'longEdge');
  assert.equal(o.copies, 3);
  assert.equal(o.color, false);
  assert.equal(o.landscape, false);
  assert.equal(o.pageSize, 'A4');
  assert.deepEqual(o.margins, { marginType: 'none' });
});

test('un livret part en bords courts et en paysage', () => {
  const o = optionsImpression({ duplex: 'shortEdge', paysage: true, largeurMm: 297, hauteurMm: 209.9 });
  assert.equal(o.duplexMode, 'shortEdge');
  assert.equal(o.landscape, true);
  assert.equal(o.pageSize, 'A4');
  assert.equal(o.color, true);
  assert.equal(o.deviceName, undefined, 'sans choix : l\'imprimante par défaut');
});

test('une valeur inattendue retombe sur un réglage sûr', () => {
  const o = optionsImpression({ duplex: 'nimporte', copies: 500, dialogue: true });
  assert.equal(o.duplexMode, 'simplex');
  assert.equal(o.copies, 99);
  assert.equal(o.silent, true, 'jamais la fenêtre d\'impression du système');
});

test('Propriétés… ouvre les préférences du pilote de cette imprimante, par printui', () => {
  const c = commandeProprietes('Couleur 1er', ['Bureau RDC', 'Couleur 1er'], 'C:\\Windows');
  assert.equal(c.fichier, 'C:\\Windows\\System32\\rundll32.exe');
  assert.deepEqual(c.args, ['printui.dll,PrintUIEntry', '/e', '/n', 'Couleur 1er']);
  const reseau = commandeProprietes('\\\\serveur\\Etage 2', ['\\\\serveur\\Etage 2'], 'D:\\Win');
  assert.deepEqual(reseau.args.slice(-1), ['\\\\serveur\\Etage 2']);
  assert.equal(reseau.fichier, 'D:\\Win\\System32\\rundll32.exe');
});

test('Propriétés… refuse une imprimante que Windows n\'a pas listée', () => {
  const connues = ['Bureau RDC'];
  assert.equal(commandeProprietes('Autre', connues), null);
  assert.equal(commandeProprietes('Bureau RDC" /x', ['Bureau RDC" /x']), null, 'pas de guillemet qui sortirait du nom');
  assert.equal(commandeProprietes('', connues), null);
  assert.equal(commandeProprietes(null, connues), null);
});
