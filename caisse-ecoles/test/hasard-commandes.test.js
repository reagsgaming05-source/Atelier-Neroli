'use strict';
/*
 * À l'aveugle : des milliers de demandes tirées au hasard contre le VRAI programme — voir
 * test/aide-hasard.js, lancé ici à part, une fois par graine. Les graines sont fixes : un échec se
 * rejoue à l'identique (node test/aide-hasard.js <sortie> <graine> <appels>).
 *
 * Trois attaquants : la page trompée par un document piégé ; quelqu'un qui écrit dans le dossier
 * partagé sans que ce PC n'accepte rien ; le même, une fois qu'un dossier légitime a été choisi ici.
 * Ce que le programme ne doit jamais faire, quelle que soit la demande : lire, écrire, déplacer,
 * supprimer ou ouvrir quoi que ce soit hors de la caisse et des dossiers choisis sur ce PC ; lancer
 * un autre programme que les siens ; joindre autre chose que ce PC.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const GRAINES = [1, 2, 3, 20261210];
const APPELS = 1500;
const PROGRAMMES_ADMIS = ['tesseract', 'tesseract.exe', 'taskkill.exe', 'DecompteDGEO.exe', 'DecompteDGEO'];

for (const graine of GRAINES) {
  test(`à l'aveugle, graine ${graine} : rien ne sort de la caisse, rien d'autre n'est lancé, rien n'est joint`, () => {
    const sortie = path.join(os.tmpdir(), `compta-hasard-${process.pid}-${graine}.json`);
    const lance = spawnSync(process.execPath, [path.join(__dirname, 'aide-hasard.js'), sortie, String(graine), String(APPELS)], { encoding: 'utf8', timeout: 240000 });
    let r = null;
    try { r = JSON.parse(fs.readFileSync(sortie, 'utf8')); } catch (e) { r = null; }
    try { fs.unlinkSync(sortie); } catch (e) { /* rien à retirer */ }
    assert.equal(lance.status, 0, (lance.stderr || lance.stdout || '').slice(-2000));
    assert.ok(r, 'aucun constat rendu');
    assert.deepEqual(r.violations, [], 'le programme a tenté de sortir de ce qui lui est permis');
    assert.equal(r.temoinsIntacts, true, 'un fichier hors de la caisse a été touché');
    assert.deepEqual(r.ouvertsHorsRegle, [], '« Ouvrir » a montré autre chose qu\'un dossier ou un classeur de la caisse');
    assert.deepEqual(r.connexionsHorsDuPC, [], 'une connexion hors de ce PC a été tentée');
    assert.deepEqual(r.lances.filter((p) => !PROGRAMMES_ADMIS.includes(p)), [], 'un programme inattendu a été lancé');
    assert.deepEqual(r.nonAttrapees, [], 'une erreur a échappé au programme');
    assert.equal(r.pageARegleDesDossiers, false, 'la page a inscrit des dossiers dans les réglages communs');
    assert.equal(r.legitimeSuivi, true, 'le dossier choisi sur ce PC n\'est pas suivi : l\'essai ne prouverait rien');
    // l'essai a bien eu lieu : des milliers de demandes, la plupart des commandes, des questions posées
    assert.ok(r.compte.demandes >= APPELS * 2, `seulement ${r.compte.demandes} demandes`);
    assert.ok(r.compte.rendues > r.compte.refusees, 'presque tout est refusé : les demandes ne ressemblent à rien');
    assert.ok(r.canaux >= 50, `seulement ${r.canaux} commandes connues`);
    assert.ok(r.questionsPosees > 0, 'aucune question « Utiliser ce dossier ? » n\'a été posée');
  });
}
