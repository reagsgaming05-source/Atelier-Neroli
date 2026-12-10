/*
 * Interface de l'application (navigateur). Dépend de :
 *   window.pdfjsLib (pdf.js), window.ExcelJS, window.CaisseParser, window.CaisseExcel,
 *   window.CaisseOCR (facultatif : seconde lecture par OCR local)
 */
(function () {
  'use strict';

  const P = window.CaisseParser;
  const K = window.CaisseCarnet || null; // carnet des données (espace « Données »)
  const X = window.CaisseExcel;
  const pdfjsLib = window.pdfjsLib;
  const O = window.CaisseOCR || null; // seconde lecture par OCR local (src/ocr.js)
  const L = window.CaisseLot; // le lot lu et le journal de l'année : clés, versement, vérification (src/lot.js)
  const M = window.CaisseMarque || null; // code QR des fiches imprimées par l'application (src/marque.js)
  // Base de référence intégrée à l'application (générée depuis un classeur, voir
  // tools/build-vocab.js). Les noms de personnes sont dans un module séparé.
  const BASE_VOCAB = (function () {
    const v = window.CaisseVocab || {};
    const noms = window.CaisseVocabNoms || {};
    return {
      words: v.words || [],
      persons: noms.persons || [],
      classTokens: v.classTokens || [],
      accounts: v.accounts || [],
      typeAccounts: v.typeAccounts || [],
      typeSides: v.typeSides || [],
      accountSides: v.accountSides || [],
      objetAccounts: v.objetAccounts || [],
      source: v.source || null,
      generated: v.generated || null,
      hasNames: !!(noms.persons && noms.persons.length),
    };
  })();

  /* ---------------- pdf.js : worker embarqué ---------------- */
  (function setupWorker() {
    if (!pdfjsLib) return;
    const el = document.getElementById('pdfjs-worker-src');
    if (!el) return;
    try {
      const blob = new Blob([el.textContent], { type: 'text/javascript' });
      pdfjsLib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(blob);
    } catch (e) {
      console.warn('Worker pdf.js non disponible, mode sans worker', e);
    }
  })();

  /* ---------------- État ---------------- */
  const state = {
    mode: 'registre', // base des écritures : registre de l'année (Saisie des pièces), classeur existant ou nouveau classeur
    existing: null, // { fileName, opening, entries, buffer }
    docs: [], // [{ id, name, empreinte, doc (pdf.js), numPages, pages: [{pageInDoc,width,height,words}], pieceCount, signees }]
    nextDocId: 1, // n° d'ordre dans la séance : il repart à 1 à chaque ouverture, il ne sert donc jamais de clé au journal
    pages: [], // pages globales : { pageNumber, docId, pageInDoc, width, height, words }
    entries: [], // écritures nouvelles (modifiables)
    duplicates: [],
    docWarnings: [],
    selectedId: null,
    nextId: 1,
    renderCache: new Map(),
    loading: false,
    fullPage: false,
    vocab: null, // vocabulaire appris (classeur + mémoire locale)
    // seconde lecture par OCR local : relectures par zone, indexées par « doc:page:partie »
    ocr: { status: 'idle', engine: null, reads: new Map(), doneKeys: new Set(), done: 0, total: 0, run: 0, error: null, native: null },
    // écritures que la personne a sorties du lot (✕ de la ligne, pièce supprimée du journal) :
    // la relecture suivante ne doit pas les faire revenir
    ecartees: new Set(),
    // clés vues au journal pendant la séance, par année : une clé connue qui n'y est plus a été
    // supprimée du journal, et le versement suivant ne doit pas la remettre
    connues: { annee: null, cles: new Set() },
    // dernier versement au journal : une erreur d'enregistrement se dit, et se rattrape
    versement: { erreur: null, enAttente: false },
  };

  const $ = (id) => document.getElementById(id);
  const els = {
    modeRadios: document.querySelectorAll('input[name="mode"]'),
    newBox: $('newBox'),
    existingBox: $('existingBox'),
    registreBox: $('registreBox'),
    registreInfo: $('registreInfo'),
    step1Resume: $('step1Resume'),
    openingHint: $('openingHint'),
    vocabInfo: $('vocabInfo'),
    xlsxFile: $('xlsxFile'),
    existingInfo: $('existingInfo'),
    openingDate: $('openingDate'),
    openingAmount: $('openingAmount'),
    caisse: $('caisseAccount'),
    dropzone: $('dropzone'),
    pdfFile: $('pdfFile'),
    btnPickPdf: $('btnPickPdf'),
    pdfProgress: $('pdfProgress'),
    optOcr: $('optOcr'),
    ocrStatus: $('ocrStatus'),
    pdfListBox: $('pdfListBox'),
    pdfList: $('pdfList'),
    btnSortFiles: $('btnSortFiles'),
    btnClearFiles: $('btnClearFiles'),
    pdfInfo: $('pdfInfo'),
    pdfNotices: $('pdfNotices'),
    step3: $('step3'),
    step4: $('step4'),
    body: $('entriesBody'),
    rowSummary: $('rowSummary'),
    filterDoubt: $('filterDoubt'),
    btnNextDoubt: $('btnNextDoubt'),
    btnVerifyNext: $('btnVerifyNext'),
    btnFullPage: $('btnFullPage'),
    btnAddRow: $('btnAddRow'),
    btnCheckAll: $('btnCheckAll'),
    previewNav: $('previewNav'),
    previewFrame: $('previewFrame'),
    previewFields: $('previewFields'),
    totals: $('totals'),
    checkTable: $('checkTable'),
    checkBalance: $('checkBalance'),
    checkDate: $('checkDate'),
    balanceResult: $('balanceResult'),
    btnReview: $('btnReview'),
    btnReport: $('btnReport'),
    excelNotices: $('excelNotices'),
    btnExcel: $('btnExcel'),
    excelHint: $('excelHint'),
  };

  // Le compte caisse est celui de l'année (L'année › Année ouverte) : un seul réglage. Ce PC en
  // gardait autrefois un second, pour la lecture des scans, qui ne suivait pas le premier : changé
  // en début d'année dans L'année, il laissait les scans lus avec l'ancien — et c'est lui qui
  // décide du sens des écritures. L'ancien réglage n'est plus lu que pour une première année, et
  // proposé une fois s'il diffère (renderCaisseLecture), jamais pris en douce.
  let ancienCompteLecture = null;
  try { ancienCompteLecture = localStorage.getItem('caisse.compte'); } catch (e) { /* ignore */ }

  /* ---------------- Vocabulaire appris (mémoire locale du PC) ---------------- */
  function loadVocab() {
    const base = P.mergeVocabulary(P.emptyVocabulary(), BASE_VOCAB);
    try {
      const raw = localStorage.getItem('caisse.vocab');
      if (raw) {
        const v = JSON.parse(raw);
        if (v && Array.isArray(v.words)) return P.mergeVocabulary(base, v);
      }
    } catch (e) { /* ignore */ }
    return base;
  }
  function saveVocab() {
    try {
      // seule la part apprise en plus de la base intégrée est mémorisée
      const baseWords = new Set(BASE_VOCAB.words);
      const basePersons = new Set(BASE_VOCAB.persons);
      const baseClasses = new Set(BASE_VOCAB.classTokens);
      const baseAccounts = new Set(BASE_VOCAB.accounts);
      const extra = {
        words: state.vocab.words.filter((w) => !baseWords.has(w)),
        persons: state.vocab.persons.filter((p) => !basePersons.has(p)),
        classTokens: state.vocab.classTokens.filter((c) => !baseClasses.has(c)),
        accounts: state.vocab.accounts.filter((a) => !baseAccounts.has(a)),
        typeAccounts: state.vocab.typeAccounts.slice(-600),
        typeSides: state.vocab.typeSides.slice(-600),
      };
      localStorage.setItem('caisse.vocab', JSON.stringify(extra));
    } catch (e) { /* ignore */ }
  }
  function renderVocabInfo() {
    const v = state.vocab;
    const added = Math.max(0, v.words.length - BASE_VOCAB.words.length) + Math.max(0, v.persons.length - BASE_VOCAB.persons.length);
    let html = '';
    if (BASE_VOCAB.source) {
      html = `<b>Base de référence intégrée</b> (${escapeHtml(BASE_VOCAB.source)}) : ` +
        `${v.words.length} mot(s), ${v.persons.length} nom(s), ${v.accounts.length} compte(s), ` +
        `comptes et sens habituels par type d'écriture. Elle sert à corriger les lectures et à repérer les anomalies : ` +
        `aucun classeur n'est nécessaire pour lire des pièces.`;
      if (!BASE_VOCAB.hasNames) html += ' <i>Les noms de personnes ne sont pas inclus dans cette version ; ils s\'ajoutent si vous chargez un classeur.</i>';
    } else {
      html = 'Aucune base de référence intégrée : chargez un classeur pour améliorer la lecture des libellés.';
    }
    if (added) html += ` <span style="color:#2563eb">+ ${added} élément(s) appris sur ce PC.</span>`;
    if (K) {
      const r = K.resume(K.actuel());
      const aj = K.GENRES.reduce((n, g) => n + r[g].ajoutes, 0);
      const re = K.GENRES.reduce((n, g) => n + r[g].retires, 0);
      if (aj || re) {
        html += ` <span style="color:#2563eb">Espace <b>Listes</b> : ${aj} ajout(s), ${re} retrait(s).</span>`;
      }
    }
    // Logique comptable des libellés (voir TYPE_LOGIC dans parser.js)
    const logic = P.TYPE_LOGIC || {};
    const list = (side) => {
      const seen = new Set();
      return Object.keys(logic).filter((k) => logic[k] === side).map((k) => k.split(' ')[0]).filter((k) => !seen.has(k) && seen.add(k)).join(', ');
    };
    html += `<div style="margin-top:6px"><b>Logique des libellés</b> : ${escapeHtml(list('debit'))} = entrée en caisse (débit) · ` +
      `${escapeHtml(list('credit'))} = sortie de caisse (crédit) · DECOMPTE = selon la pièce. ` +
      `Une pièce remplie à l'envers est remise dans le bon sens et la cellule du montant passe en bleu.</div>`;
    els.vocabInfo.innerHTML = html;
  }
  state.vocab = loadVocab();

  /**
   * Le vocabulaire tel que l'application doit s'en servir : celui qu'elle a appris, plus les
   * ajouts de l'espace « Données », moins ce qui en a été retiré. C'est le seul vocabulaire que
   * lisent les listes, les comptes proposés et la correction des lectures ; `state.vocab` reste
   * la part apprise, celle qu'on enregistre.
   */
  function vocabActif() { return K ? K.appliquer(state.vocab, K.actuel()) : state.vocab; }
  /**
   * Le carnet des données a changé. Les listes déroulantes lisent le carnet au moment de
   * s'ouvrir : elles n'ont rien à faire. Le tableau des pièces scannées, lui, porte des champs
   * déjà posés — il est redessiné, ce qui leur rend une liste à jour.
   */
  function majDonnees() {
    renderVocabInfo();
    if (state.entries.length) renderTable();
  }

  renderVocabInfo();

  /* ---------------- Solde à nouveau proposé d'après la dernière utilisation ---------------- */
  function loadLastBalance() {
    try {
      const raw = localStorage.getItem('caisse.dernierSolde');
      if (!raw) return null;
      const v = JSON.parse(raw);
      return v && typeof v.amount === 'number' ? v : null;
    } catch (e) { return null; }
  }
  function renderOpeningHint() {
    // un solde à nouveau tapé mais illisible ne doit pas passer pour 0 sans le dire
    if (openingSaisi() == null) {
      els.openingHint.innerHTML = `<span style="color:var(--err);font-weight:600">« ${escapeHtml(String(els.openingAmount.value).trim())} » n'est pas un montant : le solde à nouveau est compté comme 0.</span>`;
      return;
    }
    const last = loadLastBalance();
    if (!last) { els.openingHint.textContent = ''; return; }
    els.openingHint.innerHTML = `Dernier fichier généré : solde final <b>${fmtCHF(last.amount)}</b>` +
      (/^\d{4}-\d{2}-\d{2}$/.test(String(last.date || '')) ? ` au ${P.isoToDisplay(last.date)}` : '') +
      ` <button type="button" class="small" id="btnUseLast">Reprendre comme solde à nouveau</button>`;
    const b = $('btnUseLast');
    if (b) b.addEventListener('click', () => {
      els.openingAmount.value = fmtCHF(last.amount);
      if (last.date) els.openingDate.value = last.date;
      refreshAll();
    });
  }

  /* ---------------- Utilitaires ---------------- */
  function fmtCHF(n) {
    const v = Number(n) || 0;
    const s = Math.abs(v).toFixed(2);
    const [i, d] = s.split('.');
    const withSep = i.replace(/\B(?=(\d{3})+(?!\d))/g, "'");
    return (v < 0 ? '-' : '') + withSep + '.' + d;
  }

  function fmtInput(n) {
    if (n == null || n === '') return '';
    const v = Number(n);
    return isFinite(v) ? v.toFixed(2) : '';
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function notice(container, kind, html) {
    const div = document.createElement('div');
    div.className = `notice ${kind}`;
    div.innerHTML = html;
    container.appendChild(div);
  }

  function uniqList(arr) {
    return Array.from(new Set(arr));
  }

  function naturalCompare(a, b) {
    return String(a).localeCompare(String(b), 'fr', { numeric: true, sensitivity: 'base' });
  }

  function getCaisse() {
    const reg = registre();
    const compte = reg && reg.caisse ? reg.caisse : (ancienCompteLecture || '');
    return P.normalizeAccount(compte) || P.DEFAULT_CAISSE;
  }

  /** Le compte caisse, tel que la lecture s'en sert : affiché, pas modifiable ici. */
  function renderCaisseLecture() {
    if (els.caisse) els.caisse.value = getCaisse();
    const box = document.getElementById('caisseAncien');
    if (!box) return;
    const reg = registre();
    const ancien = ancienCompteLecture ? P.normalizeAccount(ancienCompteLecture) : '';
    if (!reg || !ancien || ancien === getCaisse()) {
      box.innerHTML = '';
      if (reg && ancien && ancien === getCaisse()) oublierAncienCompte(); // les deux disent la même chose
      return;
    }
    box.innerHTML = `Ce PC lisait jusqu'ici les pièces avec le compte caisse <b>${escapeHtml(ancien)}</b>, alors que l'année ${reg.annee} indique <b>${escapeHtml(getCaisse())}</b>. ` +
      `C'est maintenant le compte de l'année qui compte, pour la saisie comme pour la lecture. ` +
      `<button type="button" class="small" data-caisse="prendre">Mettre ${escapeHtml(ancien)} pour l'année ${reg.annee}</button> ` +
      `<button type="button" class="small" data-caisse="garder">Garder ${escapeHtml(getCaisse())}</button>`;
  }
  function oublierAncienCompte() {
    ancienCompteLecture = null;
    try { localStorage.removeItem('caisse.compte'); } catch (e) { /* ignore */ }
  }
  {
    const box = document.getElementById('caisseAncien');
    if (box) box.addEventListener('click', async (ev) => {
      const b = ev.target.closest('button[data-caisse]');
      const reg = registre();
      if (!b || !reg || !window.CaisseSaisie) return;
      if (b.dataset.caisse === 'prendre') {
        const avant = reg.caisse;
        reg.caisse = P.normalizeAccount(ancienCompteLecture) || reg.caisse;
        try { await window.CaisseSaisie.saveReg(); } catch (e) { reg.caisse = avant; return; } // saveReg a dit pourquoi
        window.CaisseSaisie.renderJournal();
      }
      oublierAncienCompte();
      renderCaisseLecture();
      renderStep1Resume();
    });
  }

  /** Registre de l'année ouvert dans « Saisie des pièces » (même année, mêmes écritures). */
  function registre() {
    return window.CaisseSaisie && window.CaisseSaisie.state ? window.CaisseSaisie.state.reg : null;
  }

  // Versement du lot lu au journal (voir « Une seule liste » plus bas). Déclarés ici : l'ouverture
  // de l'écran appelle applyMode() → refreshAll() avant que le bloc du bas ne soit exécuté.
  let versementEnCours = false;
  let imagesEnCours = false;

  function currentOpening() {
    if (state.mode === 'registre') {
      const reg = registre();
      return reg ? { date: reg.opening.date || null, amount: Number(reg.opening.amount) || 0, libelle: 'Solde à nouveau' } : { date: null, amount: 0, libelle: 'Solde à nouveau' };
    }
    if (state.mode === 'existing' && state.existing) return state.existing.opening;
    return {
      date: els.openingDate.value || null,
      // un texte illisible vaut 0, et renderOpeningHint le dit à côté du champ
      amount: openingSaisi() ?? 0,
      libelle: 'Solde à nouveau',
    };
  }

  /** Écritures déjà dans la base choisie : registre de l'année ou classeur existant. */
  function existingEntries() {
    if (state.mode === 'registre') { const reg = registre(); return reg ? window.CaisseRegistre.entriesOf(reg) : []; }
    return state.mode === 'existing' && state.existing ? state.existing.entries : [];
  }
  const baseLabel = () => (state.mode === 'registre' ? 'le journal' : 'le classeur');
  const numNo = (e) => (e.no == null || e.no === '' ? NaN : Number(e.no));

  /* ---------------- Réglages de la lecture : base des écritures ---------------- */
  // Par défaut, le registre de l'année : les pièces lues y entrent toutes seules, à la suite de
  // celles déjà saisies. Sur une autre base (nouveau classeur, classeur existant), il faut un geste
  // explicite : « Verser au registre de l'année ». Une année commencée à l'ancienne se reprend par
  // « Reprendre ces écritures dans le registre » (classeur existant).
  function renderToRegisterButton() {
    const b = document.getElementById('btnToRegister');
    if (b) b.classList.toggle('hidden', state.mode === 'registre');
  }

  function applyMode(mode) {
    if (!['registre', 'existing', 'new'].includes(mode)) mode = 'registre';
    state.mode = mode;
    for (const r of els.modeRadios) r.checked = r.value === mode;
    els.newBox.classList.toggle('hidden', mode !== 'new');
    els.existingBox.classList.toggle('hidden', mode !== 'existing');
    if (els.registreBox) els.registreBox.classList.toggle('hidden', mode !== 'registre');
    try { localStorage.setItem('caisse.scan.base', mode); } catch (e) { /* ignore */ }
    renderRegistreInfo();
    renderStep1Resume();
    renderToRegisterButton(); // « Verser au registre » n'a de sens que si le registre n'est pas déjà la base
    if (state.pages.length) reparse();
    refreshAll();
  }
  els.modeRadios.forEach((r) => r.addEventListener('change', () => applyMode(document.querySelector('input[name="mode"]:checked').value)));

  // Les réglages de lecture sont repliés : le titre doit dire en une ligne ce qu'ils valent
  // aujourd'hui, pour qu'on n'ait pas à les déplier juste pour vérifier.
  function renderStep1Resume() {
    if (!els.step1Resume) return;
    const base = state.mode === 'new' ? 'nouveau classeur'
      : state.mode === 'existing' ? 'classeur Excel existant'
      : "journal de l'année";
    const ocr = els.optOcr && els.optOcr.checked ? 'relecture sur l\'image (OCR) activée' : 'relecture sur l\'image (OCR) désactivée';
    els.step1Resume.textContent = `— ${base}, compte caisse ${getCaisse()}, ${ocr}`;
  }

  function renderRegistreInfo() {
    if (!els.registreInfo) return;
    const reg = registre();
    if (!reg) { els.registreInfo.textContent = "Journal de l'année indisponible : ouvrez d'abord « Saisie des pièces »."; return; }
    const j = window.CaisseRegistre.journal(reg);
    const last = reg.pieces.length ? reg.pieces[reg.pieces.length - 1] : null;
    els.registreInfo.innerHTML = `Journal <b>${reg.annee}</b> (Saisie des pièces) : <b>${reg.pieces.length}</b> pièce(s), solde à nouveau <b>${fmtCHF(j.start)}</b>${reg.opening.date ? ` au ${escapeHtml(P.isoToDisplay(reg.opening.date))}` : ''}` +
      (last ? `, dernière pièce n° <b>${last.no == null ? '?' : last.no}</b>${last.date ? ` du ${escapeHtml(P.isoToDisplay(last.date))}` : ''}` : '') + `, solde actuel <b>${fmtCHF(j.end)}</b>. ` +
      `Les pièces lues ci-dessous entrent dans ce journal dès la lecture, marquées « à vérifier » : il n'y a qu'une seule liste. ` +
      `<button type="button" class="small" data-act="goSaisie">Ouvrir la saisie des pièces</button>`;
  }
  if (els.registreInfo) els.registreInfo.addEventListener('click', (ev) => { if (ev.target.closest('button[data-act="goSaisie"]')) showPanel('panelSaisie'); });
  // le registre a changé (ouvert, pièce enregistrée, classeur repris) : la base se met à jour
  let caisseLue = null;
  document.addEventListener('caisse:registre', () => {
    // le compte caisse vient de l'année : changé dans L'année, il change la lecture, quelle que
    // soit la base des écritures
    const caisseChangee = caisseLue !== null && caisseLue !== getCaisse();
    caisseLue = getCaisse();
    renderCaisseLecture();
    renderStep1Resume();
    if (versementEnCours || (state.mode !== 'registre' && !caisseChangee)) return;
    renderRegistreInfo();
    if (state.pages.length) reparse();
    refreshAll();
  });

  const btnPickXlsx = $('btnPickXlsx');
  if (btnPickXlsx) btnPickXlsx.addEventListener('click', () => els.xlsxFile.click());
  els.xlsxFile.addEventListener('change', async () => {
    const file = els.xlsxFile.files[0];
    if (!file) return;
    els.existingInfo.textContent = 'Lecture du classeur…';
    try {
      const buf = await file.arrayBuffer();
      const data = await X.readWorkbook(buf);
      state.existing = { fileName: file.name, opening: data.opening, entries: data.entries };
      const last = data.entries.length ? data.entries[data.entries.length - 1] : null;
      const totals = X.computeTotals(data.opening, data.entries);
      els.existingInfo.innerHTML =
        `<b>${escapeHtml(file.name)}</b> – feuille « ${escapeHtml(data.sheetName)} » : <b>${data.entries.length}</b> écriture(s), ` +
        `solde à nouveau <b>${fmtCHF(data.opening.amount)}</b>` + (data.opening.date ? ` au ${escapeHtml(P.isoToDisplay(data.opening.date))}` : '') +
        (last ? `, dernière pièce n° <b>${escapeHtml(last.no)}</b>` + (last.date ? ` du ${escapeHtml(P.isoToDisplay(last.date))}` : '') : '') +
        `, solde actuel <b>${fmtCHF(totals.end)}</b>.` +
        (window.CaisseSaisie && window.CaisseSaisie.importWorkbook ? ` <button type="button" class="small" data-act="toRegistre" title="Année commencée à l'ancienne : ses écritures entrent dans le journal de l'année (Saisie des pièces), rien n'est compté deux fois">Reprendre ces écritures dans le journal de l'année</button>` : '');
      state.existing.buffer = buf;
      const saisi = window.CaisseRegistre && window.CaisseRegistre.parseAmountInput(els.openingAmount.value);
      if (!saisi) els.openingAmount.value = fmtCHF(totals.end);
      // apprentissage du vocabulaire (mots, noms, comptes) pour corriger l'OCR
      state.vocab = P.mergeVocabulary(state.vocab, P.learnVocabulary(data.entries));
      saveVocab();
      renderVocabInfo();
    } catch (e) {
      console.error(e);
      state.existing = null;
      els.existingInfo.innerHTML = `<span style="color:var(--err)">Impossible de lire ce classeur : ${escapeHtml(e.message || e)}</span>`;
    }
    if (state.pages.length) reparse();
    refreshAll();
  });

  els.existingInfo.addEventListener('click', async (ev) => {
    const b = ev.target.closest('button[data-act="toRegistre"]');
    if (!b || !state.existing || !state.existing.buffer || !window.CaisseSaisie) return;
    b.disabled = true;
    try {
      const r = await window.CaisseSaisie.importWorkbook(state.existing.buffer, state.existing.fileName);
      if (r) { applyMode('registre'); showPanel('panelSaisie'); }
    } finally { b.disabled = false; }
  });

  renderOpeningHint();

  els.openingDate.addEventListener('change', refreshAll);
  els.openingAmount.addEventListener('input', refreshAll);

  /* ---------------- Étape 1 : PDF (plusieurs fichiers) ---------------- */
  els.btnPickPdf.addEventListener('click', () => els.pdfFile.click());
  els.pdfFile.addEventListener('change', () => {
    const files = Array.from(els.pdfFile.files || []);
    els.pdfFile.value = '';
    if (files.length) addPdfFiles(files);
  });
  ['dragenter', 'dragover'].forEach((ev) => els.dropzone.addEventListener(ev, (e) => { e.preventDefault(); els.dropzone.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => els.dropzone.addEventListener(ev, (e) => { e.preventDefault(); els.dropzone.classList.remove('over'); }));
  els.dropzone.addEventListener('drop', (e) => {
    const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
    if (files.length) addPdfFiles(files);
  });

  async function addPdfFiles(files) {
    if (!pdfjsLib) { alert('pdf.js non chargé'); return; }
    if (state.loading) { alert('Veuillez attendre la fin du chargement en cours.'); return; }
    const pdfs = files.filter((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
    // Une photo de ticket déposée ici n'est pas une erreur de manipulation à sanctionner : c'est
    // un justificatif arrivé au mauvais endroit. On dit où il va, avec de quoi y aller.
    const images = files.filter((f) => !pdfs.includes(f) && (/^image\//.test(f.type || '') || /\.(jpe?g|png|heic|gif|bmp|tiff?)$/i.test(f.name)));
    const autres = files.filter((f) => !pdfs.includes(f) && !images.includes(f));
    els.pdfNotices.innerHTML = '';
    if (images.length) {
      notice(els.pdfNotices, 'warn', `${images.map((f) => `« ${escapeHtml(f.name)} »`).join(', ')} : ${images.length > 1 ? 'ce sont des photos' : 'c\'est une photo'}. ` +
        'Pièces scannées lit les fiches PIÈCE COMPTABLE en PDF. Une photo de ticket ou de facture est un justificatif : ' +
        'ouvrez sa pièce dans Saisie des pièces et joignez-la sous « Justificatifs joints ». ' +
        '<button type="button" class="small" data-aller="panelSaisie">Aller à la saisie des pièces</button>');
    }
    if (autres.length) notice(els.pdfNotices, 'warn', `${autres.map((f) => `« ${escapeHtml(f.name)} »`).join(', ')} : pas un PDF, ${autres.length > 1 ? 'ignorés' : 'ignoré'}.`);
    if (!pdfs.length) return;
    // Ordre naturel des noms (Pce 01 à 33, Pce 34 à 60, ...)
    pdfs.sort((a, b) => naturalCompare(a.name, b.name));

    state.loading = true;
    els.pdfProgress.classList.remove('hidden');
    els.pdfProgress.value = 0;
    const totalFiles = pdfs.length;
    let fileIdx = 0;
    for (const file of pdfs) {
      els.pdfInfo.textContent = `Lecture de ${file.name} (${fileIdx + 1}/${totalFiles})…`;
      try {
        const buf = await file.arrayBuffer();
        // L'empreinte du contenu fait la clé des pièces au journal (lot.js) : calculée AVANT de
        // confier les octets à pdf.js, qui les emporte dans son processus de lecture.
        const empreinte = L.empreinte(new Uint8Array(buf));
        const meme = state.docs.find((d) => d.empreinte === empreinte);
        if (meme) {
          notice(els.pdfNotices, 'warn', `Le fichier <b>${escapeHtml(file.name)}</b> est déjà chargé${meme.name !== file.name ? ` (même contenu que « ${escapeHtml(meme.name)} »)` : ''} : ignoré.`);
          fileIdx++;
          continue;
        }
        const doc = await pdfjsLib.getDocument({ data: buf, isEvalSupported: false }).promise;
        const pages = [];
        for (let i = 1; i <= doc.numPages; i++) {
          const page = await doc.getPage(i);
          const vp = page.getViewport({ scale: 1 });
          const tc = await page.getTextContent();
          pages.push({ pageInDoc: i, width: vp.width, height: vp.height, words: P.itemsFromTextContent(tc, vp, pdfjsLib.Util) });
          els.pdfProgress.value = Math.round(((fileIdx + i / doc.numPages) / totalFiles) * 100);
          if (i % 5 === 0) await new Promise((r) => setTimeout(r, 0));
        }
        state.docs.push({ id: state.nextDocId++, name: file.name, empreinte, doc, numPages: doc.numPages, pages, pieceCount: 0, signees: await marquesEnTete(doc) });
      } catch (e) {
        console.error(e);
        notice(els.pdfNotices, 'err', `Impossible de lire <b>${escapeHtml(file.name)}</b> : ${escapeHtml(e.message || e)}`);
      }
      fileIdx++;
    }
    state.loading = false;
    els.pdfProgress.classList.add('hidden');
    afterDocsChanged();
  }

  /**
   * Nombre de codes QR de fiches imprimées par l'application sur les premières pages d'un PDF.
   * Une pile de fiches revenues signées commence par une fiche (ou par son ticket, si elle a été
   * posée à l'envers) : deux pages suffisent à la reconnaître, sans ralentir la lecture d'un gros
   * lot rempli à la main. Ces fiches-là ne sont pas à relire : leur pièce existe déjà, et c'est la
   * Boîte de réception qui y joint le scan signé.
   */
  async function marquesEnTete(doc) {
    if (!M || !M.chercher) return 0;
    let n = 0;
    for (let i = 1; i <= Math.min(2, doc.numPages); i++) {
      try {
        const page = await doc.getPage(i);
        const vp = page.getViewport({ scale: 150 / 72 });
        const c = document.createElement('canvas');
        c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        const img = ctx.getImageData(0, 0, c.width, c.height);
        if (M.chercher(img.data, img.width, img.height)) n++;
      } catch (e) { /* une page qui ne se rend pas ne dit rien */ }
    }
    return n;
  }

  function afterDocsChanged() {
    rebuildPages();
    if (state.pages.length) {
      const detected = P.detectCaisseAccount(state.pages);
      if (detected && detected !== getCaisse()) {
        notice(els.pdfNotices, 'warn', `Le compte le plus fréquent sur les pièces est <b>${escapeHtml(detected)}</b>, alors que le compte caisse de l'année est <b>${escapeHtml(getCaisse())}</b> : c'est lui qui décide du sens de chaque écriture. ` +
          `Si c'est l'année qui se trompe, corrigez-le dans L'année. <button type="button" class="small" data-aller="panelAnnee">Ouvrir L'année</button>`);
      }
    }
    reparse();
    renderFileList();
    refreshAll();
    startCrossReading();
  }

  function rebuildPages() {
    const pages = [];
    let n = 1;
    for (const d of state.docs) {
      d.pieceCount = 0;
      if (d.signees) continue; // fiches signées : leur place est la Boîte de réception, pas le journal
      for (const p of d.pages) {
        const page = { pageNumber: n++, docId: d.id, empreinte: d.empreinte, pageInDoc: p.pageInDoc, width: p.width, height: p.height, words: p.words, source: p.source || 'text' };
        d.pieceCount += P.countForms(page);
        pages.push(page);
      }
    }
    state.pages = pages;
  }

  function pageRef(globalPage) {
    const p = state.pages.find((x) => x.pageNumber === globalPage);
    if (!p) return null;
    const doc = state.docs.find((d) => d.id === p.docId);
    if (!doc) return null;
    return { doc, docIndex: state.docs.indexOf(doc), pageInDoc: p.pageInDoc, pageWidth: p.width, pageHeight: p.height };
  }

  // Zones lues sur la pièce, avec leur niveau (doute / lu) pour les cadres de l'aperçu
  function zonesFor(e) {
    if (!e.raw || !e.raw.boxes) return [];
    const b = e.raw.boxes;
    const f = e.flags || {};
    const lvl = (field) => (fieldDoubt(e, field) ? 'doubt' : 'read');
    const z = [];
    if (b.no) z.push({ box: b.no, level: lvl('no'), label: 'N°' });
    if (b.date) z.push({ box: b.date, level: lvl('date'), label: 'Date' });
    if (b.doit) z.push({ box: b.doit, level: lvl('compte'), label: 'DOIT' });
    if (b.avoir) z.push({ box: b.avoir, level: lvl('compte'), label: 'AVOIR' });
    if (b.somme) z.push({ box: b.somme, level: lvl('montant'), label: 'Somme' });
    if (b.total) z.push({ box: b.total, level: lvl('montant'), label: 'Total' });
    if (b.libelle) z.push({ box: b.libelle, level: lvl('libelle'), label: 'Libellé' });
    return z;
  }

  // Étiquette courte d'une page : "p. 5" (un seul fichier) ou "F2 p. 5" (plusieurs fichiers)
  function pageLabel(globalPage, withBadge) {
    const ref = pageRef(globalPage);
    if (!ref) return `p. ${globalPage}`;
    if (state.docs.length <= 1) return `p. ${ref.pageInDoc}`;
    const badge = `F${ref.docIndex + 1}`;
    return withBadge
      ? `<span class="fbadge" title="${escapeHtml(ref.doc.name)}">${badge}</span>p. ${ref.pageInDoc}`
      : `${badge} p. ${ref.pageInDoc} (${ref.doc.name})`;
  }

  function renderFileList() {
    const has = state.docs.length > 0;
    els.pdfListBox.classList.toggle('hidden', !has);
    if (!has) { els.pdfList.innerHTML = ''; return; }
    els.pdfList.innerHTML = state.docs.map((d, i) =>
      `<tr data-id="${d.id}">` +
      `<td class="badge">F${i + 1}</td>` +
      `<td class="name">${escapeHtml(d.name)}</td>` +
      `<td class="meta">${d.numPages} page(s) · ${d.signees ? 'fiches signées (code QR) : pour la Boîte de réception' : `${d.pieceCount} pièce(s)`}</td>` +
      `<td class="actions">` +
      `<button type="button" class="small" data-action="up" title="Monter" ${i === 0 ? 'disabled' : ''}>▲</button>` +
      `<button type="button" class="small" data-action="down" title="Descendre" ${i === state.docs.length - 1 ? 'disabled' : ''}>▼</button>` +
      `<button type="button" class="small danger" data-action="remove" title="Retirer ce fichier">✕</button>` +
      `</td></tr>`
    ).join('');
  }

  /** Pièces du journal lues dans ces fichiers : combien attendent encore d'être vérifiées. */
  function piecesDesFichiers(docs) {
    const reg = registre();
    const toutes = reg ? reg.pieces.filter((p) => docs.some((d) => L.duFichier(p.scanKey, d.empreinte))) : [];
    return { aVerifier: toutes.filter((p) => p.aVerifier).length, verifiees: toutes.filter((p) => !p.aVerifier).length };
  }

  /** Clés des écritures qui n'ont pas de fichier derrière elles (pages posées par les essais). */
  function clesSansFichier() {
    return state.entries.filter((e) => !e.manual && e.sourceKey && !state.docs.some((d) => L.duFichier(e.sourceKey, d.empreinte))).map((e) => e.sourceKey);
  }

  /**
   * Retire des fichiers du lot, et leurs pièces pas encore vérifiées du journal avec eux. La croix
   * d'un fichier et « Tout retirer » font la même chose, l'une pour un fichier, l'autre pour tous :
   * la croix laissait les pièces au journal, marquées « à vérifier » et comptées dans le solde,
   * alors que sa question annonçait le contraire. Ce qui a été vérifié reste au journal.
   */
  async function oterFichiers(docs, autresCles) {
    const reg = registre();
    let partis = [];
    if (reg && window.CaisseRegistre) {
      for (const d of docs) if (d.empreinte) partis = partis.concat(L.retirerFichier(reg, d.empreinte));
      if (autresCles && autresCles.length) partis = partis.concat(window.CaisseRegistre.removeScanBatch(reg, autresCles));
    }
    for (const d of docs) {
      const i = state.docs.indexOf(d);
      if (i >= 0) state.docs.splice(i, 1);
      try { d.doc.destroy(); } catch (e) { /* ignore */ }
      for (const k of Array.from(state.renderCache.keys())) if (k.startsWith(`${d.id}:`)) state.renderCache.delete(k);
      // relu un autre jour, le même fichier doit pouvoir revenir : on oublie ses clés
      for (const set of [state.connues.cles, state.ecartees]) for (const k of Array.from(set)) if (L.duFichier(k, d.empreinte)) set.delete(k);
    }
    for (const k of autresCles || []) { state.connues.cles.delete(k); state.ecartees.delete(k); }
    let erreur = null;
    if (partis.length && window.CaisseSaisie) {
      try { await enregistrerJournal(); } catch (e) { erreur = e; }
    }
    return { partis: partis.length, erreur };
  }

  /** Ce que le retrait a fait au journal, en une phrase. */
  function direRetrait(quoi, r, verifiees) {
    if (!r.partis && !verifiees) return;
    if (r.erreur) {
      notice(els.pdfNotices, 'err', `${quoi} retiré, mais le journal n'a pas pu être enregistré : ${escapeHtml((r.erreur && r.erreur.message) || r.erreur)}. ` +
        '<button type="button" class="small" data-journal="reessayer">Réessayer l\'enregistrement</button>');
      return;
    }
    notice(els.pdfNotices, 'ok', `${quoi} retiré : ${r.partis} pièce(s) pas encore vérifiée(s) retirée(s) du journal` +
      (verifiees ? ` ; ${verifiees} pièce(s) déjà vérifiée(s) y restent.` : '.'));
  }

  els.pdfList.addEventListener('click', async (ev) => {
    const btn = ev.target.closest('button[data-action]');
    if (!btn) return;
    const tr = btn.closest('tr');
    const id = Number(tr.dataset.id);
    const idx = state.docs.findIndex((d) => d.id === id);
    if (idx < 0) return;
    const action = btn.dataset.action;
    if (action === 'up' && idx > 0) {
      [state.docs[idx - 1], state.docs[idx]] = [state.docs[idx], state.docs[idx - 1]];
    } else if (action === 'down' && idx < state.docs.length - 1) {
      [state.docs[idx + 1], state.docs[idx]] = [state.docs[idx], state.docs[idx + 1]];
    } else if (action === 'remove') {
      const d = state.docs[idx];
      const n = piecesDesFichiers([d]);
      const question = n.aVerifier
        ? `Retirer le fichier « ${d.name} » ?\n\nSes ${n.aVerifier} pièce(s) pas encore vérifiée(s) seront aussi retirées du journal.` +
          (n.verifiees ? ` Ses ${n.verifiees} pièce(s) déjà vérifiée(s) y restent.` : '')
        : `Retirer le fichier « ${d.name} » de la liste ?` + (n.verifiees ? `\n\nSes ${n.verifiees} pièce(s) déjà vérifiée(s) restent dans le journal.` : '');
      if (!confirm(question)) return;
      const r = await oterFichiers([d]);
      els.pdfNotices.innerHTML = '';
      afterDocsChanged();
      direRetrait(`« ${escapeHtml(d.name)} »`, r, n.verifiees);
      return;
    } else {
      return;
    }
    els.pdfNotices.innerHTML = '';
    afterDocsChanged();
  });

  els.pdfNotices.addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-action="show-page"]');
    if (!btn) return;
    const ref = pageRef(Number(btn.dataset.page));
    if (!ref) return;
    state.selectedId = null;
    els.body.querySelectorAll('tr.entry').forEach((r) => r.classList.remove('selected'));
    els.step3.classList.remove('hidden');
    showPage(ref, `Page sans texte – ${escapeHtml(ref.doc.name)}, page ${ref.pageInDoc} sur ${ref.doc.numPages}`, '', 1);
    els.step3.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  els.btnSortFiles.addEventListener('click', () => {
    state.docs.sort((a, b) => naturalCompare(a.name, b.name));
    els.pdfNotices.innerHTML = '';
    afterDocsChanged();
  });

  /** « Tout retirer » : tous les fichiers, et leurs pièces pas encore vérifiées du journal. */
  async function toutRetirer() {
    if (!state.docs.length) return;
    const n = piecesDesFichiers(state.docs);
    const question = 'Retirer tous les fichiers chargés ?\n\n' + (n.aVerifier
      ? `Leurs ${n.aVerifier} pièce(s) pas encore vérifiée(s) seront aussi retirées du journal.` + (n.verifiees ? ` Les ${n.verifiees} pièce(s) déjà vérifiée(s) y restent.` : '')
      : 'Les écritures lues et vos corrections à l\'écran seront effacées.' + (n.verifiees ? ` Les ${n.verifiees} pièce(s) déjà vérifiée(s) restent dans le journal.` : ''));
    if (!confirm(question)) return;
    const r = await oterFichiers(state.docs.slice(), clesSansFichier());
    state.renderCache.clear();
    els.pdfNotices.innerHTML = '';
    els.pdfInfo.textContent = '';
    afterDocsChanged();
    direRetrait('Le lot est', r, n.verifiees);
  }
  els.btnClearFiles.addEventListener('click', toutRetirer);

  /**
   * Analyse toutes les pages chargées. Les écritures déjà présentes (même fichier, même page)
   * conservent les valeurs corrigées par l'utilisateur ; les écritures manuelles sont gardées.
   */
  function reparse() {
    const caisse = getCaisse();
    const existing = existingEntries();
    const history = existing.filter((e) => e.compte).map((e) => ({ type: P.typeFromLibelle(e.libelle), compte: e.compte }));
    const res = P.parseDocument(state.pages, {
      caisse,
      history,
      vocabulary: vocabActif(),
      // n° déjà pris, avec leur montant : une pièce identique déjà enregistrée n'est pas signalée
      existingNumbers: existing.filter((e) => !isNaN(numNo(e))).map((e) => ({ no: numNo(e), debit: e.debit, credit: e.credit })),
      refine: state.ocr.reads.size ? refineWithOcr : null,
    });

    // Une page peut porter deux formulaires « PIÈCE COMPTABLE » : la clé retient aussi lequel,
    // sinon les deux écritures retombaient sur le même objet à la relecture (une pièce perdue,
    // l'autre en double dans le tableau, les totaux et le classeur produit). Et elle tient au
    // contenu du fichier, pas à son rang dans la séance : c'est elle qui retrouve la pièce au
    // journal, d'un jour à l'autre (lot.js).
    const sourceKey = (globalPage, part) => L.cleDePage(state.pages.find((x) => x.pageNumber === globalPage), part);
    const previous = new Map();
    for (const e of state.entries) if (e.sourceKey) previous.set(e.sourceKey, e);
    const manual = state.entries.filter((e) => e.manual);

    // une écriture sortie du lot par la personne ne revient pas à la relecture suivante
    const entries = res.entries.filter((e) => !state.ecartees.has(sourceKey(e.page, e.part))).map((e) => {
      const key = sourceKey(e.page, e.part);
      const old = key ? previous.get(key) : null;
      if (old) {
        // garde les corrections de l'utilisateur, rafraîchit ce qui vient de l'analyse
        old.page = e.page;
        old.part = e.part;
        old.side = e.side;
        // pièce validée à la main dans « Contrôle des pièces » : elle le reste, sauf nouvel
        // avertissement. Sans cela, la fin de la relecture OCR effaçait tous les contrôles faits.
        const valideALaMain = !!(old.seen && old.checked);
        const nouvelAvert = e.warnings.some((w) => !old.warnings.includes(w));
        // un nouvel avertissement remet la ligne « à vérifier »
        if (nouvelAvert) old.checked = false;
        old.warnings = e.warnings.slice();
        old.notes = (e.notes || []).slice();
        old.flags = e.flags;
        old.candidates = e.candidates;
        old.crossChecked = !!e.crossChecked;
        if (!old.edited) old.resolved = {};
        old.raw = e.raw;
        if (!old.edited) {
          old.no = e.no; old.date = e.date; old.compte = e.compte || ''; old.libelle = e.libelle; old.debit = e.debit; old.credit = e.credit;
          old.checked = valideALaMain && !nouvelAvert;
        }
        return old;
      }
      return {
        id: state.nextId++,
        sourceKey: key,
        part: e.part,
        side: e.side,
        no: e.no,
        date: e.date,
        compte: e.compte || '',
        libelle: e.libelle,
        debit: e.debit,
        credit: e.credit,
        page: e.page,
        warnings: e.warnings.slice(),
        notes: (e.notes || []).slice(),
        flags: e.flags,
        resolved: {},
        candidates: e.candidates,
        crossChecked: !!e.crossChecked,
        raw: e.raw,
        // « Vérifié » veut dire qu'une personne a regardé la pièce, comme au journal : une ligne
        // lue sans doute n'est pas pour autant vérifiée. Cochée d'office, elle laissait croire le
        // travail fait, alors que le journal l'attendait encore.
        checked: false,
        manual: false,
        edited: false,
      };
    });
    const learned = learnedCorrections();
    if (Object.keys(learned).length) for (const e of entries) if (!e.edited && !e.manual) applyLearnedCorrections(e, learned);
    state.entries = entries.concat(manual);
    state.duplicates = res.duplicates;
    state.docWarnings = res.warnings;
    if (!state.entries.some((e) => e.id === state.selectedId)) state.selectedId = state.entries.length ? state.entries[0].id : null;

    // Les constats de l'analyse sont refaits à chaque passage (fin de l'OCR, changement de mode,
    // de compte caisse…) : ils vivent dans leur propre bloc, vidé ici, pour ne pas s'empiler.
    // Les messages de chargement des fichiers, eux, restent où ils sont.
    let parseBox = els.pdfNotices.querySelector('#parseNotices');
    if (!parseBox) { parseBox = document.createElement('div'); parseBox.id = 'parseNotices'; els.pdfNotices.appendChild(parseBox); }
    parseBox.innerHTML = '';

    const textPages = state.pages.filter((p) => p.words.length).length;
    // la ligne d'information disait encore « 3 pièce(s) reconnue(s) » une fois tous les fichiers retirés
    els.pdfInfo.innerHTML = !state.docs.length ? ''
      : `<b>${state.docs.length}</b> fichier(s), ${state.pages.length} page(s), ${res.pieceCount} pièce(s) comptable(s) reconnue(s), ` +
        `<b>${state.entries.filter((e) => !e.manual).length}</b> écriture(s)` +
        (res.duplicates.length ? `, ${res.duplicates.length} doublon(s) ignoré(s)` : '') + '.';

    // Fiches imprimées par l'application et revenues signées : pas relues ici, et le dire.
    for (const d of state.docs.filter((x) => x.signees)) {
      notice(parseBox, 'warn', `<b>« ${escapeHtml(d.name)} »</b> : ce sont des fiches imprimées par l'application et revenues signées (elles portent un code QR). ` +
        'Elles ne sont pas relues ici, et rien n\'a été ajouté au journal : leur place est la Boîte de réception, qui joint chaque scan à sa pièce. ' +
        `<button type="button" class="small" data-signees="${d.id}">${window.CaisseScan ? 'Envoyer à la Boîte de réception' : 'Joindre ces fiches à leurs pièces…'}</button>`);
    }
    // Un fichier sans fiche lisible. Le message ne doit pas mentir : une page sans texte que la
    // relecture sur l'image a lue n'a pas besoin d'être « rescannée » — ce n'est simplement pas
    // une fiche, et un ticket a sa place ailleurs. Tant que la relecture n'a pas fini, on ne dit rien.
    const ocrPossible = ocrEnabled() && O && O.available() && state.ocr.status !== 'unavailable';
    const enLecture = (p) => !p.words.length && ocrPossible && !state.ocr.doneKeys.has(`${p.docId}:${p.pageInDoc}`);
    for (const d of state.docs.filter((x) => !x.signees && !x.pieceCount)) {
      const sesPages = state.pages.filter((p) => p.docId === d.id);
      if (sesPages.some(enLecture)) continue;
      if (!ocrPossible && sesPages.every((p) => !p.words.length)) {
        notice(parseBox, 'err', `<b>« ${escapeHtml(d.name)} »</b> ne contient aucun texte, et la relecture sur l'image est ${ocrEnabled() || !O || !O.available() ? 'indisponible ici' : 'désactivée (Réglages de la lecture)'} : ` +
          'rien n\'a pu y être lu. Activez-la, ou rescannez le document en « PDF consultable » (réglage du copieur).');
      } else {
        notice(parseBox, 'warn', `<b>« ${escapeHtml(d.name)} »</b> : aucune fiche PIÈCE COMPTABLE dans ce fichier, rien n'a été ajouté au journal. ` +
          'Un ticket ou une facture est un justificatif : ouvrez sa pièce dans Saisie des pièces et joignez-y ce fichier (« Justificatifs joints »). ' +
          '<button type="button" class="small" data-aller="panelSaisie">Aller à la saisie des pièces</button>');
      }
    }
    if (res.duplicates.length) {
      notice(parseBox, 'ok', 'Pièces en double (même numéro et même montant, copie jointe à une autre pièce) ignorées : ' +
        res.duplicates.map((d) => `n° ${d.no} (${escapeHtml(pageLabel(d.page))}, identique à ${escapeHtml(pageLabel(d.sameAs))})`).join(', ') + '.');
    }
    for (const w of res.warnings) notice(parseBox, 'warn', escapeHtml(w));
    if (state.pages.length && textPages && textPages < state.pages.length) {
      const list = res.emptyPages.slice(0, 40).map((n) => `<button type="button" class="small" data-action="show-page" data-page="${n}">${escapeHtml(pageLabel(n))}</button>`).join(' ');
      notice(parseBox, 'warn', `${state.pages.length - textPages} page(s) sans fiche lisible (tickets, photos) : normal pour les justificatifs. ` +
        `Si l'une d'elles est une fiche PIÈCE COMPTABLE, ajoutez-la à la main (« Écriture manuelle »). Voir : ${list}` +
        (res.emptyPages.length > 40 ? ' …' : ''));
    }
  }


  /* ---------------- Mémoire des corrections ---------------- */
  // Les corrections faites à la main (compte, n°, date, mot du libellé) sont mémorisées sur ce PC.
  // Une même lecture corrigée deux fois de la même façon est corrigée d'office ensuite (en bleu).
  const CORR_KEY = 'caisse.corrections';
  const CORR_MAX = 500;
  function loadCorrections() {
    try { const raw = localStorage.getItem(CORR_KEY); return raw ? JSON.parse(raw) : []; } catch (e) { return []; }
  }
  function saveCorrections(list) {
    try { localStorage.setItem(CORR_KEY, JSON.stringify(list.slice(-CORR_MAX))); } catch (e) { /* ignore */ }
  }
  /** Enregistre une correction { field, from, to } (valeurs textuelles). */
  function rememberCorrection(field, from, to) {
    from = String(from == null ? '' : from).trim(); to = String(to == null ? '' : to).trim();
    if (!from || !to || from === to) return;
    const list = loadCorrections();
    list.push({ field, from, to, t: Date.now() });
    saveCorrections(list);
  }
  /** Corrections apprises : { field: Map(from -> to) } pour celles vues au moins deux fois. */
  function learnedCorrections() {
    const counts = new Map();
    for (const c of loadCorrections()) {
      const k = `${c.field}\u0001${c.from}\u0001${c.to}`;
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    const out = {};
    for (const [k, n] of counts) {
      if (n < 2) continue;
      const [field, from, to] = k.split('\u0001');
      out[field] = out[field] || new Map();
      out[field].set(from, to);
    }
    return out;
  }
  /** Applique les corrections apprises à une écriture fraîchement lue (avant affichage). */
  function applyLearnedCorrections(e, learned) {
    const note = (field, msg) => { e.notes.push(msg); if (e.flags && e.flags[field]) e.flags[field].push({ level: 'note', message: msg }); };
    if (learned.compte && e.compte && learned.compte.has(e.compte)) {
      const to = learned.compte.get(e.compte);
      note('compte', `Compte ${e.compte} → ${to} d'après vos corrections précédentes`);
      e.compte = to;
    }
    if (learned.no && e.no != null && learned.no.has(String(e.no))) {
      const to = Number(learned.no.get(String(e.no)));
      if (!isNaN(to)) { note('no', `N° ${e.no} → ${to} d'après vos corrections précédentes`); e.no = to; }
    }
    if (learned.mot && e.libelle) {
      const parts = e.libelle.split(' ');
      const changed = [];
      const out = parts.map((w) => { if (learned.mot.has(w)) { changed.push(`« ${w} » → « ${learned.mot.get(w)} »`); return learned.mot.get(w); } return w; });
      if (changed.length) { e.libelle = out.join(' '); note('libelle', `Libellé corrigé d'après vos corrections précédentes : ${changed.join(', ')}`); }
    }
  }
  /** Compare l'ancienne et la nouvelle valeur d'un champ édité pour en tirer des corrections. */
  function noteEdit(e, field, before, after) {
    if (field === 'compte' || field === 'no') { rememberCorrection(field, before, after); return; }
    if (field === 'libelle') {
      const a = String(before || '').split(' '); const b = String(after || '').split(' ');
      if (a.length !== b.length) return; // un mot changé à la fois : sinon on n'apprend rien
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && a[i].length >= 3 && b[i].length >= 2) rememberCorrection('mot', a[i], b[i]);
    }
  }

  /* ---------------- Seconde lecture par OCR local ---------------- */
  // Après l'analyse instantanée de la couche texte, chaque pièce est relue sur son image par le
  // moteur OCR embarqué (voir src/ocr.js). Les relectures sont conservées par page et
  // réinjectées dans l'analyse (parseDocument({ refine })) : champs confirmés, complétés ou
  // contestés. Les pages sans couche texte sont d'abord lues entièrement.
  function ocrKey(docId, pageInDoc, part) { return `${docId}:${pageInDoc}:${part || ''}`; }

  function refineWithOcr(info, part, ctx) {
    const p = state.pages.find((x) => x.pageNumber === part.pageNumber);
    if (!p) return info;
    const reads = state.ocr.reads.get(ocrKey(p.docId, p.pageInDoc, part.part));
    return reads ? O.crossRead(info, reads, ctx) : info;
  }

  function ocrEnabled() {
    return !!O && !!els.optOcr && els.optOcr.checked;
  }

  function setPageWords(p, words, source) {
    const d = state.docs.find((x) => x.id === p.docId);
    const dp = d && d.pages.find((x) => x.pageInDoc === p.pageInDoc);
    if (dp) { dp.words = words; dp.source = source; }
  }

  function setOcrStatus(extraHtml) {
    const o = state.ocr;
    const box = els.ocrStatus;
    if (!box) return;
    box.classList.remove('hidden', 'ok', 'warn');
    if (o.status === 'idle' || o.status === 'off') { box.classList.add('hidden'); return; }
    if (o.status === 'unavailable') {
      box.classList.add('warn');
      box.innerHTML = `Seconde lecture (OCR local) indisponible dans ce navigateur${o.error ? ' : ' + escapeHtml(o.error) : ''}. L'application fonctionne avec la couche texte seule.`;
      return;
    }
    if (o.status === 'running') {
      const who = o.native && o.native.available ? `OCR local + Tesseract natif${o.native.legacy ? ' + moteur historique' : ''}` : 'OCR local';
      box.innerHTML = `<span>🔎 Lectures croisées (${escapeHtml(who)}, sur ce PC) : <b>${o.done} / ${o.total}</b> page(s)…</span><progress max="${o.total}" value="${o.done}"></progress><span class="legend">Les écritures sont déjà utilisables ; les confirmations arrivent à la fin.</span>`;
      return;
    }
    if (o.status === 'done') {
      // rien de relu (un ticket, aucune fiche) : pas de bandeau vert « terminé » à côté de
      // l'erreur qui dit qu'il n'y avait rien à lire
      if (!extraHtml) { box.classList.add('hidden'); return; }
      box.classList.add('ok');
      box.innerHTML = extraHtml;
    }
  }

  function ocrSummaryHtml() {
    let confirmed = 0; let diverg = 0; let added = 0; let entries = 0;
    for (const e of state.entries) {
      if (!e.crossChecked) continue;
      entries++;
      for (const f of FIELDS) {
        const list = (e.flags && e.flags[f]) || [];
        if (list.some((x) => x.level === 'ok')) confirmed++;
        if (list.some((x) => x.level === 'doubt' && /OCR|lecture/i.test(x.message))) diverg++;
        if (list.some((x) => x.level === 'note' && /OCR|lecture/i.test(x.message))) added++;
      }
    }
    const ocrPages = state.pages.filter((p) => p.source === 'ocr').length;
    if (!entries && !ocrPages) return '';
    const o = state.ocr;
    const who = o.native && o.native.available ? `3 lectures${o.native.legacy ? ' + moteur historique sur les chiffres' : ''}` : '2 lectures';
    return `✓ Lectures croisées terminées (${who}) sur ${entries} pièce(s) : <b>${confirmed}</b> champ(s) confirmé(s) (liseré vert)` +
      (added ? `, <b>${added}</b> complété(s) ou corrigé(s) (bleu)` : '') +
      (diverg ? `, <b style="color:#b45309">${diverg}</b> divergence(s) à trancher (orange)` : ', aucune divergence') +
      (ocrPages ? `, ${ocrPages} page(s) scannée(s) sans texte lue(s) par l'OCR` : '') + '.';
  }

  async function startCrossReading() {
    const o = state.ocr;
    if (!ocrEnabled()) { o.status = 'off'; setOcrStatus(); return; }
    if (!O.available()) { o.status = 'unavailable'; o.error = 'moteur non embarqué ou WebAssembly indisponible'; setOcrStatus(); return; }
    const run = ++o.run;
    const todo = [];
    for (const p of state.pages) {
      const isForm = P.countForms(p) > 0;
      const empty = !p.words.length;
      if (!isForm && !empty) continue; // justificatifs avec texte : rien à relire
      if (o.doneKeys.has(`${p.docId}:${p.pageInDoc}`)) continue;
      todo.push({ p, empty });
    }
    if (!todo.length) { finishCrossReading(run, false); return; }
    o.status = 'running'; o.total = todo.length; o.done = 0; setOcrStatus();
    if (o.native == null) {
      try { o.native = window.CaisseNative ? await window.CaisseNative.ocrInfo() : { available: false }; } catch (e) { o.native = { available: false }; }
    }
    const nativeRec = o.native.available ? (png, opts) => window.CaisseNative.ocrRecognize(png, opts) : null;
    const index = P.buildIndex(vocabActif() || P.emptyVocabulary());
    try {
      if (!o.engine) o.engine = await O.createEngine();
    } catch (e) {
      console.warn('OCR local', e);
      o.status = 'unavailable'; o.error = e && e.message ? e.message : String(e); setOcrStatus();
      return;
    }
    if (run !== o.run) return;
    let wordsChanged = false;
    for (const { p, empty } of todo) {
      if (run !== o.run) return; // relance entre-temps (fichiers ajoutés ou retirés)
      const key = `${p.docId}:${p.pageInDoc}`;
      try {
        const ref = pageRef(p.pageNumber);
        if (!ref) continue;
        const pdfPage = await ref.doc.doc.getPage(p.pageInDoc);
        const raw = await O.renderPage(pdfPage, O.SCALE);
        let pre = null;
        const getPre = () => pre || (pre = O.preprocessCanvas(raw));
        let page = p;
        if (empty) {
          // page scannée sans reconnaissance de texte : est-ce une pièce ?
          const words = await O.readFullPage(o.engine, getPre);
          const probe = Object.assign({}, p, { words, source: 'ocr' });
          if (P.countForms(probe) > 0) {
            setPageWords(p, words, 'ocr');
            page = probe;
            wordsChanged = true;
          } else {
            o.doneKeys.add(key);
            o.done++; setOcrStatus();
            continue;
          }
        }
        for (const part of P.splitForms(page)) {
          const info = P.analyzePage(part);
          if (!info) continue;
          // les lecteurs travaillent en même temps : OCR local (worker) et Tesseract natif (processus)
          const jobs = [O.readZones(o.engine, raw, info, getPre).then((reads) => ({ name: 'OCR local', reads }))];
          if (nativeRec) {
            jobs.push(O.readZonesNative(nativeRec, raw, info, getPre, { oem: 1 }).then((reads) => ({ name: 'Tesseract natif', reads })).catch((e) => { console.warn('Lecteur natif', e); return null; }));
            if (o.native.legacy) jobs.push(O.readZonesNative(nativeRec, raw, info, getPre, { oem: 0, lang: 'fra_leg', numericOnly: true }).then((reads) => ({ name: 'moteur historique', reads })).catch((e) => { console.warn('Moteur historique', e); return null; }));
          }
          const readers = (await Promise.all(jobs)).filter(Boolean);
          if (nativeRec && readers.length > 1) {
            try {
              // lectures divergentes : relecture à 360 dpi des zones concernées
              const probe = O.crossRead(info, readers, { index, caisse: getCaisse() });
              const fields = probe.crossFlags.filter((f) => f.level === 'doubt' && f.action && f.action.type === 'set').map((f) => f.field);
              const zones = Array.from(new Set(fields.flatMap((f) => O.zonesForField(f))));
              if (zones.length) readers.push({ name: 'Tesseract natif 360 dpi', reads: await O.readZonesHiRes(nativeRec, pdfPage, info, zones, { oem: 1 }) });
            } catch (e) {
              console.warn('Lecteur natif', e);
            }
          }
          o.reads.set(ocrKey(p.docId, p.pageInDoc, part.part), readers);
        }
        o.doneKeys.add(key);
      } catch (e) {
        console.warn('Seconde lecture, page ' + p.pageNumber, e);
      }
      o.done++; setOcrStatus();
      await new Promise((r) => setTimeout(r, 0));
    }
    if (run !== o.run) return;
    finishCrossReading(run, wordsChanged);
  }

  function finishCrossReading(run, wordsChanged) {
    const o = state.ocr;
    if (run !== o.run) return;
    // ne pas reconstruire le tableau pendant une saisie
    const active = document.activeElement;
    if (active && els.body.contains(active) && active.tagName === 'INPUT') {
      setTimeout(() => finishCrossReading(run, wordsChanged), 1500);
      return;
    }
    if (wordsChanged) rebuildPages();
    o.status = 'done';
    reparse();
    refreshAll();
    setOcrStatus(ocrSummaryHtml());
  }

  /** Applique une valeur proposée par la seconde lecture à un champ (ne touche que la ligne). */
  function applyFieldValue(id, field, value) {
    const e = state.entries.find((x) => x.id === id);
    if (!e) return;
    const row = els.body.querySelector(`tr.entry[data-id="${id}"]`);
    const setInput = (f, v) => { const inp = row && row.querySelector(`input[data-field="${f}"]`); if (inp) inp.value = v; };
    if (field === 'no') { rememberCorrection('no', e.no, value); e.no = Number(value); setInput('no', e.no); }
    else if (field === 'date') { e.date = value; setInput('date', P.isoToDisplay(value)); }
    else if (field === 'compte') { rememberCorrection('compte', e.compte, value); e.compte = value; setInput('compte', value); }
    else if (field === 'montant') {
      const v = Number(value);
      // Aucun montant n'était lisible : c'est le sens lu sur la pièce qui décide, pas le débit par
      // défaut. Sinon accepter le montant proposé sur un remboursement (crédit) le basculait en
      // débit, et le solde s'écartait du double du montant.
      const sens = e.credit != null && e.debit == null ? 'credit'
        : (e.debit != null ? 'debit' : (e.side === 'credit' ? 'credit' : 'debit'));
      if (sens === 'credit') { e.credit = v; e.debit = null; setInput('credit', fmtInput(v)); setInput('debit', ''); }
      else { e.debit = v; e.credit = null; setInput('debit', fmtInput(v)); setInput('credit', ''); }
    } else return;
    corriger(e);
    e.resolved = Object.assign({}, e.resolved, { [field]: true });
    updateRowStatus(id);
    verserBientot();
  }

  // réglage mémorisé sur ce PC
  if (els.optOcr) {
    try { if (localStorage.getItem('caisse.ocr') === '0') els.optOcr.checked = false; } catch (e) { /* ignore */ }
    if (!O || !O.available()) {
      els.optOcr.checked = false;
      els.optOcr.disabled = true;
      els.optOcr.parentElement.title = 'Moteur OCR non disponible dans cette version ou ce navigateur';
    }
    els.optOcr.addEventListener('change', () => {
      try { localStorage.setItem('caisse.ocr', els.optOcr.checked ? '1' : '0'); } catch (e) { /* ignore */ }
      renderStep1Resume();
      if (els.optOcr.checked && state.pages.length) startCrossReading();
      else if (!els.optOcr.checked) { state.ocr.run++; state.ocr.status = 'off'; setOcrStatus(); }
    });
  }

  /* ---------------- Étape 2 : tableau ---------------- */
  /**
   * La personne coche (ou décoche) « Vérifié » : c'est une vérification au journal aussi — il n'y
   * avait qu'une liste, mais deux vérifications, et celle d'ici ne comptait pas là-bas. L'intention
   * est gardée jusqu'au versement suivant (verserAuJournal), pour que la mise à jour depuis le
   * journal (accorderAuJournal) ne la défasse pas entre-temps.
   */
  function verifier(e, oui) {
    e.checked = !!oui;
    e.verifDemande = !!oui;
    e.edited = true;
  }
  /** La personne corrige une ligne : la correction va au journal, même sur une pièce déjà vérifiée. */
  function corriger(e) {
    e.edited = true;
    e.corrDemande = true;
  }
  let versementDiffere = null;
  /** Verse au journal ce qui vient d'être fait à l'écran, sans attendre le rafraîchissement suivant. */
  function verserBientot() {
    clearTimeout(versementDiffere);
    versementDiffere = setTimeout(() => {
      verserAuJournal()
        .then(() => { if (state.entries.length) { renderTotals(); renderChecks(); } })
        .catch(() => { /* dit par saveReg, et par le bandeau du lot (renderJournalLink) */ });
    }, 350);
  }

  function rowIssues(e) {
    const errs = [];
    if (!e.date) errs.push('Date manquante');
    if (!e.compte) errs.push('Compte manquant');
    if (!e.libelle) errs.push('Libellé manquant');
    const d = Number(e.debit) || 0;
    const c = Number(e.credit) || 0;
    if (!d && !c) errs.push('Montant manquant (débit ou crédit)');
    if (d && c) errs.push('Débit et crédit renseignés en même temps');
    if (e.no == null || e.no === '') errs.push('Numéro de pièce manquant');
    return errs;
  }

  const FIELDS = ['no', 'date', 'compte', 'libelle', 'montant'];

  function rowStatus(e) {
    if (rowIssues(e).length) return 'err';
    if (FIELDS.some((f) => fieldDoubt(e, f))) return 'warn';
    return 'ok';
  }

  function rowMessages(e) {
    const status = rowStatus(e);
    // Une ligne en ordre n'affiche pas le détail des corrections : elles restent visibles par la
    // cellule bleue et son info-bulle. Le contenu ne dépend pas de la sélection, sinon cliquer
    // sur un bouton de la ligne le détruirait avant que le clic ne soit traité.
    const showNotes = status !== 'ok';
    const open = [];
    for (const f of FIELDS) if (fieldDoubt(e, f)) for (const x of e.flags[f]) if (x.level === 'doubt') open.push(x.message);
    const items = rowIssues(e).map((m) => `<li class="err">${escapeHtml(m)}</li>`)
      .concat(uniqList(open).map((m) => `<li>${escapeHtml(m)}</li>`))
      .concat(showNotes ? (e.notes || []).map((m) => `<li class="note">${escapeHtml(m)}</li>`) : []);
    if (!items.length) return '';
    let html = `<ul>${items.join('')}</ul>`;
    const swap = fieldDoubt(e, 'montant') && (e.flags.montant || []).map((f) => f.action).find((a) => a && a.type === 'swap');
    if (swap) {
      html += `<div style="margin-top:4px">Si la pièce a été remplie à l'envers : ` +
        `<button type="button" class="small" data-action="swap" data-side="${swap.side}">Passer en ${swap.side === 'debit' ? 'Débit (entrée)' : 'Crédit (sortie)'}</button></div>`;
    }
    const sets = [];
    for (const f of FIELDS) if (fieldDoubt(e, f)) for (const x of e.flags[f]) if (x.level === 'doubt' && x.action && x.action.type === 'set') sets.push(x.action);
    if (sets.length) {
      html += `<div style="margin-top:4px">Seconde lecture : ` + sets.map((a) => {
        const shown = a.field === 'date' ? P.isoToDisplay(a.value) : a.field === 'montant' ? fmtCHF(a.value) : String(a.value);
        return `<button type="button" class="small" data-action="set" data-field="${a.field}" data-value="${escapeHtml(String(a.value))}">Prendre ${escapeHtml(shown)}</button>`;
      }).join('') + `</div>`;
    }
    const cands = (e.candidates || []).filter((a) => a !== e.compte);
    if ((e.candidates || []).length > 1 && cands.length) {
      html += `<div style="margin-top:4px">Compte : ` +
        cands.map((a) => `<button type="button" class="small" data-action="use-account" data-account="${escapeHtml(a)}">Utiliser ${escapeHtml(a)}</button>`).join('') + `</div>`;
    }
    return html;
  }

  // classe + info-bulle d'une cellule selon les drapeaux du champ
  function fieldDoubt(e, field) {
    if (e.checked) return false;
    if (e.resolved && e.resolved[field]) return false;
    return ((e.flags && e.flags[field]) || []).some((f) => f.level === 'doubt');
  }

  function cellAttrs(e, field) {
    const list = (e.flags && e.flags[field]) || [];
    if (fieldDoubt(e, field)) {
      return { cls: 'doubt', title: list.filter((f) => f.level === 'doubt').map((f) => f.message).join('\n') };
    }
    if (list.some((f) => f.level === 'note')) return { cls: 'fixed', title: list.filter((f) => f.level === 'note').map((f) => f.message).join('\n') };
    if (list.some((f) => f.level === 'ok')) return { cls: 'sure', title: list.filter((f) => f.level === 'ok').map((f) => f.message).join('\n') };
    return { cls: '', title: '' };
  }

  // à vérifier, comme au journal : pas encore regardée par une personne, ou encore en doute
  function hasDoubt(e) {
    return !e.checked || rowStatus(e) !== 'ok';
  }

  function renderTable() {
    const body = els.body;
    body.innerHTML = '';
    const filter = els.filterDoubt.checked;
    for (const e of state.entries) {
      const status = rowStatus(e);
      const tr = document.createElement('tr');
      tr.className = 'entry' + (e.id === state.selectedId ? ' selected' : '') + (status === 'warn' ? ' warn-row' : '') + (filter && !hasDoubt(e) ? ' hidden-row' : '');
      tr.dataset.id = e.id;
      const a = {
        no: cellAttrs(e, 'no'), date: cellAttrs(e, 'date'), compte: cellAttrs(e, 'compte'), libelle: cellAttrs(e, 'libelle'), montant: cellAttrs(e, 'montant'),
      };
      const attr = (x) => `class="${x.cls}" title="${escapeHtml(x.title)}"`;
      tr.innerHTML =
        `<td class="status ${status}" title="${status === 'ok' ? 'En ordre : lu sans ambiguïté' : status === 'warn' ? 'À vérifier : voir les cellules orange' : 'Incomplet'}">${status === 'ok' ? '✓' : status === 'warn' ? '⚠' : '✖'}</td>` +
        `<td><input type="text" class="no ${a.no.cls}" title="${escapeHtml(a.no.title)}" data-field="no" value="${escapeHtml(e.no == null ? '' : e.no)}"></td>` +
        `<td><input type="text" class="date ${a.date.cls}" title="${escapeHtml(a.date.title)}" data-field="date" placeholder="jj.mm.aaaa" value="${escapeHtml(P.isoToDisplay(e.date))}"></td>` +
        `<td><input type="text" class="compte ${a.compte.cls}" title="${escapeHtml(a.compte.title)}" data-field="compte" value="${escapeHtml(e.compte)}"></td>` +
        `<td class="libelle"><input type="text" class="${a.libelle.cls}" title="${escapeHtml(a.libelle.title)}" data-field="libelle" value="${escapeHtml(e.libelle)}"></td>` +
        `<td><input type="number" class="num ${a.montant.cls}" title="${escapeHtml(a.montant.title)}" step="0.01" data-field="debit" value="${fmtInput(e.debit)}"></td>` +
        `<td><input type="number" class="num ${a.montant.cls}" title="${escapeHtml(a.montant.title)}" step="0.01" data-field="credit" value="${fmtInput(e.credit)}"></td>` +
        `<td class="page">${e.page ? pageLabel(e.page, true) : (e.manual ? 'manuel' : '')}</td>` +
        `<td class="check"><input type="checkbox" data-field="checked" ${e.checked ? 'checked' : ''} title="J'ai regardé cette pièce : elle est aussi vérifiée au journal"></td>` +
        `<td><button type="button" class="small danger" data-action="delete" title="Supprimer cette écriture">✕</button></td>`;
      body.appendChild(tr);

      const msgs = rowMessages(e);
      if (msgs) {
        const tr2 = document.createElement('tr');
        tr2.className = 'msgs' + (filter && !hasDoubt(e) ? ' hidden-row' : '');
        tr2.dataset.id = e.id;
        tr2.innerHTML = `<td colspan="10">${msgs}</td>`;
        body.appendChild(tr2);
      }
    }
    brancherCombosComptes();
    renderSummary();
  }

  /**
   * Comptes proposables pour une écriture lue sur un scan, du plus probable au moins probable.
   *
   * C'est ici qu'on corrige un compte mal lu, et il n'y avait aucune liste : il fallait connaître
   * le numéro. Les comptes réellement lus sur la pièce passent devant — c'est presque toujours
   * l'un d'eux —, puis ceux qui conviennent au type d'écriture du libellé.
   */
  function comptesPour(e) {
    const R = window.CaisseRegistre;
    let piece = null;
    try { piece = R.piecesFromEntries([e], 'scan')[0]; } catch (err) { piece = null; }
    const choix = R.accountChoices(piece || {}, vocabActif(), registre());
    // un compte retiré dans l'espace « Données » ne revient ni par le registre, ni par la pièce
    const garde = K ? K.garde(K.actuel(), 'comptes') : () => true;
    const parNo = new Map(choix.map((c) => [c.compte, c]));
    const sortie = [];
    const vus = new Set();
    for (const a of e.candidates || []) {
      if (!a || vus.has(a) || !garde(a)) continue;
      vus.add(a);
      const c = parNo.get(a) || {};
      sortie.push({ value: a, hint: c.usage || '', note: 'lu sur la pièce', fort: true, titre: 'Ce compte figure sur la pièce scannée' });
    }
    for (const c of choix) {
      if (vus.has(c.compte) || !garde(c.compte)) continue;
      vus.add(c.compte);
      sortie.push({ value: c.compte, hint: c.usage, note: c.n ? `${c.n}×` : '', fort: c.niveau <= 1 });
    }
    // les comptes du classeur repris, absents du vocabulaire
    for (const x of existingEntries()) {
      if (x.compte && !vus.has(x.compte) && garde(x.compte)) { vus.add(x.compte); sortie.push({ value: x.compte, hint: '', note: '' }); }
    }
    return sortie;
  }

  /** Les lignes du tableau se redessinent sans cesse : chaque champ neuf reçoit sa liste. */
  function brancherCombosComptes() {
    const C = window.CaisseCombo;
    if (!C) return;
    for (const inp of els.body.querySelectorAll('input[data-field="compte"]:not([data-combo])')) {
      const tr = inp.closest('tr[data-id]');
      // dataset rend toujours une chaîne, alors que l'identifiant d'une écriture est un nombre :
      // comparés strictement, ils ne se rencontraient jamais et la liste restait vide
      const id = tr && String(tr.dataset.id);
      C.attach(inp, () => {
        const e = state.entries.find((x) => String(x.id) === id);
        return e ? comptesPour(e) : [];
      }, { vide: 'Aucun compte connu ne correspond. Le numéro tapé sera gardé tel quel.' });
    }
  }

  function renderSummary() {
    const n = state.entries.length;
    const errs = state.entries.filter((e) => rowStatus(e) === 'err').length;
    const warns = state.entries.filter((e) => rowStatus(e) === 'warn').length;
    const fixed = state.entries.filter((e) => (e.notes || []).length).length;
    const verifiees = state.entries.filter((e) => !hasDoubt(e)).length;
    els.rowSummary.innerHTML = `${n} écriture(s) – <span style="color:var(--ok)">${verifiees} vérifiée(s)</span>` +
      (warns ? `, <span style="color:var(--warn)">${warns} en doute (orange)</span>` : '') +
      (errs ? `, <span style="color:var(--err)">${errs} incomplète(s)</span>` : '') +
      (fixed ? ` <span style="color:#2563eb" title="Lignes dont un mot, un nom ou un compte a été corrigé automatiquement (cellule bleue)">· ${fixed} corrigée(s)</span>` : '');
    // « Vérifié → suivante » mène à la prochaine ligne pas encore vérifiée, en doute ou non
    els.btnNextDoubt.disabled = verifiees === n;
    els.btnVerifyNext.disabled = verifiees === n;
  }

  function updateRowStatus(id) {
    const e = state.entries.find((x) => x.id === id);
    if (!e) return;
    const status = rowStatus(e);
    const tr = els.body.querySelector(`tr.entry[data-id="${id}"]`);
    if (tr) {
      const td = tr.querySelector('td.status');
      td.className = `status ${status}`;
      td.textContent = status === 'ok' ? '✓' : status === 'warn' ? '⚠' : '✖';
      tr.classList.toggle('warn-row', status === 'warn');
      const map = { no: 'no', date: 'date', compte: 'compte', libelle: 'libelle', debit: 'montant', credit: 'montant' };
      tr.querySelectorAll('input[data-field]').forEach((inp) => {
        const f = map[inp.dataset.field];
        if (!f) return;
        const a = cellAttrs(e, f);
        inp.classList.remove('doubt', 'fixed');
        if (a.cls) inp.classList.add(a.cls);
        inp.title = a.title;
      });
    }
    let tr2 = els.body.querySelector(`tr.msgs[data-id="${id}"]`);
    const msgs = rowMessages(e);
    if (msgs) {
      if (!tr2) {
        tr2 = document.createElement('tr');
        tr2.className = 'msgs';
        tr2.dataset.id = id;
        tr.insertAdjacentElement('afterend', tr2);
      }
      // Ne reconstruire que si le contenu change réellement : sinon un simple clic sur un
      // bouton de cette ligne détruirait ce bouton avant que le clic ne soit traité.
      const html = `<td colspan="10">${msgs}</td>`;
      if (tr2.innerHTML !== html) tr2.innerHTML = html;
    } else if (tr2) {
      tr2.remove();
    }
    renderSummary();
  }

  els.body.addEventListener('input', (ev) => {
    const input = ev.target;
    const field = input.dataset.field;
    if (!field) return;
    const tr = input.closest('tr');
    const id = Number(tr.dataset.id);
    const e = state.entries.find((x) => x.id === id);
    if (!e) return;
    const FIELD_OF = { no: 'no', date: 'date', compte: 'compte', libelle: 'libelle', debit: 'montant', credit: 'montant' };
    if (FIELD_OF[field]) {
      e.resolved = e.resolved || {};
      e.resolved[FIELD_OF[field]] = true;
    }
    if (field === 'no') {
      const v = input.value.trim();
      e.no = v === '' ? null : (/^\d+$/.test(v) ? parseInt(v, 10) : v);
    } else if (field === 'date') {
      e.date = P.displayToIso(input.value);
    } else if (field === 'compte') {
      e.compte = input.value.trim();
    } else if (field === 'libelle') {
      e.libelle = input.value;
    } else if (field === 'debit' || field === 'credit') {
      const v = input.value.trim();
      e[field] = v === '' ? null : P.round2(Number(v.replace(',', '.')));
    }
    corriger(e); // versée au journal à la fin de la saisie du champ (« change », ci-dessous)
    updateRowStatus(id);
    renderTotals();
    renderChecks();
  });

  // valeur lue avant la modification, pour la mémoire des corrections
  els.body.addEventListener('focusin', (ev) => {
    const input = ev.target;
    if (input.dataset && input.dataset.field && input.dataset.orig == null) input.dataset.orig = input.value;
  });

  els.body.addEventListener('change', (ev) => {
    const input = ev.target;
    if (['no', 'compte', 'libelle'].includes(input.dataset.field) && input.dataset.orig != null) {
      const tr0 = input.closest('tr');
      const e0 = state.entries.find((x) => x.id === Number(tr0.dataset.id));
      if (e0) noteEdit(e0, input.dataset.field, input.dataset.orig, input.value);
      input.dataset.orig = input.value;
    }
    if (input.dataset.field) verserBientot(); // la correction ou la coche vaut au journal
    if (input.dataset.field === 'checked') {
      const id = Number(input.closest('tr').dataset.id);
      const e = state.entries.find((x) => x.id === id);
      if (e) { verifier(e, input.checked); updateRowStatus(id); }
    } else if (input.dataset.field === 'date') {
      // reformate la date proprement
      const id = Number(input.closest('tr').dataset.id);
      const e = state.entries.find((x) => x.id === id);
      if (e && e.date) input.value = P.isoToDisplay(e.date);
    } else if (input.dataset.field === 'compte') {
      const id = Number(input.closest('tr').dataset.id);
      const e = state.entries.find((x) => x.id === id);
      const norm = P.normalizeAccount(input.value);
      if (e && norm) { e.compte = norm; input.value = norm; updateRowStatus(id); }
    }
  });

  // Passe le montant d'une écriture de l'autre côté (débit <-> crédit). Ne met à jour que la
  // ligne concernée, pour ne pas détruire les boutons des autres lignes.
  function applySwap(id, side) {
    const e = state.entries.find((x) => x.id === id);
    if (!e) return;
    const montant = e.debit != null ? e.debit : e.credit;
    if (montant == null) return;
    if (side === 'debit') { e.debit = montant; e.credit = null; } else { e.credit = montant; e.debit = null; }
    corriger(e);
    verserBientot();
    e.resolved = Object.assign({}, e.resolved, { montant: true });
    const row = els.body.querySelector(`tr.entry[data-id="${id}"]`);
    if (row) {
      const dInp = row.querySelector('input[data-field="debit"]');
      const cInp = row.querySelector('input[data-field="credit"]');
      if (dInp) dInp.value = fmtInput(e.debit);
      if (cInp) cInp.value = fmtInput(e.credit);
    }
    updateRowStatus(id);
  }

  els.body.addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-action="delete"]');
    const useBtn = ev.target.closest('button[data-action="use-account"]');
    const swapBtn = ev.target.closest('button[data-action="swap"]');
    const setBtn = ev.target.closest('button[data-action="set"]');
    const tr = ev.target.closest('tr');
    if (!tr) return;
    const id = Number(tr.dataset.id);
    if (setBtn) {
      applyFieldValue(id, setBtn.dataset.field, setBtn.dataset.value);
      renderTotals();
      renderChecks();
      return;
    }
    if (swapBtn) {
      applySwap(id, swapBtn.dataset.side);
      renderTotals();
      renderChecks();
      return;
    }
    if (useBtn) {
      const e = state.entries.find((x) => x.id === id);
      if (e) {
        rememberCorrection('compte', e.compte, useBtn.dataset.account);
        e.compte = useBtn.dataset.account;
        corriger(e);
        verserBientot();
        e.resolved = Object.assign({}, e.resolved, { compte: true });
        const input = els.body.querySelector(`tr.entry[data-id="${id}"] input[data-field="compte"]`);
        if (input) input.value = e.compte;
        updateRowStatus(id);
      }
      return;
    }
    if (btn) {
      const e = state.entries.find((x) => x.id === id);
      if (e) supprimerLigne(e);
      return;
    }
    if (state.selectedId !== id) selectEntry(id);
  });

  /**
   * Supprime une ligne du lot. Sa pièce pas encore vérifiée quitte le journal avec elle : la ligne
   * disparaissait de l'écran mais sa pièce restait au journal, « à vérifier », sans plus appartenir
   * à aucun lot — et la relecture suivante la faisait revenir à l'écran.
   */
  async function supprimerLigne(e) {
    const reg = registre();
    const piece = reg && e.sourceKey && !e.manual ? reg.pieces.find((p) => p.scanKey === e.sourceKey) : null;
    const question = `Supprimer l'écriture n° ${e.no != null ? e.no : '?'} de ce lot ?` + (!piece ? ''
      : piece.aVerifier ? '\n\nElle sera aussi retirée du journal, où elle n\'a pas encore été vérifiée.'
        : piece.source === 'scan' ? '\n\nElle reste dans le journal, où elle a déjà été vérifiée : supprimez-la dans Saisie des pièces si elle n\'a pas lieu d\'être.' : '');
    if (!confirm(question)) return;
    if (e.sourceKey) { state.ecartees.add(e.sourceKey); state.connues.cles.delete(e.sourceKey); }
    state.entries = state.entries.filter((x) => x.id !== e.id);
    if (state.selectedId === e.id) state.selectedId = null;
    renderTable();
    renderTotals();
    renderChecks();
    renderPreview();
    if (piece && piece.aVerifier && window.CaisseRegistre) {
      window.CaisseRegistre.removeScanBatch(reg, [e.sourceKey]);
      try { await enregistrerJournal(); } catch (err) { /* dit par saveReg et le bandeau du lot */ }
    }
  }

  els.body.addEventListener('focusin', (ev) => {
    const tr = ev.target.closest('tr');
    if (!tr) return;
    const id = Number(tr.dataset.id);
    if (state.selectedId !== id) selectEntry(id);
  });

  els.btnAddRow.addEventListener('click', () => {
    const nos = state.entries.map((e) => Number(e.no)).filter((n) => !isNaN(n));
    const exNos = existingEntries().map((e) => Number(e.no)).filter((n) => !isNaN(n));
    const next = Math.max(0, ...nos, ...exNos) + 1;
    const last = state.entries[state.entries.length - 1];
    state.entries.push({
      id: state.nextId++, sourceKey: null, no: next, date: last ? last.date : null, compte: '', libelle: '', debit: null, credit: null,
      page: null, warnings: [], notes: [], flags: { no: [], date: [], compte: [], libelle: [], montant: [] }, resolved: {}, candidates: [], raw: null, checked: true, manual: true, edited: true,
    });
    renderTable();
    renderTotals();
    // « tr.entry:last-of-type » ne désignait jamais rien : chaque ligne est suivie d'un « tr.msgs »
    const lignes = els.body.querySelectorAll('tr.entry');
    const inputs = lignes.length ? lignes[lignes.length - 1].querySelectorAll('input') : [];
    if (inputs[3]) inputs[3].focus();
  });

  els.btnCheckAll.addEventListener('click', () => {
    const reste = state.entries.filter((e) => rowStatus(e) === 'warn');
    if (reste.length) {
      const nos = reste.map((e) => e.no == null ? '?' : e.no).join(', ');
      const ok = confirm(
        `Attention : ${reste.length} ligne(s) portent encore une alerte de lecture.\n\n` +
        `Pièces concernées : ${nos}\n\n` +
        `Les marquer toutes vérifiées sans les regarder revient à accepter ces lectures telles quelles. ` +
        `Une erreur de sens ou de montant passerait alors dans le fichier Excel.\n\n` +
        `Voulez-vous plutôt les contrôler une par une (Annuler), ou tout valider quand même (OK) ?`);
      if (!ok) { gotoNextDoubt(null); return; }
    }
    state.entries.forEach((e) => verifier(e, true));
    renderTable();
    renderChecks();
    verserBientot();
  });

  els.filterDoubt.addEventListener('change', () => renderTable());

  function selectEntry(id) {
    state.selectedId = id;
    els.body.querySelectorAll('tr.entry').forEach((r) => r.classList.toggle('selected', Number(r.dataset.id) === id));
    const tr = els.body.querySelector(`tr.entry[data-id="${id}"]`);
    if (tr) tr.scrollIntoView({ behavior: 'smooth', block: 'center' });
    renderPreview();
  }

  function gotoNextDoubt(fromId) {
    const list = state.entries;
    const start = fromId != null ? list.findIndex((e) => e.id === fromId) : -1;
    for (let k = 1; k <= list.length; k++) {
      const e = list[(start + k) % list.length];
      if (hasDoubt(e)) { selectEntry(e.id); return true; }
    }
    return false;
  }

  els.btnNextDoubt.addEventListener('click', () => {
    if (!gotoNextDoubt(state.selectedId)) alert('Aucune ligne à vérifier : toutes sont vérifiées.');
  });

  els.btnVerifyNext.addEventListener('click', () => {
    const e = state.entries.find((x) => x.id === state.selectedId);
    if (e) {
      verifier(e, true);
      const cb = els.body.querySelector(`tr.entry[data-id="${e.id}"] input[data-field="checked"]`);
      if (cb) cb.checked = true;
      updateRowStatus(e.id);
      if (els.filterDoubt.checked) renderTable();
      verserBientot();
    }
    if (!gotoNextDoubt(state.selectedId)) { renderPreview(); alert('Toutes les lignes sont vérifiées.'); }
  });

  els.btnFullPage.addEventListener('click', () => {
    state.fullPage = !state.fullPage;
    els.btnFullPage.textContent = state.fullPage ? 'Haut de page' : 'Page entière';
    renderPreview();
  });

  /* ---------------- Aperçu ---------------- */
  let previewToken = 0;

  async function showPage(ref, navHtml, fieldsHtml, fraction, zones) {
    const token = ++previewToken;
    els.previewNav.innerHTML = navHtml;
    els.previewFields.innerHTML = fieldsHtml || '';
    const cacheKey = `${ref.doc.id}:${ref.pageInDoc}:${fraction || 0.62}`;
    try {
      let canvas = state.renderCache.get(cacheKey);
      if (!canvas) {
        const page = await ref.doc.doc.getPage(ref.pageInDoc);
        const base = page.getViewport({ scale: 1 });
        const targetWidth = 800;
        const vp = page.getViewport({ scale: targetWidth / base.width });
        canvas = document.createElement('canvas');
        canvas.width = Math.round(vp.width);
        canvas.height = Math.round(vp.height * (fraction || 0.62)); // le haut de la page suffit (formulaire + date)
        const ctx = canvas.getContext('2d');
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        state.renderCache.set(cacheKey, canvas);
      }
      if (token !== previewToken) return;
      els.previewFrame.innerHTML = '';
      els.previewFrame.appendChild(canvas);
      els.previewFrame.style.cursor = 'zoom-in';
      els.previewFrame.title = 'Cliquer pour agrandir la pièce';
      if (zones && zones.length) {
        const ov = document.createElement('canvas');
        ov.className = 'overlay';
        ov.width = canvas.width;
        ov.height = canvas.height;
        const octx = ov.getContext('2d');
        const scale = canvas.width / ref.pageWidth;
        for (const z of zones) {
          if (!z.box) continue;
          const x = z.box.x * scale - 4; const y = z.box.y * scale - 3; const w = z.box.w * scale + 8; const h = z.box.h * scale + 6;
          octx.lineWidth = z.level === 'doubt' ? 4 : 2;
          octx.strokeStyle = z.level === 'doubt' ? 'rgba(217,119,6,0.95)' : 'rgba(37,99,235,0.7)';
          octx.fillStyle = z.level === 'doubt' ? 'rgba(251,191,36,0.22)' : 'rgba(96,165,250,0.10)';
          octx.fillRect(x, y, w, h);
          octx.strokeRect(x, y, w, h);
          octx.font = 'bold 15px Segoe UI, Arial, sans-serif';
          octx.fillStyle = z.level === 'doubt' ? '#b45309' : '#1d4ed8';
          octx.fillText(z.label, x + 2, Math.max(14, y - 5));
        }
        els.previewFrame.appendChild(ov);
      }
    } catch (err) {
      console.error(err);
      if (token === previewToken) els.previewFrame.innerHTML = `<span>Aperçu indisponible (${escapeHtml(err.message || err)})</span>`;
    }
  }

  async function renderPreview() {
    const e = state.entries.find((x) => x.id === state.selectedId);
    const ref = e && e.page ? pageRef(e.page) : null;
    if (!e || !ref) {
      previewToken++;
      els.previewFields.innerHTML = '';
      els.previewNav.textContent = e && e.manual ? 'Écriture saisie manuellement (pas de pièce).' : 'Sélectionnez une écriture pour afficher la pièce.';
      els.previewFrame.innerHTML = '<span>Aperçu de la pièce</span>';
      return;
    }
    const nav = `Pièce n° <b>${escapeHtml(e.no == null ? '?' : e.no)}</b> – ` +
      (state.docs.length > 1 ? `<b>F${ref.docIndex + 1}</b> ` : '') +
      `${escapeHtml(ref.doc.name)}, page ${ref.pageInDoc} sur ${ref.doc.numPages}` +
      (e.raw && e.raw.part ? ` (formulaire ${e.raw.part})` : '');
    let fields = '';
    const r = e.raw;
    if (r) {
      const dl = [
        ['N° lu', r.noRaw || '–'],
        ['DOIT', r.doit.join(', ') || '–'],
        ['AVOIR', r.avoir.join(', ') || '–'],
        ['SOMME', r.sommes.map((s) => s.raw).join(' | ') || '–'],
        ['Total', r.totalRaw || '–'],
        ['Libellé', r.libelleLines.join(' / ') || '–'],
        ['Date', r.dateRaw || '–'],
      ].map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd>`).join('');
      fields = `<dl>${dl}</dl>`;
    }
    const zones = zonesFor(e);
    const needFull = state.fullPage || (e.raw && e.raw.part) || zones.some((z) => z.box && (z.box.y + z.box.h) > ref.pageHeight * 0.6);
    await showPage(ref, nav, fields, needFull ? 1 : 0.62, zones);
  }

  // Agrandissement plein écran de l'aperçu (clic sur l'image)
  els.previewFrame.addEventListener('click', () => {
    const canvases = els.previewFrame.querySelectorAll('canvas');
    if (!canvases.length) return;
    const box = document.createElement('div');
    box.className = 'zoom-overlay';
    box.innerHTML = '<div class="zoom-inner"></div><div class="zoom-hint">Cliquer ou appuyer sur Échap pour fermer</div>';
    const inner = box.querySelector('.zoom-inner');
    canvases.forEach((c) => {
      const copy = document.createElement('canvas');
      copy.width = c.width;
      copy.height = c.height;
      copy.className = c.className;
      copy.getContext('2d').drawImage(c, 0, 0);
      inner.appendChild(copy);
    });
    const close = () => { box.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = (ev) => { if (ev.key === 'Escape') close(); };
    box.addEventListener('click', close);
    document.addEventListener('keydown', onKey);
    document.body.appendChild(box);
  });

  // Raccourcis clavier : Ctrl/⌘+Entrée = vérifié puis ligne suivante à contrôler. Seulement quand
  // on regarde cet espace : l'étape 2 reste « affichée » dans l'espace caché dès qu'un lot est
  // chargé, et le Ctrl+Entrée de la fiche de saisie y marquait en cachette une ligne vérifiée.
  const scanVisible = () => { const p = document.getElementById('panelScan'); return !!p && !p.classList.contains('hidden'); };
  document.addEventListener('keydown', (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter' && scanVisible() && !els.step3.classList.contains('hidden') && !review.open) {
      ev.preventDefault();
      els.btnVerifyNext.click();
    }
  });

  /* ---------------- Contrôle pièce par pièce ---------------- */
  const review = { open: false, id: null, el: null, token: 0 };

  function reviewList() {
    return state.entries.filter((e) => e.page);
  }

  function openReview(startId) {
    const list = reviewList();
    if (!list.length) { alert('Aucune pièce à contrôler.'); return; }
    review.open = true;
    review.id = startId != null && list.some((e) => e.id === startId) ? startId : list[0].id;
    if (!review.el) {
      review.el = document.createElement('div');
      review.el.className = 'review';
      review.el.innerHTML =
        '<header>' +
        '<span class="title">Contrôle des pièces</span>' +
        '<span class="progress" id="rvProgress"></span>' +
        '<span class="spacer"></span>' +
        '<button type="button" id="rvPrev">◀ Précédente</button>' +
        '<button type="button" id="rvNextDoubt">Prochaine à vérifier</button>' +
        '<button type="button" class="primary" id="rvOk">✓ Correct → suivante</button>' +
        '<button type="button" id="rvClose">Fermer</button>' +
        '</header>' +
        '<div class="body"><div class="sheet" id="rvSheet"></div><div class="side" id="rvSide"></div></div>';
      document.body.appendChild(review.el);
      $('rvClose').addEventListener('click', closeReview);
      $('rvPrev').addEventListener('click', () => moveReview(-1));
      $('rvOk').addEventListener('click', () => { markReviewed(true); moveReview(1); });
      $('rvNextDoubt').addEventListener('click', () => gotoReviewDoubt());
      review.el.addEventListener('input', (ev) => {
        const f = ev.target.dataset && ev.target.dataset.rvField;
        if (!f) return;
        const e = state.entries.find((x) => x.id === review.id);
        if (!e) return;
        const val = ev.target.value;
        if (f === 'no') e.no = val.trim() === '' ? null : (/^\d+$/.test(val.trim()) ? parseInt(val, 10) : val.trim());
        else if (f === 'date') e.date = P.displayToIso(val);
        else if (f === 'compte') e.compte = val.trim();
        else if (f === 'libelle') e.libelle = val;
        else if (f === 'debit' || f === 'credit') e[f] = val.trim() === '' ? null : P.round2(Number(val.replace(',', '.')));
        corriger(e);
        const champ = { no: 'no', date: 'date', compte: 'compte', libelle: 'libelle', debit: 'montant', credit: 'montant' }[f];
        if (champ) e.resolved = Object.assign({}, e.resolved, { [champ]: true });
        renderReviewMessages();
      });
      document.addEventListener('keydown', (ev) => {
        if (!review.open) return;
        if (ev.key === 'Escape') { closeReview(); return; }
        if (ev.target && /^(INPUT|TEXTAREA)$/.test(ev.target.tagName)) return;
        if (ev.key === 'ArrowRight' || ev.key === ' ') { ev.preventDefault(); markReviewed(true); moveReview(1); }
        else if (ev.key === 'ArrowLeft') { ev.preventDefault(); moveReview(-1); }
      });
    }
    review.el.style.display = 'flex';
    renderReview();
  }

  function closeReview() {
    review.open = false;
    if (review.el) review.el.style.display = 'none';
    verserBientot(); // les corrections faites dans le volet vont au journal
    renderTable();
    renderTotals();
    renderChecks();
    renderPreview();
  }

  function markReviewed(ok) {
    const e = state.entries.find((x) => x.id === review.id);
    if (!e) return;
    e.seen = true;
    if (ok && rowStatus(e) !== 'err') verifier(e, true);
    verserBientot(); // « Correct » ici vaut vérification au journal
  }

  function moveReview(step) {
    const list = reviewList();
    const i = list.findIndex((e) => e.id === review.id);
    const j = i + step;
    if (j < 0) return;
    if (j >= list.length) { closeReview(); alert('Toutes les pièces ont été parcourues.'); return; }
    review.id = list[j].id;
    renderReview();
  }

  function gotoReviewDoubt() {
    const list = reviewList();
    const i = list.findIndex((e) => e.id === review.id);
    for (let k = 1; k <= list.length; k++) {
      const e = list[(i + k) % list.length];
      if (rowStatus(e) !== 'ok') { review.id = e.id; renderReview(); return; }
    }
    alert('Aucune pièce ne porte encore d\'alerte.');
  }

  function renderReviewMessages() {
    const e = state.entries.find((x) => x.id === review.id);
    if (!e) return;
    const box = $('rvMsgs');
    if (!box) return;
    const open = [];
    for (const f of FIELDS) if (fieldDoubt(e, f)) for (const x of e.flags[f]) if (x.level === 'doubt') open.push(x.message);
    const items = rowIssues(e).map((m) => `<li class="err">${escapeHtml(m)}</li>`)
      .concat(uniqList(open).map((m) => `<li>${escapeHtml(m)}</li>`))
      .concat((e.notes || []).map((m) => `<li class="note">${escapeHtml(m)}</li>`));
    box.innerHTML = items.length ? `<ul>${items.join('')}</ul>` : '<div style="color:var(--ok)">✓ Lue sans ambiguïté</div>';
    review.el.querySelectorAll('input[data-rv-field]').forEach((inp) => {
      const map = { no: 'no', date: 'date', compte: 'compte', libelle: 'libelle', debit: 'montant', credit: 'montant' };
      inp.classList.toggle('doubt', fieldDoubt(e, map[inp.dataset.rvField]));
    });
  }

  async function renderReview() {
    const e = state.entries.find((x) => x.id === review.id);
    if (!e) return;
    e.seen = true;
    const list = reviewList();
    const i = list.findIndex((x) => x.id === review.id);
    const restant = state.entries.filter((x) => x.page && !x.seen).length;
    $('rvProgress').textContent = `Pièce ${i + 1} / ${list.length} – ${restant} pas encore affichée(s)`;
    const ref = pageRef(e.page);
    $('rvSide').innerHTML =
      `<div class="f"><label>N° de pièce</label><input type="text" data-rv-field="no" value="${escapeHtml(e.no == null ? '' : e.no)}"></div>` +
      `<div class="f"><label>Date</label><input type="text" data-rv-field="date" value="${escapeHtml(P.isoToDisplay(e.date))}" placeholder="jj.mm.aaaa"></div>` +
      `<div class="f"><label>Compte (où va la dépense, d'où vient l'argent)</label><input type="text" data-rv-field="compte" value="${escapeHtml(e.compte)}"></div>` +
      `<div class="f"><label>Libellé</label><input type="text" data-rv-field="libelle" value="${escapeHtml(e.libelle)}"></div>` +
      `<div class="f amount"><div><label>Débit (entrée)</label><input type="number" step="0.01" data-rv-field="debit" value="${fmtInput(e.debit)}"></div>` +
      `<div><label>Crédit (sortie)</label><input type="number" step="0.01" data-rv-field="credit" value="${fmtInput(e.credit)}"></div></div>` +
      `<div class="msgs" id="rvMsgs"></div>` +
      (e.candidates && e.candidates.length > 1 ? `<div class="legend">Comptes lus sur la pièce : ${e.candidates.map((a) => `<button type="button" class="small" data-rv-account="${escapeHtml(a)}">${escapeHtml(a)}</button>`).join(' ')}</div>` : '') +
      `<div class="actions"><button type="button" class="primary" id="rvOk2">✓ Correct → suivante</button>` +
      `<button type="button" id="rvSwap">↔ Inverser débit / crédit</button></div>` +
      `<div class="legend" style="margin-top:6px">La pièce est parfois remplie à l'envers (compte caisse du mauvais côté) : l'application lit ce qui est écrit et le signale, à vous de trancher.</div>` +
      `<div class="legend" style="margin-top:10px">Raccourcis : <b>→</b> ou <b>Espace</b> valide et passe à la suivante, <b>←</b> revient, <b>Échap</b> ferme.</div>`;
    // le volet se redessine à chaque pièce : son champ de compte reçoit la même liste
    if (window.CaisseCombo) {
      const inp = $('rvSide').querySelector('input[data-rv-field="compte"]');
      if (inp) window.CaisseCombo.attach(inp, () => comptesPour(e), { vide: 'Aucun compte connu ne correspond. Le numéro tapé sera gardé tel quel.' });
    }
    $('rvOk2').addEventListener('click', () => { markReviewed(true); moveReview(1); });
    $('rvSwap').addEventListener('click', () => {
      const d = e.debit; e.debit = e.credit; e.credit = d;
      corriger(e);
      e.resolved = Object.assign({}, e.resolved, { montant: true });
      renderReview();
    });
    $('rvSide').querySelectorAll('button[data-rv-account]').forEach((b) => b.addEventListener('click', () => {
      e.compte = b.dataset.rvAccount;
      corriger(e);
      e.resolved = Object.assign({}, e.resolved, { compte: true });
      renderReview();
    }));
    renderReviewMessages();
    // image de la pièce
    const token = ++review.token;
    const sheet = $('rvSheet');
    sheet.innerHTML = '<span style="color:var(--muted);padding:20px">Chargement de la pièce…</span>';
    try {
      const page = await ref.doc.doc.getPage(ref.pageInDoc);
      const base = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: 1400 / base.width });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(vp.width);
      canvas.height = Math.round(vp.height * 0.66);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      if (token !== review.token) return;
      sheet.innerHTML = '';
      sheet.appendChild(canvas);
      const zones = zonesFor(e);
      if (zones.length) {
        const ov = document.createElement('canvas');
        ov.width = canvas.width; ov.height = canvas.height;
        const octx = ov.getContext('2d');
        const scale = canvas.width / ref.pageWidth;
        for (const z of zones) {
          if (!z.box) continue;
          const x = z.box.x * scale - 5, y = z.box.y * scale - 4, w = z.box.w * scale + 10, h = z.box.h * scale + 8;
          octx.lineWidth = z.level === 'doubt' ? 4 : 2;
          octx.strokeStyle = z.level === 'doubt' ? 'rgba(217,119,6,0.95)' : 'rgba(37,99,235,0.55)';
          if (z.level === 'doubt') { octx.fillStyle = 'rgba(251,191,36,0.20)'; octx.fillRect(x, y, w, h); }
          octx.strokeRect(x, y, w, h);
          octx.font = 'bold 16px Segoe UI, Arial, sans-serif';
          octx.fillStyle = z.level === 'doubt' ? '#b45309' : '#1d4ed8';
          octx.fillText(z.label, x + 2, Math.max(15, y - 5));
        }
        ov.className = 'overlay';
        ov.style.width = '100%';
        sheet.appendChild(ov);
      }
    } catch (err) {
      console.error(err);
      if (token === review.token) sheet.innerHTML = `<span style="color:var(--err);padding:20px">Aperçu indisponible : ${escapeHtml(err.message || err)}</span>`;
    }
  }

  els.btnReview.addEventListener('click', () => openReview(state.selectedId));

  /**
   * Rapport de contrôle : récapitulatif du lot et détail des pièces signalées,
   * à imprimer ou à conserver avec les pièces.
   */
  els.btnReport.addEventListener('click', () => {
    const c = lotChecks();
    const t = X.computeTotals(currentOpening(), allEntriesForExcel());
    const op = currentOpening();
    const esc = escapeHtml;
    const ligne = (e) => {
      const msgs = [];
      for (const f of FIELDS) if (fieldDoubt(e, f)) for (const x of e.flags[f]) if (x.level === 'doubt') msgs.push(x.message);
      return `<tr><td>${esc(e.no == null ? '?' : e.no)}</td><td>${esc(P.isoToDisplay(e.date))}</td><td>${esc(e.compte)}</td>` +
        `<td>${esc(e.libelle)}</td><td class="n">${e.debit != null ? fmtCHF(e.debit) : ''}</td><td class="n">${e.credit != null ? fmtCHF(e.credit) : ''}</td>` +
        `<td>${esc(e.page ? pageLabel(e.page) : 'manuel')}</td><td>${esc(uniqList(msgs).join(' ; '))}</td></tr>`;
    };
    const signalees = state.entries.filter((e) => rowStatus(e) !== 'ok');
    const reelCompte = soldeCompte();
    const ecart = reelCompte == null ? null : P.round2(t.end - reelCompte);
    const html =
      `<!doctype html><meta charset="utf-8"><title>Rapport de contrôle – caisse</title>` +
      `<style>body{font-family:Arial,Helvetica,sans-serif;font-size:12px;margin:24px;color:#111}` +
      `h1{font-size:17px;margin:0 0 4px}h2{font-size:13px;margin:18px 0 6px;text-transform:uppercase;letter-spacing:.04em;color:#555}` +
      `table{border-collapse:collapse;width:100%}td,th{border:1px solid #bbb;padding:4px 6px;text-align:left;vertical-align:top}` +
      `th{background:#eee}td.n{text-align:right;white-space:nowrap}dl{display:grid;grid-template-columns:260px 1fr;gap:3px 10px;margin:0}` +
      `dt{color:#555}dd{margin:0;font-weight:bold}.ko{color:#b3261e}.ok{color:#1e7f4f}@media print{body{margin:10mm}}</style>` +
      `<h1>Rapport de contrôle de la caisse</h1><div>Édité le ${esc(P.isoToDisplay(new Date().toISOString().slice(0, 10)))}` +
      (state.docs.length ? ` – pièces : ${esc(state.docs.map((d) => d.name).join(', '))}` : '') + `</div>` +
      `<h2>Récapitulatif</h2><dl>` +
      `<dt>Solde à nouveau${op.date ? ' au ' + esc(P.isoToDisplay(op.date)) : ''}</dt><dd>${esc(fmtCHF(op.amount))}</dd>` +
      `<dt>Pièces lues dans ce lot</dt><dd>${c.count}</dd>` +
      `<dt>Total des débits (entrées)</dt><dd>${esc(fmtCHF(t.debits))}</dd>` +
      `<dt>Total des crédits (sorties)</dt><dd>${esc(fmtCHF(t.credits))}</dd>` +
      `<dt>Solde calculé</dt><dd>${esc(fmtCHF(t.end))}</dd>` +
      (ecart == null ? '' : `<dt>Solde réel compté</dt><dd>${esc(fmtCHF(reelCompte))}</dd>` +
        `<dt>Écart</dt><dd class="${Math.abs(ecart) < 0.005 ? 'ok' : 'ko'}">${esc(fmtCHF(ecart))}${Math.abs(ecart) < 0.005 ? ' (rapprochement correct)' : ' (à expliquer)'}</dd>`) +
      `<dt>Numéros manquants</dt><dd class="${c.manquants.length ? 'ko' : 'ok'}">${c.manquants.length ? esc(c.manquants.join(', ')) : 'aucun'}</dd>` +
      `<dt>Numéros en double</dt><dd class="${c.doublons.length ? 'ko' : 'ok'}">${c.doublons.length ? esc(c.doublons.join(', ')) : 'aucun'}</dd>` +
      `<dt>Pièces affichées à l'écran</dt><dd>${c.count - c.jamaisVues.length} sur ${c.count}</dd>` +
      `<dt>Lignes encore signalées</dt><dd class="${signalees.length ? 'ko' : 'ok'}">${signalees.length}</dd>` +
      `</dl>` +
      (state.ocr.status === 'done' && ocrSummaryHtml() ? `<h2>Seconde lecture (OCR local)</h2><div>${ocrSummaryHtml()}</div>` : '') +
      (signalees.length ? `<h2>Pièces signalées</h2><table><tr><th>N°</th><th>Date</th><th>Compte</th><th>Libellé</th><th>Débit</th><th>Crédit</th><th>Page</th><th>Motif</th></tr>` +
        signalees.map(ligne).join('') + `</table>` : '<h2>Pièces signalées</h2><div class="ok">Aucune.</div>') +
      `<h2>Toutes les écritures du lot</h2><table><tr><th>N°</th><th>Date</th><th>Compte</th><th>Libellé</th><th>Débit</th><th>Crédit</th><th>Page</th><th>Motif</th></tr>` +
      state.entries.map(ligne).join('') + `</table>`;
    const w = window.open('', '_blank');
    if (!w) { alert('Le navigateur a bloqué l\'ouverture du rapport. Autorisez les fenêtres surgissantes pour cette page.'); return; }
    w.document.write(html);
    w.document.close();
  });

  /* ---------------- Étape 3 : totaux + Excel ---------------- */
  /**
   * Écritures du lot triées par n°, sans celles déjà présentes dans la base (même n° et même
   * montant, ou ligne entière identique quand le n° n'a pas pu être lu).
   */
  function freshEntries() {
    const news = state.entries.slice().sort((a, b) => {
      const na = Number(a.no); const nb = Number(b.no);
      if (isNaN(na) && isNaN(nb)) return 0;
      if (isNaN(na)) return 1;
      if (isNaN(nb)) return -1;
      return na - nb;
    });
    // une pièce du lot déjà dans la base (même n°, même montant : ajoutée au registre, ou déjà dans le classeur) n'est pas comptée deux fois
    const exist = existingEntries();
    const cents = (v) => Math.round((Number(v) || 0) * 100);
    const key = (e) => `${numNo(e)}|${cents(e.debit)}|${cents(e.credit)}`;
    // sans n° lisible : on compare la ligne entière (date, libellé, montants)
    const keyNoNum = (e) => `${e.date || ''}|${String(e.libelle || '').trim()}|${cents(e.debit)}|${cents(e.credit)}`;
    const already = new Set(exist.filter((e) => !isNaN(numNo(e))).map(key));
    const alreadyNoNum = new Set(exist.map(keyNoNum));
    return news.filter((e) => (isNaN(numNo(e)) ? !alreadyNoNum.has(keyNoNum(e)) : !already.has(key(e))));
  }

  function allEntriesForExcel() {
    const plain = (e) => ({ no: e.no, date: e.date, compte: e.compte, libelle: e.libelle, debit: e.debit, credit: e.credit });
    return existingEntries().map(plain).concat(freshEntries().map(plain));
  }

  /**
   * Contrôles du lot : séquence des numéros, doublons, lignes non contrôlées.
   * Sert à la fois au tableau de l'étape 3 et au refus de générer un fichier douteux.
   */
  function lotChecks() {
    const news = state.entries;
    const nos = news.map((e) => Number(e.no)).filter((n) => !isNaN(n));
    const counts = new Map();
    for (const n of nos) counts.set(n, (counts.get(n) || 0) + 1);
    const doublons = Array.from(counts.entries()).filter(([, c]) => c > 1).map(([n]) => n).sort((a, b) => a - b);
    const manquants = [];
    if (nos.length) {
      for (let n = Math.min.apply(null, nos); n <= Math.max.apply(null, nos); n++) if (!counts.has(n)) manquants.push(n);
    }
    // n° déjà dans la base : même montant, la pièce y est déjà (pas comptée deux fois) ; autre montant, conflit
    let dejaLa = []; let conflits = []; let lot = null;
    const reg = state.mode === 'registre' ? registre() : null;
    if (reg) {
      // Le registre de l'année : les pièces que ce lot vient d'y verser ne sont pas « déjà là ».
      // Comparé au registre entier, le contrôle annonçait « 3 pièces déjà dans le registre : non
      // comptées deux fois » juste après la lecture de ces trois pièces.
      lot = L.bilanDuLot(reg, news.filter((e) => !e.manual && e.sourceKey));
      dejaLa = lot.dejaLa; conflits = lot.conflits;
    } else {
      const exist = new Map();
      for (const e of existingEntries()) { const n = numNo(e); if (!isNaN(n)) exist.set(n, e); }
      const cents = (v) => Math.round((Number(v) || 0) * 100);
      for (const e of news) {
        const n = numNo(e); const x = !isNaN(n) ? exist.get(n) : null;
        if (!x) continue;
        if (cents(x.debit) === cents(e.debit) && cents(x.credit) === cents(e.credit)) dejaLa.push(n); else conflits.push(n);
      }
    }
    const sansNo = news.filter((e) => e.no == null || e.no === '').length;
    const aVerifier = news.filter((e) => rowStatus(e) === 'warn');
    const incompletes = news.filter((e) => rowStatus(e) === 'err');
    const jamaisVues = news.filter((e) => !e.seen && !e.checked && !e.edited && !e.manual);
    const verifiees = news.filter((e) => !hasDoubt(e)).length;
    return { doublons, manquants, dejaLa: uniqList(dejaLa), conflits: uniqList(conflits), sansNo, aVerifier, incompletes, jamaisVues, verifiees, lot, count: news.length };
  }

  function renderChecks() {
    const c = lotChecks();
    const t = X.computeTotals(currentOpening(), allEntriesForExcel());
    const line = (k, v, level, action) =>
      `<tr class="${level}"><td class="k">${k}</td><td class="v">${v}${action || ''}</td></tr>`;
    const btn = (label, act) => ` <button type="button" class="small" data-check="${act}">${label}</button>`;
    const rows = [];
    const nos = (list) => `n° ${list.slice(0, 20).join(', ')}${list.length > 20 ? '…' : ''}`;
    rows.push(line('Pièces lues dans ce lot', `${c.count}`, 'ok'));
    if (c.lot) {
      const ajoutees = c.lot.pieces.map((p) => (p.no == null ? '?' : p.no));
      rows.push(line('Ajoutées au journal par ce lot', ajoutees.length ? `${ajoutees.length} (${nos(ajoutees)})` : 'aucune', 'ok'));
    }
    rows.push(c.manquants.length
      ? line('Numéros manquants dans la suite', `${c.manquants.length} : ${c.manquants.slice(0, 20).join(', ')}${c.manquants.length > 20 ? '…' : ''}`, 'err')
      : line('Suite des numéros', 'complète, sans trou', 'ok'));
    rows.push(c.doublons.length
      ? line('Numéros en double', `${c.doublons.join(', ')}`, 'err', btn('Voir', 'dup'))
      : line('Numéros en double', 'aucun', 'ok'));
    if (c.conflits.length) rows.push(line(c.lot ? 'Numéros déjà au journal avec un autre montant' : `Numéros déjà dans ${baseLabel()} avec un autre montant`, c.conflits.join(', '), 'err'));
    if (c.dejaLa.length) {
      rows.push(line(c.lot ? 'Déjà au journal (saisies à la main ou lues dans un autre fichier)' : `Pièces déjà dans ${baseLabel()}`,
        `${c.dejaLa.length} (${nos(c.dejaLa)}) : non comptées deux fois`, 'ok'));
    }
    if (c.sansNo) rows.push(line('Pièces sans numéro', String(c.sansNo), 'err'));
    rows.push(c.incompletes.length
      ? line('Lignes incomplètes', String(c.incompletes.length), 'err', btn('Voir', 'err'))
      : line('Lignes incomplètes', 'aucune', 'ok'));
    rows.push(c.aVerifier.length
      ? line('Lignes en doute (orange)', String(c.aVerifier.length), 'warn', btn('Voir', 'warn'))
      : line('Lignes en doute (orange)', 'aucune', 'ok'));
    rows.push(line('Pièces vérifiées', `${c.verifiees} sur ${c.count}`, c.verifiees === c.count ? 'ok' : 'warn',
      c.verifiees < c.count ? btn('Suivante à vérifier', 'next') : ''));
    rows.push(c.jamaisVues.length
      ? line('Pièces jamais affichées', `${c.jamaisVues.length} sur ${c.count}`, 'warn', btn('Contrôler', 'review'))
      : line('Pièces affichées au moins une fois', `${c.count} sur ${c.count}`, 'ok'));
    // Dans le registre, ces totaux sont ceux de l'année entière : le dire, sinon on les prend pour ceux du lot.
    rows.push(line(c.lot ? 'Entrées de l\'année (débits)' : 'Total des débits (entrées)', fmtCHF(t.debits), 'ok'));
    rows.push(line(c.lot ? 'Sorties de l\'année (crédits)' : 'Total des crédits (sorties)', fmtCHF(t.credits), 'ok'));
    rows.push(line(c.lot ? 'Solde du journal' : 'Solde calculé', fmtCHF(t.end), 'ok'));
    els.checkTable.innerHTML = rows.join('');
    renderRapprochement();
  }

  /**
   * Rapprochement de la caisse. Avec le registre de l'année, il existe déjà : c'est « Compter la
   * caisse », qui garde l'historique des comptages. Le refaire ici, avec un champ qui n'enregistrait
   * rien et d'autres mots, laissait deux contrôles dont on ne savait lequel faisait foi. On montre
   * donc le dernier comptage enregistré et son écart avec le journal, et le chemin pour compter.
   * Avec un classeur Excel (nouveau ou existant), il n'y a pas de journal : le champ reste.
   */
  function renderRapprochement() {
    const reg = state.mode === 'registre' ? registre() : null;
    const box = document.getElementById('rapprochementJournal');
    const saisi = document.getElementById('rapprochementSaisi');
    if (box) box.classList.toggle('hidden', !reg);
    if (saisi) saisi.classList.toggle('hidden', !!reg);
    if (!reg || !box) { renderBalanceCheck(); return; }
    const R = window.CaisseRegistre;
    const comptages = (reg.comptages || []).slice().sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.createdAt).localeCompare(String(b.createdAt)));
    const dernier = comptages.length ? comptages[comptages.length - 1] : null;
    const bouton = '<div class="toolbar"><button type="button" class="small" data-aller="panelCaisse"><svg class="ico"><use href="#i-coins"/></svg> Compter la caisse</button></div>';
    if (!dernier) {
      box.innerHTML = `<div class="hint">Aucun comptage de caisse enregistré en ${reg.annee}. Comptez l'argent dans « Compter la caisse » : l'application le compare au solde du journal, ce lot compris, et garde l'historique des comptages. C'est le contrôle qui montre qu'aucune écriture n'a été mal lue.</div>` + bouton;
      return;
    }
    const livre = R.balanceAt(reg, dernier.date);
    const ecart = P.round2(dernier.total - livre);
    const juste = Math.abs(ecart) < 0.005;
    box.innerHTML = `<div class="balance-box ${juste ? 'ok' : 'err'}">Dernier comptage enregistré, le ${escapeHtml(P.isoToDisplay(dernier.date))} : <b>${escapeHtml(fmtCHF(dernier.total))}</b> en caisse. ` +
      `Solde du journal à cette date : ${escapeHtml(fmtCHF(livre))}. ${juste ? '✓ La caisse correspond au journal.' : `Écart : <b>${escapeHtml((ecart > 0 ? '+' : '') + fmtCHF(ecart))}</b>.`}</div>` +
      `<div class="hint" style="margin-top:8px">${juste ? 'Après de nouvelles pièces, un nouveau comptage le confirme.' : 'Ouvrez « Compter la caisse » : il dit quelle pièce peut expliquer l\'écart.'}</div>` + bouton;
  }

  /** Écritures à prendre en compte pour le rapprochement : jusqu'à la date du comptage si elle est indiquée. */
  function entriesUpToCheckDate() {
    const all = allEntriesForExcel();
    const d = els.checkDate && els.checkDate.value;
    return d ? all.filter((e) => !e.date || String(e.date) <= d) : all;
  }
  function renderBalanceCheck() {
    const v = els.checkBalance.value.trim();
    if (v === '') { els.balanceResult.innerHTML = ''; return; }
    const reelSaisi = soldeCompte();
    // le séparateur de milliers que l'application affiche elle-même (1’234.50) et un « CHF »
    // recopié ne doivent pas rendre le solde illisible : la vérification était alors sautée en
    // silence (le champ était « number », qui vide sa valeur au moindre caractère inattendu)
    const reel = reelSaisi;
    if (reel == null) { els.balanceResult.innerHTML = `<div class="balance-box err">« ${escapeHtml(v)} » n'est pas un montant : le rapprochement n'a pas pu être fait.</div>`; return; }
    const entries = entriesUpToCheckDate();
    const t = X.computeTotals(currentOpening(), entries);
    const horsDate = allEntriesForExcel().length - entries.length;
    const ecart = P.round2(t.end - reel);
    if (Math.abs(ecart) < 0.005) {
      els.balanceResult.innerHTML = `<div class="balance-box ok">✓ Le solde calculé correspond exactement au solde réel : <b>${escapeHtml(fmtCHF(t.end))}</b>. Les écritures de ce lot sont cohérentes.` +
        (horsDate ? ` <span class="legend">(${horsDate} écriture(s) postérieure(s) au ${escapeHtml(P.isoToDisplay(els.checkDate.value))} non comptée(s))</span>` : '') + '</div>';
    } else {
      const props = P.explainGap(state.entries, ecart, 5);
      let html = `<div class="balance-box err">✖ Écart de <b>${escapeHtml(fmtCHF(Math.abs(ecart)))}</b> : le calcul donne ${escapeHtml(fmtCHF(t.end))}, vous avez compté ${escapeHtml(fmtCHF(reel))}.` +
        (horsDate ? ` <span class="legend">(${horsDate} écriture(s) postérieure(s) au ${escapeHtml(P.isoToDisplay(els.checkDate.value))} non comptée(s))</span>` : '');
      if (props.length) {
        html += `<br><b>Explication${props.length > 1 ? 's' : ''} possible${props.length > 1 ? 's' : ''}</b> (les pièces ci-dessous expliquent exactement l'écart) :<ul style="margin:6px 0 0 0">`;
        for (const pr of props) {
          const desc = pr.entries.map((e) => `n° ${e.no != null ? e.no : '?'} (${fmtCHF(e.debit != null ? e.debit : e.credit)}${e.debit != null ? ' au débit' : ' au crédit'})`).join(', ');
          const ids = pr.entries.map((e) => e.id).join(',');
          if (pr.kind === 'double') {
            html += `<li>la pièce ${escapeHtml(desc)} semble comptée deux fois <button type="button" class="small" data-fix="see" data-ids="${ids}">Voir</button></li>`;
          } else {
            html += `<li>${pr.entries.length > 1 ? 'les pièces' : 'la pièce'} ${escapeHtml(desc)} ${pr.entries.length > 1 ? 'prises' : 'prise'} dans le mauvais sens ` +
              `<button type="button" class="small" data-fix="swap" data-ids="${ids}">Inverser le sens ${pr.entries.length > 1 ? 'de ces ' + pr.entries.length + ' pièces' : 'de cette pièce'}</button> ` +
              `<button type="button" class="small" data-fix="see" data-ids="${ids}">Voir</button></li>`;
          }
        }
        html += `</ul><div style="margin-top:6px">Vérifiez sur ${props.length > 1 ? 'les pièces' : 'la pièce'} avant de corriger : une pièce remplie à l'envers (caisse dans la mauvaise colonne) donne exactement ce genre d'écart.</div>`;
      } else {
        html += `<br>Aucune combinaison simple n'explique cet écart. Cherchez :` +
          `<ul style="margin:6px 0 0 0"><li>les numéros manquants ou en double signalés à gauche (une pièce oubliée ou lue deux fois) ;</li>` +
          `<li>un montant mal lu : comparez les montants signalés en orange avec le Total de la pièce ;</li>` +
          `<li>une pièce d'une autre année glissée dans le lot.</li></ul>`;
      }
      els.balanceResult.innerHTML = html + '</div>';
    }
  }

  els.balanceResult.addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-fix]');
    if (!b) return;
    const ids = String(b.dataset.ids || '').split(',').map(Number).filter((n) => n);
    if (!ids.length) return;
    if (b.dataset.fix === 'swap') {
      for (const id of ids) {
        const e = state.entries.find((x) => x.id === id);
        if (e) applySwap(id, e.debit != null ? 'credit' : 'debit');
      }
      renderTotals();
      renderChecks();
      return;
    }
    els.step3.scrollIntoView({ behavior: 'smooth', block: 'start' });
    selectEntry(ids[0]);
  });

  els.checkBalance.addEventListener('input', renderBalanceCheck);
  if (els.checkDate) els.checkDate.addEventListener('change', renderBalanceCheck);

  els.checkTable.addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-check]');
    if (!b) return;
    const c = lotChecks();
    if (b.dataset.check === 'review') { openReview(c.jamaisVues[0] ? c.jamaisVues[0].id : null); return; }
    if (b.dataset.check === 'next') { els.step3.scrollIntoView({ behavior: 'smooth', block: 'start' }); gotoNextDoubt(null); return; }
    const list = b.dataset.check === 'dup'
      ? state.entries.filter((e) => c.doublons.includes(Number(e.no)))
      : b.dataset.check === 'err' ? c.incompletes : c.aVerifier;
    if (!list.length) return;
    els.step3.scrollIntoView({ behavior: 'smooth', block: 'start' });
    selectEntry(list[0].id);
  });

  /** Solde réel compté tel que tapé dans le champ, ou null. */
  function soldeCompte() {
    // avec le registre, le champ est masqué : le rapprochement se fait dans « Compter la caisse »
    if (state.mode === 'registre' && registre()) return null;
    const v = els.checkBalance.value.trim();
    if (v === '') return null;
    const n = window.CaisseRegistre ? window.CaisseRegistre.parseAmountInput(v) : Number(v.replace(',', '.'));
    return n == null || !isFinite(n) ? null : n;
  }

  /** Solde à nouveau tapé pour un classeur neuf, ou null si le champ n'est pas un montant. */
  function openingSaisi() {
    const v = String(els.openingAmount.value || '').trim();
    if (v === '') return 0;
    const n = window.CaisseRegistre ? window.CaisseRegistre.parseAmountInput(v) : Number(v.replace(',', '.'));
    return n == null || !isFinite(n) ? null : n;
  }

  function renderTotals() {
    const opening = currentOpening();
    const reg = state.mode === 'registre' ? registre() : null;
    let cards;
    if (reg) {
      // Le lot est déjà au journal : on montre ce qu'il y a apporté. Les tuiles disaient « Débits
      // (nouvelles pièces) + 0.00 » juste après la lecture de 552.00 d'entrées, et un « solde de
      // départ » qui comprenait déjà le lot. Ici, avant + entrées − sorties = avec.
      const b = L.bilanDuLot(reg, state.entries.filter((e) => !e.manual && e.sourceKey));
      cards = [
        ['Journal avant ce lot', fmtCHF(b.avant), ''],
        ['Entrées de ce lot (débits)', '+ ' + fmtCHF(b.entrees), ''],
        ['Sorties de ce lot (crédits)', '− ' + fmtCHF(b.sorties), ''],
        ['Solde du journal avec ce lot', fmtCHF(b.avec), 'end'],
      ];
    } else {
      // seulement les écritures qui ne sont pas déjà dans le classeur : sinon les quatre tuiles
      // ne s'additionnaient plus
      const tNew = X.computeTotals({ amount: 0 }, freshEntries());
      const tAll = X.computeTotals(opening, allEntriesForExcel());
      const exist = existingEntries();
      cards = [
        [state.mode !== 'new' && exist.length ? 'Solde du classeur' : 'Solde à nouveau', fmtCHF(state.mode !== 'new' && exist.length ? X.computeTotals(opening, exist).end : opening.amount), ''],
        ['Entrées (débits), nouvelles pièces', '+ ' + fmtCHF(tNew.debits), ''],
        ['Sorties (crédits), nouvelles pièces', '− ' + fmtCHF(tNew.credits), ''],
        ['Solde final', fmtCHF(tAll.end), 'end'],
      ];
    }
    els.totals.innerHTML = cards.map(([l, v, c]) => `<div class="t ${c}"><div class="l">${escapeHtml(l)}</div><div class="v">${escapeHtml(v)}</div></div>`).join('');
  }

  function refreshAll() {
    renderOpeningHint(); // signale un solde à nouveau tapé mais illisible
    // D'abord ce que le journal dit du lot (pièces vérifiées ou supprimées dans la saisie), puis ce
    // que le lot apporte au journal (une seule liste) ; sans effet si rien n'a changé. Une erreur
    // d'enregistrement n'est plus avalée : saveReg la dit, et le bandeau du lot (renderJournalLink).
    accorderAuJournal();
    verserAuJournal().catch(() => { /* dite par saveReg et par le bandeau du lot */ });
    renderJournalLink();
    const has = state.entries.length > 0;
    els.step3.classList.toggle('hidden', !has);
    els.step4.classList.toggle('hidden', !has);
    if (!has) return;
    renderTable();
    renderTotals();
    renderChecks();
    renderPreview();
    els.excelHint.textContent = `Fichier : ${X.suggestFileName(allEntriesForExcel(), currentOpening())}`;
  }

  /**
   * Enregistre le fichier : boîte de dialogue « Enregistrer sous » (Edge/Chrome) si disponible,
   * sinon téléchargement classique. Retourne le nom choisi, null (téléchargement) ou 'cancelled'.
   */
  const SAVE_TYPES = {
    xlsx: { description: 'Classeur Excel', accept: { 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'] } },
    pdf: { description: 'Document PDF', accept: { 'application/pdf': ['.pdf'] } },
    json: { description: 'Sauvegarde (JSON)', accept: { 'application/json': ['.json'] } },
    html: { description: 'Page HTML', accept: { 'text/html': ['.html'] } },
  };
  async function saveBlob(blob, name) {
    if (typeof window.showSaveFilePicker === 'function') {
      try {
        // filtre de la boîte de dialogue selon l'extension du fichier (Excel, PDF, sauvegarde JSON…)
        const ext = (/\.([a-z0-9]+)$/i.exec(name || '') || [])[1];
        const type = ext && SAVE_TYPES[ext.toLowerCase()];
        const handle = await window.showSaveFilePicker(Object.assign({ suggestedName: name }, type ? { types: [type] } : {}));
        const writable = await handle.createWritable();
        await writable.write(blob);
        await writable.close();
        return handle.name || name;
      } catch (e) {
        if (e && e.name === 'AbortError') return 'cancelled';
        console.warn('showSaveFilePicker indisponible, téléchargement classique', e);
      }
    }
    // Téléchargement classique : nom sans accents pour éviter un fichier nommé « download »
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
    return null;
  }

  // Accès pour les tests automatisés
  /* ---------------- Onglets de la page ---------------- */
  const appTabs = document.getElementById('appTabs');
  // Espaces de l'outil Décompte DGEO : sa page (panelDgeo) et le récapitulatif des décomptes
  const DGEO_PANELS = ['panelDgeo', 'panelRecap'];
  // Espaces listés dans LES DEUX barres (voir index.html). Ils n'appartiennent à aucun outil : on
  // reste dans celui où l'on se trouve. Sans cela, ouvrir la Boîte de réception depuis Décompte
  // DGEO renvoyait la barre latérale sur Caisse écoles — on était sorti de l'outil sans l'avoir
  // demandé, et le chemin par lequel on était venu avait disparu.
  const PANNEAUX_PARTAGES = ['panelReception'];
  const toolOf = (id) => {
    if (PANNEAUX_PARTAGES.includes(id)) return currentTool;
    return DGEO_PANELS.includes(id) ? 'dgeo' : 'caisse';
  };
  // Les noms tels que la barre latérale les montre : ils font le titre de la fenêtre.
  const NOMS_OUTILS = { caisse: 'Caisse écoles', dgeo: 'Décompte DGEO' };
  const NOMS_ESPACES = { panelSaisie: 'Saisie des pièces', panelScan: 'Pièces scannées', panelReception: 'Boîte de réception', panelCaisse: 'Compter la caisse', panelAnnee: "L'année", panelDonnees: 'Listes', panelDgeo: 'Décompte DGEO', panelRecap: 'Récapitulatif des décomptes' };
  /**
   * Dire où l'on est : le titre de la page (et, dans l'application fenêtrée, celui de la fenêtre,
   * que montrent la barre des tâches et Alt+Tab), et l'outil marqué dans la barre du haut.
   */
  function annoncerEspace(id) {
    const outil = toolOf(id);
    const espace = NOMS_ESPACES[id] || '';
    document.title = espace && espace !== NOMS_OUTILS[outil] ? `${espace} – ${NOMS_OUTILS[outil]}` : NOMS_OUTILS[outil];
    if (window.CaisseFenetre && window.CaisseFenetre.espace) window.CaisseFenetre.espace({ outil, outilNom: NOMS_OUTILS[outil], espace });
  }
  function showPanel(id) {
    for (const b of appTabs.querySelectorAll('.apptab')) b.classList.toggle('active', b.dataset.panel === id);
    if (toolEls.dgeoNav) {
      for (const b of toolEls.dgeoNav.querySelectorAll('.apptab[data-panel]')) b.classList.toggle('active', b.dataset.panel === id);
      // raccourcis vers les sections de Décompte DGEO : actifs seulement quand sa page est affichée
      for (const b of toolEls.dgeoNav.querySelectorAll('.apptab[data-dgeo]')) b.classList.toggle('active', id === 'panelDgeo' && b.dataset.dgeo === dgeoSection);
    }
    for (const el of document.querySelectorAll('main .panel')) el.classList.toggle('hidden', el.id !== id);
    try { localStorage.setItem('caisse.onglet', id); } catch (e) { /* ignore */ }
    const tool = toolOf(id);
    if (tool === 'caisse') lastCaissePanel = id; else lastDgeoPanel = id;
    syncTool(tool);
    if (tool !== 'dgeo') ouvrirReglagesDgeo(false);
    annoncerEspace(id);
    updateDgeoEmbed();
  }
  // Sélecteur d'outil en tête de la barre latérale : Caisse écoles (ses espaces) ou Décompte DGEO
  // (sa page, avec des raccourcis vers ses sections). L'outil ouvert est mémorisé.
  const toolEls = { btn: document.getElementById('btnTool'), menu: document.getElementById('toolMenu'), mark: document.getElementById('toolMark'), name: document.getElementById('toolName'), court: document.getElementById('toolCourt'), caisseNav: appTabs, dgeoNav: document.getElementById('dgeoNav') };
  let currentTool = 'caisse';
  let lastCaissePanel = 'panelSaisie';
  let lastDgeoPanel = 'panelDgeo';
  let dgeoSection = 'sec-upload';
  function syncTool(tool) {
    currentTool = tool;
    const dgeo = tool === 'dgeo';
    if (toolEls.mark) { toolEls.mark.classList.toggle('dgeo', dgeo); toolEls.mark.innerHTML = `<svg class="ico"><use href="#i-${dgeo ? 'layers' : 'wallet'}"/></svg>`; }
    if (toolEls.name) toolEls.name.textContent = dgeo ? 'Décompte DGEO' : 'Caisse écoles';
    if (toolEls.court) toolEls.court.textContent = dgeo ? 'DGEO' : 'Caisse';
    if (toolEls.caisseNav) toolEls.caisseNav.classList.toggle('hidden', dgeo);
    if (toolEls.dgeoNav) toolEls.dgeoNav.classList.toggle('hidden', !dgeo);
    if (toolEls.menu) for (const b of toolEls.menu.querySelectorAll('button[data-tool]')) b.classList.toggle('active', b.dataset.tool === tool);
    try { localStorage.setItem('caisse.outil', tool); } catch (e) { /* ignore */ }
  }
  function setTool(tool) {
    closeToolMenu();
    if (tool === 'dgeo') showPanel(lastDgeoPanel && document.getElementById(lastDgeoPanel) ? lastDgeoPanel : 'panelDgeo');
    else showPanel(lastCaissePanel && document.getElementById(lastCaissePanel) ? lastCaissePanel : 'panelSaisie');
  }
  function closeToolMenu() { if (toolEls.menu) { toolEls.menu.classList.add('hidden'); toolEls.btn.setAttribute('aria-expanded', 'false'); couvrirDgeo('menu', false); } }
  if (toolEls.btn && toolEls.menu) {
    toolEls.btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const ferme = toolEls.menu.classList.toggle('hidden');
      toolEls.btn.setAttribute('aria-expanded', ferme ? 'false' : 'true');
      couvrirDgeo('menu', !ferme);
    });
    toolEls.menu.addEventListener('click', (ev) => { const b = ev.target.closest('button[data-tool]'); if (b) setTool(b.dataset.tool); });
    document.addEventListener('click', (ev) => { if (!toolEls.menu.contains(ev.target) && !toolEls.btn.contains(ev.target)) closeToolMenu(); });
    document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeToolMenu(); });
  }
  // Les outils choisis dans la barre du haut de la fenêtre, et les endroits que visent la barre du
  // haut et le menu Aide (« Où sont mes données ? » : la carte de L'année).
  if (window.CaisseFenetre) {
    window.CaisseFenetre.onOutil((outil) => setTool(outil === 'dgeo' ? 'dgeo' : 'caisse'));
    window.CaisseFenetre.onAller((c) => {
      if (!c || !document.getElementById(c.panel)) return;
      closeToolMenu();
      showPanel(c.panel);
      const el = c.cible && document.getElementById(c.cible);
      if (!el) return;
      setTimeout(() => {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        el.classList.remove('reperee'); void el.offsetWidth; el.classList.add('reperee');
      }, 60);
    });
  }
  if (toolEls.dgeoNav) {
    toolEls.dgeoNav.addEventListener('click', (ev) => {
      const b = ev.target.closest('.apptab');
      if (!b) return;
      if (b.dataset.panel) { showPanel(b.dataset.panel); return; } // espace de l'outil (récapitulatif)
      if (!b.dataset.dgeo || b.getAttribute('aria-disabled') === 'true') return; // section pas encore affichée
      dgeoSection = b.dataset.dgeo;
      showPanel('panelDgeo'); // la page de Décompte DGEO, puis sa section
      if (window.CaisseDgeo && window.CaisseDgeo.scrollTo) window.CaisseDgeo.scrollTo(b.dataset.dgeo);
    });
  }

  /*
   * Réglages de Décompte DGEO (retirer la pièce comptable, afficher le formulaire du dossier).
   * Sur grand écran, ils sont dans la barre ; en dessous de 1500 px, ils ne tenaient plus et
   * étaient simplement cachés : un formulaire masqué ne revenait plus. Ils s'ouvrent désormais par
   * le bouton « Réglages », posés à côté de la barre.
   */
  const reglagesDgeo = { btn: document.getElementById('btnDgeoReglages'), note: document.getElementById('dgeoReglages'), fermer: document.getElementById('btnDgeoReglagesFermer') };
  function ouvrirReglagesDgeo(ouvrir) {
    const { btn, note } = reglagesDgeo;
    if (!btn || !note) return;
    const etait = note.classList.contains('ouverte');
    if (ouvrir === etait) return;
    note.classList.toggle('ouverte', ouvrir);
    btn.setAttribute('aria-expanded', ouvrir ? 'true' : 'false');
    btn.classList.toggle('active', ouvrir);
    if (ouvrir) {
      const r = btn.getBoundingClientRect();
      note.style.top = `${Math.max(8, Math.min(r.top, window.innerHeight - note.offsetHeight - 12))}px`;
    }
    couvrirDgeo('reglages', ouvrir);
  }
  if (reglagesDgeo.btn && reglagesDgeo.note) {
    reglagesDgeo.btn.addEventListener('click', (ev) => { ev.stopPropagation(); ouvrirReglagesDgeo(!reglagesDgeo.note.classList.contains('ouverte')); });
    if (reglagesDgeo.fermer) reglagesDgeo.fermer.addEventListener('click', () => ouvrirReglagesDgeo(false));
    document.addEventListener('click', (ev) => { if (!reglagesDgeo.note.contains(ev.target) && !reglagesDgeo.btn.contains(ev.target)) ouvrirReglagesDgeo(false); });
    document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') ouvrirReglagesDgeo(false); });
    // de retour sur un grand écran, la note reprend sa place dans la barre
    window.addEventListener('resize', () => { if (window.innerWidth > 1500) ouvrirReglagesDgeo(false); });
  }

  // Décompte DGEO : dans l'application fenêtrée, sa page est posée par le processus principal dans
  // la zone de l'espace « Décompte DGEO » (fichier HTML seul : une explication à la place).
  const dgeoHost = document.getElementById('dgeoHost');
  const dgeoAbout = document.getElementById('dgeoAbout');
  const canEmbed = !!(window.CaisseDgeo && window.CaisseDgeo.embed && dgeoHost);
  if (dgeoAbout && canEmbed) dgeoAbout.classList.add('hidden');
  if (dgeoHost && !canEmbed) dgeoHost.classList.add('hidden');
  // La page Décompte DGEO est posée PAR-DESSUS celle-ci : un menu ou des réglages ouverts à côté de
  // la barre latérale passaient dessous, invisibles (le menu de l'outil, en mode rail, ne pouvait
  // plus ramener à la caisse). Tant qu'ils sont ouverts, la page du décompte s'efface.
  const couvertures = new Set();
  function couvrirDgeo(raison, oui) {
    const avant = couvertures.size;
    if (oui) couvertures.add(raison); else couvertures.delete(raison);
    if (!avant !== !couvertures.size) updateDgeoEmbed();
  }
  function updateDgeoEmbed() {
    if (!canEmbed) return;
    const panel = document.getElementById('panelDgeo');
    const active = !!panel && !panel.classList.contains('hidden');
    const content = document.querySelector('main.content');
    if (content) content.classList.toggle('embed', active);
    if (!active || couvertures.size) { window.CaisseDgeo.embed(null); return; }
    const r = dgeoHost.getBoundingClientRect();
    window.CaisseDgeo.embed({ x: r.left, y: r.top, width: r.width, height: r.height });
  }
  if (canEmbed) {
    window.addEventListener('resize', updateDgeoEmbed);
    if (window.ResizeObserver) new ResizeObserver(updateDgeoEmbed).observe(dgeoHost);
    window.CaisseDgeo.onPanel((id) => { if (document.getElementById(id)) showPanel(id); });
    const DGEO_STATE = { starting: 'démarre…', ready: "Courses d'école & camps", off: 'arrêté – cliquer pour relancer', failed: 'ne répond pas – cliquer pour réessayer', missing: 'non inclus dans ce dossier' };
    const applyState = (s) => {
      const el = document.getElementById('dgeoNavState');
      if (el) el.textContent = s.hasDgeo ? (DGEO_STATE[s.dgeo] || DGEO_STATE.ready) : DGEO_STATE.missing;
      // Décomptes dont la pièce attend dans la caisse : le nombre sur « Saisie des pièces », et la
      // phrase entière là où un chiffre seul ne dirait rien (infobulle, menu de l'outil).
      const n = Number(s.decomptes) || 0;
      const phrase = n ? `${n} décompte${n > 1 ? 's' : ''} à saisir` : '';
      const b = document.getElementById('navBadgeSaisie');
      if (b) {
        b.textContent = n ? String(n) : '';
        b.classList.toggle('hidden', !n);
        b.title = n ? `${phrase} : terminé${n > 1 ? 's' : ''} dans Décompte DGEO, la pièce reste à créer (« Créer la pièce », au-dessus de la fiche)` : '';
        b.setAttribute('aria-label', phrase);
      }
      const m = document.getElementById('toolMenuDecomptes');
      if (m) { m.textContent = phrase; m.classList.toggle('hidden', !n); }
    };
    window.CaisseDgeo.onState(applyState);
    window.CaisseDgeo.state().then(applyState).catch(() => {});
    // Raccourcis vers les sections de la page : grisés tant qu'aucun dossier n'y est ouvert (un
    // clic mettait l'entrée en surbrillance sans rien montrer), et l'entrée active suit le
    // défilement de la page (état envoyé par le processus principal, voir main.js suivreDgeo).
    const raccourcis = toolEls.dgeoNav ? [...toolEls.dgeoNav.querySelectorAll('.apptab[data-dgeo]')] : [];
    const titres = new Map(raccourcis.map((b) => [b, b.title]));
    const appliquerPage = (s) => {
      for (const b of raccourcis) {
        const off = b.dataset.dgeo !== 'sec-upload' && !s.ouvert;
        if (off) b.setAttribute('aria-disabled', 'true'); else b.removeAttribute('aria-disabled');
        b.title = off ? `${titres.get(b)} — disponible après l'analyse d'un dossier` : titres.get(b);
      }
      if (s.section) dgeoSection = s.section;
      const surDgeo = !document.getElementById('panelDgeo').classList.contains('hidden');
      for (const b of raccourcis) b.classList.toggle('active', surDgeo && b.dataset.dgeo === dgeoSection);
    };
    appliquerPage({ ouvert: false, section: null });
    if (window.CaisseDgeo.onPage) window.CaisseDgeo.onPage(appliquerPage);
    // Décompte refait (fichier Excel recréé) alors que sa pièce comptable existe déjà, avec un
    // autre total : cela n'était écrit que dans caisse.log, que personne ne lit.
    const totauxSignales = new Set();
    window.CaisseDgeo.onNew((d) => {
      if (!d || !d.saisi || d.totalPrecedent == null || d.totalPrecedent === d.total) return;
      const cle = `${d.id}:${d.totalPrecedent}:${d.total}`;
      if (totauxSignales.has(cle)) return; // l'enregistrement du fichier le renvoie une seconde fois
      totauxSignales.add(cle);
      const s = window.CaisseSaisie && window.CaisseSaisie.state;
      const piece = s && s.reg && d.pieceId ? s.reg.pieces.find((p) => p.id === d.pieceId) : null;
      const fr = (n) => (n == null ? '–' : `CHF ${Number(n).toFixed(2)}`);
      alert(`Décompte ${d.numero || d.filename || ''} refait : la part de l'État passe de ${fr(d.totalPrecedent)} à ${fr(d.total)}.\n\nSa pièce comptable${piece ? ` n° ${piece.no}` : ''} a été créée d'après l'ancien décompte : vérifiez son montant dans « Saisie des pièces ».`);
    });
    // Un décompte vient d'être terminé : le retour à Caisse écoles mène à la Saisie, où sa pièce
    // attend, et non au dernier espace ouvert (Compter la caisse, par exemple).
    if (window.CaisseDgeo.onNew) window.CaisseDgeo.onNew((d) => { if (d && !d.saisi) lastCaissePanel = 'panelSaisie'; });
    // dossier PDF déposé dans Décompte DGEO : la passerelle le confie à cette page, qui retire les
    // pages « PIÈCE COMPTABLE » (src/dossier.js) avant l'analyse
    if (window.CaisseDgeo.onClean && window.CaisseDossier) {
      // Dossier sorti du copieur, sans texte : la première page est lue sur l'image (OCR de cette
      // page) avant d'être retirée. On la retirait « parce que c'est d'habitude la pièce
      // comptable », et c'était souvent le formulaire de la commune qui disparaissait.
      let moteurDossier = null;
      const lireImage = O && O.available && O.available() ? async (pdfPage) => {
        if (!moteurDossier) moteurDossier = O.createEngine();
        const engine = await moteurDossier;
        const raw = await O.renderPage(pdfPage, O.SCALE);
        let pre = null;
        return O.readFullPage(engine, () => pre || (pre = O.preprocessCanvas(raw)));
      } : null;
      window.CaisseDgeo.onClean(async (req) => { window.CaisseDgeo.cleanResult(await window.CaisseDossier.repondre(req, { lireImage })); });
    }
    const cleanInfo = document.getElementById('dgeoCleanInfo');
    if (window.CaisseDgeo.onCleaned && cleanInfo) {
      window.CaisseDgeo.onCleaned((info) => {
        const n = info.removed.length;
        cleanInfo.textContent = n
          ? `Dossier « ${info.filename} » : page${n > 1 ? 's' : ''} ${info.removed.join(', ')} sur ${info.total} ignorée${n > 1 ? 's' : ''} (${info.reason}).`
          : `Dossier « ${info.filename} » : ${info.total} page(s) transmise(s) telles quelles (${info.reason}).`;
      });
    }
    // formulaire de décompte de Blonay (page de couverture) affiché à côté de Décompte DGEO
    const formPane = document.getElementById('dgeoFormPane');
    const formPages = document.getElementById('dgeoFormPages');
    const formFields = document.getElementById('dgeoFormFields');
    const formFile = document.getElementById('dgeoFormFile');
    const formSelect = document.getElementById('dgeoFormSelect');
    const formOpt = document.getElementById('optDgeoForm');
    const formShow = document.getElementById('btnDgeoFormShow');
    const dossiers = { list: [], current: null };
    let formOn = true;
    try { formOn = localStorage.getItem('caisse.dgeoForm') !== '0'; } catch (e) { /* ignore */ }
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const chf = (n) => (n == null ? '–' : (Number(n) || 0).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, "'"));
    // L'image d'une page est servie par Décompte DGEO, sur ce PC. Son adresse est refaite ici à partir
    // de ce qu'elle doit être — « /api/pages/<dossier>/<n° de page> » sur le serveur local que le
    // programme nous indique — et rien d'autre : la liste des dossiers est un fichier des données
    // partagées, et une adresse qu'on y aurait écrite ferait demander autre chose à ce serveur.
    const adressePage = (d, p) => {
      const base = String((d && d.base) || '');
      const url = String((p && p.url) || '');
      if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/?$/.test(base) || !/^\/api\/pages\/[A-Za-z0-9_-]{1,64}\/\d{1,5}$/.test(url)) return '';
      return base.replace(/\/$/, '') + url;
    };
    const formPagesOf = (d) => {
      const toutes = (Array.isArray(d.pages) ? d.pages : []).filter((p) => p && typeof p === 'object' && adressePage(d, p));
      const f = toutes.filter((p) => p.kind === 'form');
      return f.length ? f : toutes.slice(0, 1);
    };
    function renderForm() {
      if (!formPane) return;
      const d = dossiers.list.find((x) => x.id === dossiers.current) || dossiers.list[0] || null;
      const show = formOn && !!d;
      formPane.classList.toggle('hidden', !show);
      if (formShow) formShow.classList.toggle('hidden', formOn || !d); // masqué : le bouton qui le rouvre
      if (!show) { updateDgeoEmbed(); return; }
      dossiers.current = d.id;
      formFile.textContent = `${d.filename || d.id}${d.analysedAt ? ` · analysé le ${new Date(d.analysedAt).toLocaleDateString('fr-CH')}` : ''}`;
      formSelect.innerHTML = dossiers.list.map((x) => `<option value="${esc(x.id)}"${x.id === d.id ? ' selected' : ''}>${esc(x.filename || x.id)}</option>`).join('');
      formSelect.classList.toggle('hidden', dossiers.list.length < 2);
      const pages = formPagesOf(d);
      const hasForm = pages.some((p) => p.kind === 'form');
      // le volet se redessine à chaque enregistrement du décompte : les images ne sont refaites
      // que pour un autre dossier (sinon le volet sautait pendant qu'on le lit)
      const clePages = `${d.base || ''}|${pages.map((p) => p.url).join('|')}|${hasForm}`;
      if (formPages.dataset.cle !== clePages) formPages.innerHTML = pages.length
        ? pages.map((p) => `<img src="${esc(adressePage(d, p))}" alt="Page ${esc(p.number)}" data-page="${esc(p.number)}" title="Cliquer pour agrandir">`).join('') +
          `<div class="legend">${hasForm ? `Page${pages.length > 1 ? 's' : ''} ${esc(pages.map((p) => p.number).join(', '))} du dossier (formulaire reconnu par Décompte DGEO)` : 'Première page du dossier (formulaire non reconnu par Décompte DGEO : vérifiez).'}</div>`
        : '<div class="empty">Aucune page dans ce dossier.</div>';
      formPages.dataset.cle = clePages;
      const e = d.effectifs || {};
      const typeTxt = d.type_activite_texte || (d.type_activite === 'camp' ? 'Camp' : "Course d'école");
      const dates = d.date_debut ? (d.date_fin && d.date_fin !== d.date_debut ? `${d.date_debut} – ${d.date_fin}` : d.date_debut) : '–';
      const rows = (d.form_expenses || []).map((x) => `<tr><td>${esc(x.categorie)}</td><td>${esc(x.descriptif)}</td><td>${esc(x.pieces)}</td><td class="num">${chf(x.paye_enseignant)}</td><td class="num">${chf(x.paye_commune)}</td><td class="num">${chf(x.cout_total)}</td></tr>`).join('');
      // Le volet suit le décompte à chaque enregistrement de la page (dgeo-proxy.js) : il montrait
      // « Pièces retenues 5 » pour 3 comptées et une part de l'État figée au moment de l'analyse.
      const heure = d.majAt ? new Date(d.majAt).toLocaleTimeString('fr-CH', { hour: '2-digit', minute: '2-digit' }) : '';
      const comptes = d.piecesLues != null ? `${d.pieces || 0} sur ${d.piecesLues} lu${d.piecesLues > 1 ? 's' : ''}` : String(d.pieces || 0);
      const remarques = (d.warnings || []).map((w) => String(w).replace(/^\[calcul\]\s*/, ''));
      formFields.innerHTML =
        '<h4>Repris dans le décompte</h4>' +
        `<dl><dt>Type</dt><dd>${esc(typeTxt)}</dd><dt>Activité</dt><dd>${esc(d.activite || '–')}</dd><dt>Classe(s)</dt><dd>${esc(d.classe || '–')}</dd><dt>Dates</dt><dd>${esc(dates)}</dd>` +
        `<dt>Responsable</dt><dd>${esc(d.enseignant || '–')}${d.telephone ? ` · ${esc(d.telephone)}` : ''}</dd><dt>Budget</dt><dd>${d.budget != null ? `CHF ${chf(d.budget)}` : '–'}</dd>` +
        `<dt>Effectifs</dt><dd>${esc(e.eleves || 0)} élèves · ${esc(e.enseignants_dgeo || 0)} ens. DGEO · ${esc(e.enseignants_js || 0)} ens. J+S · ${esc(e.moniteurs_js || 0)} moniteurs J+S · ${esc(e.autres || 0)} autres</dd>` +
        `${d.noms_enseignants && d.noms_enseignants.length ? `<dt>Enseignant-e-s</dt><dd>${esc(d.noms_enseignants.join(', '))}</dd>` : ''}${d.noms_accompagnants && d.noms_accompagnants.length ? `<dt>Accompagnants</dt><dd>${esc(d.noms_accompagnants.join(', '))}</dd>` : ''}</dl>` +
        (rows ? `<h4>Dépenses du formulaire</h4><div class="defile"><table><thead><tr><th>Catégorie</th><th>Descriptif</th><th>N° pièce</th><th class="num">Payé ens.</th><th class="num">Payé commune</th><th class="num">Coût total</th></tr></thead><tbody>${rows}` +
          `<tr class="total"><td colspan="5">Total des dépenses</td><td class="num">${chf(d.form_total)}</td></tr></tbody></table></div>` : '<h4>Dépenses du formulaire</h4><div class="legend">Aucune ligne de dépense lue.</div>') +
        `<h4>Décompte</h4><dl><dt>Justificatifs comptés</dt><dd>${esc(comptes)}</dd><dt>Part de l'État</dt><dd>${d.total != null ? `CHF ${chf(d.total)}` : '–'}${heure ? ` <span class="legend">(page de gauche, ${esc(heure)})</span>` : ''}</dd></dl>` +
        (remarques.length ? `<h4>Remarques de Décompte DGEO</h4><ul class="warn" style="margin:0;padding-left:18px">${remarques.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : '');
      updateDgeoEmbed();
    }
    if (formPane) {
      window.CaisseDgeo.onAnalysed((d) => { dossiers.list = [d].concat(dossiers.list.filter((x) => x.id !== d.id)); dossiers.current = d.id; renderForm(); });
      if (window.CaisseDgeo.dossiers) window.CaisseDgeo.dossiers().then((list) => { dossiers.list = list || []; dossiers.current = dossiers.list.length ? dossiers.list[0].id : null; renderForm(); }).catch(() => {});
      formSelect.addEventListener('change', () => { dossiers.current = formSelect.value; renderForm(); });
      const setFormOn = (on) => { formOn = on; if (formOpt) formOpt.checked = on; try { localStorage.setItem('caisse.dgeoForm', on ? '1' : '0'); } catch (e) { /* ignore */ } renderForm(); };
      if (formOpt) { formOpt.checked = formOn; formOpt.addEventListener('change', () => setFormOn(formOpt.checked)); }
      document.getElementById('btnDgeoFormHide').addEventListener('click', () => setFormOn(false));
      if (formShow) formShow.addEventListener('click', () => setFormOn(true));
      const zoomImg = (src) => {
        const ov = document.createElement('div'); ov.className = 'zoom-overlay';
        ov.innerHTML = `<div class="zoom-inner"><img src="${esc(src)}" alt="Formulaire"></div><div class="zoom-hint">Cliquer ou Échap pour fermer</div>`;
        const close = () => { ov.remove(); document.removeEventListener('keydown', onKey); };
        const onKey = (ev) => { if (ev.key === 'Escape') close(); };
        ov.addEventListener('click', close); document.addEventListener('keydown', onKey);
        document.body.appendChild(ov);
      };
      formPages.addEventListener('click', (ev) => { const img = ev.target.closest('img'); if (img) zoomImg(img.src); });
      document.getElementById('btnDgeoFormZoom').addEventListener('click', () => { const img = formPages.querySelector('img'); if (img) zoomImg(img.src); });
    }
    const skip = document.getElementById('optDgeoSkip');
    if (skip && window.CaisseDgeo.settings) {
      window.CaisseDgeo.settings().then((s) => { skip.checked = s.dgeoSkipFirst !== false; }).catch(() => {});
      skip.addEventListener('change', () => window.CaisseDgeo.setSettings({ dgeoSkipFirst: skip.checked }));
    }
  }
  if (appTabs) {
    appTabs.addEventListener('click', (ev) => { const b = ev.target.closest('.apptab'); if (b) showPanel(b.dataset.panel); });
    try {
      const saved = localStorage.getItem('caisse.onglet');
      // Un espace partagé ne dit pas à lui seul dans quel outil on était : c'est l'outil mémorisé
      // qui le dit. Sans cela, quitter l'application depuis la Boîte de réception ouverte côté
      // Décompte DGEO la rouvrait côté Caisse écoles.
      if (saved && PANNEAUX_PARTAGES.includes(saved)) {
        const outil = localStorage.getItem('caisse.outil');
        if (outil === 'dgeo' || outil === 'caisse') syncTool(outil);
      }
      if (saved && saved !== 'panelSaisie' && document.getElementById(saved)) showPanel(saved);
    } catch (e) { /* ignore */ }
    const ouvert = Array.from(document.querySelectorAll('main .panel')).find((p) => !p.classList.contains('hidden'));
    annoncerEspace(ouvert ? ouvert.id : 'panelSaisie');
  }
  // Pied de la barre latérale : où sont les données. Il affichait « 100 % local, aucune donnée
  // envoyée » même quand tout était sur le serveur ; ce qui reste vrai, c'est « rien sur Internet ».
  {
    const pied = document.getElementById('piedDonnees');
    if (pied && window.CaisseEmplacement) {
      window.CaisseEmplacement.etat().then((e) => {
        pied.textContent = e.separee ? 'Caisse de ce PC seulement : le serveur ne répondait pas au démarrage.'
          : e.partage ? `Données partagées sur le serveur : ${e.chemin}` : 'Données sur ce PC.';
      }).catch(() => {});
    } else if (pied) pied.textContent = 'Données gardées dans ce navigateur, sur ce PC.';
  }
  // base des écritures des pièces scannées : celle choisie la dernière fois, sinon le registre de l'année
  { let base = 'registre'; try { base = localStorage.getItem('caisse.scan.base') || 'registre'; } catch (e) { /* ignore */ } applyMode(base); }

  /* ---------------- Une seule liste : le lot lu entre au journal ---------------- */
  // Les écritures lues sur les scans sont versées au registre de l'année dès la lecture, marquées
  // « à vérifier ». Une relecture (fin de l'OCR, correction à l'écran) met à jour LA MÊME pièce ;
  // une pièce déjà saisie à la main ne se dédouble pas, la lecture s'y rattache. Il n'y a donc
  // plus deux listes à rapprocher : le journal est la liste.
  function scanEntries() {
    return state.entries.filter((e) => !e.manual && e.sourceKey).map((e) => ({
      scanKey: e.sourceKey, no: e.no, date: e.date, compte: e.compte, libelle: e.libelle,
      debit: e.debit, credit: e.credit, page: e.page,
      warnings: (e.warnings || []).slice(0, 12),
      // ce que la personne a fait ici et qui doit valoir au journal (lot.js, verser)
      verifie: e.verifDemande, corrige: !!e.corrDemande,
      ligne: e,
    }));
  }

  /** Le registre ouvert a-t-il changé d'année ? Les clés vues au journal ne valent que pour la sienne. */
  function connuesDe(reg) {
    if (state.connues.annee !== reg.annee) state.connues = { annee: reg.annee, cles: new Set() };
    return state.connues.cles;
  }

  /**
   * Ce que le journal dit du lot, reporté à l'écran : une pièce vérifiée au journal l'est ici aussi
   * — coche et valeurs, le journal fait foi, corrections de la fiche comprises —, et une pièce
   * supprimée du journal quitte le lot au lieu d'y être remise au versement suivant. Une coche ou
   * une correction faite ici et pas encore versée n'est pas écrasée.
   */
  function accorderAuJournal() {
    const reg = state.mode === 'registre' ? registre() : null;
    if (!reg) return;
    const r = L.accorder(reg, state.entries.filter((e) => !e.manual && e.sourceKey), connuesDe(reg));
    for (const { entree: e, verifiee, valeurs } of r.lignes) {
      if (e.verifDemande === undefined) e.checked = verifiee;
      if (valeurs && !e.corrDemande) { Object.assign(e, valeurs); e.edited = true; }
    }
    if (r.retirees.length) {
      for (const e of r.retirees) { state.ecartees.add(e.sourceKey); state.connues.cles.delete(e.sourceKey); }
      const partis = new Set(r.retirees);
      state.entries = state.entries.filter((e) => !partis.has(e));
      const nos = r.retirees.map((e) => (e.no == null ? '?' : e.no)).join(', ');
      notice(els.pdfNotices, 'ok', r.retirees.length > 1
        ? `Les pièces n° ${escapeHtml(nos)} ont été supprimées du journal : elles sont retirées de ce lot.`
        : `La pièce n° ${escapeHtml(nos)} a été supprimée du journal : elle est retirée de ce lot.`);
    }
  }

  /**
   * Enregistre le registre après un versement. Une erreur n'est plus avalée : saveReg la dit
   * (notice), le bandeau du lot aussi, et ce qui a été versé reste dans le registre ouvert — le
   * versement suivant réessaie de l'enregistrer, même s'il n'a rien de neuf à verser.
   */
  async function enregistrerJournal() {
    let erreur = null;
    versementEnCours = true; // saveReg prévient l'écran des scans : on ne se relance pas soi-même
    try { await window.CaisseSaisie.saveReg(); } catch (e) { erreur = e; } finally { versementEnCours = false; }
    state.versement.erreur = erreur ? ((erreur && erreur.message) || String(erreur)) : null;
    state.versement.enAttente = !!erreur;
    try { window.CaisseSaisie.renderJournal(); } catch (e) { /* l'affichage suivra */ }
    renderJournalLink();
    if (erreur) throw erreur;
  }

  async function verserAuJournal() {
    if (versementEnCours || state.mode !== 'registre') return null;
    const reg = registre();
    if (!reg || !window.CaisseSaisie || !window.CaisseRegistre) return null;
    const connues = connuesDe(reg);
    const entries = scanEntries();
    const res = entries.length ? L.verser(reg, entries, { connues }) : null;
    // Ce que le journal porte désormais de ce lot : si l'une de ces pièces en disparaît, c'est que
    // la personne l'a supprimée (accorderAuJournal). Et les gestes faits ici y sont passés : le
    // registre ouvert les porte, on peut les oublier.
    const presentes = new Set(reg.pieces.map((p) => p.scanKey).filter(Boolean));
    for (const x of entries) {
      if (presentes.has(x.scanKey)) connues.add(x.scanKey);
      if (x.ligne.verifDemande === x.verifie) delete x.ligne.verifDemande;
      if (x.corrige) delete x.ligne.corrDemande;
    }
    if (res && (res.corrigees.length || res.nonCorrigees.length)) {
      state.versement.corrigees = res.corrigees.map((p) => p.no);
      state.versement.nonCorrigees = res.nonCorrigees.map((p) => p.no);
    }
    if (!(L.aChange(res) || state.versement.enAttente)) return res;
    await enregistrerJournal();
    if (res && res.ajoutees.length) joindreImages(res.ajoutees);
    return res;
  }

  /** Joint l'image de chaque pièce lue (page rendue en JPEG) en justificatif, en arrière-plan. */
  async function joindreImages(pieces) {
    if (imagesEnCours || !window.CaisseSaisie) return;
    const reg = registre();
    if (!reg) return;
    imagesEnCours = true;
    try {
      let n = 0;
      for (const p of pieces) {
        const e = state.entries.find((x) => x.sourceKey === p.scanKey);
        if (!e || !e.page || (p.justificatifs || []).some((j) => /^scan-/.test(j.name))) continue;
        try {
          const img = await imagePage(e.page);
          const vive = reg.pieces.find((x) => x.id === p.id);
          if (!img || !vive) continue;
          const nom = `scan-piece-${vive.no == null ? vive.id.slice(0, 6) : vive.no}.jpg`;
          const saved = await window.CaisseSaisie.state.storage.attach(reg.annee, vive.id, nom, img);
          vive.justificatifs.push({ name: saved.name, size: saved.size, kind: 'jpeg' });
          n++;
        } catch (err) { /* sans image : la pièce reste au journal */ }
      }
      if (n) {
        try { await enregistrerJournal(); } catch (err) { /* dit par saveReg et le bandeau du lot */ }
      }
    } finally { imagesEnCours = false; }
  }

  /** Page rendue en JPEG (image de la pièce, jointe en justificatif). */
  async function imagePage(globalPage) {
    const ref = pageRef(globalPage);
    if (!ref) return null;
    const page = await ref.doc.doc.getPage(ref.pageInDoc);
    const base = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: 1200 / base.width });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(vp.width); canvas.height = Math.round(vp.height);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
    return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
  }

  /**
   * Retire du journal les pièces de ce lot qui n'ont pas encore été vérifiées, sans décharger les
   * fichiers (les essais s'en servent ; à l'écran, « Retirer ce lot » retire aussi les fichiers,
   * sans quoi le versement suivant les remettrait).
   */
  async function retirerDuJournal() {
    const reg = registre();
    if (!reg || !window.CaisseRegistre || !window.CaisseSaisie) return 0;
    let partis = [];
    for (const d of state.docs) if (d.empreinte) partis = partis.concat(L.retirerFichier(reg, d.empreinte));
    const cles = scanEntries().map((e) => e.scanKey);
    partis = partis.concat(window.CaisseRegistre.removeScanBatch(reg, cles));
    for (const k of cles) state.connues.cles.delete(k); // retirées à dessein, pas supprimées dans la saisie
    if (!partis.length) return 0;
    await enregistrerJournal();
    return partis.length;
  }

  /**
   * Le bandeau du lot, sous le contrôle : où sont les pièces lues, combien restent à vérifier —
   * ou, si l'enregistrement a échoué, qu'elles ne sont PAS encore dans les fichiers. Il disait
   * « déjà dans le journal » dans tous les cas, erreur d'enregistrement comprise.
   */
  function renderJournalLink() {
    const box = document.getElementById('journalLink');
    if (!box) return;
    const reg = registre();
    if (reg && state.versement.erreur) {
      box.innerHTML = `<div class="notice err"><b>Le journal n'a pas pu être enregistré</b> : ${escapeHtml(state.versement.erreur)}. ` +
        'Les pièces lues sont à l\'écran et dans le journal ouvert, mais pas encore dans les fichiers de l\'application : ne fermez pas l\'application avant d\'avoir réessayé. ' +
        '<button type="button" class="small" data-journal="reessayer">Réessayer l\'enregistrement</button></div>';
      return;
    }
    const lot = state.entries.filter((e) => !e.manual && e.sourceKey);
    if (state.mode !== 'registre' || !reg || !lot.length) { box.innerHTML = ''; return; }
    const b = L.bilanDuLot(reg, lot);
    if (!b.pieces.length && !b.rattachees.length) { box.innerHTML = ''; return; }
    const parts = [];
    if (b.pieces.length) parts.push(`${b.pieces.length} pièce(s) ajoutée(s)`);
    if (b.rattachees.length) parts.push(`${b.rattachees.length} déjà saisie(s) à la main`);
    const corr = state.versement.corrigees || [];
    const nonCorr = state.versement.nonCorrigees || [];
    box.innerHTML = `<div class="notice ok">Ce lot est <b>dans le journal ${reg.annee}</b> (${parts.join(', ')}) : c'est la même liste qu'en Saisie des pièces. ` +
      (b.aVerifier
        ? `<b>${b.aVerifier}</b> pièce(s) y ${b.aVerifier > 1 ? 'sont encore marquées' : 'est encore marquée'} « à vérifier » : cochez « Vérifié » ici ou dans le journal, c'est la même chose. `
        : 'Toutes ses pièces sont vérifiées. ') +
      (corr.length ? `Correction reportée au journal : n° ${escapeHtml(corr.join(', '))}. ` : '') +
      (nonCorr.length ? `<br>N° ${escapeHtml(nonCorr.join(', '))} : pièce saisie à la main, la lecture ne la modifie pas — corrigez-la dans Saisie des pièces. ` : '') +
      '<button type="button" class="small" data-journal="voir">Ouvrir le journal</button> ' +
      '<button type="button" class="small danger" data-journal="retirer">Retirer ce lot…</button></div>';
  }

  // Boutons des bandeaux de l'espace (lot au journal, retrait, fiches signées)
  {
    const panneau = document.getElementById('panelScan');
    if (panneau) panneau.addEventListener('click', async (ev) => {
      const s = ev.target.closest('button[data-signees]');
      if (s) { const d = state.docs.find((x) => x.id === Number(s.dataset.signees)); if (d) envoyerALaBoite(d, s); return; }
      const b = ev.target.closest('button[data-journal]');
      if (!b) return;
      if (b.dataset.journal === 'voir') { showPanel('panelSaisie'); return; }
      if (b.dataset.journal === 'retirer') { toutRetirer(); return; }
      if (b.dataset.journal === 'reessayer') {
        b.disabled = true;
        state.versement.enAttente = true;
        try {
          await verserAuJournal();
          notice(els.pdfNotices, 'ok', 'Journal enregistré.');
        } catch (e) { /* toujours en échec : saveReg et le bandeau le disent */ } finally { b.disabled = false; }
      }
    });
  }

  /**
   * Fiches imprimées par l'application et revenues signées, déposées ici par erreur : elles vont à
   * la Boîte de réception, qui joint chaque scan à sa pièce. Dans le fichier HTML seul, il n'y a
   * pas de boîte d'attente : on joint directement ce qui est reconnu, après accord.
   */
  async function envoyerALaBoite(d, bouton) {
    const B = window.CaisseReception;
    if (!B) return;
    let octets = null;
    try { octets = await d.doc.getData(); } catch (e) { octets = null; }
    if (!octets) { notice(els.pdfNotices, 'err', `« ${escapeHtml(d.name)} » n'a pas pu être relu.`); return; }
    if (bouton) bouton.disabled = true;
    try {
      if (window.CaisseScan && B.accueillir) {
        const r = await B.accueillir(d.name, octets);
        if (!r.ok) { notice(els.pdfNotices, 'err', `« ${escapeHtml(d.name)} » n'a pas pu être mis dans la Boîte de réception : ${escapeHtml(r.raison || '')}`); return; }
        await oterFichiers([d]);
        els.pdfNotices.innerHTML = '';
        afterDocsChanged();
        showPanel('panelReception');
        return;
      }
      const { documents } = await B.depouiller(d.name, octets);
      const trouvees = documents.filter((x) => x.etat === 'trouvee');
      const autres = documents.length - trouvees.length;
      if (!trouvees.length) {
        notice(els.pdfNotices, 'warn', `Aucune fiche de « ${escapeHtml(d.name)} » ne correspond à une pièce des journaux de ce poste : rien n'a été joint.`);
        return;
      }
      const liste = trouvees.map((x) => `n° ${x.piece.no}`).join(', ');
      if (!confirm(`Joindre le scan signé de ${trouvees.length} pièce(s) (${liste}) à sa ligne du journal ?` +
        (autres ? `\n\n${autres} document(s) du fichier ne correspondent à aucune pièce de ce poste : ils ne seront pas joints.` : ''))) return;
      const echecs = [];
      for (const x of trouvees) { const r = await B.joindre(x); if (!r.ok) echecs.push(`n° ${x.piece.no} : ${r.raison}`); }
      await oterFichiers([d]);
      els.pdfNotices.innerHTML = '';
      afterDocsChanged();
      notice(els.pdfNotices, echecs.length ? 'warn' : 'ok', `${trouvees.length - echecs.length} scan(s) signé(s) joint(s) à leur pièce.` +
        (echecs.length ? ` Non joints : ${escapeHtml(echecs.join(' ; '))}.` : ''));
    } finally { if (bouton) bouton.disabled = false; }
  }

  // Aiguillage entre les espaces : tout bouton « data-aller » ouvre l'espace qu'il nomme.
  document.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-aller]');
    if (!b || !document.getElementById(b.dataset.aller)) return;
    showPanel(b.dataset.aller);
    try { window.scrollTo({ top: 0 }); } catch (e) { /* ignore */ }
  });

  /* ---------------- Vers le registre de l'année (onglet Saisie) ---------------- */
  const btnToRegister = document.getElementById('btnToRegister');
  if (btnToRegister) {
    btnToRegister.addEventListener('click', async () => {
      if (!window.CaisseSaisie) return;
      const entries = state.entries.filter((e) => !e.manual || e.libelle);
      if (!entries.length) return;
      const pending = entries.filter((e) => rowStatus(e) !== 'ok');
      if (pending.length && !confirm(`${pending.length} ligne(s) sont encore à vérifier (orange). Les ajouter quand même au journal ?`)) return;
      // image de la pièce (page rendue en JPEG) jointe en justificatif
      const getImage = async (e) => {
        const ref = e.page ? pageRef(e.page) : null;
        if (!ref) return null;
        const page = await ref.doc.doc.getPage(ref.pageInDoc);
        const base = page.getViewport({ scale: 1 });
        const vp = page.getViewport({ scale: 1200 / base.width });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(vp.width); canvas.height = Math.round(vp.height);
        await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
        const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
        return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
      };
      btnToRegister.disabled = true;
      try {
        const n = await window.CaisseSaisie.addFromScan(entries.map((e) => ({ no: e.no, date: e.date, compte: e.compte, libelle: e.libelle, debit: e.debit, credit: e.credit, page: e.page })), getImage);
        if (n) showPanel('panelSaisie');
      } finally { btnToRegister.disabled = false; }
    });
  }

  /** Mémorise dans le vocabulaire appris sur ce PC des noms et classes saisis à la main. */
  function rememberVocabulary(extra) {
    if (!state.vocab) return;
    const v = state.vocab;
    let changed = false;
    for (const p of (extra.persons || [])) if (p && P.looksLikePerson(p) && !v.persons.includes(p)) { v.persons.push(p); changed = true; }
    for (const c of (extra.classTokens || [])) if (c && !v.classTokens.includes(c)) { v.classTokens.push(c); changed = true; }
    // objet neuf : les listes mémorisent le vocabulaire qu'elles ont lu, et un tableau allongé
    // dans le même objet serait passé inaperçu
    if (changed) { state.vocab = Object.assign({}, v); saveVocab(); renderVocabInfo(); }
  }

  /** Les écritures d'un classeur repris dans le registre enrichissent le vocabulaire (mots, noms, comptes). */
  function learnEntries(entries) {
    try {
      state.vocab = P.mergeVocabulary(state.vocab, P.learnVocabulary(entries || []));
      saveVocab();
      renderVocabInfo();
    } catch (e) { /* ignore */ }
  }

  window.CaisseApp = { state, vocabActif, majDonnees, addPdfFiles, reparse, refreshAll, gotoNextDoubt, selectEntry, startCrossReading, applyFieldValue, saveBlob, rememberVocabulary, learnEntries, applyMode, showPanel, getCaisse, verserAuJournal, retirerDuJournal };

  els.btnExcel.addEventListener('click', async () => {
    els.excelNotices.innerHTML = '';
    const c = lotChecks();
    if (c.incompletes.length) {
      notice(els.excelNotices, 'err', `${c.incompletes.length} écriture(s) incomplète(s) (✖) : complétez-les avant de générer le fichier.`);
      selectEntry(c.incompletes[0].id);
      return;
    }
    // Anomalies de séquence : très probablement un numéro mal lu, donc une pièce perdue ou doublée
    const graves = [];
    if (c.manquants.length) graves.push(`• numéros absents de la suite : ${c.manquants.slice(0, 25).join(', ')}${c.manquants.length > 25 ? '…' : ''}`);
    if (c.doublons.length) graves.push(`• numéros en double : ${c.doublons.join(', ')}`);
    if (c.conflits.length) graves.push(`• numéros déjà présents dans ${baseLabel()} avec un autre montant : ${c.conflits.join(', ')}`);
    if (c.sansNo) graves.push(`• ${c.sansNo} pièce(s) sans numéro`);
    if (graves.length) {
      const ok = confirm(
        'La suite des numéros de pièces n\'est pas continue :\n\n' + graves.join('\n') +
        '\n\nC\'est le signe habituel d\'un numéro mal lu : une pièce peut manquer ou être comptée deux fois, ' +
        'et le solde final serait alors faux.\n\nGénérer le fichier quand même ?');
      if (!ok) return;
    }
    if (c.aVerifier.length) {
      const ok = confirm(
        `${c.aVerifier.length} ligne(s) portent encore une alerte de lecture (pièces ${c.aVerifier.map((e) => e.no == null ? '?' : e.no).join(', ')}).\n\n` +
        'Générer le fichier quand même ?');
      if (!ok) { gotoNextDoubt(null); return; }
    }
    if (c.jamaisVues.length > 0 && c.jamaisVues.length === c.count) {
      if (!confirm(`Aucune des ${c.count} pièces n'a été affichée à l'écran. Générer le fichier sans les avoir contrôlées ?`)) { openReview(null); return; }
    }
    const reelCompte = soldeCompte();
    if (reelCompte != null) {
      const t0 = X.computeTotals(currentOpening(), entriesUpToCheckDate());
      const ecart = P.round2(t0.end - reelCompte);
      if (Math.abs(ecart) >= 0.005 && !confirm(`Le solde calculé (${fmtCHF(t0.end)}) ne correspond pas au solde réel saisi : écart de ${fmtCHF(Math.abs(ecart))}.\n\nGénérer le fichier malgré cet écart ?`)) return;
    }
    if (state.mode === 'new' && !els.openingDate.value) {
      if (!confirm('Aucune date de solde à nouveau n\'est indiquée. Continuer ?')) return;
    }
    const all = allEntriesForExcel();

    els.btnExcel.disabled = true;
    try {
      const { workbook, finalBalance } = X.buildWorkbook({ opening: currentOpening(), entries: all });
      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const name = X.suggestFileName(all, currentOpening());
      const saved = await saveBlob(blob, name);
      if (saved === 'cancelled') return;
      try {
        const lastDate = all.map((e) => e.date).filter(Boolean).sort().pop() || null;
        localStorage.setItem('caisse.dernierSolde', JSON.stringify({ amount: finalBalance, date: lastDate }));
      } catch (e) { /* ignore */ }
      // les écritures validées enrichissent la base pour les prochaines fois
      state.vocab = P.mergeVocabulary(state.vocab, P.learnVocabulary(state.entries.map((e) => ({ libelle: e.libelle, compte: e.compte, debit: e.debit, credit: e.credit }))));
      saveVocab();
      renderVocabInfo();
      notice(els.excelNotices, 'ok', `Fichier <b>${escapeHtml(saved || name)}</b> généré : ${all.length} écriture(s), solde final <b>${fmtCHF(finalBalance)}</b>.` +
        (saved ? '' : ' Il se trouve dans votre dossier Téléchargements.') + ' Ouvrez-le dans Excel pour contrôler, puis enregistrez-le à la place de votre classeur.');
    } catch (e) {
      console.error(e);
      notice(els.excelNotices, 'err', `Erreur lors de la génération : ${escapeHtml(e.message || e)}`);
    } finally {
      els.btnExcel.disabled = false;
    }
  });
})();
