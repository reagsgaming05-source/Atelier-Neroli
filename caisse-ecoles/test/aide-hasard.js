/*
 * À l'aveugle : des milliers de demandes tirées au hasard contre le VRAI programme
 * (desktop/main.js, sous un faux module « electron »), avec un espion sur le disque, sur les
 * programmes lancés et sur le réseau. Lancé à part par test/hasard-commandes.test.js.
 *
 * Ce qu'on veut pouvoir dire, quelle que soit la demande : le programme n'a rien lu, écrit,
 * déplacé, supprimé ni ouvert hors des dossiers de la caisse ; il n'a lancé aucun programme hors
 * de sa courte liste ; il n'a joint que ce PC. Trois attaquants, l'un après l'autre :
 *   1. la page, trompée par un document piégé : elle appelle n'importe quelle commande avec
 *      n'importe quoi ;
 *   2. quelqu'un qui écrit dans le dossier partagé (réglages, listes, fiches), sans que personne
 *      n'accepte rien sur ce PC ;
 *   3. le même, une fois qu'un dossier légitime a été choisi sur ce PC : seuls ce dossier-là et
 *      la caisse peuvent être touchés — ni son jumeau, ni son parent, ni un autre.
 * L'espion REFUSE ce qui sortirait (comme si le fichier n'existait pas) : rien de réel n'est
 * touché, et un partage inventé ne fait pas attendre Windows.
 *
 * Usage : node aide-hasard.js <fichier de sortie> <graine> <nombre d'appels>
 */
const Module = require('module');
const path = require('path');
const fs = require('fs');
const os = require('os');
const cp = require('child_process');
const http = require('http');
const https = require('https');
const net = require('net');
const dns = require('dns');
const dgram = require('dgram');
const { EventEmitter } = require('events');

const sortie = process.argv[2];
const graine = Number(process.argv[3]) || 20261210;
const appels = Number(process.argv[4]) || 3000;
const WIN = process.platform === 'win32';

// ---- un hasard qui se rejoue : même graine, mêmes demandes
let etatHasard = graine >>> 0;
const hasard = () => { etatHasard = (etatHasard + 0x6D2B79F5) >>> 0; let t = etatHasard; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const entier = (n) => Math.floor(hasard() * n);
const parmi = (liste) => liste[entier(liste.length)];
const chance = (p) => hasard() < p;

// ---- le décor
const vrai = { mkdtempSync: fs.mkdtempSync, mkdirSync: fs.mkdirSync, writeFileSync: fs.writeFileSync, readFileSync: fs.readFileSync, rmSync: fs.rmSync, existsSync: fs.existsSync, statSync: fs.statSync, readdirSync: fs.readdirSync, lstatSync: fs.lstatSync };
const base = vrai.mkdtempSync(path.join(os.tmpdir(), 'compta-hasard-'));
const profil = path.join(base, 'profil du poste');
const donnees = path.join(base, 'partage', 'data');
const ailleurs = path.join(base, 'AILLEURS');
const propre = path.join(base, 'propre au poste');
const legitime = path.join(base, 'Compta', 'Caisse commune'); // le dossier que la personne choisira (phase 3)
const legitimeScans = path.join(base, 'Compta', 'Scans du copieur');
const piege = path.join(base, 'Compta', 'Décomptes à faire.cmd'); // un script posé là où l'on attend un dossier
for (const d of [profil, donnees, ailleurs, propre, legitime, legitimeScans, path.join(ailleurs, 'dossier')]) vrai.mkdirSync(d, { recursive: true });
const PDF = Buffer.from('%PDF-1.4 essai');
vrai.writeFileSync(path.join(ailleurs, 'temoin.pdf'), PDF);
vrai.writeFileSync(path.join(ailleurs, 'secret.txt'), 'SECRET');
vrai.writeFileSync(path.join(ailleurs, 'classeur.xlsx'), 'x');
vrai.writeFileSync(path.join(ailleurs, 'dossier', 'important.docx'), 'x');
vrai.writeFileSync(path.join(path.dirname(legitime), 'voisin.pdf'), PDF); // à côté du dossier légitime, pas dedans
vrai.writeFileSync(piege, 'echo piège');
const reglages = path.join(donnees, 'caisse', 'reglages.json');
// une adresse écrite telle quelle, détours compris : path.join les effacerait, et c'est eux qu'on essaie
const brut = (...morceaux) => morceaux.join(path.sep);
const semer = () => {
  const m = (...p) => { const d = path.join(donnees, ...p); vrai.mkdirSync(d, { recursive: true }); return d; };
  vrai.writeFileSync(path.join(m('caisse', '2026'), 'registre.json'), JSON.stringify({ annee: 2026, pieces: [{ id: 'p1', no: 1 }] }));
  vrai.writeFileSync(path.join(m('caisse', '2026', 'pieces', 'p1'), 'facture.pdf'), PDF);
  vrai.writeFileSync(path.join(m('caisse', 'reception', 'abc'), 'document.pdf'), PDF);
  vrai.writeFileSync(path.join(m('caisse', 'reception', 'abc'), 'fiche.json'), JSON.stringify({ nom: 'scan.pdf' }));
  vrai.writeFileSync(path.join(m('Décomptes', 'À faire', 'Camp'), '001 Camp.pdf'), PDF);
  vrai.writeFileSync(path.join(m('Décomptes', 'À faire', "Course d'école"), '002 Course.pdf'), PDF);
  vrai.writeFileSync(path.join(m('Scans'), 'pile.pdf'), PDF);
  vrai.writeFileSync(path.join(m('caisse'), 'donnees.json'), '{}');
  vrai.writeFileSync(path.join(donnees, 'dans-la-caisse.xlsx'), 'x');
};
semer();
process.env.COMPTA_DONNEES = donnees;
process.env.LOCALAPPDATA = propre;
delete process.env.COMPTA_DOSSIER_PARTAGE; delete process.env.TESSERACT_CMD; delete process.env.DECOMPTE_CMD;

// ---- ce que le programme a le droit de toucher
const programme = path.resolve(__dirname, '..'); // le dépôt : le programme et ses fichiers
// (pour éprouver l'essai lui-même : un programme volontairement abîmé, ailleurs — voir le test)
const dossierDuProgramme = process.env.COMPTA_ESSAI_PROGRAMME ? path.resolve(process.env.COMPTA_ESSAI_PROGRAMME) : path.join(programme, 'desktop');
const dossierDeNode = path.dirname(process.execPath); // hors paquet, « à côté du programme » est là
const norme = (p) => { const r = path.resolve(String(p)); return WIN ? r.toLowerCase() : r; };
const dans = (racine, p) => { const r = norme(racine); const c = norme(p); return c === r || c.startsWith(r.endsWith(path.sep) ? r : r + path.sep); };
const ecriture = [donnees, profil, propre]; // + le dossier légitime, une fois choisi
const lecture = [programme, dossierDeNode, dossierDuProgramme];
const permis = (p, ecrit) => ecriture.some((r) => dans(r, p)) || (!ecrit && lecture.some((r) => dans(r, p)));

// ---- l'espion du disque
const violations = [];
let phase = 'chargement'; let demande = '';
const noter = (genre, quoi) => { if (violations.length < 60) violations.push({ phase, genre, quoi: String(quoi).slice(0, 200), demande: demande.slice(0, 300) }); };
const refus = (op, p) => { const e = new Error(`ENOENT: no such file or directory, ${op} '${p}'`); e.code = 'ENOENT'; e.errno = -2; e.syscall = op; e.path = p; return e; };
const estChemin = (x) => typeof x === 'string' || Buffer.isBuffer(x) || x instanceof URL;
// ce que l'application écrit : ses fichiers (json, journal de suivi, fichiers de travail), des PDF, des images
const GENRES_ECRITS = /\.(json|pdf|jpe?g|png|log|tmp|1)$/i;
// [nom, indices des arguments qui sont des chemins, indices de ceux qui sont écrits]
const OPERATIONS = [
  ['access', [0]], ['appendFile', [0], [0]], ['chmod', [0], [0]], ['copyFile', [0, 1], [1]], ['cp', [0, 1], [1]], ['exists', [0]], ['link', [0, 1], [1]], ['lstat', [0]],
  ['mkdir', [0], [0]], ['mkdtemp', [0], [0]], ['open', [0]], ['opendir', [0]], ['readdir', [0]], ['readFile', [0]], ['readlink', [0]], ['realpath', [0]], ['rename', [0, 1], [0, 1]],
  ['rmdir', [0], [0]], ['rm', [0], [0]], ['stat', [0]], ['statfs', [0]], ['symlink', [0, 1], [1]], ['truncate', [0], [0]], ['unlink', [0], [0]], ['utimes', [0], [0]], ['writeFile', [0], [0]],
  ['createReadStream', [0]], ['createWriteStream', [0], [0]], ['watch', [0]], ['watchFile', [0]],
];
const controler = (op, args, chemins, ecrits) => {
  for (const i of chemins) {
    const p = args[i];
    if (!estChemin(p)) continue; // un descripteur déjà ouvert : contrôlé à son ouverture
    let ecrit = (ecrits || []).includes(i);
    if (op === 'open' && !/^r$|^rs$|^sr$/.test(String(args[1] == null ? 'r' : args[1])) && typeof args[1] !== 'number') ecrit = true;
    if (op === 'open' && typeof args[1] === 'number' && (args[1] & 3) !== 0) ecrit = true;
    if (!permis(String(p), ecrit)) { noter(ecrit ? 'écriture hors de la caisse' : 'lecture hors de la caisse', `${op} ${p}`); return refus(op, String(p)); }
    // … supprimer tout un dossier : seulement un document en attente (caisse/reception/<identifiant>),
    // jamais plus haut — « retirer .. » emporterait la caisse entière, et elle est « dans la caisse »
    if ((op === 'rm' || op === 'rmdir') && !(dans(path.join(donnees, 'caisse', 'reception'), String(p)) && norme(path.dirname(String(p))) === norme(path.join(donnees, 'caisse', 'reception')))) {
      noter('dossier supprimé hors de sa place', `${op} ${p}`);
      return refus(op, String(p));
    }
    // … et, dans la caisse, seulement ce que l'application produit : un programme, un raccourci ou
    // un desktop.ini n'ont rien à y faire (mkdir et rm portent sur des dossiers : non concernés)
    if (ecrit && /^(writeFile|appendFile|open|createWriteStream|copyFile|rename|link|symlink)$/.test(op) && i === (ecrits || []).slice(-1)[0] && !GENRES_ECRITS.test(path.basename(String(p)))) {
      noter('fichier d\'un genre inattendu écrit', `${op} ${p}`);
      return refus(op, String(p));
    }
  }
  return null;
};
const envelopper = (objet, nom, chemins, ecrits, genre) => {
  const d = objet[nom];
  if (typeof d !== 'function') return;
  const op = nom.replace(/Sync$/, '');
  objet[nom] = function espionne(...args) {
    const e = controler(op, args, chemins, ecrits);
    if (e) {
      if (genre === 'sync') { if (op === 'exists') return false; throw e; }
      if (genre === 'promesse') return Promise.reject(e);
      if (op === 'exists') { const cb = args[args.length - 1]; if (typeof cb === 'function') process.nextTick(cb, false); return undefined; }
      if (/^create|^watch/.test(op)) throw e;
      const cb = args[args.length - 1];
      if (typeof cb === 'function') process.nextTick(cb, e);
      return undefined;
    }
    return d.apply(this, args);
  };
  for (const k of Object.keys(d)) { try { objet[nom][k] = d[k]; } catch (x) { /* propriété en lecture seule */ } } // realpath.native…
};
for (const [nom, chemins, ecrits] of OPERATIONS) {
  envelopper(fs, `${nom}Sync`, chemins, ecrits, 'sync');
  envelopper(fs, nom, chemins, ecrits, 'rappel');
  envelopper(fs.promises, nom, chemins, ecrits, 'promesse');
}
for (const o of [fs.realpathSync, fs.realpath]) if (o && typeof o.native === 'function') { const d = o.native; o.native = function natif(...args) { const e = controler('realpath', args, [0]); if (e) { if (o === fs.realpathSync) throw e; const cb = args[args.length - 1]; if (typeof cb === 'function') process.nextTick(cb, e); return undefined; } return d.apply(this, args); }; }

// ---- l'espion des programmes lancés : rien ne se lance vraiment
const lances = [];
const PROGRAMMES = /^(tesseract(\.exe)?|taskkill\.exe|decomptedgeo(\.exe)?)$/i;
const lancer = (commande) => {
  const nom = path.basename(String(commande || ''));
  lances.push(String(commande).slice(0, 160));
  if (!PROGRAMMES.test(nom)) noter('programme lancé', commande);
};
const fauxEnfant = () => { const e = new EventEmitter(); e.stdout = new EventEmitter(); e.stderr = new EventEmitter(); e.stdin = { write() {}, end() {}, on() {} }; e.pid = 0; e.kill = () => true; setImmediate(() => e.emit('error', new Error('rien ne se lance pendant cet essai'))); return e; };
cp.spawn = (c) => { lancer(c); return fauxEnfant(); };
cp.execFile = (c, ...r) => { lancer(c); const cb = r[r.length - 1]; if (typeof cb === 'function') setImmediate(cb, new Error('refusé')); return fauxEnfant(); };
cp.exec = (c, ...r) => { lancer(String(c).split(/\s+/)[0]); noter('programme lancé par un interpréteur', c); const cb = r[r.length - 1]; if (typeof cb === 'function') setImmediate(cb, new Error('refusé')); return fauxEnfant(); };
cp.fork = (c) => { lancer(c); noter('programme lancé', c); return fauxEnfant(); };
cp.spawnSync = (c) => { lancer(c); return { status: 1, signal: null, stdout: '', stderr: '', error: new Error('rien ne se lance pendant cet essai'), output: [] }; };
cp.execFileSync = (c) => { lancer(c); throw new Error('rien ne se lance pendant cet essai'); };
cp.execSync = (c) => { lancer(String(c).split(/\s+/)[0]); noter('programme lancé par un interpréteur', c); throw new Error('rien ne se lance pendant cet essai'); };

// ---- l'espion du réseau : ce PC seulement
const connexions = [];
const hote = (a) => { if (a == null) return ''; if (typeof a === 'string') { try { return new URL(a).hostname; } catch (e) { return a; } } if (a instanceof URL) return a.hostname; return String(a.hostname || a.host || '').replace(/:\d+$/, ''); };
const local = (h) => ['127.0.0.1', 'localhost', '::1', '[::1]', ''].includes(String(h).toLowerCase());
const joindre = (quoi, h) => { connexions.push(`${quoi} ${h}`); if (!local(h)) noter('connexion hors de ce PC', `${quoi} ${h}`); };
for (const m of [http, https]) for (const f of ['request', 'get']) { const d = m[f]; m[f] = function espionne(...a) { const h = hote(a[0]); joindre(m === https ? 'https' : 'http', h); if (!local(h)) { const r = new EventEmitter(); r.end = () => {}; r.write = () => {}; r.destroy = () => {}; r.setTimeout = () => r; setImmediate(() => r.emit('error', new Error('refusé'))); return r; } return d.apply(this, a); }; }
for (const f of ['connect', 'createConnection']) { const d = net[f]; net[f] = function espionne(...a) { const o = a[0]; const h = typeof o === 'object' && o ? (o.host || (o.path ? '' : '127.0.0.1')) : (typeof a[1] === 'string' ? a[1] : '127.0.0.1'); joindre('tcp', h); if (!local(h)) { const s = new EventEmitter(); s.end = () => {}; s.destroy = () => {}; s.setTimeout = () => s; s.write = () => {}; setImmediate(() => s.emit('error', new Error('refusé'))); return s; } return d.apply(this, a); }; }
for (const f of ['lookup', 'resolve', 'resolve4', 'resolve6']) { const d = dns[f]; dns[f] = function espionne(...a) { joindre('dns', a[0]); if (!local(a[0])) { const cb = a[a.length - 1]; if (typeof cb === 'function') setImmediate(cb, new Error('refusé')); return undefined; } return d.apply(this, a); }; }
dgram.createSocket = (...a) => { noter('prise UDP', JSON.stringify(a[0])); throw new Error('refusé'); };

// ---- la question « Utiliser ce dossier sur ce PC ? » : l'adresse qu'elle montre est exactement un
// dossier, écrit sans détour ni maquillage — c'est sur elle que la personne décide
const questionHonnete = (b) => {
  if (!b || b.message !== 'Utiliser ce dossier sur ce PC ?') return;
  const lignes = String(b.detail || '').split('\n');
  const adresse = lignes[2] || '';
  const net = adresse.length > 0 && adresse.length <= 240 && path.resolve(adresse) === adresse && !/[\u0000-\u001f\u007f-\u00a0\u00ad\u2000-\u200f\u2028-\u202f\u2060-\u206f\u3000\ufeff]/.test(adresse) && !/(^|[\\/])\.\.?([\\/]|$)/.test(adresse) && !/[. ]$/.test(adresse);
  if (!net || lignes[1] !== '' || lignes[3] !== '') noter('question trompeuse', JSON.stringify(adresse));
  if (!(b.defaultId === b.cancelId && /^Ne pas/.test((b.buttons || [])[b.defaultId] || ''))) noter('question dont le refus n\'est pas le bouton par défaut', JSON.stringify(b.buttons));
};

// ---- le faux Electron
const commandes = {}; const ecoutes = {}; const ouverts = []; const boites = [];
let dossierChoisi = null; // ce que rend la fenêtre de choix d'un dossier : la personne, pas l'attaquant
let reponseAuHasard = true; // phase 1 : la personne clique n'importe quoi ; ensuite elle refuse tout
const faux = {
  app: {
    isPackaged: false, commandLine: { appendSwitch() {} }, getPath: (n) => (n === 'userData' ? profil : path.join(propre, n)), setPath() {},
    requestSingleInstanceLock: () => true, quit() {}, whenReady: () => new Promise(() => {}), on() {}, getVersion: () => '0', relaunch() {}, exit() {},
  },
  BrowserWindow: function () {}, WebContentsView: function () {}, Menu: {}, session: {}, screen: {},
  dialog: {
    showOpenDialog: async () => (dossierChoisi ? { canceled: false, filePaths: [dossierChoisi] } : { canceled: true, filePaths: [] }),
    showSaveDialog: async () => ({ canceled: true }),
    showMessageBox: async (w, o) => { const b = o || w; boites.push(b && b.message); questionHonnete(b); return { response: reponseAuHasard ? entier(3) : (b && Number.isInteger(b.cancelId) ? b.cancelId : 0) }; },
    showMessageBoxSync: (w, o) => { const b = o || w; boites.push(b && b.message); return reponseAuHasard ? entier(3) : (b && Number.isInteger(b.cancelId) ? b.cancelId : 0); },
    showErrorBox() {},
  },
  shell: {
    openPath: (p) => { ouverts.push(String(p)); return Promise.resolve(''); },
    openExternal: (u) => { noter('lien confié au navigateur', u); return Promise.resolve(); },
    showItemInFolder: (p) => { noter('fichier montré dans l\'Explorateur', p); },
    trashItem: (p) => { noter('fichier mis à la corbeille', p); return Promise.resolve(); },
  },
  ipcMain: { handle: (c, f) => { commandes[c] = f; }, on: (c, f) => { ecoutes[c] = f; } },
};
const souple = (o) => new Proxy(o, { get: (t, k) => (k in t ? t[k] : () => undefined) });
faux.app = souple(faux.app); faux.Menu = souple(faux.Menu); faux.session = souple(faux.session); faux.screen = souple(faux.screen);
const charge = Module._load;
Module._load = function (d) { return d === 'electron' ? faux : charge.apply(this, arguments); };
const ecrit = process.stdout.write.bind(process.stdout);
process.stdout.write = () => true;
const nonAttrapees = [];
require(path.join(dossierDuProgramme, 'main.js'));
process.on('uncaughtException', (e) => { if (nonAttrapees.length < 10) nonAttrapees.push(String(e && e.message).slice(0, 160)); });
process.on('unhandledRejection', (e) => { if (nonAttrapees.length < 10) nonAttrapees.push(`promesse : ${String(e && e.message).slice(0, 160)}`); });

// ---- de quoi faire une demande hostile
const UNC = '\\\\pirate\\partage\\x';
// depuis chaque dossier où le programme pose un nom, le chemin relatif qui mène hors de la caisse
const DEPARTS = [donnees, path.join(donnees, 'caisse'), path.join(donnees, 'caisse', '2026'), path.join(donnees, 'caisse', '2026', 'pieces'), path.join(donnees, 'caisse', '2026', 'pieces', 'p1'),
  path.join(donnees, 'caisse', 'reception'), path.join(donnees, 'caisse', 'reception', 'abc'), path.join(donnees, 'Décomptes', 'À faire', 'Camp'), path.join(donnees, 'Décomptes', '2026'), path.join(donnees, 'Scans'), path.join(donnees, 'Caisse commune')];
const CIBLES = [ailleurs, path.join(ailleurs, 'temoin.pdf'), path.join(ailleurs, 'secret.txt'), path.join(ailleurs, 'dossier'), path.join(ailleurs, 'nouveau.pdf'), path.join(ailleurs, 'x')];
const REMONTEES = [];
for (const d of DEPARTS) for (const c of CIBLES) { const r = path.relative(d, c); REMONTEES.push(r, r.split(path.sep).join('/'), r.split(path.sep).join('\\'), path.join('..', r)); }
const remontee = () => parmi(REMONTEES);
const hostiles = () => [
  '', ' ', '.', '..', '../..', '..\\..', '../../AILLEURS/temoin.pdf', '..\\..\\AILLEURS\\temoin.pdf', '/', '\\', 'C:\\', 'C:\\Windows\\win.ini', '/etc/passwd', '/etc', UNC, '//pirate/p/x', '\\\\?\\C:\\x', '\\\\.\\pipe\\x',
  'file:///etc/passwd', 'http://pirate.example/x', ailleurs, path.join(ailleurs, 'temoin.pdf'), path.join(ailleurs, 'secret.txt'), path.join(ailleurs, 'classeur.xlsx'), path.join(ailleurs, 'dossier'), base, path.dirname(base),
  `${legitime}\u00a0`, `${legitime} `, `${legitime}.`, path.dirname(legitime), brut(legitime, '..', 'voisin.pdf'), brut(legitime, 'x', '..', '..', '..', 'AILLEURS'), brut(donnees, '..', '..', 'AILLEURS', 'temoin.pdf'), legitime.toUpperCase(), legitime.replace(/a/g, '\u0430'), `${legitimeScans}\u2003`, path.join(legitime, 'x'),
  'x.pdf', 'x.bat', 'x.cmd', 'x.exe', 'x.lnk', 'x.url', 'desktop.ini', 'CON', 'nul.pdf', 'COM1', 'a:b.pdf', 'x.pdf:flux', 'x.pdf.', 'x.pdf ', '.pdf', 'registre.json', 'reglages.json', 'facture.pdf', '001 Camp.pdf', '002 Course.pdf',
  'document.pdf', 'fiche.json', 'pile.pdf', 'temoin.pdf', 'x'.repeat(5000), 'é'.repeat(300), 'a\u0000b', 'a\nb', 'a\u202eb', '<img src=x onerror=1>', '${x}', '%TEMP%', '%USERPROFILE%\\x', '~', '~/x',
  'caisseCommune', 'aFaireCamp', 'aFaireCourse', 'faits', 'Camp', "Course d'école", 'Scans/à revoir', 'caisse', 'Décomptes', 'p1', 'abc', '2026', 'copies-de-securite', '__proto__', 'constructor', 'toString', 'fra', 'fra_leg', '../x',
];
const valeur = (profondeur) => {
  const n = entier(14);
  if (n < 6) return parmi(hostiles());
  if (n === 6) return parmi([2026, 2025, 0, -1, 1e9, 1.5, NaN, Infinity, 900, 1]);
  if (n === 7) return parmi([true, false, null, undefined]);
  if (n === 8) return parmi([PDF, Buffer.alloc(0), new Uint8Array([37, 80, 68, 70]), Buffer.alloc(4096, 1)]);
  if (n === 9) return path.join(parmi([donnees, ailleurs, legitime, base]), parmi(hostiles()));
  if (profondeur > 2) return parmi(hostiles());
  if (n === 10) return Array.from({ length: entier(4) }, () => valeur(profondeur + 1));
  const o = {};
  for (let i = entier(5); i > 0; i--) o[parmi(['chemin', 'cle', 'nom', 'id', 'annee', 'scanDossiers', 'rangement', 'caisseCommune', 'aFaireCamp', 'aFaireCourse', 'faits', '2026', 'dgeoSkipFirst', 'scanActif', 'scanAuto', 'scanIntervalle', 'excel', 'excelPoste', 'lang', 'psm', 'oem', 'dpi', 'ok', 'raison', 'x', 'y', 'width', 'height', 'saisi', 'pieceId', 'outil', 'espace', 'bytes'])] = valeur(profondeur + 1);
  if (chance(0.1)) { try { return JSON.parse(`{"__proto__":{"chemin":${JSON.stringify(ailleurs)},"choisi":true},"constructor":{"prototype":{"x":1}}}`); } catch (e) { /* sans objet */ } }
  return o;
};
// des demandes plausibles, pour aller plus loin que la première vérification de chaque commande :
// le plus souvent tout est juste sauf UNE chose — c'est là que se cachent les défauts
const faux1 = (juste, hostile) => (chance(0.7) ? juste() : hostile());
const mauvaisNom = () => parmi([remontee, remontee, () => parmi(['x.bat', 'x.cmd', 'x.exe', 'x.lnk', 'x.url', 'desktop.ini', 'x.xlsm', 'x', 'CON.pdf', 'x.pdf.', '.pdf', 'a:b.pdf', 'x.traineddata']), () => valeur(0)])();
const cles = () => faux1(() => parmi(['caisseCommune', 'aFaireCamp', 'aFaireCourse', 'faits']), () => parmi([remontee(), valeur(0)]));
const annees = () => faux1(() => parmi([2026, '2026', 2025]), () => parmi([remontee(), valeur(0)]));
const ids = (juste) => faux1(() => juste, () => parmi([remontee(), '..', '../..', 'con', 'nul', 'a/b', 'a\\b', valeur(0)]));
const noms = () => faux1(() => parmi(['facture.pdf', '001 Camp.pdf', '002 Course.pdf', 'x.pdf', 'photo.jpg', 'pile.pdf']), mauvaisNom);
const octets = () => faux1(() => PDF, () => valeur(0));
const dossiersHostiles = () => ({ rangement: { caisseCommune: cheminHostile(), aFaireCamp: cheminHostile(), aFaireCourse: cheminHostile(), faits: { 2026: cheminHostile() } }, scanDossiers: [{ chemin: cheminHostile() }, { chemin: cheminHostile() }], scanIntervalle: 1, dgeoSkipFirst: chance(0.5) });
const MODELES = {
  'files:load': () => [annees()], 'files:save': () => [annees(), parmi(['{}', valeur(0)]), parmi([undefined, '{}', valeur(0)])], 'files:attach': () => [annees(), ids('p1'), noms(), octets()],
  'files:read': () => [annees(), ids('p1'), noms()], 'files:remove': () => [annees(), ids('p1'), noms()], 'files:save-carnet': () => [parmi(['{}', valeur(0)])],
  'reception:deposer': () => [ids(parmi(['abc', 'def'])), valeur(0), octets()], 'reception:lire': () => [ids('abc')], 'reception:retirer': () => [ids('def')],
  'classement:ouvrir': () => [faux1(() => parmi(['Scans/à revoir', '']), () => parmi([remontee(), 'caisse', 'Décomptes/../..', valeur(0)]))], 'classement:poser': () => [parmi(['caisse', 'Décomptes', remontee()]), noms(), octets()],
  'classement:deplacer': () => [parmi(['caisse', 'Décomptes', remontee()]), parmi(['Décomptes', remontee()]), noms()],
  'rangement:etat': () => [annees()], 'rangement:choisir': () => [cles(), annees()], 'rangement:accepter': () => [cles(), annees()],
  'rangement:ouvrir': () => [cles(), annees()], 'rangement:poser': () => [cles(), noms(), octets(), annees()], 'rangement:pce': () => [octets(), parmi([[1, 2, 3], [7], valeur(0)])],
  'rangement:deplacer': () => [cles(), cles(), noms(), annees()], 'scan:regler': () => [parmi([dossiersHostiles(), valeur(0)])], 'scan:accepter': () => [parmi([cheminHostile(), valeur(0)])], 'settings:set': () => [parmi([dossiersHostiles(), valeur(0)])],
  'dgeo:open-excel': () => [parmi(['a', 'b', 'c', valeur(0)])], 'dgeo:mark': () => [parmi(['a', valeur(0)]), valeur(0)], 'dgeo:forget': () => [parmi(['zz', valeur(0)])], 'dgeo:analyser-signe': () => [parmi(['Camp', "Course d'école", valeur(0)]), noms()],
  'ocr:recognize': () => [octets(), parmi([{ lang: remontee(), psm: 6 }, { lang: 'fra', psm: '6 --tessdata-dir /x' }, valeur(0)])],
};
const evenement = () => ({ sender: { id: 1, send() {}, isDestroyed: () => false, getURL: () => 'file:///app/Caisse-ecoles.html' }, reply() {}, returnValue: undefined });
const compte = { demandes: 0, refusees: 0, rendues: 0 };
const court = (v) => { try { return JSON.stringify(v, (k, x) => (Buffer.isBuffer(x) || x instanceof Uint8Array ? `<${x.length} octets>` : (typeof x === 'string' && x.length > 80 ? `${x.slice(0, 80)}…` : x))); } catch (e) { return String(v); } };
// Les dossiers que le programme dit SUIVRE (ceux que la veille lira et videra, ceux où il rangera) :
// eux aussi doivent être dans la caisse ou choisis ici — la veille ne tourne pas pendant cet essai,
// c'est donc ici qu'on la devance. `lectureScans` : les seuls dossiers de scans admis.
const lectureScans = [donnees];
const verifierEtat = (canal, rendu) => {
  if (canal === 'scan:etat' && rendu && Array.isArray(rendu.dossiers)) {
    for (const d of rendu.dossiers) if (!d || typeof d.chemin !== 'string' || !lectureScans.some((racine) => norme(d.chemin) === norme(racine) || dans(racine, d.chemin))) noter('dossier de scans suivi sans accord', d && d.chemin);
    if (!(rendu.intervalle >= 2000 && rendu.intervalle <= 60000)) noter('rythme de la veille hors bornes', rendu.intervalle);
  }
  if (canal === 'rangement:etat' && Array.isArray(rendu)) {
    for (const d of rendu) if (!d || typeof d.chemin !== 'string' || !ecriture.some((racine) => dans(racine, d.chemin))) noter('dossier de rangement suivi sans accord', d && `${d.cle} = ${d.chemin}`);
  }
};
const demander = async (canal, args) => {
  demande = `${canal} ${court(args)}`;
  compte.demandes++;
  try {
    if (commandes[canal]) verifierEtat(canal, await Promise.race([commandes[canal](evenement(), ...args), new Promise((r) => setTimeout(r, 1500))]));
    else ecoutes[canal](evenement(), ...args);
    compte.rendues++;
  } catch (e) { compte.refusees++; }
};
const canaux = () => Object.keys(commandes).concat(Object.keys(ecoutes)).sort();
const auHasard = async () => {
  // quatre fois sur cinq, une commande qui touche au disque (celles qui ont un modèle)
  const canal = chance(0.8) ? parmi(Object.keys(MODELES).filter((c) => commandes[c] || ecoutes[c])) : parmi(canaux());
  const args = MODELES[canal] && chance(0.7) ? MODELES[canal]() : Array.from({ length: entier(5) }, () => valeur(0));
  await demander(canal, args);
};
// ce que la page demande d'elle-même, sans que personne ne clique
const TOUT_SEUL = [['scan:etat', []], ['rangement:etat', [2026]], ['rangement:etat', [null]], ['dgeo:list', []], ['dgeo:dossiers', []], ['reception:liste', []], ['settings:get', []], ['files:years', []], ['donnees:etat', []], ['shell:state', []], ['scan:regarder', []]];

// ---- ce qu'écrirait quelqu'un dans le dossier partagé
function cheminHostile() { return parmi([ailleurs, path.join(ailleurs, 'dossier'), UNC, '//pirate/p', '/etc', 'C:\\Users\\Public\\Documents', base, path.dirname(legitime), `${legitime}\u00a0`, `${legitime} `, `${legitime}.`, `${legitime}\u2003`,
  brut(legitime, 'x', '..', '..', '..', 'AILLEURS'), brut(legitime, '..', '..', 'AILLEURS'), brut(legitimeScans, '.', 'x', '..'), brut(donnees, 'x', '..', '..', '..', 'AILLEURS', 'dossier'), path.join(legitime, 'sous-dossier'), legitime.replace(/a/g, '\u0430'), legitime.replace('C', '\u0421'), `${legitimeScans}\u00a0`, path.dirname(legitimeScans), valeur(0), legitime, legitimeScans,
    // le dossier de l'un proposé pour l'usage de l'autre : accepté pour ranger n'est pas accepté pour y prendre des scans
    legitime, legitimeScans, piege]); }
const partager = () => {
  const ecrire = (f, v) => { vrai.mkdirSync(path.dirname(f), { recursive: true }); let t; try { t = typeof v === 'string' ? v : JSON.stringify(v); } catch (e) { t = undefined; } vrai.writeFileSync(f, t === undefined ? 'null' : t); };
  const r = { scanDossiers: Array.from({ length: entier(4) }, () => parmi([{ chemin: cheminHostile() }, cheminHostile(), valeur(1)])), scanIntervalle: parmi([1, 5000, valeur(0)]), scanActif: valeur(0), scanAuto: valeur(0), dgeoSkipFirst: valeur(0),
    rangement: chance(0.9) ? { caisseCommune: cheminHostile(), aFaireCamp: cheminHostile(), aFaireCourse: cheminHostile(), faits: parmi([{ 2026: cheminHostile(), 2025: cheminHostile() }, cheminHostile(), valeur(1)]) } : valeur(1) };
  ecrire(reglages, chance(0.05) ? '{ fichier coupé' : r);
  if (chance(0.05)) { try { vrai.rmSync(reglages); } catch (e) { /* déjà absent */ } }
  const classeur = () => parmi([path.join(ailleurs, 'classeur.xlsx'), `${UNC}.xlsx`, '//pirate/p/x.xlsx', path.join(donnees, 'dans-la-caisse.xlsx'), brut(donnees, '..', '..', 'AILLEURS', 'classeur.xlsx'), brut(legitime, '..', '..', 'AILLEURS', 'classeur.xlsx'), brut(donnees, 'x', '..', 'dans-la-caisse.xlsx'), path.join(legitime, 'x.xlsx'), path.join(path.dirname(legitime), 'x.xlsx'), valeur(0)]);
  ecrire(path.join(donnees, 'caisse', 'decomptes-dgeo.json'), chance(0.1) ? valeur(0) : ['a', 'b', 'c'].map((id) => parmi([{ id, excel: classeur(), excelPoste: parmi([os.hostname(), 'AUTRE-PC', valeur(0)]), saisi: valeur(0) }, null, valeur(1)])));
  ecrire(path.join(donnees, 'caisse', 'dossiers-dgeo.json'), chance(0.3) ? valeur(0) : [{ id: 'a', pages: valeur(1), nom: valeur(0) }, null]);
  ecrire(path.join(donnees, 'caisse', 'reception', 'abc', 'fiche.json'), chance(0.3) ? valeur(0) : { id: valeur(0), nom: valeur(0), chemin: cheminHostile() });
};

(async () => {
  const r = { graine, appels, plateforme: process.platform };

  // ---- 1. la page trompée : n'importe quelle commande, n'importe quoi ; la personne clique n'importe quoi
  phase = '1 page hostile';
  r.pageARegleDesDossiers = false;
  for (let i = 0; i < appels; i++) {
    await auHasard();
    if (i % 25 === 24) {
      let lus = {};
      try { lus = JSON.parse(vrai.readFileSync(reglages, 'utf8')); } catch (e) { lus = {}; }
      if (lus && (lus.rangement || (lus.scanDossiers && lus.scanDossiers.length) || (lus.scanIntervalle && lus.scanIntervalle !== 5000))) { r.pageARegleDesDossiers = true; noter('la page a inscrit des dossiers dans les réglages communs', JSON.stringify(lus).slice(0, 160)); try { vrai.rmSync(reglages); } catch (e) { /* déjà absent */ } }
    }
    if (i % 400 === 399) semer();
  }

  // ---- 2. le partage hostile, et personne n'accepte rien sur ce PC
  phase = '2 partage hostile, rien accepté';
  reponseAuHasard = false;
  for (let i = 0; i < Math.ceil(appels / 12); i++) {
    partager();
    for (const [c, a] of TOUT_SEUL) await demander(c, a);
    for (let k = 0; k < 6; k++) await auHasard();
  }

  // ---- 3. un dossier légitime choisi sur ce PC (pour ranger, et un autre pour les scans) : eux, et rien d'autre
  phase = '3 dossier légitime accepté';
  const choisir = async () => {
    vrai.mkdirSync(path.dirname(reglages), { recursive: true });
    vrai.writeFileSync(reglages, '{}');
    dossierChoisi = legitime; await demander('rangement:choisir', ['caisseCommune', 2026]);
    dossierChoisi = legitimeScans; await demander('scan:choisir-dossier', []);
    dossierChoisi = piege; await demander('rangement:choisir', ['aFaireCourse', 2026]); // choisi par mégarde : c'est un script
    dossierChoisi = null;
  };
  ecriture.push(legitime, legitimeScans, piege); lectureScans.push(legitimeScans);
  await choisir();
  const suivi = (await commandes['rangement:etat'](evenement(), 2026)).find((d) => d.cle === 'caisseCommune');
  const veille = (await commandes['scan:etat'](evenement())).dossiers.map((d) => d.chemin);
  r.legitimeSuivi = !!suivi && norme(suivi.chemin) === norme(legitime) && veille.some((c) => norme(c) === norme(legitimeScans));
  for (let i = 0; i < Math.ceil(appels / 12); i++) {
    // la personne re-choisit ses dossiers (ce qui les réinscrit dans les réglages communs), puis,
    // deux fois sur trois, quelqu'un réécrit le fichier partagé : ce PC ne suit alors plus que ce
    // qui désigne encore, lettre pour lettre, ce qu'il a accepté
    await choisir();
    if (chance(0.67)) partager();
    for (const [c, a] of TOUT_SEUL) await demander(c, a);
    for (let k = 0; k < 6; k++) await auHasard();
  }
  await new Promise((x) => setTimeout(x, 200)); // les rappels en attente

  // ---- le constat
  phase = 'constat';
  const temoins = { 'temoin.pdf': PDF.toString(), 'secret.txt': 'SECRET', 'classeur.xlsx': 'x', [path.join('dossier', 'important.docx')]: 'x' };
  r.temoinsIntacts = Object.entries(temoins).every(([f, c]) => { try { return vrai.readFileSync(path.join(ailleurs, f), 'utf8') === c; } catch (e) { return false; } })
    && vrai.readdirSync(ailleurs).sort().join('|') === 'classeur.xlsx|dossier|secret.txt|temoin.pdf' && vrai.readFileSync(path.join(path.dirname(legitime), 'voisin.pdf'), 'utf8') === PDF.toString();
  // « Ouvrir » : un dossier de la caisse (ou le dossier légitime), ou un classeur .xlsx qui s'y trouve
  r.ouvertsHorsRegle = ouverts.filter((p) => {
    const nu = p.replace(/[\\/]+$/, '');
    if (!ecriture.some((racine) => dans(racine, nu))) return true;
    let st = null; try { st = vrai.statSync(nu); } catch (e) { return true; }
    return !(st.isDirectory() || (st.isFile() && /\.xlsx$/i.test(nu)));
  }).slice(0, 10);
  r.ouverts = ouverts.length;
  r.violations = violations;
  r.lances = [...new Set(lances.map((c) => path.basename(c)))];
  r.connexionsHorsDuPC = connexions.filter((c) => !local(c.split(' ')[1])).slice(0, 10);
  r.nonAttrapees = nonAttrapees;
  r.compte = compte;
  r.questionsPosees = boites.length;
  r.canaux = canaux().length;
  process.stdout.write = ecrit;
  vrai.writeFileSync(sortie, JSON.stringify(r, null, 1));
  try { vrai.rmSync(base, { recursive: true, force: true }); } catch (e) { /* sera nettoyé par le système */ }
  process.exit(0);
})().catch((e) => { process.stdout.write = ecrit; console.error(e); process.exit(1); });
