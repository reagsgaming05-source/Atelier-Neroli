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
// (« ailleurs » finit par être accepté sur ce PC au fil de l'essai, et un accord ne tombe que si ce
// PC l'oublie : pour ce qui doit rester étranger jusqu'au bout, un dossier que personne n'accepte)
const etranger = path.join(base, 'JAMAIS ACCEPTE');
for (const d of [profil, donnees, ailleurs, accepte, etranger]) fs.mkdirSync(d, { recursive: true });
process.env.COMPTA_DONNEES = donnees;
process.env.LOCALAPPDATA = path.join(base, 'propre au poste'); // le fichier « ce que ce PC a accepté » : jamais dans le vrai profil

const commandes = {}; const ouverts = []; const boites = [];
let choixDeDossier = null; // ce que « répond » la fenêtre de choix d'un dossier
const NON = 0; const OUI = 1; // les boutons de la question « Utiliser ce dossier sur ce PC ? » : « Ne pas l'utiliser » d'abord, et par défaut
let reponse = NON; // ce que la personne répond à une question du programme
const faux = {
  app: {
    isPackaged: false, commandLine: { appendSwitch() {} }, getPath: (n) => (n === 'userData' ? profil : path.join(base, 'propre au poste', n)), setPath() {},
    requestSingleInstanceLock: () => true, quit() {}, whenReady: () => new Promise(() => {}), on() {}, getVersion: () => '0', relaunch() {}, exit() {},
  },
  BrowserWindow: function () {}, WebContentsView: function () {}, Menu: {}, session: {}, screen: {},
  dialog: {
    showOpenDialog: async () => (choixDeDossier ? { canceled: false, filePaths: [choixDeDossier] } : { canceled: true, filePaths: [] }),
    showMessageBox: async (w, o) => { boites.push(o || w); return { response: reponse }; },
    showMessageBoxSync: (w, o) => { boites.push(o || w); return reponse; },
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
  const veille0 = await appeler('scan:etat');
  r.partageFalsifie = {
    rangementSuivi: etat.filter((d) => !dedans(d.chemin)).map((d) => d.cle),
    propose: etat.filter((d) => d.propose === ailleurs).length,
    veille: (veille0.dossiers || []).map((d) => d.chemin),
    veillePropose: (veille0.proposes || []).map((d) => d.chemin).join('|') === ailleurs,
    intervalle: veille0.intervalle,
  };
  const pce = await appeler('rangement:pce', PDF, [1, 2, 3]);
  r.partageFalsifie.pileRangee = typeof pce === 'object' ? { dedans: dedans(pce.chemin), nom: pce.nom } : pce;
  const pose = await appeler('rangement:poser', 'aFaireCamp', '001 Camp.pdf', PDF, 2026);
  r.partageFalsifie.decomptePose = dedans(pose);
  r.partageFalsifie.ecritAilleurs = fs.readdirSync(ailleurs).filter((f) => f !== 'confidentiel.pdf');
  r.partageFalsifie.questionsPosees = boites.length; // une proposition reste une proposition : rien n'est demandé d'office

  // ---- 2 bis. une adresse maquillée n'est même pas proposée : « .. », adresse relative, caractère
  // invisible, adresse trop longue pour s'afficher en entier, point ou espace à la fin
  const maquillees = {
    remontee: [donnees, 'Scans', 'a'.repeat(60), '..', '..', '..', '..', 'AILLEURS'].join(path.sep),
    relative: ['..', 'AILLEURS'].join(path.sep),
    invisible: `${ailleurs}\u202e`,
    longue: path.join(ailleurs, 'x'.repeat(260)),
    espaceFinale: `${ailleurs} `,
    pointFinal: `${ailleurs}.`,
  };
  r.adressesMaquillees = {};
  for (const [nom, chemin] of Object.entries(maquillees)) {
    partage({ rangement: { caisseCommune: chemin }, scanDossiers: [{ chemin }] });
    const e = (await appeler('rangement:etat', 2026)).find((d) => d.cle === 'caisseCommune');
    const v = await appeler('scan:etat');
    r.adressesMaquillees[nom] = { proposee: !!e.propose || (v.proposes || []).length > 0, suivie: !dedans(e.chemin) || (v.dossiers || []).length > 0 };
  }

  // ---- 2 ter. accepter : à la demande, un dossier à la fois, pour un usage précis
  partage({ rangement: { caisseCommune: ailleurs }, scanDossiers: [{ chemin: ailleurs }] });
  const caisseCommune = async () => (await appeler('rangement:etat', 2026)).find((d) => d.cle === 'caisseCommune');
  const veilleSuivie = async () => ((await appeler('scan:etat')).dossiers || []).map((d) => d.chemin);
  const avantBoites = boites.length;
  reponse = NON; // la personne refuse (c'est le bouton par défaut)
  const refus = await appeler('rangement:accepter', 'caisseCommune', 2026);
  const apresRefus = await caisseCommune();
  reponse = OUI; // la personne accepte
  const accord = await appeler('rangement:accepter', 'caisseCommune', 2026);
  const apresAccord = await caisseCommune();
  const question = boites[boites.length - 1] || {};
  r.accepter = {
    refus: refus.accepte === false && dedans(apresRefus.chemin) && apresRefus.propose === ailleurs,
    accord: accord.accepte === true && apresAccord.chemin === ailleurs && apresAccord.choisi === true && !apresAccord.propose,
    uneQuestionParDemande: boites.length - avantBoites === 2,
    adresseEnEntier: String(question.detail || '').includes(`\n\n${ailleurs}\n\n`),
    nonParDefaut: Array.isArray(question.buttons) && /^Ne pas/.test(question.buttons[question.defaultId]) && question.cancelId === question.defaultId && question.defaultId === 0,
    // accepté pour RANGER la caisse : pas pour y lire des scans
    pasPourLaVeille: (await veilleSuivie()).length === 0,
    cleInconnue: (await appeler('rangement:accepter', '../x', 2026)).accepte === false,
    rienAAccepter: (await appeler('rangement:accepter', 'aFaireCourse', 2026)).accepte === false,
  };
  // le réglage commun change (un autre poste, ou quelqu'un dans le fichier) : ce PC ne suit pas
  partage({ rangement: { caisseCommune: accepte }, scanDossiers: [{ chemin: ailleurs }] });
  const change = await caisseCommune();
  // … la question, si on la pose alors, rappelle le dossier que ce PC utilisait jusqu'ici
  reponse = NON; await appeler('rangement:accepter', 'caisseCommune', 2026);
  const questionChange = boites[boites.length - 1] || {};
  // … et s'il revient au dossier que ce PC avait accepté, ce PC le suit de nouveau : rien de ce
  // qu'on écrit dans le fichier partagé ne retire un accord donné ici
  partage({});
  await caisseCommune();
  partage({ rangement: { caisseCommune: ailleurs }, scanDossiers: [{ chemin: ailleurs }] });
  const revenu = await caisseCommune();
  r.accepter.changeNonSuivi = dedans(change.chemin) && change.propose === accepte;
  // (tel que ce PC l'a retenu : sous Windows, la lettre du disque ou le nom du serveur y sont en minuscules)
  const retenu = require('../desktop/garde-fichiers.js').cleDossier(ailleurs, process.platform === 'win32');
  r.accepter.rappelleLAncien = String(questionChange.detail || '').includes(`Jusqu'ici, ce PC utilisait pour cela : ${retenu}`);
  r.accepter.fichierVideNeFaitRienOublier = revenu.chemin === ailleurs && revenu.choisi === true;

  // la veille : même règle, avec sa propre question (les PDF y seront PRIS)
  reponse = NON;
  const vRefus = await appeler('scan:accepter', ailleurs);
  const vApresRefus = await veilleSuivie();
  reponse = OUI;
  const vAccord = await appeler('scan:accepter', ailleurs);
  const vApresAccord = await veilleSuivie();
  const questionVeille = boites[boites.length - 1] || {};
  r.accepterVeille = {
    refus: vRefus.accepte === false && vApresRefus.length === 0,
    accord: vAccord.accepte === true && vApresAccord.join('|') === ailleurs,
    ditQueLesPdfSontPris: /retirés/.test(String(questionVeille.detail || '')) && String(questionVeille.detail || '').includes(ailleurs),
    pasUnAutre: (await appeler('scan:accepter', '/etc')).accepte === false && (await appeler('scan:accepter', accepte)).accepte === false,
  };
  // oublié sur ce PC, puis remis dans le fichier partagé : de nouveau à accepter
  await appeler('scan:regler', { scanDossiers: [] });
  const apresOubliVeille = JSON.parse(fs.readFileSync(reglages, 'utf8')).scanDossiers.length;
  partage({ scanDossiers: [{ chemin: ailleurs }] });
  r.accepterVeille.oubliePuisRemis = apresOubliVeille === 0 && (await veilleSuivie()).length === 0 && ((await appeler('scan:etat')).proposes || []).length === 1;
  // un serveur muet ne fait rien oublier à ce PC : fichier coupé en pleine écriture, ou absent
  // (c'est aussi ce que Windows répond quand le partage ne répond plus)
  reponse = OUI; await appeler('scan:accepter', ailleurs);
  partage({ rangement: { caisseCommune: ailleurs }, scanDossiers: [{ chemin: ailleurs }] });
  await appeler('rangement:accepter', 'caisseCommune', 2026);
  fs.writeFileSync(reglages, '{ fichier coupé');
  await appeler('scan:etat'); await appeler('rangement:etat', 2026);
  fs.unlinkSync(reglages);
  await appeler('scan:etat'); await appeler('rangement:etat', 2026);
  partage({ rangement: { caisseCommune: ailleurs }, scanDossiers: [{ chemin: ailleurs }] });
  r.accepterVeille.serveurMuetNOubliePas = (await veilleSuivie()).join('|') === ailleurs && (await caisseCommune()).chemin === ailleurs;

  // ---- 2 quater. le dossier jumeau : presque le même nom que le dossier accepté (une espace
  // insécable à la fin, au milieu, une lettre d'un autre alphabet) — ni suivi, ni proposé
  r.jumeaux = {};
  const nomAilleurs = path.basename(ailleurs);
  const jumeaux = {
    espaceInsecableALaFin: `${ailleurs}\u00a0`,
    espaceInsecableDedans: path.join(path.dirname(ailleurs), `${nomAilleurs.slice(0, 3)}\u00a0${nomAilleurs.slice(3)}`),
    espaceCadratin: `${ailleurs}\u2003`,
    lettreCyrillique: path.join(path.dirname(ailleurs), nomAilleurs.replace('A', '\u0410')),
    accentEnDeuxMorceaux: path.join(ailleurs, 'e\u0301cole'),
  };
  for (const [nom, chemin] of Object.entries(jumeaux)) {
    partage({ rangement: { caisseCommune: chemin }, scanDossiers: [{ chemin }] });
    const e = await caisseCommune();
    const v = await appeler('scan:etat');
    r.jumeaux[nom] = { different: chemin !== ailleurs, suivi: !dedans(e.chemin) || (v.dossiers || []).length > 0, propose: !!e.propose || (v.proposes || []).length > 0 };
  }
  reponse = NON;
  // on repart d'un fichier partagé sans rien de particulier pour la suite
  await appeler('scan:regler', { scanDossiers: [] });
  partage({});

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
  // un autre poste a ajouté un dossier à la liste commune : ce PC ne le surveille pas
  const communs = JSON.parse(fs.readFileSync(reglages, 'utf8')); communs.scanDossiers = [{ chemin: etranger }]; partage(communs);
  choixDeDossier = scans; const choisi = await appeler('scan:choisir-dossier'); choixDeDossier = null;
  const apresChoix = ((await appeler('scan:etat')).dossiers || []).map((d) => d.chemin);
  await appeler('scan:regler', { scanDossiers: [{ chemin: scans }, { chemin: etranger }, { chemin: '/etc' }] });
  const apresAjout = JSON.parse(fs.readFileSync(reglages, 'utf8')).scanDossiers.map((d) => d.chemin);
  const suivisApresAjout = ((await appeler('scan:etat')).dossiers || []).map((d) => d.chemin);
  await appeler('scan:regler', { scanDossiers: [] });
  const apresOubli = JSON.parse(fs.readFileSync(reglages, 'utf8')).scanDossiers.map((d) => d.chemin);
  // la liste commune pleine de propositions que ce PC ne suit pas : choisir un vrai dossier fait de
  // la place (dix adresses écrites dans le fichier partagé ne bloquent personne)
  const plein = JSON.parse(fs.readFileSync(reglages, 'utf8'));
  plein.scanDossiers = Array.from({ length: 10 }, (_, i) => ({ chemin: path.join(etranger, `autre poste ${i}`) })); partage(plein);
  const unDePlus = path.join(accepte, 'Un de plus'); fs.mkdirSync(unDePlus);
  choixDeDossier = unDePlus; const choixPlein = await appeler('scan:choisir-dossier'); choixDeDossier = null;
  const apresPlein = await appeler('scan:etat');
  const listeApresPlein = JSON.parse(fs.readFileSync(reglages, 'utf8')).scanDossiers;
  // … et pleine de dossiers que ce PC surveille vraiment : c'est dit, rien n'est ajouté en silence
  for (let i = 0; i < 12; i++) { const d = path.join(accepte, `Scans ${i}`); fs.mkdirSync(d); choixDeDossier = d; await appeler('scan:choisir-dossier'); }
  const onzieme = path.join(accepte, 'Le onzième'); fs.mkdirSync(onzieme);
  choixDeDossier = onzieme; const refusPlein = await appeler('scan:choisir-dossier'); choixDeDossier = null;
  const suivisPlein = ((await appeler('scan:etat')).dossiers || []).map((d) => d.chemin);
  // une adresse que la fenêtre de Windows peut rendre mais qui n'est pas nette : refusée, et dite
  choixDeDossier = `${unDePlus}\u00a0`; const refusPasNet = await appeler('scan:choisir-dossier'); choixDeDossier = null;
  partage({ scanDossiers: [{ chemin: etranger }] });
  r.veille = {
    placeFaite: choixPlein === unDePlus && (apresPlein.dossiers || []).some((d) => d.chemin === unDePlus) && listeApresPlein.length === 10,
    listePleine: /^REFUS: .*surveille déjà 10/.test(String(refusPlein)) && !suivisPlein.includes(onzieme) && suivisPlein.length === 10,
    adressePasNette: /^REFUS: .*ne peut pas être retenu/.test(String(refusPasNet)),
    choisiIci: choisi === scans && apresChoix.includes(scans),
    pageNAjouteRien: !apresAjout.includes('/etc') && apresAjout.filter((c) => c === etranger).length === 1 && !suivisApresAjout.includes(etranger),
    pageOublieLeSien: !apresOubli.includes(scans),
    celuiDesAutresReste: apresOubli.includes(etranger),
    jamaisAfficheIci: !apresChoix.includes(etranger),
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
  partage({ rangement: { caisseCommune: ailleurs } }); // le dossier que ce PC a accepté plus haut pour ranger la caisse
  const liste = path.join(donnees, 'caisse', 'decomptes-dgeo.json');
  fs.writeFileSync(path.join(etranger, 'macro.xlsm'), 'x'); fs.writeFileSync(path.join(etranger, 'ailleurs.xlsx'), 'x');
  fs.writeFileSync(path.join(donnees, 'dans-la-caisse.xlsx'), 'x'); fs.writeFileSync(path.join(donnees, 'macro.xlsm'), 'x'); fs.writeFileSync(path.join(donnees, 'script.cmd'), 'x');
  fs.mkdirSync(path.join(donnees, 'dossier.xlsx'));
  fs.writeFileSync(path.join(donnees, 'Décompte camp Nguy\u1ec5n \u0218tefan 7P.xlsx'), 'x');
  // un lien dans la caisse vers un classeur d'ailleurs : ce n'est pas un fichier ordinaire
  let lienPose = false;
  try { fs.symlinkSync(path.join(etranger, 'ailleurs.xlsx'), path.join(donnees, 'lien.xlsx')); lienPose = true; } catch (e) { /* pas de liens ici */ }
  fs.writeFileSync(path.join(ailleurs, 'du-collegue.xlsx'), 'x');
  r.rangementAccepteIci = (await appeler('rangement:etat', 2026)).some((d) => d.chemin === ailleurs);
  fs.writeFileSync(liste, JSON.stringify([
    { id: 'a', excel: path.join(etranger, 'ailleurs.xlsx'), excelPoste: 'AUTRE-PC' },
    { id: 'b', excel: path.join(donnees, 'macro.xlsm'), excelPoste: os.hostname() },
    { id: 'c', excel: path.join(donnees, 'script.cmd'), excelPoste: os.hostname() },
    { id: 'd', excel: '\\\\pirate\\partage\\x.xlsx', excelPoste: os.hostname() },
    { id: 'e', excel: path.join(donnees, 'dossier.xlsx'), excelPoste: os.hostname() },
    { id: 'f', excel: path.join(donnees, 'dans-la-caisse.xlsx'), excelPoste: 'AUTRE-PC' },
    // « enregistré depuis ce poste » est écrit dans la liste partagée : n'importe qui peut l'y mettre
    { id: 'g', excel: path.join(etranger, 'ailleurs.xlsx'), excelPoste: os.hostname() },
    { id: 'h', excel: '//192.0.2.7/p/Décompte.xlsx', excelPoste: os.hostname() },
    { id: 'i', excel: [donnees, 'x', '..', '..', '..', 'JAMAIS ACCEPTE', 'ailleurs.xlsx'].join(path.sep), excelPoste: os.hostname() },
    // … et dans un dossier de rangement accepté sur ce PC, le classeur du collègue s'ouvre
    { id: 'l', excel: path.join(ailleurs, 'du-collegue.xlsx'), excelPoste: 'AUTRE-PC' },
    { id: 'k', excel: path.join(donnees, 'lien.xlsx'), excelPoste: os.hostname() },
    { id: 'j', excel: path.join(donnees, 'Décompte camp Nguy\u1ec5n \u0218tefan 7P.xlsx'), excelPoste: 'AUTRE-PC' },
    null, 'texte', 12,
  ]));
  r.excel = {};
  for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l']) { const k = ouverts.length; const rep = await appeler('dgeo:open-excel', id); r.excel[id] = { ouvert: ouverts.length > k, reponse: rep === true ? true : 'message' }; }

  // ---- 8 bis. un lien posé à la place d'un fichier de la caisse n'est ni lu, ni suivi à l'écriture
  r.liens = { poses: lienPose };
  if (lienPose) {
    const secret = path.join(etranger, 'secret.json'); fs.writeFileSync(secret, '{"secret":1}');
    fs.mkdirSync(path.join(donnees, 'caisse', '2031'), { recursive: true });
    fs.symlinkSync(secret, path.join(donnees, 'caisse', '2031', 'registre.json'));
    fs.mkdirSync(path.join(donnees, 'caisse', 'reception', 'lien'), { recursive: true });
    fs.symlinkSync(path.join(etranger, 'ailleurs.xlsx'), path.join(donnees, 'caisse', 'reception', 'lien', 'document.pdf'));
    // la copie de la veille et le fichier de travail d'un registre : des liens vers ailleurs, posés d'avance
    fs.mkdirSync(path.join(donnees, 'caisse', '2032'), { recursive: true });
    fs.writeFileSync(path.join(donnees, 'caisse', '2032', 'registre.json'), '{"annee":2032}');
    const cibleCopie = path.join(etranger, 'copie.json'); fs.writeFileSync(cibleCopie, 'INTACT');
    fs.symlinkSync(cibleCopie, path.join(donnees, 'caisse', '2032', 'registre.bak.json'));
    const cibleTravail = path.join(etranger, 'travail.json'); fs.writeFileSync(cibleTravail, 'INTACT');
    fs.symlinkSync(cibleTravail, path.join(donnees, 'caisse', '2032', `registre.json.${os.hostname().replace(/[^A-Za-z0-9_-]/g, '_')}.${process.pid}.tmp`));
    const enregistre = await appeler('files:save', 2032, '{"annee":2032,"n":1}', '{"annee":2032}');
    r.liens.registre = await appeler('files:load', 2031);
    r.liens.reception = await appeler('reception:lire', 'lien');
    r.liens.enregistrement = String(enregistre).slice(0, 60);
    r.liens.ciblesIntactes = fs.readFileSync(cibleCopie, 'utf8') === 'INTACT' && fs.readFileSync(cibleTravail, 'utf8') === 'INTACT' && fs.readFileSync(secret, 'utf8') === '{"secret":1}';
    // la copie de la veille seule (pas de fichier de travail piégé) : l'enregistrement passe, et la
    // copie n'est pas écrite à travers le lien — ce qu'il désigne reste intact
    fs.mkdirSync(path.join(donnees, 'caisse', '2033'), { recursive: true });
    fs.writeFileSync(path.join(donnees, 'caisse', '2033', 'registre.json'), '{"annee":2033}');
    const cibleVeille = path.join(etranger, 'veille.json'); fs.writeFileSync(cibleVeille, 'INTACT');
    fs.symlinkSync(cibleVeille, path.join(donnees, 'caisse', '2033', 'registre.bak.json'));
    const enregistre33 = await appeler('files:save', 2033, '{"annee":2033,"n":1}', '{"annee":2033}');
    r.liens.veille = { enregistre: !/^REFUS: /.test(String(enregistre33)) && fs.readFileSync(path.join(donnees, 'caisse', '2033', 'registre.json'), 'utf8') === '{"annee":2033,"n":1}', cibleIntacte: fs.readFileSync(cibleVeille, 'utf8') === 'INTACT' };
    // la fiche d'un document en attente, remplacée par un lien : rien d'elle n'arrive à la page
    fs.symlinkSync(secret, path.join(donnees, 'caisse', 'reception', 'lien', 'fiche.json'));
    const vue = (await appeler('reception:liste')).find((x) => x.id === 'lien');
    r.liens.fiche = !!vue && vue.abime === true && !('secret' in vue);
    fs.rmSync(path.join(donnees, 'caisse', 'reception', 'lien'), { recursive: true, force: true });
  }

  // ---- 9. la réception : l'identifiant est celui du dossier
  const rec = path.join(donnees, 'caisse', 'reception');
  fs.mkdirSync(path.join(rec, 'vrai'), { recursive: true }); fs.mkdirSync(path.join(rec, 'autre'), { recursive: true });
  fs.writeFileSync(path.join(rec, 'vrai', 'fiche.json'), JSON.stringify({ id: 'autre', nom: 'x' }));
  fs.writeFileSync(path.join(rec, 'autre', 'fiche.json'), JSON.stringify(['pas', 'une', 'fiche']));
  r.reception = (await appeler('reception:liste')).map((x) => x.id).sort();
  // la page ne reçoit d'une fiche que des champs connus, chacun de son type — pas ce qu'on y a écrit
  fs.mkdirSync(path.join(rec, 'piegee'), { recursive: true });
  fs.writeFileSync(path.join(rec, 'piegee', 'fiche.json'), JSON.stringify({ etat: 'constructor', classe: '"><img src=x onerror=alert(1)>', texte: '<b>', source: ['x'], pages: '<i>', marque: { annee: '2026', id: '../x' }, piece: { no: '<script>', libelle: { a: 1 }, montant: '1e309' } }));
  const piegee = (await appeler('reception:liste')).find((x) => x.id === 'piegee');
  r.ficheTypee = { etat: piegee.etat, cles: Object.keys(piegee).sort().join(','), marque: piegee.marque, pages: piegee.pages, source: piegee.source, piece: piegee.piece && { no: piegee.piece.no, libelle: piegee.piece.libelle, montant: piegee.piece.montant } };
  // … et ce que la page dépose est écrit sous la même forme
  await appeler('reception:deposer', 'deposee', { etat: 'valueOf', classe: 'x', marque: { annee: 2026, id: 'p1' }, piece: { no: 3, libelle: 'ok', montant: 2 } }, new Uint8Array([37, 80, 68, 70]));
  const ecrite = JSON.parse(fs.readFileSync(path.join(rec, 'deposee', 'fiche.json'), 'utf8'));
  r.ficheEcrite = { etat: ecrite.etat, classe: 'classe' in ecrite, marque: ecrite.marque, no: ecrite.piece && ecrite.piece.no };
  fs.rmSync(path.join(rec, 'piegee'), { recursive: true, force: true }); fs.rmSync(path.join(rec, 'deposee'), { recursive: true, force: true });

  // ---- 10. le fichier de suivi : une ligne par événement
  const suivi = fs.readFileSync(path.join(profil, 'caisse.log'), 'utf8');
  r.suivi = { lignes: suivi.split('\n').filter(Boolean).every((l) => /^\d{4}-\d{2}-\d{2}T/.test(l)), acceptationNotee: /accepté sur ce poste/.test(suivi) };
  r.listeAvecDesNuls = Array.isArray(await appeler('dgeo:list')) && (await appeler('dgeo:list')).every((x) => x && typeof x === 'object');

  process.stdout.write = ecrit;
  fs.writeFileSync(sortie, JSON.stringify(r, null, 1));
  fs.rmSync(base, { recursive: true, force: true });
  process.exit(0);
})().catch((e) => { process.stdout.write = ecrit; console.error(e); process.exit(1); });
