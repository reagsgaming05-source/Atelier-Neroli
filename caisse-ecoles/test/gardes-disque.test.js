'use strict';
/*
 * Ce qu'une page trompée par un document piégé, ou un fichier falsifié sur le partage, ne peuvent
 * pas faire toucher au disque. On charge le VRAI programme (desktop/main.js) avec un faux module
 * « electron » — test/aide-commandes.js, lancé à part — et on lui fait subir chaque tentative.
 *
 * Ces cas viennent d'une relecture de sécurité : chacun a fonctionné avant d'être fermé.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const sortie = path.join(os.tmpdir(), `compta-gardes-${process.pid}.json`);
const lance = spawnSync(process.execPath, [path.join(__dirname, 'aide-commandes.js'), sortie], { encoding: 'utf8', timeout: 60000 });
let r = null;
try { r = JSON.parse(fs.readFileSync(sortie, 'utf8')); } catch (e) { r = null; }
try { fs.unlinkSync(sortie); } catch (e) { /* rien à retirer */ }
const refuse = (x) => typeof x === 'string' && /^REFUS: /.test(x);

test('le programme se charge et répond aux commandes de la page', () => {
  assert.equal(lance.status, 0, lance.stderr || lance.stdout);
  assert.ok(r, 'aucun constat rendu');
});

test('la page ne règle aucun dossier : ni par « réglages », ni par la veille', () => {
  assert.equal(r.pageRegleDesDossiers.rangement, null);
  assert.deepEqual(r.pageRegleDesDossiers.scanDossiers, []);
  assert.equal(r.pageRegleDesDossiers.intervalle, 5000, 'la page ne règle pas le rythme de la veille');
  assert.equal(r.pageRegleLaCase, false, 'la seule chose qu\'elle règle ici : la case « retirer la première page »');
});

test('un dossier écrit dans les réglages partagés n\'est pas suivi tant qu\'il n\'est pas accepté sur ce PC', () => {
  const p = r.partageFalsifie;
  assert.deepEqual(p.rangementSuivi, [], 'un dossier hors de la caisse est suivi');
  assert.equal(p.propose, 3, 'les trois dossiers sont proposés à la personne, pas suivis');
  assert.deepEqual(p.veille, [], 'la veille lirait (et déplacerait) les PDF d\'un dossier jamais accepté ici');
  assert.equal(p.intervalle, 2000, 'un intervalle d\'une milliseconde est ramené à sa borne');
  assert.deepEqual(p.pileRangee, { dedans: true, nom: 'PCE 1-3.pdf' }, 'la pile est rangée dans les données de la caisse');
  assert.equal(p.decomptePose, true);
  assert.deepEqual(p.ecritAilleurs, [], 'rien n\'est écrit hors de la caisse');
  assert.equal(r.suivi.dossierPropose, true, 'le fichier de suivi dit qu\'un dossier attend d\'être confirmé');
});

test('ranger : un PDF, dans un dossier « à faire », et rien d\'autre', () => {
  for (const k of ['programme', 'raccourci', 'desktopIni', 'autreDossier', 'cleInconnue']) assert.ok(refuse(r.ranger[k]), `${k} : ${r.ranger[k]}`);
  assert.equal(r.ranger.cheminDansLeNomDedans, true, 'un chemin glissé dans le nom ne sort pas du dossier');
});

test('déplacer : d\'un « à faire » vers les décomptes faits, un fichier ordinaire', () => {
  for (const k of ['sensInterdit', 'versAFaire', 'unProgramme']) assert.ok(refuse(r.deplacer[k]), `${k} : ${JSON.stringify(r.deplacer[k])}`);
  assert.deepEqual(r.deplacer.unDossier, { deplace: false, raison: 'absent' }, 'un dossier entier a été déplacé');
  assert.deepEqual(r.deplacer.unLien, { deplace: false, raison: 'absent' }, 'un lien a été suivi');
  assert.equal(r.deplacer.dossierIntact, true);
  assert.equal(r.deplacer.confidentielIntact, true);
  assert.equal(r.deplacer.pdfDedans, true, 'le vrai décompte, lui, se déplace');
});

test('les commandes qui couvraient tout le dossier des données n\'existent plus', () => {
  assert.deepEqual(r.classement, { poser: 'COMMANDE ABSENTE', deplacer: 'COMMANDE ABSENTE', racine: 'COMMANDE ABSENTE' });
});

test('« Ouvrir le dossier » n\'ouvre que des dossiers, et seulement ceux de la caisse', () => {
  for (const k of ['caisse', '../..', 'Décomptes/../..', 'Scans/à revoir/../..', 'chemin complet']) assert.ok(refuse(r.ouvrir[k]), `${k} : ${r.ouvrir[k]}`);
  assert.equal(r.ouvrir.rienOuvert, true);
  assert.equal(r.ouvrir.dossiers.length, 4);
  for (const d of r.ouvrir.dossiers) assert.deepEqual(d, { dedans: true, estUnDossier: true, finitParUneBarre: true });
  // un script à la place d'un dossier : Windows l'exécuterait
  assert.deepEqual(r.ouvrir.scriptALaPlaceDuDossier, { reponse: 'Ce dossier est introuvable.', ouvert: false });
});

test('un dossier de scans choisi sur ce PC est suivi ; la page peut l\'oublier, jamais en ajouter', () => {
  assert.deepEqual(r.veille, { choisiIci: true, pageNAjouteRien: true, pageOublieLeSien: true, celuiDesAutresReste: true, jamaisAfficheIci: true });
});

test('joindre à une pièce : un justificatif ou une copie de sécurité, jamais un programme', () => {
  for (const nom of ['x.bat', 'x.cmd', 'x.lnk', 'x.url', 'desktop.ini', 'x.xlsm', 'x.pdf.', 'CON.pdf', 'x', '.pdf']) assert.ok(refuse(r.joindre[nom]), `${nom} : ${JSON.stringify(r.joindre[nom])}`);
  for (const id of ['../x', 'con', 'a/b', 'a\\b', '']) assert.ok(refuse(r.joindre[`pièce « ${id} »`]), `pièce « ${id} »`);
  assert.deepEqual(r.joindre.cheminDansLeNom, { nom: 'evasion.pdf', dedans: true });
  assert.deepEqual(r.joindre.jamaisParDessus, { nom: 'evasion (1).pdf', premierIntact: true });
  assert.match(r.joindre.copieDeSecurite, /^Registre caisse 2026 avant restauration .*\.json$/);
});

test('le classeur d\'un décompte : un .xlsx ordinaire, dans la caisse ou enregistré depuis ce PC', () => {
  const ouvert = (id) => r.excel[id].ouvert;
  assert.equal(ouvert('a'), false, 'un classeur hors de la caisse, enregistré ailleurs');
  assert.equal(ouvert('b'), false, 'un classeur à macros');
  assert.equal(ouvert('c'), false, 'un script');
  assert.equal(ouvert('d'), false, 'un partage inconnu, même « enregistré depuis ce poste » (falsifiable)');
  assert.equal(ouvert('e'), false, 'un dossier nommé comme un classeur');
  assert.equal(ouvert('f'), true, 'le classeur rangé dans la caisse s\'ouvre, d\'où qu\'il ait été enregistré');
});

test('la réception : l\'identifiant d\'un document est celui de son dossier, pas celui que sa fiche prétend', () => {
  assert.deepEqual(r.reception, ['autre', 'vrai']);
});

test('le fichier de suivi garde une ligne par événement, et aucune question n\'est posée sans fenêtre', () => {
  assert.equal(r.suivi.lignes, true);
  assert.equal(r.boitesPosees, 0);
});
