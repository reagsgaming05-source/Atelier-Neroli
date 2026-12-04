// Lancée depuis un serveur, l'application s'ouvre depuis une copie sur le poste :
// sans elle, le bac à sable de Chromium ne démarre pas depuis un partage, et la
// fenêtre ne s'ouvre jamais. Ici, la décision et la copie, sans Windows. Le
// lancement réel depuis un partage SMB est joué par la CI Windows.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { aCopier, cleDeVersion, doitCopier, prete, copier, nettoyer, COMPLETE, ENV_PARTAGE } = require('../desktop/copie-locale.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'blonay-copie-'));
const poser = (d, nom, contenu) => { const c = path.join(d, nom); fs.mkdirSync(path.dirname(c), { recursive: true }); fs.writeFileSync(c, contenu); return c; };
const VERSION = { commit: 'abc1234', date: '2026-12-04T08:00:00.000Z' };

test('la copie n\'a lieu que pour l\'application empaquetée, sous Windows, lancée depuis un partage', () => {
  const reseau = () => true;
  const local = () => false;
  assert.equal(doitCopier({ empaquetee: true, plateforme: 'win32', env: {}, surLeReseau: reseau }), true);
  assert.equal(doitCopier({ empaquetee: true, plateforme: 'win32', env: {}, surLeReseau: local }), false, 'sur le poste : on ouvre directement');
  assert.equal(doitCopier({ empaquetee: false, plateforme: 'win32', env: {}, surLeReseau: reseau }), false, 'depuis les sources');
  assert.equal(doitCopier({ empaquetee: true, plateforme: 'linux', env: {}, surLeReseau: reseau }), false);
  assert.equal(doitCopier({ empaquetee: true, plateforme: 'win32', env: { [ENV_PARTAGE]: '\\\\serveur\\app' }, surLeReseau: reseau }), false,
    'la copie elle-même ne se recopie pas : sinon elle se relancerait sans fin');
});

test('les données, les zips et les réglages du partage restent sur le partage', () => {
  ['data', 'maj', 'comptes.txt', 'donnees-par-utilisateur.txt', 'BlonayPDF-windows.zip', 'blonaypdf-windows (1).zip', '.ouvert-123.json']
    .forEach((n) => assert.equal(aCopier(n), false, n));
  ['BlonayPDF.exe', 'resources', 'ffmpeg.dll', 'v8_context_snapshot.bin', 'version.json', 'Mettre-a-jour.cmd', 'locales']
    .forEach((n) => assert.equal(aCopier(n), true, n));
});

test('chaque version a son dossier, et le même nom deux fois de suite', () => {
  assert.equal(cleDeVersion(VERSION), 'abc1234-20261204T080000000Z');
  assert.equal(cleDeVersion(VERSION), cleDeVersion({ ...VERSION }));
  assert.notEqual(cleDeVersion(VERSION), cleDeVersion({ ...VERSION, commit: 'def5678' }));
  assert.equal(cleDeVersion(null, { size: 100, mtimeMs: 1234.6 }), 't100-1235', 'sans fiche : la taille et la date de l\'exécutable');
  assert.equal(cleDeVersion({ commit: '../../x', date: 'a\\b' }), 'x-ab', 'aucun caractère qui sortirait du dossier');
  assert.equal(cleDeVersion(null, null), null);
});

test('le programme est copié entier, sans les données, et une seule fois', async () => {
  const serveur = tmp();
  poser(serveur, 'BlonayPDF.exe', 'MZ');
  poser(serveur, 'resources/app.asar', 'ASAR');
  poser(serveur, 'version.json', JSON.stringify(VERSION));
  poser(serveur, 'data/Marie Dupont/signature.json', 'SECRET');
  poser(serveur, 'BlonayPDF-windows.zip', 'ZIP');
  poser(serveur, 'comptes.txt', 'Marie Dupont');
  const racine = path.join(tmp(), 'programme');
  const cle = cleDeVersion(VERSION);
  assert.equal(prete(racine, cle), false);
  const d = await copier(serveur, racine, cle);
  assert.equal(d, path.join(racine, cle));
  assert.equal(fs.readFileSync(path.join(d, 'BlonayPDF.exe'), 'utf8'), 'MZ');
  assert.equal(fs.readFileSync(path.join(d, 'resources', 'app.asar'), 'utf8'), 'ASAR');
  assert.equal(fs.existsSync(path.join(d, 'data')), false, 'les données restent sur le serveur');
  assert.equal(fs.existsSync(path.join(d, 'BlonayPDF-windows.zip')), false);
  assert.equal(fs.existsSync(path.join(d, 'comptes.txt')), false);
  assert.equal(prete(racine, cle), true);
  assert.deepEqual(fs.readdirSync(racine), [cle], 'aucun dossier provisoire ne traîne');
  // Une seconde fois : rien n'est recopié.
  fs.writeFileSync(path.join(serveur, 'BlonayPDF.exe'), 'CHANGÉ SANS CHANGER DE VERSION');
  await copier(serveur, racine, cle);
  assert.equal(fs.readFileSync(path.join(d, 'BlonayPDF.exe'), 'utf8'), 'MZ');
});

test('une copie interrompue ne compte pas : elle est refaite', async () => {
  const serveur = tmp();
  poser(serveur, 'BlonayPDF.exe', 'MZ');
  poser(serveur, 'resources/app.asar', 'ASAR');
  const racine = path.join(tmp(), 'programme');
  // Un reste sans la marque de fin : le poste s'est éteint pendant la copie.
  poser(racine, 'v1/BlonayPDF.exe', 'MOITIÉ');
  assert.equal(prete(racine, 'v1'), false);
  const d = await copier(serveur, racine, 'v1');
  assert.equal(fs.readFileSync(path.join(d, 'BlonayPDF.exe'), 'utf8'), 'MZ');
  assert.equal(fs.existsSync(path.join(d, 'resources', 'app.asar')), true);
  assert.equal(fs.existsSync(path.join(d, COMPLETE)), true);
});

test('deux lancements en même temps donnent une seule copie, complète', async () => {
  const serveur = tmp();
  poser(serveur, 'BlonayPDF.exe', 'MZ');
  for (let i = 0; i < 30; i++) poser(serveur, 'locales/l' + i + '.pak', 'x'.repeat(1000));
  const racine = path.join(tmp(), 'programme');
  const [a, b] = await Promise.all([copier(serveur, racine, 'v1'), copier(serveur, racine, 'v1')]);
  assert.equal(a, b);
  assert.equal(fs.readdirSync(path.join(a, 'locales')).length, 30);
  assert.deepEqual(fs.readdirSync(racine), ['v1']);
});

test('les copies des versions précédentes sont retirées, pas celle d\'aujourd\'hui', () => {
  const racine = tmp();
  poser(racine, 'ancienne/BlonayPDF.exe', 'MZ');
  poser(racine, 'actuelle/BlonayPDF.exe', 'MZ');
  const enCours = poser(racine, 'actuelle.partielle-99-1/BlonayPDF.exe', 'MZ');
  assert.equal(nettoyer(racine, 'actuelle'), 1);
  assert.deepEqual(fs.readdirSync(racine).sort(), ['actuelle', 'actuelle.partielle-99-1'],
    'une copie en cours sur un autre lancement n\'est pas touchée');
  assert.ok(fs.existsSync(enCours));
  assert.equal(nettoyer(path.join(racine, 'absent'), 'x'), 0);
});
