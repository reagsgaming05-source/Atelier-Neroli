/*
 * Dossier scanné pour Décompte DGEO : les pages « PIÈCE COMPTABLE » de la caisse, qui ouvrent le
 * dossier (fiche imprimée depuis l'application ou remplie à la main), sont retirées avant l'analyse,
 * pour que Décompte DGEO ne lise que le formulaire de couverture et les tickets qui suivent.
 * Reconnaissance par la couche texte (le même analyseur que pour les pièces scannées) ; sans texte
 * lisible du tout, la première page est retirée si le réglage le demande.
 * Dans l'application fenêtrée, la passerelle placée devant Décompte DGEO appelle clean() ; en Node
 * (tests) : require avec pdfjs-dist, pdf-lib et l'analyseur.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('pdfjs-dist/legacy/build/pdf.js'), require('pdf-lib'), require('./parser.js'), require('./pdfpiece.js'));
  else root.CaisseDossier = factory(root.pdfjsLib, root.PDFLib, root.CaisseParser, root.CaissePdf);
})(typeof self !== 'undefined' ? self : this, function (pdfjsLib, PDFLib, P, Pdf) {
  'use strict';

  const { PDFDocument } = PDFLib;
  const PIECE_RE = /PI[EÈ]CE\s*COMPTABLE/i;
  const COLS_RE = /\b(DOIT|AVOIR|SOMME)\b/i;

  // Reconnaissance stricte : cette page sera RETIRÉE du dossier avant l'analyse de Décompte DGEO.
  // L'analyseur des pièces scannées, lui, accepte une page qui contient seulement « doit »,
  // « avoir » et « somme » — trois mots ordinaires qui suffisaient à faire disparaître le
  // formulaire de couverture d'une course d'école.
  function estPieceComptable(text, words, vp, numero) {
    if (!PIECE_RE.test(text)) return false;
    let lu = false;
    try { lu = !!P.analyzePage({ pageNumber: numero, width: vp.width, height: vp.height, words }); } catch (e) { lu = false; }
    return lu || COLS_RE.test(text);
  }

  /**
   * Pour chaque page : { index, text, form, hasText } ; form = fiche PIÈCE COMPTABLE reconnue.
   * opts.lireImage(pdfPage, viewport) : lecture de l'image (OCR) d'une page sans texte, qui rend
   * des mots en points PDF ({ str, x, y, h }). Un dossier sortant du copieur n'a aucun texte : la
   * première page est alors lue sur l'image (pages[0].lue = true) plutôt que supposée.
   */
  async function inspect(bytes, opts) {
    opts = opts || {};
    const doc = await pdfjsLib.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, verbosity: 0 }).promise;
    const pages = [];
    try {
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        const vp = page.getViewport({ scale: 1 });
        const tc = await page.getTextContent();
        const words = P.itemsFromTextContent(tc, vp, pdfjsLib.Util);
        const text = words.map((w) => w.str).join(' ');
        pages.push({ index: i - 1, text, form: estPieceComptable(text, words, vp, i), hasText: text.replace(/\s+/g, '').length > 20 });
      }
      // Scan sans aucun texte (copieur) : la première page était retirée « parce que c'est
      // d'habitude la pièce comptable ». Un vrai dossier arrive pourtant souvent sans elle, et
      // c'est alors le formulaire de la commune (effectifs, dépenses) qui disparaissait ; il
      // fallait tout faire relire, deux fois le temps pour 85 pages. On la lit donc sur l'image.
      if (opts.lireImage && pages.length > 1 && !pages.some((p) => p.hasText)) {
        try {
          const page = await doc.getPage(1);
          const vp = page.getViewport({ scale: 1 });
          const words = (await opts.lireImage(page, vp)) || [];
          const text = words.map((w) => w.str).join(' ');
          Object.assign(pages[0], { text, lue: true, form: estPieceComptable(text, words, vp, 1) });
        } catch (e) { pages[0].lueErreur = e && e.message ? e.message : String(e); }
      }
    } finally {
      try { if (doc.destroy) await doc.destroy(); } catch (e) { /* ignore */ }
    }
    return pages;
  }

  /**
   * Retire les pages de pièce comptable du dossier. opts.skipFirst : si aucune page n'a de texte
   * lisible et que la première ne peut pas être lue sur l'image (opts.lireImage absent ou en
   * échec), retirer la première page (c'est d'habitude la pièce comptable).
   * Renvoie { bytes, removed: [n° de page, base 1], total, reason, supposee } ; bytes inchangé si
   * rien n'est retiré. supposee : la page a été retirée sans avoir été reconnue (scan sans texte) —
   * la page de Décompte DGEO le dit, puisque ce peut être le formulaire de couverture.
   */
  async function clean(bytes, opts) {
    opts = opts || {};
    let pages;
    try { pages = await inspect(bytes, opts); } catch (e) { return { bytes, removed: [], total: 0, reason: `PDF illisible (${e && e.message ? e.message : e})` }; }
    const total = pages.length;
    let removed = pages.filter((p) => p.form).map((p) => p.index);
    let reason = removed.length ? (removed.length > 1 ? 'pièces comptables reconnues' : 'pièce comptable reconnue') : '';
    if (pages[0] && pages[0].lue) reason = pages[0].form ? 'pièce comptable reconnue sur l\'image de la première page' : 'première page lue sur l\'image : ce n\'est pas une pièce comptable, elle est gardée';
    let supposee = false;
    if (!removed.length && total > 1 && opts.skipFirst && !pages.some((p) => p.hasText) && !(pages[0] && pages[0].lue)) {
      removed = [0];
      reason = 'première page retirée (dossier scanné sans texte lisible)';
      supposee = true;
    }
    if (!removed.length) return { bytes, removed: [], total, reason: reason || 'aucune pièce comptable reconnue', supposee: false };
    if (removed.length >= total) return { bytes, removed: [], total, reason: 'toutes les pages sont des pièces comptables : dossier transmis tel quel' };
    const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const out = await PDFDocument.create();
    const keep = pages.map((p) => p.index).filter((i) => !removed.includes(i));
    const copied = await out.copyPages(src, keep);
    // sans les liens ni les actions que le PDF reçu portait (pdfpiece.js, neutraliser)
    copied.forEach((p) => out.addPage(Pdf.neutraliser(p)));
    const outBytes = await out.save();
    return { bytes: outBytes, removed: removed.map((i) => i + 1), total, reason, supposee };
  }

  /**
   * Réponse à la passerelle de Décompte DGEO (main.js, « dgeo:clean-result ») pour une demande
   * { id, bytes, skipFirst }. « supposee » y est transmis : la page de Décompte DGEO dit alors que
   * la page a été retirée sans avoir été reconnue. Ce drapeau se perdait en route, et la page
   * affirmait « PIÈCE COMPTABLE lu sur la page » pour un formulaire retiré à l'aveugle.
   */
  async function repondre(req, opts) {
    const result = { id: req.id, bytes: null, removed: [], total: 0, reason: '', supposee: false };
    try {
      const r = await clean(req.bytes, { skipFirst: !!req.skipFirst, lireImage: opts && opts.lireImage });
      result.removed = r.removed; result.total = r.total; result.reason = r.reason; result.supposee = !!r.supposee;
      if (r.removed.length) result.bytes = r.bytes;
    } catch (e) { result.reason = `nettoyage impossible : ${e && e.message ? e.message : e}`; }
    return result;
  }

  return { inspect, clean, repondre };
});
