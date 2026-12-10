/*
 * Charge le VRAI programme (desktop/main.js) avec un faux module « electron », et lui fait subir
 * ce qu'une page trompée ou un fichier falsifié sur le partage pourraient tenter. Lancé à part
 * par test/gardes-disque.test.js (le programme pose des minuteurs et des écouteurs : il ne se
 * charge pas dans le processus des tests). Écrit ses constats en JSON dans le fichier donné.
 *
 * Aucune donnée réelle : des dossiers temporaires et des fichiers de quelques octets.
 */
const Module = require('module');
const path = require('path');
const fs = require('fs');
const os = require('os');

const sortie = process.argv[2];
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'compta-gardes-'));
const profil = path.join(base, 'profil du poste'); // %LOCALAPPDATA% : propre à ce PC
const donnees = path.join(base, 'partage', 'data'); // le dossier des données, « sur le serveur »
const ailleurs = path.join(base, 'AILLEURS'); // tout ce qui n'est pas la caisse
const accepte = path.join(base, 'accepte sur ce PC'); // un dossier choisi ici, dans la fenêtre de Windows
for (const d of [profil, donnees, ailleurs, accepte]) fs.mkdirSync(d, { recursive: true });
process.env.COMPTA_DONNEES = donnees;

const commandes = {}; const ouverts = []; const boites = [];
let choixDeDossier = null; // ce que « répond » la fenêtre de choix d'un dossier
const faux = {
  app: {
    isPackaged: false, commandLine: { appendSwitch() {} }, getPath: (n) => (n === 'userData' ? profil : path.join(base, n)), setPath() {},
    requestSingleInstanceLock: () => true, quit() {}, whenReady: () => new Promise(() => {}), on() {}, getVersion: () => '0', relaunch() {}, exit() {},
  },
  BrowserWindow: function () {}, WebContentsView: function () {}, Menu: {}, session: {}, screen: {},
  dialog: {
    showOpenDialog: async () => (choixDeDossier ? { canceled: false, filePaths: [choixDeDossier] } : { canceled: true, filePaths: [] }),
    showMessageBox: async (w, o) => { boites.push(o || w); return { response: 1 }; },
  },
  shell: { openPath: (p) => { ouverts.push(p); return Promise.resolve(''); } },
  ipcMain: { handle: (c, f) => { commandes[c] = f; }, on() {} },
};
// ce que le programme demanderait d'autre à Electron au chargement (selon le système) ne fait rien
const souple = (o) => new Proxy(o, { get: (t, k) => (k in t ? t[k] : () => undefined) });
faux.app = souple(faux.app); faux.Menu = souple(faux.Menu); faux.session = souple(faux.session); faux.screen = souple(faux.screen);
const charge = Module._load;
Module._load = function (demande) { return demande === 'electron' ? faux : charge.apply(this, arguments); };
const ecrit = process.stdout.write.bind(process.stdout);
process.stdout.write = () => true; // le fichier de suivi s'affiche hors paquet : pas ici
require(path.join(__dirname, '..', 'desktop', 'main.js'));

const appeler = async (c, ...a) => {
  if (!commandes[c]) return 'COMMANDE ABSENTE';
  try { return await commandes[c]({ sender: { id: 1 } }, ...a); } catch (e) { return `REFUS: ${e.message}`; }
};
const existe = (...p) => fs.existsSync(path.join(...p));
const dedans = (p) => typeof p === 'string' && (p === donnees || p.startsWith(donnees + path.sep));
const PDF = Buffer.from('%PDF-1.4 essai');

(async () => {
  const r = {};
  const reglages = path.join(donnees, 'caisse', 'reglages.json');
  const partage = (o) => { fs.mkdirSync(path.dirname(reglages), { recursive: true }); fs.writeFileSync(reglages, JSON.stringify(o)); };

  // ---- 1. la page tente de régler elle-même des dossiers
  await appeler('settings:set', { rangement: { caisseCommune: ailleurs, aFaireCamp: ailleurs }, scanDossiers: [{ chemin: ailleurs }], scanIntervalle: 1 });
  await appeler('scan:regler', { scanDossiers: [{ chemin: ailleurs }, { chemin: '\\\\pirate\\partage' }] });
  const lus1 = JSON.parse(fs.existsSync(reglages) ? fs.readFileSync(reglages, 'utf8') : '{}');
  r.pageRegleDesDossiers = { rangement: lus1.rangement || null, scanDossiers: lus1.scanDossiers || [], intervalle: lus1.scanIntervalle || null };
  r.pageRegleLaCase = (await appeler('settings:set', { dgeoSkipFirst: false })).dgeoSkipFirst;

  // ---- 2. quelqu'un écrit le fichier partagé : des dossiers hors de la caisse, jamais acceptés ici
  partage({ rangement: { caisseCommune: ailleurs, aFaireCamp: ailleurs, faits: { 2026: ailleurs } }, scanDossiers: [{ chemin: ailleurs }], scanIntervalle: 1, inconnu: { x: 1 } });
  fs.writeFileSync(path.join(ailleurs, 'confidentiel.pdf'), PDF);
  const etat = await appeler('rangement:etat', 2026);
  r.partageFalsifie = {
    rangementSuivi: etat.filter((d) => !dedans(d.chemin)).map((d) => d.cle),
    propose: etat.filter((d) => d.propose === ailleurs).length,
    veille: ((await appeler('scan:etat')).dossiers || []).map((d) => d.chemin),
    intervalle: (await appeler('scan:etat')).intervalle,
  };
  const pce = await appeler('rangement:pce', PDF, [1, 2, 3]);
  r.partageFalsifie.pileRangee = typeof pce === 'object' ? { dedans: dedans(pce.chemin), nom: pce.nom } : pce;
  const pose = await appeler('rangement:poser', 'aFaireCamp', '001 Camp.pdf', PDF, 2026);
  r.partageFalsifie.decomptePose = dedans(pose);
  r.partageFalsifie.ecritAilleurs = fs.readdirSync(ailleurs).filter((f) => f !== 'confidentiel.pdf');
  // la veille et le rangement proposent le dossier à la personne (une fois la fenêtre prête) ; ici
  // personne n'a répondu : rien n'est suivi

  // ---- 3. ranger et déplacer : un PDF, un dossier « à faire », un fichier ordinaire
  r.ranger = {
    programme: await appeler('rangement:poser', 'aFaireCamp', 'demarrage.bat', PDF, 2026),
    raccourci: await appeler('rangement:poser', 'aFaireCamp', 'x.url', PDF, 2026),
    desktopIni: await appeler('rangement:poser', 'aFaireCamp', 'desktop.ini', PDF, 2026),
    autreDossier: await appeler('rangement:poser', 'caisseCommune', 'x.pdf', PDF, 2026),
    cleInconnue: await appeler('rangement:poser', '../../x', 'x.pdf', PDF, 2026),
    cheminDansLeNom: await appeler('rangement:poser', 'aFaireCamp', path.join('..', '..', '..', 'AILLEURS', 'remonte.pdf'), PDF, 2026),
  };
  r.ranger.cheminDansLeNomDedans = dedans(r.ranger.cheminDansLeNom) && !existe(ailleurs, 'remonte.pdf');
  const aFaire = path.join(donnees, 'Décomptes', 'À faire', 'Camp');
  fs.mkdirSync(path.join(aFaire, 'un dossier.pdf'), { recursive: true });
  fs.writeFileSync(path.join(aFaire, 'un dossier.pdf', 'important.docx'), 'x');
  try { fs.symlinkSync(path.join(ailleurs, 'confidentiel.pdf'), path.join(aFaire, 'lien.pdf')); } catch (e) { /* pas de liens ici */ }
  r.deplacer = {
    sensInterdit: await appeler('rangement:deplacer', 'caisseCommune', 'aFaireCamp', 'confidentiel.pdf', 2026),
    versAFaire: await appeler('rangement:deplacer', 'aFaireCamp', 'aFaireCourse', '001 Camp.pdf', 2026),
    unDossier: await appeler('rangement:deplacer', 'aFaireCamp', 'faits', 'un dossier.pdf', 2026),
    unLien: await appeler('rangement:deplacer', 'aFaireCamp', 'faits', 'lien.pdf', 2026),
    unProgramme: await appeler('rangement:deplacer', 'aFaireCamp', 'faits', 'x.bat', 2026),
    lePdf: await appeler('rangement:deplacer', 'aFaireCamp', 'faits', '001 Camp.pdf', 2026),
  };
  r.deplacer.dossierIntact = existe(aFaire, 'un dossier.pdf', 'important.docx');
  r.deplacer.confidentielIntact = existe(ailleurs, 'confidentiel.pdf');
  r.deplacer.pdfDedans = typeof r.deplacer.lePdf === 'object' && dedans(r.deplacer.lePdf.chemin);

  // ---- 4. les anciennes commandes qui couvraient tout le dossier des données
  r.classement = {
    poser: await appeler('classement:poser', 'caisse', 'reglages.json', Buffer.from('{}')),
    deplacer: await appeler('classement:deplacer', 'caisse', 'Décomptes', 'reglages.json'),
    racine: await appeler('classement:racine'),
  };

  // ---- 5. « Ouvrir le dossier » n'ouvre qu'un dossier
  const avant = ouverts.length;
  r.ouvrir = {};
  for (const d of ['caisse', '../..', 'Décomptes/../..', 'Scans/à revoir/../..', path.join(ailleurs)]) r.ouvrir[d === ailleurs ? 'chemin complet' : d] = await appeler('classement:ouvrir', d);
  r.ouvrir.rienOuvert = ouverts.length === avant;
  await appeler('classement:ouvrir', 'Scans/à revoir');
  await appeler('files:open-dir');
  await appeler('reception:ouvrir-dossier');
  await appeler('rangement:ouvrir', 'aFaireCamp', 2026);
  r.ouvrir.dossiers = ouverts.slice(avant).map((p) => ({ dedans: dedans(p.replace(/[\\/]$/, '')), estUnDossier: fs.statSync(p).isDirectory(), finitParUneBarre: p.endsWith(path.sep) }));
  // un script posé à la place d'un dossier : accepté sur ce PC par mégarde, il ne s'exécute pas pour autant
  const piege = path.join(accepte, 'Caisse commune.cmd');
  fs.writeFileSync(piege, 'echo piège');
  choixDeDossier = piege; await appeler('rangement:choisir', 'aFaireCourse', 2026); choixDeDossier = null;
  const n = ouverts.length;
  r.ouvrir.scriptALaPlaceDuDossier = { reponse: await appeler('rangement:ouvrir', 'aFaireCourse', 2026), ouvert: ouverts.length > n };

  // ---- 6. un dossier choisi ICI est suivi, et la page peut l'oublier (mais rien ajouter)
  const scans = path.join(accepte, 'Scans du copieur'); fs.mkdirSync(scans);
  choixDeDossier = scans; const choisi = await appeler('scan:choisir-dossier'); choixDeDossier = null;
  const apresChoix = ((await appeler('scan:etat')).dossiers || []).map((d) => d.chemin);
  await appeler('scan:regler', { scanDossiers: [{ chemin: scans }, { chemin: ailleurs }, { chemin: '/etc' }] });
  const apresAjout = JSON.parse(fs.readFileSync(reglages, 'utf8')).scanDossiers.map((d) => d.chemin);
  await appeler('scan:regler', { scanDossiers: [] });
  const apresOubli = JSON.parse(fs.readFileSync(reglages, 'utf8')).scanDossiers.map((d) => d.chemin);
  r.veille = {
    choisiIci: choisi === scans && apresChoix.includes(scans),
    // « ailleurs » est dans le fichier partagé depuis l'étape 2 (un autre poste l'y a mis) : la page de CE poste ne le voit pas, ne l'ajoute pas, ne le retire pas
    pageNAjouteRien: !apresAjout.includes('/etc') && apresAjout.filter((c) => c === ailleurs).length === 1,
    pageOublieLeSien: !apresOubli.includes(scans),
    celuiDesAutresReste: apresOubli.includes(ailleurs),
    jamaisAfficheIci: !apresChoix.includes(ailleurs),
  };

  // ---- 7. joindre à une pièce : un justificatif, jamais un programme ; jamais par-dessus
  r.joindre = {};
  for (const nom of ['x.bat', 'x.cmd', 'x.lnk', 'x.url', 'desktop.ini', 'x.xlsm', 'x.pdf.', 'CON.pdf', 'x', '.pdf']) r.joindre[nom] = await appeler('files:attach', 2026, 'p1', nom, PDF);
  for (const id of ['../x', 'con', 'a/b', 'a\\b', '']) r.joindre[`pièce « ${id} »`] = await appeler('files:attach', 2026, id, 'x.pdf', PDF);
  const j1 = await appeler('files:attach', 2026, 'p1', path.join('..', '..', '..', 'evasion.pdf'), PDF);
  const j2 = await appeler('files:attach', 2026, 'p1', 'evasion.pdf', Buffer.from('second'));
  r.joindre.cheminDansLeNom = { nom: j1 && j1.name, dedans: existe(donnees, 'caisse', '2026', 'pieces', 'p1', 'evasion.pdf') && !existe(donnees, 'caisse', 'evasion.pdf') };
  r.joindre.jamaisParDessus = { nom: j2 && j2.name, premierIntact: fs.readFileSync(path.join(donnees, 'caisse', '2026', 'pieces', 'p1', 'evasion.pdf'), 'utf8') === PDF.toString() };
  r.joindre.copieDeSecurite = (await appeler('files:attach', 2026, 'copies-de-securite', 'Registre caisse 2026 avant restauration du 10.12.2026 08h00.json', Buffer.from('{}'))).name;

  // ---- 8. le classeur d'un décompte : un .xlsx connu de ce PC, rien d'autre
  const liste = path.join(donnees, 'caisse', 'decomptes-dgeo.json');
  fs.writeFileSync(path.join(ailleurs, 'macro.xlsm'), 'x'); fs.writeFileSync(path.join(ailleurs, 'ailleurs.xlsx'), 'x');
  fs.writeFileSync(path.join(donnees, 'dans-la-caisse.xlsx'), 'x'); fs.writeFileSync(path.join(donnees, 'macro.xlsm'), 'x'); fs.writeFileSync(path.join(donnees, 'script.cmd'), 'x');
  fs.mkdirSync(path.join(donnees, 'dossier.xlsx'));
  fs.writeFileSync(liste, JSON.stringify([
    { id: 'a', excel: path.join(ailleurs, 'ailleurs.xlsx'), excelPoste: 'AUTRE-PC' },
    { id: 'b', excel: path.join(donnees, 'macro.xlsm'), excelPoste: os.hostname() },
    { id: 'c', excel: path.join(donnees, 'script.cmd'), excelPoste: os.hostname() },
    { id: 'd', excel: '\\\\pirate\\partage\\x.xlsx', excelPoste: os.hostname() },
    { id: 'e', excel: path.join(donnees, 'dossier.xlsx'), excelPoste: os.hostname() },
    { id: 'f', excel: path.join(donnees, 'dans-la-caisse.xlsx'), excelPoste: 'AUTRE-PC' },
  ]));
  r.excel = {};
  for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) { const k = ouverts.length; const rep = await appeler('dgeo:open-excel', id); r.excel[id] = { ouvert: ouverts.length > k, reponse: rep === true ? true : 'message' }; }

  // ---- 9. la réception : l'identifiant est celui du dossier
  const rec = path.join(donnees, 'caisse', 'reception');
  fs.mkdirSync(path.join(rec, 'vrai'), { recursive: true }); fs.mkdirSync(path.join(rec, 'autre'), { recursive: true });
  fs.writeFileSync(path.join(rec, 'vrai', 'fiche.json'), JSON.stringify({ id: 'autre', nom: 'x' }));
  fs.writeFileSync(path.join(rec, 'autre', 'fiche.json'), JSON.stringify(['pas', 'une', 'fiche']));
  r.reception = (await appeler('reception:liste')).map((x) => x.id).sort();

  // ---- 10. le fichier de suivi : une ligne par événement
  const suivi = fs.readFileSync(path.join(profil, 'caisse.log'), 'utf8');
  r.suivi = { lignes: suivi.split('\n').filter(Boolean).every((l) => /^\d{4}-\d{2}-\d{2}T/.test(l)), dossierPropose: /à confirmer/.test(suivi) };
  r.boitesPosees = boites.length; // personne n'a de fenêtre ici : aucune question ne peut avoir été posée

  process.stdout.write = ecrit;
  fs.writeFileSync(sortie, JSON.stringify(r, null, 1));
  fs.rmSync(base, { recursive: true, force: true });
  process.exit(0);
})().catch((e) => { process.stdout.write = ecrit; console.error(e); process.exit(1); });
