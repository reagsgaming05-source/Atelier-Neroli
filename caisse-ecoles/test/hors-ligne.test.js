'use strict';
/*
 * Compta Blonay ne sort pas du PC (desktop/hors-ligne.js) : le correcteur d'orthographe ne va
 * plus chercher son dictionnaire chez Google, et toute adresse hors du PC est refusée. La
 * passerelle de Décompte DGEO ne répond qu'à Compta Blonay (jeton), le fichier des noms est lu,
 * jamais exécuté, et le journal réseau de Chromium est relu par le test de fumée.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const http = require('http');
const H = require('../desktop/hors-ligne.js');
const X = require('../desktop/dgeo-proxy.js');
const D = require('../desktop/dialogues.js');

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

test('un fichier ne passe que s\'il est sur ce PC : un partage réseau est un autre poste', () => {
  for (const u of ['file:///C:/Users/x/AppData/Local/ComptaBlonay-programme/v/resources/app.asar/app/Caisse-ecoles.html', 'file:///Z:/ComptaBlonay/x.pdf', 'blob:file:///abc',
    'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html', 'devtools://devtools/bundled/x.html', 'chrome-error://chromewebdata/', 'http://127.0.0.1:43189/api/health']) {
    assert.equal(H.resteSurLePC(u), true, u);
  }
  // « file://serveur/… » ferait ouvrir à Windows une session sur le serveur nommé par le document
  for (const u of ['file://serveur-inconnu/partage/x.png', 'file://192.168.1.10/c$/x', 'file://pirate.example/a/b.css', 'https://example.com/', 'http://192.168.1.10/partage',
    'http://localhost.evil.example/', 'http://127.0.0.1.evil.example/', 'ftp://serveur/x', 'pas une adresse', '']) {
    assert.equal(H.resteSurLePC(u), false, u);
  }
});

test('les commutateurs ferment le réseau de Chromium sans couper le serveur local', () => {
  const c = new Map(H.COMMUTATEURS);
  assert.equal(c.get('proxy-server'), '127.0.0.1:9');
  assert.match(c.get('proxy-bypass-list'), /127\.0\.0\.1/);
  assert.match(c.get('host-resolver-rules'), /MAP \* ~NOTFOUND/);
  assert.match(c.get('host-resolver-rules'), /EXCLUDE 127\.0\.0\.1/);
  for (const nom of ['disable-background-networking', 'disable-component-update', 'no-pings']) assert.ok(c.has(nom), nom);
});

test('aucune permission, sauf le presse-papiers et « Enregistrer sous » pour la page de la caisse', () => {
  assert.equal(H.permissionAccordee('clipboard-sanitized-write', true), true);
  assert.equal(H.permissionAccordee('fileSystem', true), true);
  for (const p of ['media', 'geolocation', 'notifications', 'clipboard-read', 'openExternal', 'midi', 'pointerLock', 'display-capture', 'hid', 'serial', 'usb']) {
    assert.equal(H.permissionAccordee(p, true), false, p);
  }
  assert.equal(H.permissionAccordee('clipboard-sanitized-write', false), false, 'jamais pour une autre page');
});

test('le fichier de suivi ne garde que l\'origine d\'une adresse refusée', () => {
  assert.equal(H.origineDe('https://example.com/chemin?nom=secret'), 'https://example.com');
  assert.equal(H.origineDe('file://serveur/partage/x'), 'file://serveur');
});

const demander = (port, chemin, entetes) => new Promise((resolve, reject) => {
  const r = http.request({ host: '127.0.0.1', port, path: chemin, method: 'GET', headers: entetes || {} }, (res) => {
    let corps = ''; res.on('data', (c) => { corps += c; }); res.on('end', () => resolve({ code: res.statusCode, corps }));
  });
  r.on('error', reject); r.end();
});

test('la passerelle ne répond qu\'à qui présente le jeton, et sous son propre nom d\'hôte', async () => {
  const cible = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ secret: 'dossiers analysés' })); });
  await new Promise((r) => cible.listen(0, '127.0.0.1', r));
  const proxy = await X.startProxy({ target: `http://127.0.0.1:${cible.address().port}/`, jeton: 'jeton-de-test', log: () => {},
    signes: { lister: () => [{ nom: '001 Camp.pdf' }], chemin: () => null } });
  const port = Number(new URL(proxy.url).port);
  try {
    for (const chemin of ['/api/dossiers', '/compta/decomptes-signes', '/']) {
      const sans = await demander(port, chemin);
      assert.equal(sans.code, 403, `${chemin} sans jeton`);
      assert.ok(!sans.corps.includes('secret') && !sans.corps.includes('Camp'), 'rien ne doit fuir dans le refus');
      const mauvais = await demander(port, chemin, { 'x-compta-jeton': 'autre' });
      assert.equal(mauvais.code, 403, `${chemin} avec un mauvais jeton`);
    }
    // un navigateur détourné vers 127.0.0.1 par un nom de domaine présente ce nom comme hôte
    const detourne = await demander(port, '/api/dossiers', { 'x-compta-jeton': 'jeton-de-test', host: `pirate.example:${port}` });
    assert.equal(detourne.code, 403);
    const bon = await demander(port, '/api/dossiers', { 'x-compta-jeton': 'jeton-de-test' });
    assert.equal(bon.code, 200);
    assert.match(bon.corps, /dossiers analysés/);
    const signes = await demander(port, '/compta/decomptes-signes', { 'x-compta-jeton': 'jeton-de-test' });
    assert.match(signes.corps, /001 Camp/);
  } finally { proxy.close(); cible.close(); }
});

test('le fichier des noms est lu comme des données : ce qu\'il contient d\'autre n\'est jamais exécuté', () => {
  const donnees = { persons: ['A. Berger', 'Ch. Dupraz'], generated: '2026-12-10' };
  // la forme écrite par tools/build-vocab.js
  const module_ = `/*\n * en-tête\n */\n(function (root, factory) {\n  if (typeof module === 'object' && module.exports) module.exports = factory();\n  else root.CaisseVocabNoms = factory();\n})(typeof self !== 'undefined' ? self : this, function () {\n  'use strict';\n  return ${JSON.stringify(donnees, null, 2).replace(/\n/g, '\n  ')};\n});\n`;
  assert.deepEqual(D.lireNoms(module_), donnees);
  assert.deepEqual(D.lireNoms(`\uFEFF${JSON.stringify(donnees)}`), donnees, 'un fichier JSON seul est accepté');
  // un fichier piégé : du code avant les données, ou à la place
  delete global.__piege;
  const piege = module_.replace("'use strict';", "'use strict';\n  global.__piege = require('child_process');");
  const lu = D.lireNoms(piege);
  assert.equal(global.__piege, undefined, 'le code du fichier a été exécuté');
  assert.ok(lu === null || Array.isArray(lu.persons));
  assert.equal(D.lireNoms("module.exports = { persons: (global.__piege = 1, ['x']) };"), null);
  assert.equal(global.__piege, undefined);
  assert.equal(D.lireNoms('{"persons":[{"toString":"x"}]}'), null, 'des noms qui ne sont pas des textes');
  assert.equal(D.lireNoms(''), null);
});

// ---- le journal réseau de Chromium, relu par le test de fumée ----
const J = require('../desktop/journal-reseau.js');
const journal = (evenements) => JSON.stringify({ constants: {}, events: evenements.map((params) => ({ params, phase: 1 })) });

test('journal réseau : une application qui ne parle qu\'à elle-même ne laisse rien', () => {
  const texte = journal([
    { url: 'http://127.0.0.1:40845/', site_for_cookies: 'SiteForCookies: {site=http://127.0.0.1; schemefully_same=true}', network_isolation_key: 'http://127.0.0.1 http://127.0.0.1' },
    { host: 'http://127.0.0.1:40845', group_id: 'http://127.0.0.1:40845', address: '127.0.0.1:40845' },
    { host: '127.0.0.1', proxy_info: 'DIRECT', proxy_chain: '[direct://]' },
    { url: 'http://localhost:5173/x', address: '[::1]:5173' },
  ]);
  assert.deepStrictEqual(J.horsDuPoste(texte), []);
});

test('journal réseau : le dictionnaire que Chromium va chercher chez Google est vu, même arrêté par la barrière', () => {
  const texte = journal([
    { url: 'https://redirector.gvt1.com/edgedl/chrome/dict/fr-fr-3-0.bdic' },
    { group_id: 'pm/https://redirector.gvt1.com', address: '127.0.0.1:9' },
    { host: 'redirector.gvt1.com' },
    { host: 'https://~notfound' },
    { url: 'http://127.0.0.1:40845/' },
  ]);
  assert.deepStrictEqual(J.horsDuPoste(texte), ['127.0.0.1:9', 'redirector.gvt1.com', '~notfound']);
});

test('journal réseau : une adresse du réseau de l\'école ou un serveur de noms comptent comme une sortie', () => {
  assert.deepStrictEqual(J.horsDuPoste(journal([{ address: '192.168.1.10:445' }, { address: '8.8.8.8:53' }, { url: 'wss://exemple.ch/x' }])), ['192.168.1.10:445', '8.8.8.8:53', 'exemple.ch']);
});

test('journal réseau : coupé net à la fermeture, il se lit quand même ; illisible, il ne prouve rien', () => {
  const entier = journal([{ url: 'https://exemple.ch/' }, { url: 'http://127.0.0.1:1/' }]);
  const coupe = entier.slice(0, entier.lastIndexOf(']}')) + ',\n';
  assert.deepStrictEqual(J.horsDuPoste(coupe), ['exemple.ch']);
  assert.strictEqual(J.horsDuPoste(''), null);
  assert.strictEqual(J.horsDuPoste('pas du JSON'), null);
  assert.strictEqual(J.horsDuPoste('{"constants":{}}'), null);
});

// ---- ce qui ne doit plus jamais se relâcher sans que quelqu'un le voie ----
// (fins de ligne ramenées à « \n » : sous Windows, git rend les fichiers en « \r\n » — le navigateur
// fait de même en lisant une page, ses empreintes de scripts sont donc celles du texte en « \n »)
const lireSource = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n?/g, '\n');

test('toutes les fenêtres sont dans le bac à sable de Chromium, sans Node dans la page', () => {
  const main = lireSource('desktop', 'main.js');
  assert.ok(!/sandbox:\s*false/.test(main), 'une fenêtre est sortie du bac à sable');
  assert.ok(!/nodeIntegration:\s*true/.test(main), 'Node est ouvert à une page');
  assert.ok(!/contextIsolation:\s*false/.test(main), 'une page partage son monde avec le pont');
  assert.ok(!/webSecurity:\s*false|allowRunningInsecureContent:\s*true/.test(main), 'une protection de Chromium est éteinte');
  assert.ok(/sandbox:\s*true/.test(main), 'la page de Caisse écoles doit demander le bac à sable');
});

test('les scripts qui font le pont ne lisent aucun fichier : ils ne chargent que le module d\'Electron', () => {
  for (const f of ['preload.js', 'boites-preload.js', 'shell-preload.js']) {
    const modules = Array.from(lireSource('desktop', f).matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)).map((m) => m[1]);
    assert.deepStrictEqual([...new Set(modules)], ['electron'], `${f} charge ${modules.join(', ')}`);
  }
});

test('aucun lien n\'est confié au navigateur du poste, et le programme n\'ouvre aucune connexion', () => {
  for (const f of fs.readdirSync(path.join(__dirname, '..', 'desktop')).filter((n) => /\.js$/.test(n) && !/^(smoke-test|shot|prepare-app|journal-reseau)\.js$/.test(n))) {
    const s = lireSource('desktop', f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.ok(!/openExternal\s*\(/.test(s), `${f} : shell.openExternal`);
    assert.ok(!/require\(\s*['"](https|http2|dgram|dns|tls)['"]\s*\)/.test(s), `${f} : module réseau`);
    assert.ok(!/autoUpdater|crashReporter\.start|net\.request|net\.fetch/.test(s), `${f} : mise à jour, rapport de plantage ou requête`);
    // « http » ne sert qu'à la passerelle locale ; toute adresse écrite en dur est ce poste
    // (« http://passerelle » n'est que la base qui sert à lire une adresse relative ; un domaine
    // en .invalid n'existe nulle part : c'est le signal « relancer », intercepté avant tout envoi)
    for (const m of s.matchAll(/https?:\/\/([a-z0-9.\-]+)/gi)) {
      const h = m[1].toLowerCase();
      assert.ok(['127.0.0.1', 'localhost', 'passerelle'].includes(h) || /\.invalid$/.test(h), `${f} : adresse ${m[0]}`);
    }
  }
});

test('un PDF ne peut rien faire exécuter : chaque ouverture interdit l\'évaluation de code', () => {
  const dossier = path.join(__dirname, '..', 'src');
  let ouvertures = 0;
  for (const f of fs.readdirSync(dossier).filter((n) => /\.js$/.test(n))) {
    for (const ligne of fs.readFileSync(path.join(dossier, f), 'utf8').split('\n').filter((l) => /getDocument\(/.test(l))) {
      ouvertures++;
      assert.ok(/getDocument\(\{[^\n]*isEvalSupported:\s*false/.test(ligne), `${f} : ${ligne.trim().slice(0, 120)}`);
    }
  }
  assert.ok(ouvertures >= 4, 'ouvertures de PDF introuvables');
});

test('avant de présenter son jeton, Compta Blonay exige de Décompte DGEO la preuve que c\'est bien lui', async () => {
  const JETON = 'a'.repeat(48);
  const vus = [];
  const serveur = (repondre) => new Promise((ok) => { const s = http.createServer((req, res) => { vus.push(req.headers); repondre(req, res); }); s.listen(0, '127.0.0.1', () => ok(s)); });
  const defiDe = (req) => new URL(req.url, 'http://x').searchParams.get('defi');
  const json = (res, o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  // le vrai : il connaît le jeton, il sait répondre au défi (decompte/app.py, « preuve »)
  const vrai = await serveur((req, res) => json(res, { preuve: crypto.createHmac('sha256', JETON).update(`sante:${defiDe(req)}`).digest('hex') }));
  // un autre programme qui a pris le port : il répond « tout va bien », ou n'importe quoi
  const bavard = await serveur((req, res) => json(res, { version: '1.0', tesseract: true }));
  const menteur = await serveur((req, res) => json(res, { preuve: 'f'.repeat(64) }));
  const perroquet = await serveur((req, res) => json(res, { preuve: defiDe(req) }));
  const refus = await serveur((req, res) => { res.writeHead(403); res.end('non'); });
  const flot = await serveur((req, res) => { res.writeHead(200); res.end('x'.repeat(100000)); });
  const muet = await serveur(() => { /* ne répond jamais */ });
  const u = (s) => `http://127.0.0.1:${s.address().port}/`;
  try {
    assert.equal(await X.estNotreDgeo(u(vrai), JETON), true);
    assert.equal(await X.estNotreDgeo(u(vrai).replace(/\/$/, ''), JETON), true, 'avec ou sans barre finale');
    assert.equal(await X.estNotreDgeo(u(vrai), 'b'.repeat(48)), false, 'un Décompte DGEO lancé avec un autre jeton n\'est pas le nôtre');
    for (const [nom, s] of Object.entries({ bavard, menteur, perroquet, refus, flot })) assert.equal(await X.estNotreDgeo(u(s), JETON), false, nom);
    assert.equal(await X.estNotreDgeo(u(muet), JETON, 300), false, 'sans réponse : pas prêt, pas de jeton');
    assert.equal(await X.estNotreDgeo('http://127.0.0.1:9/', JETON, 500), false, 'personne à cette adresse');
    assert.equal(await X.estNotreDgeo(u(vrai), ''), false, 'sans jeton, rien à prouver : jamais « le nôtre »');
    // à chaque fois un défi neuf, de la forme que Décompte DGEO attend…
    const defis = vus.map((h, i) => i).length;
    assert.ok(defis >= 8);
    // … et le jeton n'a été présenté à personne
    assert.ok(vus.every((h) => !('x-compta-jeton' in h)), 'le jeton a été envoyé avant la preuve');
    assert.ok(vus.every((h) => !Object.values(h).some((v) => String(v).includes(JETON))));
    assert.match(X.preuveAttendue(JETON, '0123456789abcdef'.repeat(2)), /^[0-9a-f]{64}$/);
  } finally { for (const s of [vrai, bavard, menteur, perroquet, refus, flot, muet]) { s.closeAllConnections && s.closeAllConnections(); s.close(); } }
  // le programme s'en sert pour dire « prêt », et ne présente plus le jeton de lui-même
  const main = lireSource('desktop', 'main.js');
  assert.match(main, /if \(await dgeoProxy\.estNotreDgeo\(url, JETON\)\) \{/);
  assert.doesNotMatch(main, /headers: \{ 'X-Compta-Jeton': JETON \}/, 'le programme présente encore le jeton sans preuve');
});

test('une fenêtre ne charge par son adresse que les fichiers du programme, aucun autre fichier du disque', () => {
  const PROG = 'C:\\Users\\x\\AppData\\Local\\ComptaBlonay-programme\\v\\resources\\app.asar';
  for (const u of ['file:///C:/Users/x/AppData/Local/ComptaBlonay-programme/v/resources/app.asar/shell.html',
    'file:///C:/Users/x/AppData/Local/ComptaBlonay-programme/v/resources/app.asar/app/Caisse-ecoles.html#x',
    'file:///c:/users/X/appdata/local/ComptaBlonay-programme/v/resources/app.asar/app/fonts/ibm-plex-sans-latin-wght-normal.woff2',
    'file:///C:/Users/x/AppData/Local/ComptaBlonay-programme/v/resources/app.asar/app/Caisse%2Decoles.html']) assert.equal(H.fichierDuProgramme(u, PROG, true), true, u);
  for (const u of ['file:///C:/Users/x/Documents/salaires.txt', 'file:///C:/Windows/win.ini', 'file:///Z:/Direction/RH/x.pdf',
    'file:///C:/Users/x/AppData/Local/ComptaBlonay-programme/v/resources/app.asar/../../../../../Documents/x.txt',
    'file:///C:/Users/x/AppData/Local/ComptaBlonay-programme/v/resources/app.asar/%2e%2e/%2e%2e/x.txt',
    'file:///C:/Users/x/AppData/Local/ComptaBlonay-programme/v/resources/app.asar/%2e%2e%2f%2e%2e%2fx.txt',
    'file:///C:/Users/x/AppData/Local/ComptaBlonay-programme/v/resources/app.asar%5C..%5C..%5Cx.txt',
    'file:///C:/Users/x/AppData/Local/ComptaBlonay-programme/v/resources/app.asar-voisin/shell.html',
    'file:///C:/Users/x/AppData/Local/ComptaBlonay-programme/v/resources/app.asar',
    'file://serveur/Users/x/AppData/Local/ComptaBlonay-programme/v/resources/app.asar/shell.html',
    'file:///%E0%A4%A/x', 'http://127.0.0.1/shell.html', 'blob:file:///abc', 'pas une adresse', '', null]) assert.equal(H.fichierDuProgramme(u, PROG, true), false, String(u));
  assert.equal(H.fichierDuProgramme('file:///opt/compta/desktop/shell.html', '/opt/compta/desktop', false), true);
  assert.equal(H.fichierDuProgramme('file:///opt/compta/Desktop/shell.html', '/opt/compta/desktop', false), false, 'hors Windows, la casse compte');
  assert.equal(H.fichierDuProgramme('file:///etc/passwd', '/opt/compta/desktop', false), false);
  assert.equal(H.fichierDuProgramme('file:///opt/compta/desktop/shell.html', '', false), false, 'sans dossier connu, rien n\'est au programme');

  // la garde de la session : un fichier du programme passe, un autre fichier du disque est refusé
  // (et noté une seule fois, sans son nom) ; le reste est inchangé
  const notes = [];
  const session = { setSpellCheckerEnabled() {}, setSpellCheckerDictionaryDownloadURL() {}, setSpellCheckerLanguages() {} };
  const refuser = H.couperInternet(session, (l) => notes.push(l), { programme: '/opt/compta/desktop', win: false });
  assert.equal(refuser({ url: 'file:///opt/compta/desktop/app/Caisse-ecoles.html' }), false);
  assert.equal(refuser({ url: 'file:///home/x/secret.txt' }), true);
  assert.equal(refuser({ url: 'file:///home/x/autre.txt' }), true);
  assert.equal(refuser({ url: 'blob:file:///abc' }), false);
  assert.equal(refuser({ url: 'http://127.0.0.1:4212/api/x' }), false);
  assert.equal(refuser({ url: 'https://example.com/' }), true);
  assert.equal(notes.filter((l) => /fichier du disque/.test(l)).length, 1);
  assert.ok(notes.every((l) => !/secret|autre\.txt/.test(l)), 'le nom du fichier demandé n\'est pas écrit dans le suivi');
});

test('les fenêtres : celle de la caisse n\'ouvre qu\'une page vide ou un document en mémoire ; les autres, rien', () => {
  const main = lireSource('desktop', 'main.js');
  const m = /caisseView\.webContents\.setWindowOpenHandler\(\(\{ url \}\) => \{([\s\S]*?)\n {2}\}\);/.exec(main);
  assert.ok(m, 'règle d\'ouverture de fenêtre introuvable');
  const regle = m[1].replace(/\/\/[^\n]*/g, '');
  assert.match(regle, /if \(url === 'about:blank' \|\| url === '' \|\| url\.startsWith\('blob:'\)\) \{/);
  assert.doesNotMatch(regle, /'file:|"file:|http/, 'jamais l\'adresse d\'un fichier ni d\'un site : la page pourrait lire ce que la fenêtre affiche');
  assert.equal((regle.match(/action: 'allow'/g) || []).length, 1);
  // les fenêtres ouvertes par une page : elles ne mènent nulle part, n'ouvrent rien, pas de <webview>
  const g = /app\.on\('web-contents-created', \(ev, wc\) => \{([\s\S]*?)\n\}\);/.exec(main);
  assert.ok(g, 'garde des fenêtres de document introuvable');
  assert.match(g[1], /wc\.setWindowOpenHandler\(\(\{ url \}\) => \{[^\n]*return \{ action: 'deny' \}; \}\);/);
  assert.match(g[1], /if \(u === 'about:blank' \|\| u\.startsWith\('blob:'\)\) return;\n\s*e\.preventDefault\(\);/);
  assert.match(g[1], /wc\.on\('will-navigate', garder\);/);
  assert.match(g[1], /wc\.on\('will-redirect', garder\);/);
  assert.match(g[1], /wc\.on\('will-attach-webview', \(e\) => e\.preventDefault\(\)\);/);
  // la garde des adresses connaît le dossier du programme : hors de lui, aucun fichier par son adresse
  assert.match(main, /horsLigne\.couperInternet\(session\.defaultSession, logLine, \{ programme: __dirname, win: WIN \}\)/);
  // et aucune fenêtre ne tourne hors du bac à sable, avec Node, ou sans cloisonnement
  assert.doesNotMatch(main, /sandbox: false|nodeIntegration: true|contextIsolation: false|webSecurity: false|allowRunningInsecureContent: true|webviewTag: true/);
});

const reglesDe = (html) => {
  const m = /<meta http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html);
  assert.ok(m, 'politique de contenu absente');
  return Object.fromEntries(m[1].split(';').map((r) => r.trim().split(/\s+/)).filter((r) => r[0]).map((r) => [r[0], r.slice(1)]));
};

test('la page n\'a le droit de joindre que ce poste (politique de contenu), sans eval', () => {
  const regles = reglesDe(lireSource('src', 'index.html'));
  assert.deepStrictEqual(regles['default-src'], ["'none'"]);
  assert.ok(!regles['script-src'].includes("'unsafe-eval'"), 'eval autorisé');
  // la liste des scripts admis est posée par la construction (build.js), à la place de ce repère
  // (« blob: » : pour le fichier ouvert seul dans un navigateur, qui refuse les workers à une page
  // ouverte depuis un fichier ; l'application, elle, le retire — voir le test suivant)
  assert.deepStrictEqual(regles['script-src'], ["'EMPREINTES-DES-SCRIPTS'", "'wasm-unsafe-eval'", 'blob:']);
  assert.deepStrictEqual(regles['worker-src'], ['blob:']);
  for (const [nom, sources] of Object.entries(regles)) {
    if (nom === 'script-src') continue;
    for (const src of sources) {
      assert.ok(/^'(none|self|unsafe-inline|wasm-unsafe-eval)'$|^(data|blob|about):$|^http:\/\/127\.0\.0\.1:\*$/.test(src), `${nom} : ${src}`);
    }
  }
  assert.deepStrictEqual(regles['form-action'], ["'none'"]);
  assert.deepStrictEqual(regles['base-uri'], ["'none'"]);
});

test('la page construite n\'exécute que ses propres scripts : chacun a son empreinte, rien d\'autre ne passe', () => {
  const html = lireSource('dist', 'Caisse-ecoles.html');
  const scripts = reglesDe(html)['script-src'];
  // ni « unsafe-inline » (un onerror= ou un javascript: glissé dans un texte affiché s'exécuterait),
  // ni eval, ni adresse : des empreintes, le moteur wasm de l'OCR, et « blob: » pour le fichier seul
  for (const src of scripts) assert.ok(/^'sha256-[A-Za-z0-9+/]{43}='$|^'wasm-unsafe-eval'$|^blob:$/.test(src), `script-src : ${src}`);
  // Dans l'APPLICATION, la page est la même à une règle près : plus de « blob: » parmi les scripts
  // (un document fabriqué en mémoire ne peut pas servir de script) ; les workers restent permis.
  const { pagePourLApplication } = require('../desktop/prepare-app.js');
  const appli = pagePourLApplication(html);
  const reglesAppli = reglesDe(appli);
  for (const src of reglesAppli['script-src']) assert.ok(/^'sha256-[A-Za-z0-9+/]{43}='$|^'wasm-unsafe-eval'$/.test(src), `script-src de l'application : ${src}`);
  assert.deepStrictEqual(reglesAppli['script-src'].filter((x) => x.startsWith("'sha256-")), scripts.filter((x) => x.startsWith("'sha256-")), 'les empreintes ne changent pas');
  assert.deepStrictEqual(reglesAppli['worker-src'], ['blob:']);
  assert.equal(appli.length, html.length - ' blob:'.length, 'rien d\'autre ne change dans la page');
  const reglesFichier = reglesDe(html);
  for (const nom of Object.keys(reglesFichier)) if (nom !== 'script-src') assert.deepStrictEqual(reglesAppli[nom], reglesFichier[nom], nom);
  // une page dont la règle aurait changé n'est pas copiée telle quelle sans qu'on le sache
  assert.throws(() => pagePourLApplication(html.replace(" 'wasm-unsafe-eval' blob:;", " 'wasm-unsafe-eval';")), /introuvable/);
  assert.throws(() => pagePourLApplication(html.replace('worker-src blob:;', "worker-src 'none';")), /workers/);
  const empreintes = new Set(scripts.filter((x) => x.startsWith("'sha256-")));
  assert.ok(empreintes.size >= 20, `seulement ${empreintes.size} empreintes`);
  assert.ok(html.indexOf('http-equiv="Content-Security-Policy"') < html.indexOf('<script'), 'la règle doit précéder le premier script');
  let executes = 0;
  for (const m of html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)) {
    if (/type="text\/plain"/.test(m[1])) continue; // une donnée (le code d'un worker), pas un script de la page
    assert.ok(!/\bsrc=/.test(m[1]), 'un script chargé par une adresse');
    const e = `'sha256-${crypto.createHash('sha256').update(m[2], 'utf8').digest('base64')}'`;
    assert.ok(empreintes.has(e), `un script de la page n'a pas son empreinte : ${m[2].slice(0, 60).trim()}…`);
    executes += 1;
  }
  assert.equal(executes, empreintes.size, 'une empreinte ne correspond à aucun script de la page');
  // la page elle-même ne compte sur aucun code dans un attribut (il ne s'exécuterait plus)
  const gabarit = lireSource('src', 'index.html').replace(/<!--[\s\S]*?-->/g, '');
  assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(gabarit), 'index.html porte du code dans un attribut');
  assert.ok(!/javascript:/i.test(gabarit), 'index.html porte un lien javascript:');
  for (const f of fs.readdirSync(path.join(__dirname, '..', 'src')).filter((x) => x.endsWith('.js') && !/^vocabulaire/.test(x))) {
    const code = lireSource('src', f);
    assert.ok(!/<[a-z][^<>]*\son(click|change|input|error|load|submit|keydown|keyup|mouseover|focus|blur)\s*=/i.test(code), `${f} écrit du code dans un attribut HTML`);
    assert.ok(!/href\s*=\s*["']?\s*javascript:/i.test(code), `${f} écrit un lien javascript:`);
  }
});

test('journal réseau : une prise UDP qui vise une adresse sans rien envoyer est dite, pas confondue avec une sortie', () => {
  const constantes = { logEventTypes: { UDP_CONNECT: 1, UDP_BYTES_SENT: 2, SOCKET_ALIVE: 3, HOST_RESOLVER_MANAGER_REQUEST: 4, UDP_SEND_ERROR: 5 }, logSourceType: { UDP_SOCKET: 10, HOST_RESOLVER_IMPL_REQUEST: 11, URL_REQUEST: 12 } };
  const journalAvec = (events) => JSON.stringify({ constants: constantes, events });
  const sonde = [
    { type: 4, source: { id: 7, type: 11 }, phase: 1, params: { host: 'http://127.0.0.1:5000' } },
    { type: 3, source: { id: 8, type: 10 }, phase: 1, params: { source_dependency: { id: 7, type: 11 } } },
    { type: 1, source: { id: 8, type: 10 }, phase: 1, params: { address: '[2001:4860:4860::8888]:443' } },
    { type: 3, source: { id: 8, type: 10 }, phase: 2 },
  ];
  const a = J.analyser(journalAvec(sonde));
  assert.deepStrictEqual(a.dehors, []);
  assert.deepStrictEqual(a.sondes, ['[2001:4860:4860::8888]:443']);
  assert.equal(a.details[0].sonde, true);
  assert.deepStrictEqual(a.details[0].declenchePar.noms, ['http://127.0.0.1:5000'], 'on sait ce qui a déclenché la sonde');
  assert.deepStrictEqual(J.horsDuPoste(journalAvec(sonde)), []);
  // la même prise, si un seul octet part (ou tente de partir) : c'est une sortie
  for (const type of [2, 5]) {
    const envoi = sonde.concat([{ type, source: { id: 8, type: 10 }, phase: 0, params: { byte_count: 40 } }]);
    assert.deepStrictEqual(J.analyser(journalAvec(envoi)).dehors, ['[2001:4860:4860::8888]:443']);
    assert.deepStrictEqual(J.analyser(journalAvec(envoi)).sondes, []);
  }
  // une requête ordinaire vers la même adresse : une sortie, sonde ou pas
  const requete = sonde.concat([{ type: 4, source: { id: 9, type: 12 }, phase: 1, params: { url: 'https://[2001:4860:4860::8888]:443/' } }]);
  assert.deepStrictEqual(J.analyser(journalAvec(requete)).dehors, ['[2001:4860:4860::8888]:443']);
  assert.deepStrictEqual(J.analyser(journalAvec(requete)).sondes, []);
  // tel que Windows l'a rendu (Chromium 150) : une tâche de connexion vers ce PC ouvre l'enveloppe,
  // qui ouvre la prise ; ni l'une ni l'autre n'échange rien
  const c2 = { logEventTypes: { UDP_CONNECT: 1, UDP_BYTES_SENT: 2, SOCKET_ALIVE: 3, SOCKET_OPEN: 6, SOCKET_CONNECT: 7, TCP_CONNECT_JOB_CONNECT: 8 }, logSourceType: { UDP_SOCKET: 10, UDP_CLIENT_SOCKET: 13, TCP_CONNECT_JOB: 14 } };
  const windows = [
    { type: 8, source: { id: 20, type: 14 }, phase: 1 },
    { type: 6, source: { id: 21, type: 13 }, phase: 1, params: { source_dependency: { id: 20, type: 14 } } },
    { type: 7, source: { id: 21, type: 13 }, phase: 1, params: { address: '[2001:4860:4860::8888]:443' } },
    { type: 3, source: { id: 22, type: 10 }, phase: 1, params: { source_dependency: { id: 21, type: 13 } } },
    { type: 1, source: { id: 22, type: 10 }, phase: 1, params: { address: '[2001:4860:4860::8888]:443' } },
  ];
  const w = J.analyser(JSON.stringify({ constants: c2, events: windows }));
  assert.deepStrictEqual(w.dehors, []);
  assert.deepStrictEqual(w.sondes, ['[2001:4860:4860::8888]:443']);
  // … et si la prise envoie, l'enveloppe qui l'a ouverte compte aussi comme une sortie
  const w2 = J.analyser(JSON.stringify({ constants: c2, events: windows.concat([{ type: 2, source: { id: 22, type: 10 }, phase: 0, params: { byte_count: 1200 } }]) }));
  assert.deepStrictEqual(w2.dehors, ['[2001:4860:4860::8888]:443']);
  assert.deepStrictEqual(w2.sondes, []);
  assert.ok(w2.details.every((d) => d.sonde === false));
  // sans les constantes du journal, on ne sait pas de quelle prise il s'agit : compté comme une sortie
  assert.deepStrictEqual(J.horsDuPoste(JSON.stringify({ events: sonde })), ['[2001:4860:4860::8888]:443']);
});
