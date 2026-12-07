'use strict';
/*
 * Compta Blonay ne sort pas du PC (desktop/hors-ligne.js) : le correcteur d'orthographe ne va
 * plus chercher son dictionnaire chez Google, et toute adresse hors du PC est refusée.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const H = require('../desktop/hors-ligne.js');

test('les adresses du PC passent : fichiers, pages de l\'application, serveurs locaux', () => {
  for (const u of [
    'file:///C:/ComptaBlonay/resources/app.asar/app/Caisse-ecoles.html',
    'data:text/html;charset=utf-8,%3Cp%3E',
    'blob:file:///2f1c-…',
    'about:blank',
    'http://127.0.0.1:53211/api/dossiers',
    'http://localhost:8000/',
    'http://[::1]:8000/',
  ]) assert.equal(H.resteSurLePC(u), true, u);
});

test('ce qui quitterait le PC est refusé, le dictionnaire de Google le premier', () => {
  for (const u of [
    'https://redirector.gvt1.com/edgedl/chrome/dict/fr-fr-3-0.bdic',
    'https://cdn.jsdelivr.net/npm/tesseract.js-core',
    'http://relancer.compta-blonay.invalid/',
    'http://127.0.0.1.exemple.ch/',
    'ws://serveur-ecole:8080/',
    'adresse illisible',
  ]) assert.equal(H.resteSurLePC(u), false, u);
});

test('le correcteur est éteint, sans langue, et ses dictionnaires ne mènent nulle part', () => {
  const vu = {};
  const session = {
    setSpellCheckerEnabled: (v) => { vu.actif = v; },
    setSpellCheckerDictionaryDownloadURL: (u) => { vu.adresse = u; },
    setSpellCheckerLanguages: (l) => { vu.langues = l; },
  };
  const lignes = [];
  const refuser = H.couperInternet(session, (l) => lignes.push(l));
  assert.equal(vu.actif, false);
  assert.deepEqual(vu.langues, []);
  assert.match(new URL(vu.adresse).hostname, /\.invalid$/);
  assert.equal(refuser({ url: 'https://redirector.gvt1.com/edgedl/chrome/dict/fr-fr-3-0.bdic' }), true);
  assert.equal(refuser({ url: 'https://redirector.gvt1.com/autre' }), true);
  assert.equal(refuser({ url: 'http://127.0.0.1:4000/' }), false);
  assert.deepEqual(lignes, ['connexion vers redirector.gvt1.com refusée : Compta Blonay ne sort pas du PC'], 'une ligne par adresse, pas une par requête');
});

test('chaque fenêtre de l\'application a le correcteur éteint, et la garde est posée avant toute fenêtre', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'desktop', 'main.js'), 'utf8');
  const fenetres = main.match(/new (BrowserWindow|WebContentsView)\(/g) || [];
  const reglages = main.match(/spellcheck: false/g) || [];
  // caissePreferences, fenêtre principale, Décompte DGEO, fenêtre de document, fenêtre d'attente
  assert.ok(fenetres.length >= 3);
  assert.ok(reglages.length >= fenetres.length + 1, `${reglages.length} « spellcheck: false » pour ${fenetres.length} fenêtres et la fenêtre de document`);
  const pret = main.indexOf('app.whenReady().then(');
  assert.ok(pret > 0);
  const debut = main.slice(pret, main.indexOf('\n', main.indexOf('\n', pret) + 1));
  assert.match(debut, /gardeHorsLigne\(\);/, 'la garde est la première chose faite au démarrage');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'desktop', 'package.json'), 'utf8'), /"hors-ligne\.js"/, 'hors-ligne.js est empaqueté');
});
