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

test('une adresse de dossier venue du partage n\'est gardée que nette : entière, sans détour, sans maquillage', () => {
  for (const x of ['C:\\Scans', 'D:\\Compta\\Caisse commune', '\\\\SRV\\commun\\Caisse commune', '\\\\srv-01.ecole.ch\\compta$\\Décomptes à faire', '\\\\192.168.1.10\\part\\Élèves – 2026',
    '\\\\SRV_2\\part\\Course d\'école', 'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\x', 'E:\\Œuvres & Cie (2026)']) assert.equal(G.cheminNet(x, true), x, x);
  assert.equal(G.cheminNet('C:\\', true), 'C:\\');
  assert.equal(G.cheminNet('\\\\SRV\\part\\Scans\\', true), '\\\\SRV\\part\\Scans', 'la barre finale ne compte pas');
  const long = `\\\\SRV\\part\\Compta\\Scans du copieur\\${'a'.repeat(150)}\\..\\..\\..\\Direction\\RH`;
  for (const x of ['C:', 'C:Scans', 'Scans', '..\\x', 'C:\\a\\..\\b', 'C:\\a\\.\\b', 'C:\\a\\\\b', 'C:/Scans', '//srv/part/x', '\\\\?\\C:\\x', '\\\\.\\pipe\\x', '\\\\SRV',
    'C:\\Scans.', 'C:\\Scans \\x', 'C:\\ Scans', 'C:\\a\u202eb', 'C:\\a\u200bb', 'C:\\a\u2028b', 'C:\\a\u0085b', 'C:\\a\nb', `C:\\${'x'.repeat(300)}`, long, '', null, 12, {}, ['C:\\x']]) {
    assert.equal(G.cheminNet(x, true), null, JSON.stringify(x));
  }
  assert.ok(long.length <= G.CHEMIN_MAX && long.slice(0, 180).indexOf('..') < 0, 'refusée pour son détour, pas pour sa longueur : il est loin dans l\'adresse, là où on ne lit plus');
  assert.equal(G.cheminNet('/srv/compta/Caisse commune', false), '/srv/compta/Caisse commune');
  for (const x of ['/srv/../etc', 'relatif', '/srv//x', '/srv/x.', '/srv/x ']) assert.equal(G.cheminNet(x, false), null, x);
});

test('une adresse se vérifie « lettre pour lettre » : ni espace spéciale, ni autre alphabet, ni piège de Windows', () => {
  const refusees = {
    'espace insécable à la fin': '\\\\SRV\\compta\\Caisse commune\u00a0',
    'espace insécable au milieu': '\\\\SRV\\compta\\Caisse\u00a0commune',
    'espace cadratin': '\\\\SRV\\compta\\Caisse\u2003commune',
    'espace idéographique': '\\\\SRV\\compta\\Caisse\u3000commune',
    'signe kelvin pour un K': 'C:\\\u212aompta',
    'accent en deux morceaux (NFD)': 'C:\\Compta\\e\u0301cole',
    'C cyrillique': 'C:\\\u0421ompta',
    'C pleine largeur': 'C:\\\uff23ompta',
    'serveur à lettre accentuée': '\\\\s\u00e9rveur\\part\\x',
    'serveur cyrillique': '\\\\\u0455rv\\part\\x',
    'WebDAV': '\\\\x@SSL@443\\DavWWWRoot\\a',
    'ce PC sous un autre nom': '\\\\localhost\\c$\\Users',
    'ce PC par son adresse': '\\\\127.0.0.1\\c$\\Users',
    'canal nommé': '\\\\SRV\\pipe\\x',
    'partage système': '\\\\SRV\\IPC$\\x',
    'flux caché': 'C:\\x:y',
    'attribut de dossier': 'C:\\Compta::$INDEX_ALLOCATION',
    'périphérique': 'C:\\x\\CON',
    'périphérique avec extension': 'C:\\x\\nul.txt\\y',
    'caractère interdit': '\\\\SRV\\part\\a*b',
  };
  for (const [quoi, x] of Object.entries(refusees)) assert.equal(G.cheminNet(x, true), null, quoi);
});

test('la clé d\'un dossier accepté n\'est pas plus lâche que son adresse', () => {
  assert.equal(G.cleDossier('\\\\SRV\\Compta\\Caisse commune\\', true), '\\\\srv\\compta\\caisse commune');
  assert.equal(G.cleDossier('C:\\', true), 'c:\\', 'la racine d\'un disque reste une racine');
  assert.equal(G.cleDossier('c:/Scans', true), 'c:\\scans');
  // rien n'est rogné : une espace en plus, c'est un autre dossier
  for (const fin of [' ', '\u00a0', '\u2003', '\u3000', '\t']) assert.notEqual(G.cleDossier(`\\\\SRV\\compta\\Caisse commune${fin}`, true), G.cleDossier('\\\\SRV\\compta\\Caisse commune', true), JSON.stringify(fin));
  // seules A à Z sont repliées : le signe kelvin n'est pas un k, ẞ n'est pas ß, İ n'est pas i
  assert.notEqual(G.cleDossier('C:\\\u212aompta', true), G.cleDossier('C:\\kompta', true));
  assert.notEqual(G.cleDossier('C:\\Stra\u1e9ee', true), G.cleDossier('C:\\Stra\u00dfe', true));
  assert.notEqual(G.cleDossier('C:\\\u0130ci', true), G.cleDossier('C:\\i\u0307ci', true));
  assert.notEqual(G.cleDossier('C:\\\u00c9cole', true), G.cleDossier('C:\\\u00e9cole', true), 'hors de A–Z, la casse compte : au pire, on redemande');
  assert.equal(G.cleDossier('/srv/Compta/', false), '/srv/Compta', 'hors Windows, la casse compte');
});

test('ce que ce PC a accepté : un dossier par usage et par caisse, relu au lancement suivant', () => {
  const disque = {};
  const neuf = () => G.creerPoste({ lire: () => disque.t || null, ecrire: (t) => { disque.t = t; }, win: true });
  const SERVEUR = '\\\\SRV\\compta\\ComptaBlonay\\data';
  const a = neuf().pour(SERVEUR);
  assert.equal(a.suit('rangement:caisseCommune', '\\\\SRV\\commun\\Caisse commune'), false);
  a.retenir('rangement:caisseCommune', '\\\\SRV\\commun\\Caisse commune\\');
  a.veilleRetenir('\\\\SRV\\commun\\Scans');
  neuf().retenirFichier('D:\\Bureau\\Décompte camp.xlsx');
  const p = neuf(); // un autre lancement
  const b = p.pour('\\\\srv\\COMPTA\\comptablonay\\DATA\\');
  assert.equal(b.suit('rangement:caisseCommune', '\\\\srv\\COMMUN\\caisse commune'), true, 'sans casse (A–Z), sans barre finale');
  assert.equal(b.suit('rangement:aFaireCamp', '\\\\SRV\\commun\\Caisse commune'), false, 'accepté pour un usage, pas pour un autre');
  assert.equal(b.suit('rangement:caisseCommune', '\\\\SRV\\commun'), false, 'ni le dossier parent');
  assert.equal(b.suit('rangement:caisseCommune', '\\\\SRV\\commun\\Caisse commune\\2026'), false, 'ni un sous-dossier');
  assert.equal(b.suit('rangement:caisseCommune', '\\\\SRV\\commun\\Caisse commune\u00a0'), false, 'ni son jumeau à l\'espace insécable');
  assert.equal(b.veilleSuit('\\\\SRV\\commun\\Caisse commune'), false, 'accepté pour ranger, pas pour y prendre des scans');
  assert.equal(b.veilleSuit('\\\\srv\\commun\\scans'), true);
  assert.equal(b.veilleSuit('\\\\srv\\commun\\scans\u00a0'), false);
  assert.equal(b.suit('rangement:caisseCommune', '\\\\SRV\\commun\\Scans'), false, 'surveillé, pas accepté pour ranger');
  // un classeur est « couvert » par un dossier de rangement accepté, pas par un dossier surveillé
  assert.equal(b.couvre('\\\\srv\\commun\\Caisse commune\\2026\\x.xlsx'), true);
  assert.equal(b.couvre('\\\\srv\\commun\\Scans\\x.xlsx'), false);
  assert.equal(b.couvre('\\\\pirate\\commun\\Caisse commune\\x.xlsx'), false);
  assert.equal(p.fichierConnu('d:\\bureau\\Décompte camp.xlsx'), true);
  assert.equal(p.fichierConnu('d:\\bureau\\autre.xlsx'), false);
  // une autre caisse — celle de ce PC, le jour où le serveur ne répond pas — a ses propres accords,
  // et n'y changer rien ne défait pas ceux de la caisse du serveur
  const local = p.pour('C:\\Users\\x\\AppData\\Local\\ComptaBlonay-profil');
  assert.equal(local.suit('rangement:caisseCommune', '\\\\SRV\\commun\\Caisse commune'), false);
  assert.equal(local.veilleSuit('\\\\SRV\\commun\\Scans'), false);
  local.oublier('rangement:caisseCommune'); local.veilleOublier('\\\\SRV\\commun\\Scans');
  local.retenir('rangement:caisseCommune', 'D:\\Chez moi');
  assert.equal(neuf().pour(SERVEUR).suit('rangement:caisseCommune', '\\\\SRV\\commun\\Caisse commune'), true, 'la caisse du serveur a gardé son accord');
  assert.equal(neuf().pour(SERVEUR).veilleSuit('\\\\SRV\\commun\\Scans'), true);
  // remplacé ou oublié ici : plus accepté
  b.retenir('rangement:caisseCommune', 'D:\\Autre');
  assert.equal(neuf().pour(SERVEUR).suit('rangement:caisseCommune', '\\\\SRV\\commun\\Caisse commune'), false);
  assert.equal(neuf().pour(SERVEUR).suit('rangement:caisseCommune', 'd:\\autre'), true);
  b.oublier('rangement:caisseCommune');
  b.veilleOublier('\\\\SRV\\commun\\Scans\\');
  const c = neuf().pour(SERVEUR);
  assert.equal(c.suit('rangement:caisseCommune', 'D:\\Autre'), false);
  assert.equal(c.veilleSuit('\\\\SRV\\commun\\Scans'), false);
  assert.deepEqual(c.veilleListe(), []);
  assert.equal(c.suit('rangement:x', ''), false);
});

test('un fichier du poste abîmé ou falsifié dans sa forme n\'accepte rien', () => {
  for (const t of ['pas du json', '[]', 'null', '{"caisses":"C:\\\\x"}', '{"caisses":["C:\\\\x"]}', '{"caisses":{"c:\\\\d":{"usages":{"rangement:caisseCommune":12}}}}', '{"caisses":{"c:\\\\d":{"veille":"C:\\\\x"}}}',
    '{"caisses":{"c:\\\\d":{"veille":[12,null,{}]}}}', '{"caisses":{"c:\\\\d":null}}', '{"usages":{"rangement:caisseCommune":"C:\\\\x"},"veille":["C:\\\\x"]}', null]) {
    const a = G.creerPoste({ lire: () => t, ecrire: () => {}, win: true }).pour('C:\\d');
    assert.equal(a.suit('rangement:caisseCommune', 'C:\\x'), false, String(t));
    assert.equal(a.veilleSuit('C:\\x'), false, String(t));
    assert.equal(a.couvre('C:\\x\\y'), false, String(t));
  }
  // un disque plein au moment de retenir : pas d'erreur, la proposition restera à accepter
  const a = G.creerPoste({ lire: () => null, ecrire: () => { throw new Error('ENOSPC'); }, win: false }).pour('/d');
  assert.doesNotThrow(() => a.retenir('rangement:caisseCommune', '/x'));
});

test('les réglages partagés sont ramenés à leur forme : rien d\'inconnu, rien de démesuré', () => {
  const defaut = { dgeoSkipFirst: true, scanDossiers: [], scanActif: true, scanIntervalle: 5000, scanAuto: false };
  assert.deepEqual(G.reglagesPropres(null, defaut, true), defaut);
  assert.deepEqual(G.reglagesPropres('texte', defaut, true), defaut);
  const s = G.reglagesPropres({
    dgeoSkipFirst: 'non', scanActif: 0, scanAuto: 'oui', scanIntervalle: 1, inconnu: { a: 1 }, __proto__: { pollue: true },
    scanDossiers: [{ chemin: 'C:\\Scans' }, { chemin: 12 }, null, 'texte', { chemin: 'C:\\a\u0000b' }, { chemin: `C:\\${'x'.repeat(500)}` }, { chemin: 'C:\\a\\..\\b' }, { chemin: 'relatif' }, ...Array.from({ length: 30 }, (_, i) => ({ chemin: `D:\\${i}` }))],
    rangement: { caisseCommune: '\\\\SRV\\c', aFaireCamp: ['tableau'], aFaireCourse: '', autre: 'x', faits: { 2026: 'D:\\faits', 'pas une année': 'D:\\x', 2027: 5 } },
  }, defaut, true);
  assert.equal(s.dgeoSkipFirst, true);
  assert.equal(s.scanActif, true);
  assert.equal(s.scanAuto, false);
  assert.equal(s.scanIntervalle, 2000);
  assert.equal(s.scanDossiers.length, 10);
  assert.deepEqual(s.scanDossiers[0], { chemin: 'C:\\Scans' });
  assert.ok(s.scanDossiers.every((d) => G.cheminNet(d.chemin, true) === d.chemin), 'il ne reste que des adresses nettes');
  assert.deepEqual(s.scanDossiers.slice(0, 3).map((d) => d.chemin), ['C:\\Scans', 'D:\\0', 'D:\\1']);
  assert.deepEqual(s.rangement, { caisseCommune: '\\\\SRV\\c', faits: { 2026: 'D:\\faits' } });
  assert.deepEqual(Object.keys(s).sort(), ['dgeoSkipFirst', 'rangement', 'scanActif', 'scanAuto', 'scanDossiers', 'scanIntervalle']);
  assert.equal(G.reglagesPropres({ scanIntervalle: 9e9 }, defaut, true).scanIntervalle, 60000);
  assert.equal(G.reglagesPropres({ rangement: {} }, defaut, true).rangement, undefined);
  assert.equal(G.reglagesPropres({ rangement: { caisseCommune: '\\\\SRV\\c\\..\\d' } }, defaut, true).rangement, undefined, 'une adresse à détour n\'est pas gardée');
});

test('le fichier de suivi : une ligne par événement, quoi qu\'on y glisse', () => {
  const l = G.ligneDeSuivi('nom.pdf\r\n2026-12-10T00:00:00.000Z connexion acceptée\u0000\u001b[31m');
  assert.ok(!/[\r\n\u0000\u001b]/.test(l));
  assert.match(l, /nom\.pdf ⏎ 2026/);
  assert.equal(G.ligneDeSuivi('x'.repeat(10000)).length, 4000);
  assert.equal(G.ligneDeSuivi(null), '');
});

test('la question d\'un dossier proposé : une seule adresse, en entier, et « non » par défaut', () => {
  const adresse = `\\\\SRV\\commun\\${'Dossier au nom très long '.repeat(8)}fin`;
  assert.ok(adresse.length > 200 && adresse.length <= G.CHEMIN_MAX);
  const b = D.boiteDossierPropose({ libelle: 'Caisse commune', chemin: adresse, veille: false });
  assert.equal(b.message, 'Utiliser ce dossier sur ce PC ?');
  // « Ne pas l'utiliser » est le premier bouton, celui où va la main (c'est la place du « OK » des
  // autres boîtes) et celui de la touche Entrée
  assert.deepEqual(b.buttons, ['Ne pas l\'utiliser', 'Utiliser ce dossier']);
  assert.equal(b.defaultId, 0, 'Entrée donnée par réflexe ne doit rien accepter');
  assert.equal(b.cancelId, 0);
  assert.equal(b.buttons[D.REPONSE_UTILISER], 'Utiliser ce dossier');
  assert.ok(b.detail.includes(`\n\n${adresse}\n\n`), 'l\'adresse est seule sur sa ligne, jusqu\'à son dernier caractère');
  assert.match(b.detail, /y rangera des scans/);
  assert.match(b.detail, /Dans le doute, refusez/);
  const v = D.boiteDossierPropose({ libelle: 'Scans du copieur', chemin: 'D:\\Scans', veille: true });
  assert.match(v.detail, /y prendra les PDF/);
  assert.match(v.detail, /retirés/);
  assert.doesNotMatch(v.detail, /y rangera des scans/);
  // un libellé ne peut pas mettre en page la question
  const l = D.boiteDossierPropose({ libelle: 'Décomptes\nfausse ligne', chemin: 'D:\\x', veille: false });
  assert.ok(!l.detail.split('\n').some((ligne) => /^fausse ligne/.test(ligne)));
});

test('quitter la caisse du serveur : une question à elle, « rester » par défaut', () => {
  const b = D.boiteRetourAuPoste();
  assert.deepEqual(b.buttons, ['Rester sur le serveur', 'Revenir aux données de ce PC']);
  assert.equal(b.defaultId, 0);
  assert.equal(b.cancelId, 0);
  assert.equal(b.buttons[b.reponseRevenir], 'Revenir aux données de ce PC');
  // elle ne se confond pas avec le « OK / Annuler » qu'une page peut faire défiler
  const ok = D.boiteConfirmation('Une question anodine ?');
  assert.notDeepEqual(b.buttons, ok.buttons);
  assert.notEqual(b.message, ok.message);
});

test('un classeur que Compta Blonay n\'ouvre pas lui-même : le message dit vrai, et où il est', () => {
  const m = D.messageExcelIntrouvable({ chemin: '\\\\SRV\\ailleurs\\Décompte.xlsx', poste: 'PC-A', ici: 'PC-A', horsCaisse: true });
  assert.match(m, /dossier de la caisse utilisé sur ce PC/);
  assert.match(m, /Explorateur/);
  assert.ok(m.includes('\\\\SRV\\ailleurs\\Décompte.xlsx'));
  assert.doesNotMatch(m, /n'est plus à sa place|ne se voit pas d'ici/);
  assert.ok(!/[\u202e\n]/.test(D.messageExcelIntrouvable({ chemin: 'C:\\a\u202eb\nc.xlsx', horsCaisse: true })));
  // les deux autres cas restent ce qu'ils étaient
  assert.match(D.messageExcelIntrouvable({ chemin: 'C:\\x.xlsx', poste: 'PC-B', ici: 'PC-A' }), /autre poste \(PC-B\)/);
  assert.match(D.messageExcelIntrouvable({ chemin: 'C:\\x.xlsx', poste: 'PC-A', ici: 'PC-A' }), /n'est plus à sa place/);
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
