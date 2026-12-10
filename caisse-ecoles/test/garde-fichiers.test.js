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
    'deux espaces de suite (on n\'en voit qu\'une)': '\\\\SRV\\compta\\Caisse  commune',
    'accent seul, qui passe pour une apostrophe': 'C:\\Course d\u00b4\u00e9cole',
    'accent grave seul': 'C:\\Course d`ecole',
    'o en exposant, qui passe pour un degr\u00e9': 'C:\\N\u00ba 2',
    'ij en une seule lettre': 'C:\\B\u0133lage',
    'tiret insécable': 'C:\\Blonay\u2011Saint-L\u00e9gier',
    'apostrophe renversée': 'C:\\Course d\u2018\u00e9cole',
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
  // le serveur, le partage et la lettre du disque ne tiennent pas compte de la casse ; le reste de
  // l'adresse est gardé tel quel — sur un serveur qui distingue « Compta » de « compta », ce sont deux dossiers
  assert.equal(G.cleDossier('\\\\SRV\\Compta\\Caisse commune\\', true), '\\\\srv\\compta\\Caisse commune');
  assert.equal(G.cleDossier('C:\\', true), 'c:\\', 'la racine d\'un disque reste une racine');
  assert.equal(G.cleDossier('c:/Scans', true), 'c:\\Scans');
  assert.notEqual(G.cleDossier('\\\\SRV\\compta\\Caisse commune', true), G.cleDossier('\\\\SRV\\compta\\caisse commune', true), 'un jumeau à la casse près reste à accepter');
  assert.equal(G.cleDossier('\\\\Srv\\COMPTA\\Caisse commune', true), G.cleDossier('\\\\srv\\compta\\Caisse commune', true));
  // la caisse elle-même, en revanche, se reconnaît à la casse près : un même dossier écrit de deux façons
  // ne doit pas faire perdre ses accords à ce PC (au pire, c'est la même caisse, lue au même endroit)
  assert.equal(G.cleRacine('\\\\SRV\\Compta\\ComptaBlonay\\DATA\\', true), G.cleRacine('\\\\srv\\compta\\comptablonay\\data', true));
  assert.notEqual(G.cleRacine('\\\\SRV\\Compta\\ComptaBlonay\\data', true), G.cleRacine('\\\\SRV\\Compta\\ComptaBlonay\\data2', true));
  assert.equal(G.serveurDe('\\\\SRV-Ecoles\\compta\\x'), '\\\\srv-ecoles');
  assert.equal(G.serveurDe('//SRV-Ecoles/compta/x'), '\\\\srv-ecoles');
  assert.equal(G.serveurDe('D:\\x'), 'd:', 'un disque se reconnaît à sa lettre');
  assert.equal(G.serveurDe('relatif'), '');
  assert.equal(G.serveurDe(null), '');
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
  assert.equal(b.suit('rangement:caisseCommune', '\\\\srv\\COMMUN\\Caisse commune'), true, 'serveur et partage sans casse, sans barre finale');
  assert.equal(b.suit('rangement:caisseCommune', '\\\\SRV\\commun\\caisse commune'), false, 'le jumeau à la casse près n\'a pas été accepté');
  assert.equal(b.accepte('rangement:caisseCommune'), '\\\\srv\\commun\\Caisse commune', 'ce PC sait dire quel dossier il utilisait');
  assert.equal(b.accepte('rangement:aFaireCamp'), null);
  assert.deepEqual(b.serveurs(), ['\\\\srv'], 'et quels serveurs il a déjà acceptés');
  assert.equal(b.suit('rangement:aFaireCamp', '\\\\SRV\\commun\\Caisse commune'), false, 'accepté pour un usage, pas pour un autre');
  assert.equal(b.suit('rangement:caisseCommune', '\\\\SRV\\commun'), false, 'ni le dossier parent');
  assert.equal(b.suit('rangement:caisseCommune', '\\\\SRV\\commun\\Caisse commune\\2026'), false, 'ni un sous-dossier');
  assert.equal(b.suit('rangement:caisseCommune', '\\\\SRV\\commun\\Caisse commune\u00a0'), false, 'ni son jumeau à l\'espace insécable');
  assert.equal(b.veilleSuit('\\\\SRV\\commun\\Caisse commune'), false, 'accepté pour ranger, pas pour y prendre des scans');
  assert.equal(b.veilleSuit('\\\\srv\\COMMUN\\Scans'), true);
  assert.equal(b.veilleSuit('\\\\srv\\commun\\scans'), false);
  assert.equal(b.veilleSuit('\\\\srv\\commun\\Scans\u00a0'), false);
  assert.equal(b.suit('rangement:caisseCommune', '\\\\SRV\\commun\\Scans'), false, 'surveillé, pas accepté pour ranger');
  // un classeur est « couvert » par un dossier de rangement accepté, pas par un dossier surveillé
  assert.equal(b.couvre('\\\\srv\\commun\\Caisse commune\\2026\\x.xlsx'), true);
  assert.equal(b.couvre('\\\\srv\\commun\\Scans\\x.xlsx'), false);
  assert.equal(b.couvre('\\\\pirate\\commun\\Caisse commune\\x.xlsx'), false);
  assert.equal(p.fichierConnu('d:\\Bureau\\Décompte camp.xlsx'), true);
  assert.equal(p.fichierConnu('D:\\Bureau\\décompte camp.xlsx'), false);
  assert.equal(p.fichierConnu('d:\\Bureau\\autre.xlsx'), false);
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
  assert.equal(neuf().pour(SERVEUR).suit('rangement:caisseCommune', 'd:\\Autre'), true);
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

test('la question dit ce qu\'une adresse ne dit pas : un serveur jamais utilisé, le dossier d\'avant', () => {
  const b = D.boiteDossierPropose({ libelle: 'Caisse commune', chemin: '\\\\srv-ecoIes\\commun\\Caisse commune', veille: false, serveurNouveau: '\\\\srv-ecoies', ancien: '\\\\srv-ecoles\\commun\\Caisse commune' });
  assert.match(b.detail, /n'a encore jamais utilisé le serveur « \\\\srv-ecoies » sur ce PC/);
  assert.match(b.detail, /Vérifiez son nom lettre par lettre/);
  assert.ok(b.detail.includes('Jusqu\'ici, ce PC utilisait pour cela : \\\\srv-ecoles\\commun\\Caisse commune'));
  assert.ok(b.detail.includes('\n\n\\\\srv-ecoIes\\commun\\Caisse commune\n\n'), 'l\'adresse reste seule sur sa ligne');
  assert.equal(b.defaultId, 0);
  // un disque de ce PC jamais utilisé : le mot juste
  assert.match(D.boiteDossierPropose({ libelle: 'x', chemin: 'E:\\x', veille: false, serveurNouveau: 'e:' }).detail, /jamais utilisé le disque « e: »/);
  // rien à signaler : pas d'alerte, et le même dossier qu'avant n'est pas rappelé
  const calme = D.boiteDossierPropose({ libelle: 'x', chemin: 'D:\\Scans', veille: true, serveurNouveau: '', ancien: 'd:\\Scans' });
  assert.doesNotMatch(calme.detail, /Attention|Jusqu'ici/);
  // ce qui est rappelé ne peut pas mettre en page la question
  const piege = D.boiteDossierPropose({ libelle: 'x', chemin: 'D:\\x', veille: false, ancien: 'D:\\a\n\nUtilisez sans crainte', serveurNouveau: '\\\\srv\nfausse ligne' });
  assert.ok(!piege.detail.split('\n').some((ligne) => /^(Utilisez sans crainte|fausse ligne)/.test(ligne)));
});

test('l\'adresse d\'un classeur : entière et sans détour — son alphabet, lui, est libre', () => {
  for (const x of ['D:\\Bureau\\Décompte Nguy\u1ec5n.xlsx', '\\\\SRV\\commun\\Caisse commune\\2026\\\u0218tefan  (2).xlsx', 'C:\\x\\\u65e5\u672c.xlsx']) assert.equal(G.cheminEntier(x, true), x, x);
  for (const x of ['D:\\a\\..\\b.xlsx', 'D:b.xlsx', 'b.xlsx', 'D:/a/b.xlsx', '\\\\?\\D:\\b.xlsx', '\\\\.\\pipe\\b', '\\\\SRV\\b.xlsx', 'D:\\a\\\\b.xlsx', 'D:\\a\\.\\b.xlsx',
    'D:\\a\u0000b.xlsx', 'D:\\a\nb.xlsx', `D:\\${'x'.repeat(1100)}.xlsx`, '', null, 12, {}, ['D:\\b.xlsx']]) assert.equal(G.cheminEntier(x, true), null, JSON.stringify(x));
  assert.equal(G.cheminEntier('/home/x/Décompte.xlsx', false), '/home/x/Décompte.xlsx');
  for (const x of ['/home/x/../y.xlsx', 'y.xlsx', '/home//y.xlsx', '/home/./y.xlsx']) assert.equal(G.cheminEntier(x, false), null, x);
});

test('la fiche d\'un document en attente arrive à la page ramenée à sa forme : champs connus, typés', () => {
  const bonne = { etat: 'trouvee', marque: { annee: 2026, id: 'p_1-a' }, source: 'pile.pdf', rang: 2, surTotal: 5, pages: 3, registreAbsent: false, echec: '', recuLe: '2026-12-10T08:00:00.000Z',
    piece: { no: 12, date: '2026-12-09', libelle: 'Piles', montant: 29.7, compte: '51000.3662.00', type: 'FACTURE', objet: 'Autre', decompteAFaire: true, decompteGenre: 'Camp' } };
  assert.deepEqual(G.ficheReception(bonne), bonne);
  // un état qui n'en est pas un (« constructor » faisait écrire n'importe quoi dans la page), des
  // champs en trop, des types de travers : rien n'en passe
  const piegee = G.ficheReception({
    etat: 'constructor', classe: '"><img src=x onerror=alert(1)>', texte: '<b>x</b>', id: '../..', __proto__: { pollue: 1 },
    marque: { annee: '2026', id: '../x' }, source: { toString: null }, rang: '<i>', surTotal: 1e99, pages: -3, registreAbsent: 'oui', echec: ['x'], recuLe: '<script>',
    piece: { no: '12<script>', libelle: { a: 1 }, montant: '1e309', compte: 12, type: null, objet: [], decompteAFaire: 'oui', decompteGenre: 'Voyage', classe: 'x' },
  });
  assert.deepEqual(piegee, { etat: 'sans-marque', marque: null, source: '', rang: 1, surTotal: 1, pages: 1, registreAbsent: false, echec: '', recuLe: '',
    piece: { no: null, date: '', libelle: '', montant: 0, compte: '12', type: '', objet: '', decompteAFaire: false, decompteGenre: '' } });
  assert.deepEqual(Object.keys(piegee).sort(), Object.keys(bonne).sort());
  for (const etat of ['__proto__', 'valueOf', 'toString', 'hasOwnProperty', '', null, 12, {}, ['trouvee']]) assert.equal(G.ficheReception({ etat }).etat, 'sans-marque', String(etat));
  for (const e of G.ETATS_RECEPTION) assert.equal(G.ficheReception({ etat: e }).etat, e);
  for (const x of [null, undefined, 'texte', 12, [], [bonne]]) assert.equal(G.ficheReception(x).etat, 'sans-marque');
  // un texte ne peut pas porter de saut de ligne ni de caractère de contrôle, et il est borné
  assert.equal(G.ficheReception({ source: 'a\nb\u0000c' }).source, 'a b c');
  assert.equal(G.ficheReception({ echec: 'x'.repeat(5000) }).echec.length, 300);
});

test('le jeton de Décompte DGEO n\'accompagne que sa propre page, et les images que la caisse y prend', () => {
  const ctx = { dgeo: ['http://127.0.0.1:4212/', 'http://127.0.0.1:5000'], vueDgeo: 7, vueCaisse: 3 };
  const j = (url, de, method) => G.jetonPourDgeo({ url, webContentsId: de, method: method || 'GET' }, ctx);
  // la page de Décompte DGEO : tout
  assert.equal(j('http://127.0.0.1:4212/api/excel', 7, 'POST'), true);
  assert.equal(j('http://127.0.0.1:4212/', 7), true);
  assert.equal(j('http://127.0.0.1:5000/api/dossiers/abc', 7, 'POST'), true);
  // la page de la caisse : l'image d'une page, et rien d'autre
  assert.equal(j('http://127.0.0.1:4212/api/pages/0a1b2c3d4e5f/1', 3), true);
  for (const [url, m] of [['http://127.0.0.1:4212/api/dossiers/0a1b2c3d4e5f', 'POST'], ['http://127.0.0.1:4212/api/dossiers/0a1b2c3d4e5f', 'GET'], ['http://127.0.0.1:4212/api/excel', 'POST'],
    ['http://127.0.0.1:4212/api/pages/0a1b2c3d4e5f/1', 'POST'], ['http://127.0.0.1:4212/api/pages/0a1b2c3d4e5f/1?x=1', 'GET'], ['http://127.0.0.1:4212/api/pages/../dossiers/x', 'GET'],
    ['http://127.0.0.1:4212/api/pages/0a1b2c3d4e5f/1/../../../excel', 'GET'], ['http://127.0.0.1:4212/', 'GET']]) assert.equal(j(url, 3, m), false, `${m} ${url}`);
  // une autre fenêtre (un document ouvert par la page), ou personne : jamais
  assert.equal(j('http://127.0.0.1:4212/api/pages/0a1b2c3d4e5f/1', 9), false);
  assert.equal(j('http://127.0.0.1:4212/api/pages/0a1b2c3d4e5f/1', undefined), false);
  // un autre port, un autre poste : jamais, même depuis la page de Décompte DGEO
  for (const url of ['http://127.0.0.1:42121/api/x', 'http://127.0.0.1:421/api/x', 'http://localhost:4212/api/x', 'http://192.168.1.5:4212/api/x', 'https://127.0.0.1:4212/api/x', 'pas une adresse']) assert.equal(j(url, 7), false, url);
  // Décompte DGEO pas encore démarré : aucune adresse n'est la sienne
  assert.equal(G.jetonPourDgeo({ url: 'http://127.0.0.1:4212/', webContentsId: 7 }, { dgeo: [null, null], vueDgeo: 7, vueCaisse: 3 }), false);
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
