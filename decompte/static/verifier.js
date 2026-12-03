/*
 * Ce qui reste à vérifier dans un décompte, d'un coup d'œil : les effectifs (tout le calcul en
 * dépend, et l'écriture manuscrite du formulaire se lit mal), chaque justificatif douteux avec
 * sa raison, et les numéros que le formulaire annonce sans qu'aucun justificatif ne les porte.
 * Sans rien de la page (pas de DOM) : chargé par app.js, et testé tel quel par
 * tests/test_parcours.py.
 *
 * Avant, chaque raison était au fond de sa fiche (une note grise, un bandeau orange) : avec
 * vingt justificatifs, il fallait tout faire défiler pour savoir s'il restait quelque chose à
 * faire, et un ticket fondu dans un autre à la lecture (son numéro n'était plus nulle part) ne se
 * voyait pas du tout — son montant manquait au décompte sans un mot.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.DgeoVerif = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const titres = (e) => (e.enseignants_dgeo || 0) + (e.enseignants_js || 0);
  const nonTitres = (e) => (e.moniteurs_js || 0) + (e.autres || 0);

  /** Numéros de la colonne « N° pièce » du formulaire (« 1 », « 2-3 », « 1, 4 »). */
  function numerosDuFormulaire(dossier) {
    const set = new Set();
    for (const x of (dossier && dossier.form_expenses) || []) {
      for (const part of String(x.pieces || "").split(/[,;/+]+/)) {
        const m = /^\s*(\d+)\s*-\s*(\d+)\s*$/.exec(part);
        if (m) { for (let i = +m[1]; i <= +m[2] && i - +m[1] < 100; i++) set.add(String(i)); } else if (/^\s*\d+\s*$/.test(part)) set.add(String(+part));
      }
    }
    return set;
  }

  /** Raisons de revoir un justificatif ; vide s'il n'y a rien à redire. */
  function raisonsPiece(p, dossier, form) {
    const r = [];
    const res = ((dossier && dossier.resultats) || {})[p.id] || ((dossier && dossier.resultats) || {})[String(p.id)] || null;
    const motifs = (dossier && dossier.motifs_exclusion) || {};
    if (motifs[p.kind]) return r; // reçu de carte, récépissé, taux : jamais compté, rien à décider
    if (p.kind === "autre") r.push("sorte non reconnue");
    if (p.total == null || p.total === "") r.push(p.include ? "total illisible" : "total illisible : à saisir, ou à laisser de côté");
    if (!p.include) return r.length ? r : (p.exclusion_reason && !/main/.test(p.exclusion_reason) ? [`pas compté : ${p.exclusion_reason}`] : []);
    if (!p.numero) r.push("sans n°");
    else if (form && form.size && !form.has(String(p.numero))) r.push(`n° ${p.numero} absent du formulaire`);
    if (p.currency === "EUR") r.push(p.total_chf != null ? "en EUR : montant CHF débité à vérifier" : "en EUR : montant CHF débité ou taux à vérifier");
    for (const n of p.notes || []) if (!/^Ajouté à la main$/.test(n)) r.push(n);
    if (res && res.montant == null && res.texte) r.push(res.texte);
    return r;
  }

  /**
   * points(dossier, verifs) → {
   *   effectifs: [raisons] (vide une fois vérifiés et plausibles),
   *   pieces: [{ id, numero, raisons }],
   *   manquants: [n° du formulaire sans justificatif],
   *   total: nombre de points
   * }
   */
  function points(dossier, verifs) {
    const out = { effectifs: [], pieces: [], manquants: [], total: 0 };
    if (!dossier) return out;
    const e = dossier.effectifs || {};
    if (!(verifs && verifs.effectifs)) out.effectifs.push("pas encore vérifiés sur le formulaire");
    if (!titres(e)) out.effectifs.push("aucun·e enseignant·e titré·e : la part de l'État vaut zéro");
    if (!(e.eleves || 0)) out.effectifs.push("aucun élève");
    for (const w of dossier.warnings || []) if (/accompagnant|participants/i.test(w)) out.effectifs.push(w.replace(/^\[calcul\]\s*/, ""));
    const form = numerosDuFormulaire(dossier);
    for (const p of dossier.pieces || []) {
      const raisons = raisonsPiece(p, dossier, form);
      if (raisons.length) out.pieces.push({ id: p.id, numero: p.numero || "", raisons });
    }
    const portes = new Set((dossier.pieces || []).map((p) => String(p.numero || "")).filter(Boolean));
    out.manquants = [...form].filter((n) => !portes.has(n)).sort((a, b) => a - b);
    out.total = (out.effectifs.length ? 1 : 0) + out.pieces.length + out.manquants.length;
    return out;
  }

  /**
   * Avant de créer l'Excel : ce qui doit être dit (rien si tout va bien). Les effectifs viennent
   * d'une écriture manuscrite mal lue (4 titrés et 0 élève sur un vrai formulaire : chaque montant
   * partagé était compté en entier) ; un décompte à zéro se créait sans un mot.
   */
  function avantExcel(dossier, verifs) {
    const e = (dossier && dossier.effectifs) || {};
    const dire = [];
    if (!(verifs && verifs.effectifs)) dire.push(`Les effectifs n'ont pas été cochés comme vérifiés : ${titres(e)} titré·e·s, ${nonTitres(e)} non titré·e·s, ${e.eleves || 0} élèves. Tout le calcul en dépend.`);
    if (!titres(e)) dire.push("Aucun·e enseignant·e titré·e : le décompte vaut CHF 0.00.");
    return dire;
  }

  /** Empreinte de ce que l'Excel contient : si elle change, le fichier déjà créé n'est plus à jour. */
  function empreinte(dossier) {
    const rows = ((dossier && dossier.rows) || []).map((r) => [r.rubrique, r.mode, r.libelle, r.cout_total, r.cout_direct, r.formule || ""]);
    const e = (dossier && dossier.effectifs) || {};
    return JSON.stringify([dossier && dossier.type_activite, dossier && dossier.numero, dossier && dossier.date_decompte, e.eleves || 0, titres(e), nonTitres(e), rows, dossier && dossier.total]);
  }

  return { numerosDuFormulaire, raisonsPiece, points, avantExcel, empreinte };
});
