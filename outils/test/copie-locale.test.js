// Lancée depuis un serveur, l'application s'ouvre depuis une copie sur le poste :
// sans elle, le bac à sable de Chromium ne démarre pas depuis un partage, et la
// fenêtre ne s'ouvre jamais. Ici, la décision et la copie, sans Windows. Le
// lancement réel depuis un partage SMB est joué par la CI Windows.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { aCopier, cleDeVersion, doitCopier, lanceeDepuisUnPartage, prendreLaMain, rendreLaMain, copieEnCours, attendreLaCopie, VERROU, prete, copier, nettoyer, COMPLETE, ENV_PARTAGE } = require('../desktop/copie-locale.js');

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

test('le programme est copié entier, sans les données, et une seule fois', () => {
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
  const d = copier(serveur, racine, cle);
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
  copier(serveur, racine, cle);
  assert.equal(fs.readFileSync(path.join(d, 'BlonayPDF.exe'), 'utf8'), 'MZ');
});

test('une copie interrompue ne compte pas : elle est refaite', () => {
  const serveur = tmp();
  poser(serveur, 'BlonayPDF.exe', 'MZ');
  poser(serveur, 'resources/app.asar', 'ASAR');
  const racine = path.join(tmp(), 'programme');
  // Un reste sans la marque de fin : le poste s'est éteint pendant la copie.
  poser(racine, 'v1/BlonayPDF.exe', 'MOITIÉ');
  assert.equal(prete(racine, 'v1'), false);
  const d = copier(serveur, racine, 'v1');
  assert.equal(fs.readFileSync(path.join(d, 'BlonayPDF.exe'), 'utf8'), 'MZ');
  assert.equal(fs.existsSync(path.join(d, 'resources', 'app.asar')), true);
  assert.equal(fs.existsSync(path.join(d, COMPLETE)), true);
});

test('un second lancement trouve la copie faite, et il n\'y en a qu\'une', () => {
  const serveur = tmp();
  poser(serveur, 'BlonayPDF.exe', 'MZ');
  for (let i = 0; i < 30; i++) poser(serveur, 'locales/l' + i + '.pak', 'x'.repeat(1000));
  const racine = path.join(tmp(), 'programme');
  const a = copier(serveur, racine, 'v1'); const b = copier(serveur, racine, 'v1');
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

test('lancée par sa copie pour un partage, l\'application ne redemande pas à Windows si elle est sur le réseau', () => {
  assert.equal(lanceeDepuisUnPartage({ [ENV_PARTAGE]: 'Z:\\BlonayPDF' }), true, 'pas de « net use » à chaque double-clic');
  assert.equal(lanceeDepuisUnPartage({}), false);
  assert.equal(lanceeDepuisUnPartage({ [ENV_PARTAGE]: 'Z:\\BlonayPDF', BLONAY_DOSSIER_APP: 'C:\\essai' }), false, 'le dossier d\'essai des tests garde la main');
});

// Ouvrir-les-PDF.exe (le petit lanceur à choisir comme application par défaut)
// doit trouver la copie là où demarrage.js la range, sous le même nom, et la
// lancer comme lui. Son lancement réel est joué par la CI Windows ; ici, on
// vérifie qu'il ne s'écarte pas de copie-locale.js.
test('le petit lanceur cherche la copie au même endroit et sous le même nom que demarrage.js', () => {
  const cs = fs.readFileSync(path.join(__dirname, '..', 'desktop', 'lanceur', 'Ouvrir-les-PDF.cs'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'desktop', 'copie-locale.js'), 'utf8');
  assert.ok(cs.includes('"' + ENV_PARTAGE + '"'), 'le chemin du partage passe par la même variable');
  assert.ok(cs.includes('"' + COMPLETE + '"'), 'une copie n\'est prise que complète');
  assert.ok(cs.includes('"BlonayPDF"') && cs.includes('"programme"') && cs.includes('"LOCALAPPDATA"'));
  assert.ok(cs.includes('"version.json"'), 'la même fiche de version que demarrage.js');
  assert.ok(js.includes("replace(/[^0-9A-Za-z]+/g, '').slice(0, 24)") && cs.includes('"[^0-9A-Za-z]+"') && cs.includes('t.Length > 24'),
    'le même nettoyage du nom de version');
  assert.ok(cs.includes('Propre(commit) + "-" + Propre(date)'), 'commit, tiret, date : comme cleDeVersion');
  assert.equal(cleDeVersion({ commit: 'abc1234', date: '2026-12-04T08:00:00.000Z' }), 'abc1234-20261204T080000000Z');
  assert.ok(/SurLeReseau\(dossier\) \? CleDeVersion/.test(cs), 'la copie ne sert que lancée depuis un partage');
  assert.ok(!/Registry|WebClient|HttpClient|Socket/.test(cs), 'ni registre ni réseau');
  assert.ok(cs.includes('"' + VERROU + '"') && cs.includes('copie + VERROU'), 'il voit la copie en cours au même verrou, et l\'attend');
});

// Le 9 décembre : après une mise à jour, « rien ne s'ouvre ». La copie de la
// nouvelle version ne montrait rien ; chaque clic de plus en lançait une autre,
// en parallèle, jusqu'à figer le poste.
test('une seule copie à la fois sur un poste : le second lancement attend la première', () => {
  const racine = path.join(tmp(), 'programme');
  assert.equal(prendreLaMain(racine, 'v2'), true, 'le premier copie');
  assert.equal(copieEnCours(racine, 'v2'), true);
  assert.equal(prendreLaMain(racine, 'v2'), false, 'le second ne lance pas une seconde copie');
  assert.equal(prendreLaMain(racine, 'v3'), true, 'une autre version ne gêne pas');
  rendreLaMain(racine, 'v2');
  assert.equal(copieEnCours(racine, 'v2'), false);
  assert.equal(prendreLaMain(racine, 'v2'), true, 'la main rendue, on peut la reprendre');
});

test('une copie arrêtée net (poste éteint) ne bloque pas les suivantes', () => {
  const racine = path.join(tmp(), 'programme');
  assert.equal(prendreLaMain(racine, 'v2'), true);
  assert.equal(prendreLaMain(racine, 'v2', Date.now() + 16 * 60 * 1000), true, 'au bout d\'un quart d\'heure, le verrou est repris');
});

test('le lancement qui attend repart dès que la copie est prête, ou la reprend si elle a été abandonnée', () => {
  const serveur = tmp(); poser(serveur, 'BlonayPDF.exe', 'MZ');
  const racine = path.join(tmp(), 'programme');
  assert.equal(attendreLaCopie(racine, 'v2', { delaiMax: 200, pas: 10 }), false, 'rien en cours, rien de prêt : à lui de copier');
  prendreLaMain(racine, 'v2');
  const debut = Date.now();
  assert.equal(attendreLaCopie(racine, 'v2', { delaiMax: 150, pas: 10 }), false, 'copie trop longue : il ne reste pas bloqué');
  assert.ok(Date.now() - debut >= 140);
  copier(serveur, racine, 'v2');
  assert.equal(attendreLaCopie(racine, 'v2', { delaiMax: 5000, pas: 10 }), true, 'copie prête : il ouvre');
  rendreLaMain(racine, 'v2');
});

test('le nettoyage ne touche pas au verrou d\'une copie en cours', () => {
  const racine = tmp();
  poser(racine, 'actuelle/BlonayPDF.exe', 'MZ');
  fs.mkdirSync(path.join(racine, 'suivante' + VERROU));
  nettoyer(racine, 'actuelle');
  assert.ok(fs.existsSync(path.join(racine, 'suivante' + VERROU)));
});

test('pendant la copie, le lanceur montre « Préparation de Blonay PDF… » plutôt que rien', () => {
  const dem = fs.readFileSync(path.join(__dirname, '..', 'desktop', 'demarrage.js'), 'utf8');
  const cs = fs.readFileSync(path.join(__dirname, '..', 'desktop', 'lanceur', 'Ouvrir-les-PDF.cs'), 'utf8');
  assert.ok(/if \(prendreLaMain\(racine, cle\)\) \{\s*montrerLaPreparation\(ici\);/.test(dem), 'la fenêtre s\'ouvre avant la copie');
  assert.ok(dem.includes("['--preparation', dossierCopie]") && cs.includes('"--preparation"'));
  assert.ok(cs.includes('Préparation de Blonay PDF sur ce poste'));
});
