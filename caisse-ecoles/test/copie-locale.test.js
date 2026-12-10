'use strict';
/*
 * Lancé depuis le serveur, Compta Blonay se recopie sur le poste et s'ouvre de là (voir
 * desktop/copie-locale.js) : la décision et la copie, sans Windows ni Electron.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const C = require('../desktop/copie-locale.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'copie-locale-'));
const ecrire = (f, contenu) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, contenu); };

test('un chemin \\\\SERVEUR\\… est sur le réseau, un disque local non', () => {
  assert.equal(C.cheminReseau('\\\\SERVEUR\\Partage\\ComptaBlonay'), true);
  assert.equal(C.cheminReseau('\\\\?\\UNC\\SERVEUR\\Partage'), true);
  assert.equal(C.cheminReseau('//serveur/partage/ComptaBlonay'), true);
  assert.equal(C.cheminReseau('\\\\?\\C:\\Programmes'), false);
  assert.equal(C.cheminReseau('C:\\Users\\caisse\\ComptaBlonay'), false);
  assert.equal(C.cheminReseau(''), false);
});

test('une lettre de lecteur se fait confirmer par Windows, sauf celle du disque système', () => {
  assert.equal(C.lecteurADemander('S:\\Compta\\ComptaBlonay', 'C:'), 'S');
  assert.equal(C.lecteurADemander('z:/ComptaBlonay', 'C:'), 'Z');
  assert.equal(C.lecteurADemander('C:\\ComptaBlonay', 'C:'), null);
  assert.equal(C.lecteurADemander('\\\\SERVEUR\\Partage', 'C:'), null);
});

test('une version = un dossier : le commit et le n° de construction de version.txt', () => {
  assert.equal(C.cleDeVersion('40e045c94520e74fe35e1d54516ff623f7351440 47332379789 2026-12-04T12:16:16Z\r\n'), '40e045c94520-47332379789');
  assert.equal(C.cleDeVersion('', { size: 1234, mtimeMs: 99.6 }), 't1234-100');
  assert.equal(C.cleDeVersion(null, null), null);
});

test('on ne passe par une copie que pour le programme empaqueté, sous Windows, lancé depuis le réseau', () => {
  const oui = () => true;
  assert.equal(C.doitCopier({ empaquetee: true, plateforme: 'win32', env: {}, surLeReseau: oui }), true);
  assert.equal(C.doitCopier({ empaquetee: true, plateforme: 'win32', env: {}, surLeReseau: () => false }), false);
  assert.equal(C.doitCopier({ empaquetee: false, plateforme: 'win32', env: {}, surLeReseau: oui }), false);
  assert.equal(C.doitCopier({ empaquetee: true, plateforme: 'linux', env: {}, surLeReseau: oui }), false);
  // la copie elle-même ne se recopie pas
  assert.equal(C.doitCopier({ empaquetee: true, plateforme: 'win32', env: { [C.ENV_PARTAGE]: '\\\\S\\P' }, surLeReseau: oui }), false);
  assert.equal(C.doitCopier({ empaquetee: true, plateforme: 'win32', env: { COMPTA_PAS_DE_COPIE: '1' }, surLeReseau: oui }), false);
});

test('la copie prend le programme, pas la caisse ni les réglages du serveur', () => {
  const src = tmp(); const racine = tmp();
  ecrire(path.join(src, 'ComptaBlonay.exe'), 'EXE');
  ecrire(path.join(src, 'resources', 'app.asar'), 'ASAR');
  ecrire(path.join(src, 'decompte', 'DecompteDGEO.exe'), 'DGEO');
  ecrire(path.join(src, 'version.txt'), 'abc 1 2026');
  ecrire(path.join(src, 'data', 'caisse', '2026', 'registre.json'), '{}');
  ecrire(path.join(src, 'donnees.txt'), '\\\\SERVEUR\\Partage\\ComptaBlonay-donnees');
  ecrire(path.join(src, 'Installation sur plusieurs PC', 'lanceur.cmd'), '@echo off');
  ecrire(path.join(src, 'ComptaBlonay-windows.zip'), 'ZIP');
  const fin = C.copier(src, racine, 'abc-1');
  assert.equal(fin, path.join(racine, 'abc-1'));
  assert.ok(C.prete(racine, 'abc-1'));
  assert.equal(fs.readFileSync(path.join(fin, 'resources', 'app.asar'), 'utf8'), 'ASAR');
  assert.ok(fs.existsSync(path.join(fin, 'decompte', 'DecompteDGEO.exe')));
  for (const absent of ['data', 'donnees.txt', 'Installation sur plusieurs PC', 'ComptaBlonay-windows.zip']) {
    assert.ok(!fs.existsSync(path.join(fin, absent)), `${absent} ne doit pas être recopié`);
  }
  // seconde ouverture : la copie sert telle quelle
  const marque = fs.statSync(path.join(fin, C.COMPLETE)).mtimeMs;
  fs.writeFileSync(path.join(src, 'ComptaBlonay.exe'), 'AUTRE');
  assert.equal(C.copier(src, racine, 'abc-1'), fin);
  assert.equal(fs.statSync(path.join(fin, C.COMPLETE)).mtimeMs, marque);
  assert.equal(fs.readFileSync(path.join(fin, 'ComptaBlonay.exe'), 'utf8'), 'EXE');
  assert.deepEqual(fs.readdirSync(racine), ['abc-1'], 'pas de dossier provisoire laissé derrière');
});

test('une copie interrompue (sans sa marque) est refaite', () => {
  const src = tmp(); const racine = tmp();
  ecrire(path.join(src, 'ComptaBlonay.exe'), 'EXE');
  ecrire(path.join(racine, 'abc-1', 'ComptaBlonay.exe'), 'À MOITIÉ');
  const fin = C.copier(src, racine, 'abc-1');
  assert.ok(C.prete(racine, 'abc-1'));
  assert.equal(fs.readFileSync(path.join(fin, 'ComptaBlonay.exe'), 'utf8'), 'EXE');
});

test('les versions précédentes partent, la version gardée et une copie en cours restent', () => {
  const racine = tmp();
  for (const d of ['ancienne-1', 'actuelle-2']) ecrire(path.join(racine, d, C.COMPLETE), 'x');
  const enCours = path.join(racine, 'actuelle-3.partielle-1-2-abc');
  const abandonnee = path.join(racine, 'vieille-0.partielle-1-2-def');
  ecrire(path.join(enCours, 'f'), 'x');
  ecrire(path.join(abandonnee, 'f'), 'x');
  const ilYaDeuxHeures = (Date.now() - 2 * 3600 * 1000) / 1000;
  fs.utimesSync(abandonnee, ilYaDeuxHeures, ilYaDeuxHeures);
  assert.equal(C.nettoyer(racine, 'actuelle-2'), 2);
  assert.deepEqual(fs.readdirSync(racine).sort(), ['actuelle-2', 'actuelle-3.partielle-1-2-abc']);
});

test('« serveur.txt » : écrit par le programme dans sa copie du poste, jamais repris du serveur', () => {
  // posé sur le serveur, il ne descend pas sur les postes…
  assert.equal(C.aCopier('serveur.txt'), false);
  assert.equal(C.aCopier('Serveur.TXT'), false);
  // … et il n'est cru que dans la copie que demarrage.js pose sur le poste
  const LOCAL = 'C:\\Users\\x\\AppData\\Local';
  assert.equal(C.copieDuPoste(`${LOCAL}\\ComptaBlonay-programme\\2a85c9d`, LOCAL, true), true);
  assert.equal(C.copieDuPoste('c:\\users\\X\\appdata\\local\\comptablonay-programme\\2a85c9d\\', LOCAL, true), true, 'sans casse, comme Windows');
  for (const p of [`${LOCAL}\\ComptaBlonay`, `${LOCAL}\\ComptaBlonay-programme`, `${LOCAL}\\ComptaBlonay-programme-bis\\v`, `${LOCAL}\\ComptaBlonay-programme\\..\\ComptaBlonay`,
    '\\\\SRV\\Partage\\ComptaBlonay', 'D:\\ComptaBlonay-programme\\v', '', null]) assert.equal(C.copieDuPoste(p, LOCAL, true), false, String(p));
  assert.equal(C.copieDuPoste(`${LOCAL}\\ComptaBlonay-programme\\v`, '', true), false, 'sans dossier du poste connu, rien n\'est cru');
  assert.equal(C.copieDuPoste('/home/x/AppData/Local/ComptaBlonay-programme/v', '/home/x/AppData/Local', false), true);
  // le lanceur de l'installation par poste ne le recopie pas non plus, et le retire s'il y est
  const lanceur = fs.readFileSync(path.join(__dirname, '..', 'desktop', 'build', 'lanceur.cmd'), 'utf8');
  assert.match(lanceur, /robocopy [^\r\n]*"!SERVEUR!\\serveur\.txt" "!ICI!\\serveur\.txt"/);
  assert.match(lanceur, /if exist "!ICI!\\serveur\.txt" del /);
  // et le programme ne le lit que là (main.js)
  const main = fs.readFileSync(path.join(__dirname, '..', 'desktop', 'main.js'), 'utf8');
  assert.match(main, /copieDuPoste\(PORTABLE_DIR, [^)]*\)\) return null;\s*\n\s*try \{ return fs\.readFileSync\(path\.join\(PORTABLE_DIR, 'serveur\.txt'\)/);
});
