'use strict';
/*
 * Les règles de desktop/garde-fichiers.js, éprouvées sans Electron : noms et genres de fichiers,
 * dossiers admis sur ce PC, forme des réglages partagés, lignes du fichier de suivi. Et autour :
 * la question posée une fois par PC, le fichier des noms lu sans pouvoir figer le démarrage, les
 * options du lecteur Tesseract.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const G = require('../desktop/garde-fichiers.js');
const D = require('../desktop/dialogues.js');
const O = require('../desktop/native-ocr.js');

test('un nom venu de la page n\'est qu\'un nom : les noms déjà enregistrés ne changent pas', () => {
  for (const n of ['Facture n°12 (2).pdf', 'scan-piece-12.jpg', 'piece-signee.pdf', 'Reçu Migros – été.png', 'Registre caisse 2026 avant restauration du 10.12.2026 08h00.json']) assert.equal(G.nomPropre(n), n);
  assert.equal(G.nomPropre('ab*c?.pdf'), 'ab_c_.pdf');
  assert.equal(G.nomPropre('note: fin "x" <1>.pdf'), 'note_ fin _x_ _1_.pdf');
  assert.equal(G.nomPropre('..'), 'fichier');
  assert.equal(G.nomPropre(''), 'fichier');
  assert.equal(G.nomPropre(null), 'fichier');
  assert.ok(!/[\\/]/.test(G.nomPropre('../../etc/passwd')));
  assert.ok(!/[\\/:]/.test(G.nomPropre('C:\\Windows\\x.pdf')));
});

test('pour écrire, le genre du fichier est parmi ceux que l\'application produit', () => {
  for (const n of ['a.pdf', 'A.PDF', 'photo.JPG', 'x.jpeg', 'x.png', 'copie.json']) assert.equal(G.nomAdmis(n, G.JUSTIFICATIFS), n);
  for (const n of ['x.bat', 'x.cmd', 'x.exe', 'x.ps1', 'x.vbs', 'x.js', 'x.lnk', 'x.url', 'x.scf', 'x.library-ms', 'desktop.ini', 'x.xlsm', 'x.docm', 'x.html', 'x.svg', 'x.traineddata',
    'x.pdf.exe', 'x.pdf.', 'x', '.pdf', '.htaccess', 'CON.pdf', 'nul.json', 'COM1.png', 'lpt9.pdf', `${'x'.repeat(300)}.pdf`]) {
    assert.throws(() => G.nomAdmis(n, G.JUSTIFICATIFS), /refusé|trop long/, n);
  }
  assert.throws(() => G.nomAdmis('x.jpg', G.PDF), /genre de fichier refusé/);
  assert.equal(G.nomAdmis('../../ailleurs/001 Camp.pdf', G.PDF).includes('/'), false);
  assert.equal(G.nomAdmis('  x.pdf ', G.PDF), 'x.pdf', 'les espaces autour sont retirés, comme Windows le ferait');
});

test('un chemin est « dans » un dossier : sans casse sous Windows, et jamais par un préfixe de nom', () => {
  assert.equal(G.estDans('C:\\Data', 'c:\\data\\Scans\\x.pdf', true), true);
  assert.equal(G.estDans('C:\\Data', 'C:\\Data', true), true);
  assert.equal(G.estDans('C:\\Data', 'C:\\Data2\\x', true), false);
  assert.equal(G.estDans('C:\\Data', 'C:\\Data\\..\\Windows', true), false);
  assert.equal(G.estDans('\\\\SRV\\p\\data', '\\\\srv\\P\\data\\Caisse commune', true), true);
  assert.equal(G.estDans('\\\\SRV\\p\\data', '\\\\pirate\\p\\data\\x', true), false);
  assert.equal(G.estDans('/d/caisse', '/d/caisse/2026', false), true);
  assert.equal(G.estDans('/d/caisse', '/d/caisse/../etc', false), false);
  assert.equal(G.estDans('/d/caisse', '/d/Caisse/x', false), false, 'hors Windows, la casse compte');
  for (const x of [null, undefined, '', 12, {}]) assert.equal(G.estDans('/d', x, false), false);
});

test('les dossiers acceptés sur ce PC : retenus dans le profil du poste, relus au lancement suivant', () => {
  const disque = {};
  const neuf = () => G.creerApprobations({ lire: () => disque.t || null, ecrire: (t) => { disque.t = t; }, win: true });
  const a = neuf();
  assert.equal(a.approuve('\\\\SRV\\commun\\Caisse commune'), false);
  a.approuver('\\\\SRV\\commun\\Caisse commune\\');
  a.refuser('C:\\Users\\Public\\Documents');
  a.retenirFichier('D:\\Bureau\\Décompte camp.xlsx');
  const b = neuf(); // un autre lancement
  assert.equal(b.approuve('\\\\srv\\COMMUN\\caisse commune'), true, 'sans casse, sans barre finale');
  assert.equal(b.approuve('\\\\srv\\commun'), false, 'le dossier parent n\'est pas accepté pour autant');
  assert.equal(b.couvre('\\\\srv\\commun\\Caisse commune\\2026\\x.xlsx'), true);
  assert.equal(b.couvre('\\\\srv\\commun\\Autre\\x.xlsx'), false);
  assert.equal(b.couvre('\\\\pirate\\commun\\Caisse commune\\x.xlsx'), false);
  assert.equal(b.refuse('c:\\users\\public\\documents'), true);
  assert.equal(b.fichierConnu('d:\\bureau\\décompte camp.xlsx'), true);
  assert.equal(b.fichierConnu('d:\\bureau\\autre.xlsx'), false);
  b.approuver('C:\\Users\\Public\\Documents'); // la personne change d'avis, dans la fenêtre de Windows
  assert.equal(neuf().refuse('C:\\Users\\Public\\Documents'), false);
  assert.equal(neuf().approuve('C:\\Users\\Public\\Documents'), true);
});

test('un fichier d\'approbations abîmé ou falsifié dans sa forme n\'approuve rien', () => {
  for (const t of ['pas du json', '[]', '{"approuves":"C:\\\\x"}', '{"approuves":[12,null,{}]}', null]) {
    const a = G.creerApprobations({ lire: () => t, ecrire: () => {}, win: true });
    assert.equal(a.approuve('C:\\x'), false, String(t));
    assert.equal(a.couvre('C:\\x\\y'), false, String(t));
  }
  // un disque plein au moment de retenir : pas d'erreur, la question sera reposée
  const a = G.creerApprobations({ lire: () => null, ecrire: () => { throw new Error('ENOSPC'); }, win: false });
  assert.doesNotThrow(() => a.approuver('/x'));
});

test('les réglages partagés sont ramenés à leur forme : rien d\'inconnu, rien de démesuré', () => {
  const defaut = { dgeoSkipFirst: true, scanDossiers: [], scanActif: true, scanIntervalle: 5000, scanAuto: false };
  assert.deepEqual(G.reglagesPropres(null, defaut), defaut);
  assert.deepEqual(G.reglagesPropres('texte', defaut), defaut);
  const s = G.reglagesPropres({
    dgeoSkipFirst: 'non', scanActif: 0, scanAuto: 'oui', scanIntervalle: 1, inconnu: { a: 1 }, __proto__: { pollue: true },
    scanDossiers: [{ chemin: 'C:\\Scans' }, { chemin: 12 }, null, 'texte', { chemin: 'a\u0000b' }, { chemin: 'x'.repeat(500) }, ...Array.from({ length: 30 }, (_, i) => ({ chemin: `D:\\${i}` }))],
    rangement: { caisseCommune: '\\\\SRV\\c', aFaireCamp: ['tableau'], aFaireCourse: '', autre: 'x', faits: { 2026: 'D:\\faits', 'pas une année': 'D:\\x', 2027: 5 } },
  }, defaut);
  assert.equal(s.dgeoSkipFirst, true);
  assert.equal(s.scanActif, true);
  assert.equal(s.scanAuto, false);
  assert.equal(s.scanIntervalle, 2000);
  assert.equal(s.scanDossiers.length, 10);
  assert.deepEqual(s.scanDossiers[0], { chemin: 'C:\\Scans' });
  assert.ok(s.scanDossiers.every((d) => typeof d.chemin === 'string' && d.chemin.length <= 400 && !/\u0000/.test(d.chemin)));
  assert.deepEqual(s.rangement, { caisseCommune: '\\\\SRV\\c', faits: { 2026: 'D:\\faits' } });
  assert.deepEqual(Object.keys(s).sort(), ['dgeoSkipFirst', 'rangement', 'scanActif', 'scanAuto', 'scanDossiers', 'scanIntervalle']);
  assert.equal(G.reglagesPropres({ scanIntervalle: 9e9 }, defaut).scanIntervalle, 60000);
  assert.equal(G.reglagesPropres({ rangement: {} }, defaut).rangement, undefined);
});

test('le fichier de suivi : une ligne par événement, quoi qu\'on y glisse', () => {
  const l = G.ligneDeSuivi('nom.pdf\r\n2026-12-10T00:00:00.000Z connexion acceptée\u0000\u001b[31m');
  assert.ok(!/[\r\n\u0000\u001b]/.test(l));
  assert.match(l, /nom\.pdf ⏎ 2026/);
  assert.equal(G.ligneDeSuivi('x'.repeat(10000)).length, 4000);
  assert.equal(G.ligneDeSuivi(null), '');
});

test('la question des dossiers partagés : posée avec les chemins en clair, et « non » par défaut', () => {
  const b = D.boiteDossiersPartages([{ libelle: 'Caisse commune', chemin: '\\\\SRV\\commun\\Caisse commune' }, { libelle: 'Scans du copieur', chemin: 'C:\\Users\\Public\\Documents' }]);
  assert.equal(b.buttons.length, 2);
  assert.equal(b.defaultId, 1, 'Entrée donnée par réflexe ne doit rien accepter');
  assert.equal(b.cancelId, 1);
  assert.match(b.buttons[1], /^Ne pas/);
  assert.match(b.detail, /\\\\SRV\\commun\\Caisse commune/);
  assert.match(b.detail, /C:\\Users\\Public\\Documents/);
  assert.match(b.detail, /Dans le doute, refusez/);
  const un = D.boiteDossiersPartages([{ libelle: 'Décomptes à faire\ncamps', chemin: 'D:\\x\r\nfausse ligne' }]);
  assert.equal(un.message, 'Utiliser ce dossier sur ce PC ?');
  assert.ok(!/\r/.test(un.detail) && !un.detail.split('\n').some((l) => /^\s*(fausse ligne|camps)/.test(l)), 'un chemin ou un libellé ne peut pas mettre en page la question');
  assert.doesNotThrow(() => D.boiteDossiersPartages(null));
});

test('le fichier des noms : lu comme des données, sans pouvoir figer le démarrage', () => {
  const donnees = { persons: ['A. Berger', 'Ch. Dupraz', 'T. Morel'], generated: '2026-12-10' };
  const module_ = `/*\n * en-tête\n */\n(function (root, factory) {\n  if (typeof module === 'object' && module.exports) module.exports = factory();\n  else root.CaisseVocabNoms = factory();\n})(typeof self !== 'undefined' ? self : this, function () {\n  'use strict';\n  return ${JSON.stringify(donnees, null, 2)};\n});\n`;
  assert.deepEqual(D.lireNoms(module_), donnees);
  assert.deepEqual(D.lireNoms(JSON.stringify(donnees)), donnees);
  assert.equal(D.lireNoms('x'.repeat(5 * 1024 * 1024)), null, 'un fichier démesuré est ignoré');
  for (const hostile of ['return {'.repeat(300000), `${'return { '.repeat(100000)}}`, `${'}'.repeat(500000)});`, `return {${' '.repeat(2000000)}`]) {
    const t0 = Date.now();
    assert.equal(D.lireNoms(hostile), null);
    assert.ok(Date.now() - t0 < 2000, `lecture en ${Date.now() - t0} ms`);
  }
});

test('le lecteur Tesseract : la page ne choisit qu\'une langue installée et des options dans leurs bornes', () => {
  const c = { langs: ['fra', 'fra_leg', 'osd'] };
  assert.deepEqual(O.optsPropres(c, { psm: 7, oem: 0, lang: 'fra_leg', dpi: 300 }), { psm: 7, oem: 0, lang: 'fra_leg', dpi: 300 });
  assert.deepEqual(O.optsPropres(c, { psm: 0, oem: 0 }), { psm: 0, oem: 0, lang: 'fra' }, 'zéro est une valeur');
  for (const lang of ['../../data/Décomptes/x', '..\\..\\x', 'fra+../x', '/etc/passwd', 'eng', '', 12, null, ['fra']]) assert.equal(O.optsPropres(c, { lang }).lang, 'fra', String(lang));
  assert.deepEqual(O.optsPropres(c, { psm: '6 --tessdata-dir /x', oem: 9, dpi: 1e9 }), { psm: 6, oem: 1, lang: 'fra' });
  assert.deepEqual(O.optsPropres(c, { psm: 3.5, oem: -1, dpi: '-c' }), { psm: 6, oem: 1, lang: 'fra' });
  assert.deepEqual(O.optsPropres(c, null), { psm: 6, oem: 1, lang: 'fra' });
  assert.deepEqual(O.optsPropres({}, { lang: 'fra_leg' }), { psm: 6, oem: 1, lang: 'fra' }, 'sans liste de langues, la seule sûre');
});
