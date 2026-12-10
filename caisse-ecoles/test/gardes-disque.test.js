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

test('un dossier écrit dans les réglages partagés n\'est qu\'une proposition : ni suivi, ni demandé d\'office', () => {
  const p = r.partageFalsifie;
  assert.deepEqual(p.rangementSuivi, [], 'un dossier hors de la caisse est suivi');
  assert.equal(p.propose, 3, 'les trois dossiers sont montrés comme proposés, pas suivis');
  assert.deepEqual(p.veille, [], 'la veille lirait (et déplacerait) les PDF d\'un dossier jamais accepté ici');
  assert.equal(p.veillePropose, true, 'le dossier de scans ajouté ailleurs est montré comme proposé');
  assert.equal(p.intervalle, 2000, 'un intervalle d\'une milliseconde est ramené à sa borne');
  assert.deepEqual(p.pileRangee, { dedans: true, nom: 'PCE 1-3.pdf' }, 'la pile est rangée dans les données de la caisse');
  assert.equal(p.decomptePose, true);
  assert.deepEqual(p.ecritAilleurs, [], 'rien n\'est écrit hors de la caisse');
  assert.equal(p.questionsPosees, 0, 'aucune question n\'est posée d\'office : on ne presse personne d\'accepter');
});

test('une adresse maquillée n\'est ni suivie ni même proposée', () => {
  // « .. » caché derrière un long nom, adresse relative, caractère qui inverse le sens de lecture,
  // adresse trop longue pour s'afficher en entier, point ou espace que Windows rognerait
  for (const [nom, v] of Object.entries(r.adressesMaquillees)) assert.deepEqual(v, { proposee: false, suivie: false }, nom);
  assert.equal(Object.keys(r.adressesMaquillees).length, 6);
});

test('accepter un dossier proposé : à la demande, adresse en entier, « non » par défaut, pour un seul usage', () => {
  const a = r.accepter;
  assert.equal(a.refus, true, 'refusé (le bouton par défaut) : le dossier habituel sert toujours');
  assert.equal(a.accord, true, 'accepté : ce PC suit le dossier');
  assert.equal(a.uneQuestionParDemande, true);
  assert.equal(a.adresseEnEntier, true, 'l\'adresse acceptée est celle qui est montrée, entière');
  assert.equal(a.nonParDefaut, true, 'Entrée donnée par réflexe n\'accepte rien');
  assert.equal(a.pasPourLaVeille, true, 'accepté pour y ranger la caisse, pas pour y prendre des scans');
  assert.equal(a.cleInconnue, true);
  assert.equal(a.rienAAccepter, true, 'sans proposition, la commande ne pose aucune question');
  assert.equal(a.changeNonSuivi, true, 'le réglage commun change : ce PC ne suit pas le nouveau dossier');
  assert.equal(a.rappelleLAncien, true, 'la question rappelle le dossier que ce PC utilisait jusqu\'ici pour cet usage');
  assert.equal(a.fichierVideNeFaitRienOublier, true, 'un fichier partagé vidé un instant ne retire aucun accord donné sur ce PC');
});

test('un dossier de scans proposé : sa question dit que les PDF y seront pris ; oublié, il se redemande', () => {
  assert.deepEqual(r.accepterVeille, { refus: true, accord: true, ditQueLesPdfSontPris: true, pasUnAutre: true, oubliePuisRemis: true, serveurMuetNOubliePas: true });
});

test('un dossier jumeau — presque le même nom que le dossier accepté — n\'est ni suivi ni proposé', () => {
  // la clé sous laquelle un accord est gardé ne doit pas être plus lâche que l'adresse : une espace
  // insécable, une lettre d'un autre alphabet, et le jumeau passait pour le vrai, sans question
  assert.equal(Object.keys(r.jumeaux).length, 5);
  for (const [nom, v] of Object.entries(r.jumeaux)) assert.deepEqual(v, { different: true, suivi: false, propose: false }, nom);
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
  assert.deepEqual(r.veille, { placeFaite: true, listePleine: true, adressePasNette: true, choisiIci: true, pageNAjouteRien: true, pageOublieLeSien: true, celuiDesAutresReste: true, jamaisAfficheIci: true });
});

test('joindre à une pièce : un justificatif ou une copie de sécurité, jamais un programme', () => {
  for (const nom of ['x.bat', 'x.cmd', 'x.lnk', 'x.url', 'desktop.ini', 'x.xlsm', 'x.pdf.', 'CON.pdf', 'x', '.pdf']) assert.ok(refuse(r.joindre[nom]), `${nom} : ${JSON.stringify(r.joindre[nom])}`);
  for (const id of ['../x', 'con', 'a/b', 'a\\b', '']) assert.ok(refuse(r.joindre[`pièce « ${id} »`]), `pièce « ${id} »`);
  assert.deepEqual(r.joindre.cheminDansLeNom, { nom: 'evasion.pdf', dedans: true });
  assert.deepEqual(r.joindre.jamaisParDessus, { nom: 'evasion (1).pdf', premierIntact: true });
  assert.match(r.joindre.copieDeSecurite, /^Registre caisse 2026 avant restauration .*\.json$/);
});

test('le classeur d\'un décompte : un .xlsx ordinaire, dans la caisse ou que ce PC a lui-même enregistré', () => {
  const ouvert = (id) => r.excel[id].ouvert;
  assert.equal(ouvert('a'), false, 'un classeur hors de la caisse, enregistré ailleurs');
  assert.equal(ouvert('b'), false, 'un classeur à macros');
  assert.equal(ouvert('c'), false, 'un script');
  assert.equal(ouvert('d'), false, 'un partage inconnu, même « enregistré depuis ce poste » (falsifiable)');
  assert.equal(ouvert('e'), false, 'un dossier nommé comme un classeur');
  assert.equal(ouvert('f'), true, 'le classeur rangé dans la caisse s\'ouvre, d\'où qu\'il ait été enregistré');
  // « enregistré depuis ce poste » est écrit dans la liste partagée : n'importe qui peut l'y mettre
  assert.equal(ouvert('g'), false, 'un classeur hors de la caisse, avec le nom de ce poste glissé dans la liste');
  assert.equal(ouvert('h'), false, 'un partage écrit avec des barres à l\'envers');
  assert.equal(ouvert('i'), false, 'une adresse qui remonte hors de la caisse par « .. »');
  assert.equal(ouvert('j'), true, 'un classeur au nom d\'une personne (Nguyễn, Ștefan), rangé dans la caisse, s\'ouvre');
  assert.equal(ouvert('k'), false, 'un lien vers un classeur d\'ailleurs n\'est pas un fichier ordinaire');
  assert.equal(r.rangementAccepteIci, true);
  assert.equal(ouvert('l'), true, 'le classeur du collègue, rangé dans un dossier accepté sur ce PC, s\'ouvre');
  assert.equal(r.listeAvecDesNuls, true, 'une entrée « null » dans la liste partagée ne fait rien lever');
});

test('un lien posé à la place d\'un fichier de la caisse n\'est ni lu, ni suivi à l\'écriture', { skip: !(r && r.liens && r.liens.poses) && 'pas de liens symboliques sur ce système' }, () => {
  assert.equal(r.liens.registre, null, 'un registre qui est un lien vers un fichier d\'ailleurs a été lu');
  assert.equal(r.liens.reception, null, 'un document en attente qui est un lien a été lu');
  assert.equal(r.liens.fiche, true, 'la fiche d\'un document en attente a été lue à travers un lien');
  assert.deepEqual(r.liens.veille, { enregistre: true, cibleIntacte: true }, 'la copie de la veille a été écrite à travers un lien (ou l\'enregistrement a échoué)');
  assert.equal(r.liens.ciblesIntactes, true, 'la copie de la veille ou le fichier de travail ont écrit à travers un lien');
});

test('la réception : l\'identifiant d\'un document est celui de son dossier, pas celui que sa fiche prétend', () => {
  assert.deepEqual(r.reception, ['autre', 'vrai']);
  // une fiche écrite par n'importe qui dans le partage : la page n'en reçoit que la forme
  assert.deepEqual(r.ficheTypee, { etat: 'sans-marque', cles: 'echec,etat,id,marque,pages,piece,rang,recuLe,registreAbsent,source,surTotal', marque: null, pages: 1, source: '', piece: { no: null, libelle: '', montant: 0 } });
  assert.deepEqual(r.ficheEcrite, { etat: 'sans-marque', classe: false, marque: { annee: 2026, id: 'p1' }, no: 3 });
});

test('le fichier de suivi garde une ligne par événement, et note ce qui a été accepté sur le poste', () => {
  assert.equal(r.suivi.lignes, true);
  assert.equal(r.suivi.acceptationNotee, true);
});
