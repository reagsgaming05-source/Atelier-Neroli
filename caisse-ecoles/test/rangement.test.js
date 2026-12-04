'use strict';
/*
 * Où ranger les scans de la caisse (desktop/rangement.js) : les quatre dossiers choisis, ceux par
 * défaut, et le nom de la pile complète dans « Caisse commune ».
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const RG = require('../desktop/rangement.js');
const S = require('../desktop/decomptes-signes.js');
const fs = require('fs');
const os = require('os');

const DONNEES = path.join(path.sep, 'serveur', 'ComptaBlonay-donnees');

test('sans choix, chaque dossier a sa place dans les données de la caisse', () => {
  assert.deepEqual(RG.dossier({}, DONNEES, 'caisseCommune'), { chemin: path.join(DONNEES, 'Caisse commune'), choisi: false });
  assert.equal(RG.dossier(null, DONNEES, 'aFaireCamp').chemin, path.join(DONNEES, 'Décomptes', 'À faire', 'Camp'));
  assert.equal(RG.dossier(null, DONNEES, 'aFaireCourse').chemin, path.join(DONNEES, 'Décomptes', 'À faire', "Course d'école"));
  assert.equal(RG.dossier(null, DONNEES, 'faits', 2026).chemin, path.join(DONNEES, 'Décomptes', '2026'));
  assert.equal(RG.dossier({}, DONNEES, 'ailleurs'), null);
});

test('un dossier choisi vaut pour tous ; celui des décomptes faits, pour son année', () => {
  let r = RG.avecChoix({}, 'caisseCommune', null, '\\\\SRV\\Caisse\\Caisse commune');
  r = RG.avecChoix(r, 'faits', 2026, '\\\\SRV\\Caisse\\Décomptes 2026');
  r = RG.avecChoix(r, 'aFaireCamp', 2026, '\\\\SRV\\Caisse\\Décompte à faire camp');
  assert.deepEqual(RG.dossier(r, DONNEES, 'caisseCommune'), { chemin: '\\\\SRV\\Caisse\\Caisse commune', choisi: true });
  assert.deepEqual(RG.dossier(r, DONNEES, 'faits', 2026), { chemin: '\\\\SRV\\Caisse\\Décomptes 2026', choisi: true });
  assert.equal(RG.dossier(r, DONNEES, 'faits', 2027).choisi, false, 'une autre année a son propre dossier');
  assert.equal(RG.dossier(r, DONNEES, 'aFaireCamp').chemin, '\\\\SRV\\Caisse\\Décompte à faire camp');
  assert.equal(RG.dossier(r, DONNEES, 'aFaireCourse').choisi, false);
});

test('la pile complète s\'appelle « PCE premier-dernier »', () => {
  assert.equal(RG.nomPce([1, 2, 3, 100, 57]), 'PCE 1-100.pdf');
  assert.equal(RG.nomPce([101, 148, '120']), 'PCE 101-148.pdf');
  assert.equal(RG.nomPce([12]), 'PCE 12.pdf');
  assert.equal(RG.nomPce([]), null);
  assert.equal(RG.nomPce([null, 'x', 0, -3]), null);
});

test('on n\'écrase jamais une pile déjà rangée', () => {
  const pris = new Set([path.join('d', 'PCE 1-100.pdf'), path.join('d', 'PCE 1-100 (2).pdf')]);
  assert.equal(RG.nomLibre('d', 'PCE 1-100.pdf', (f) => pris.has(f)), 'PCE 1-100 (3).pdf');
  assert.equal(RG.nomLibre('d', 'PCE 5-9.pdf', (f) => pris.has(f)), 'PCE 5-9.pdf');
});

test('Décompte DGEO ne voit que les scans des deux dossiers « à faire », et rien d\'autre', () => {
  const racine = fs.mkdtempSync(path.join(os.tmpdir(), 'signes-'));
  const camp = path.join(racine, 'camp'); const course = path.join(racine, 'course');
  fs.mkdirSync(camp); fs.mkdirSync(course);
  fs.writeFileSync(path.join(camp, '012 Camp 9S Leysin.pdf'), '%PDF');
  fs.writeFileSync(path.join(course, '003 Course 5P-3.pdf'), '%PDF');
  fs.writeFileSync(path.join(course, 'notes.txt'), 'pas un PDF');
  fs.writeFileSync(path.join(racine, 'secret.pdf'), '%PDF');
  const dossiers = { Camp: camp, "Course d'école": course };
  assert.deepEqual(S.lister(dossiers).map((x) => [x.genre, x.type, x.nom]), [
    ["Course d'école", 'course', '003 Course 5P-3.pdf'],
    ['Camp', 'camp', '012 Camp 9S Leysin.pdf'],
  ]);
  assert.equal(S.chemin(dossiers, 'Camp', '012 Camp 9S Leysin.pdf'), path.join(camp, '012 Camp 9S Leysin.pdf'));
  for (const [genre, nom] of [['Camp', '../secret.pdf'], ['Camp', '..\\secret.pdf'], ['Ailleurs', 'x.pdf'], ['Camp', 'absent.pdf'], ["Course d'école", 'notes.txt']]) {
    assert.equal(S.chemin(dossiers, genre, nom), null, `${genre} / ${nom} ne doit rien désigner`);
  }
  assert.deepEqual(S.lister({ Camp: path.join(racine, 'pas-encore-cree') }), []);
});
