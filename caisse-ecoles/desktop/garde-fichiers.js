'use strict';
/*
 * Ce que la page — ou un fichier posé sur le partage — a le droit de faire toucher au disque.
 *
 * La page ne lit ni n'écrit aucun fichier elle-même : elle le demande au programme (main.js).
 * Mais une page peut être trompée par un document piégé, et le dossier des données est souvent
 * un partage où d'autres écrivent (collègues, copieur). Trois règles, appliquées ici :
 *
 *   1. un nom de fichier venu de la page n'est qu'un nom (jamais un chemin), et son genre est
 *      parmi ceux que l'application produit : un PDF, une image, une copie de sécurité. Ni
 *      programme, ni raccourci, ni fichier que l'Explorateur de Windows interprète en l'affichant ;
 *   2. un dossier écrit dans les réglages PARTAGÉS (reglages.json, sur le serveur) n'est suivi
 *      sur ce PC que s'il est dans les données de la caisse, ou si quelqu'un l'a choisi ou accepté
 *      sur ce PC même. Sans cela, qui peut écrire ce fichier ferait lire à chaque PC les PDF de
 *      n'importe quel dossier, et les ferait ranger où il veut ;
 *   3. ce qu'on déplace ou qu'on remplace est un fichier ordinaire : ni dossier, ni lien.
 *
 * Tout est éprouvé sans Electron (test/garde-fichiers.test.js).
 */
const path = require('path');

const PDF = ['pdf'];
/** Ce que la fiche attache à une pièce : justificatifs (PDF, JPG, PNG) et copies de sécurité. */
const JUSTIFICATIFS = ['pdf', 'jpg', 'jpeg', 'png', 'json'];

// noms que Windows réserve à des périphériques, avec ou sans extension
const RESERVES = /^(con|prn|aux|nul|com[0-9]|lpt[0-9]|conin\$|conout\$)(\.|$)/i;

/** Un nom de fichier, jamais un chemin : ce qu'en garde l'application depuis toujours. */
function nomPropre(nom) {
  // pas de chemin, pas de caractères interdits sous Windows, pas de caractères de contrôle
  const base = path.basename(String(nom == null || nom === '' ? 'fichier' : nom)).replace(/[<>:"/\\|?*]/g, '_').replace(/[^\x20-\x7e\u00a0-\uffff]/g, '_').trim();
  // « . » et « .. » survivaient à basename() et désignaient le dossier parent, jamais un fichier
  if (!base || base === '.' || base === '..') return 'fichier';
  return base;
}

/**
 * Le nom, s'il est d'un genre admis ; une erreur dite en français sinon. `extensions` : sans
 * point, en minuscules. Refuse aussi les noms réservés, les noms cachés (« .x ») et ceux qui
 * finissent par un point ou une espace (Windows les rogne : le fichier écrit ne serait pas celui
 * demandé).
 */
function nomAdmis(nom, extensions) {
  const base = nomPropre(nom);
  const ext = path.extname(base).slice(1).toLowerCase();
  if (!ext || !extensions.includes(ext)) throw new Error(`genre de fichier refusé : « ${base.slice(0, 80)} » (attendu : ${extensions.join(', ')})`);
  if (RESERVES.test(base) || base.startsWith('.') || /[. ]$/.test(base)) throw new Error(`nom de fichier refusé : « ${base.slice(0, 80)} »`);
  if (base.length > 200) throw new Error('nom de fichier trop long');
  return base;
}

/** Vrai si `chemin` est `racine` ou dessous. `win` : chemins de Windows (casse indifférente). */
function estDans(racine, chemin, win) {
  const p = win ? path.win32 : path.posix;
  if (!racine || !chemin || typeof chemin !== 'string') return false;
  let r = p.resolve(String(racine));
  let c = p.resolve(chemin);
  if (win) { r = r.toLowerCase(); c = c.toLowerCase(); }
  return c === r || c.startsWith(r.endsWith(p.sep) ? r : r + p.sep);
}

/** La clé sous laquelle un dossier est retenu : sans barre finale ; sous Windows, sans casse. */
function cleDossier(chemin, win) {
  let k = String(chemin == null ? '' : chemin).trim().replace(/[\\/]+$/, '');
  if (win) k = k.replace(/\//g, '\\').toLowerCase();
  return k;
}

/**
 * Les dossiers acceptés (ou refusés) SUR CE PC, gardés dans le profil du poste — jamais sur le
 * partage. `lire()` rend le texte du fichier ou null ; `ecrire(texte)` le garde.
 */
function creerApprobations({ lire, ecrire, win }) {
  let etat = null;
  const charger = () => {
    if (etat) return etat;
    etat = { approuves: new Set(), refuses: new Set(), fichiers: new Set() };
    try {
      const j = JSON.parse(lire() || '{}');
      for (const k of ['approuves', 'refuses', 'fichiers']) for (const x of Array.isArray(j[k]) ? j[k] : []) if (typeof x === 'string' && x.trim()) etat[k].add(cleDossier(x, win));
    } catch (e) { /* fichier absent ou abîmé : rien n'est approuvé */ }
    return etat;
  };
  const garder = () => {
    try { ecrire(JSON.stringify({ approuves: [...etat.approuves], refuses: [...etat.refuses], fichiers: [...etat.fichiers].slice(-500) }, null, 1)); } catch (e) { /* la question sera reposée */ }
  };
  return {
    approuve: (chemin) => charger().approuves.has(cleDossier(chemin, win)),
    refuse: (chemin) => charger().refuses.has(cleDossier(chemin, win)),
    /** Vrai si `chemin` est dans l'un des dossiers acceptés sur ce PC. */
    couvre: (chemin) => [...charger().approuves].some((d) => estDans(d, win ? String(chemin).replace(/\//g, '\\') : String(chemin), win)),
    /** Un fichier que ce PC a lui-même enregistré (le classeur d'un décompte) : il pourra le rouvrir. */
    retenirFichier(chemin) { const k = cleDossier(chemin, win); if (!k) return; charger(); etat.fichiers.add(k); garder(); },
    fichierConnu: (chemin) => charger().fichiers.has(cleDossier(chemin, win)),
    approuver(chemin) { const k = cleDossier(chemin, win); if (!k) return; charger(); etat.approuves.add(k); etat.refuses.delete(k); garder(); },
    refuser(chemin) { const k = cleDossier(chemin, win); if (!k) return; charger(); etat.refuses.add(k); etat.approuves.delete(k); garder(); },
  };
}

/**
 * Les réglages partagés, ramenés à ce que l'application y écrit elle-même : tout le reste est
 * ignoré (une clé inconnue, un nombre à la place d'un texte, un intervalle d'une milliseconde).
 */
function reglagesPropres(brut, defaut) {
  const j = brut && typeof brut === 'object' && !Array.isArray(brut) ? brut : {};
  const d = defaut || {};
  const texte = (x) => (typeof x === 'string' && x.trim() && x.length <= 400 && !/[\u0000-\u001f]/.test(x) ? x : null);
  const s = {
    dgeoSkipFirst: typeof j.dgeoSkipFirst === 'boolean' ? j.dgeoSkipFirst : d.dgeoSkipFirst !== false,
    scanDossiers: (Array.isArray(j.scanDossiers) ? j.scanDossiers : []).map((x) => texte(x && x.chemin)).filter(Boolean).slice(0, 10).map((chemin) => ({ chemin })),
    scanActif: typeof j.scanActif === 'boolean' ? j.scanActif : d.scanActif !== false,
    scanIntervalle: Math.min(60000, Math.max(2000, Number.isFinite(Number(j.scanIntervalle)) && Number(j.scanIntervalle) > 0 ? Number(j.scanIntervalle) : (d.scanIntervalle || 5000))),
    scanAuto: j.scanAuto === true,
  };
  const r = j.rangement && typeof j.rangement === 'object' && !Array.isArray(j.rangement) ? j.rangement : null;
  if (r) {
    const rangement = {};
    for (const cle of ['caisseCommune', 'aFaireCamp', 'aFaireCourse']) { const t = texte(r[cle]); if (t) rangement[cle] = t; }
    if (r.faits && typeof r.faits === 'object' && !Array.isArray(r.faits)) {
      const faits = {};
      for (const an of Object.keys(r.faits).filter((a) => /^\d{4}$/.test(a)).slice(0, 60)) { const t = texte(r.faits[an]); if (t) faits[an] = t; }
      if (Object.keys(faits).length) rangement.faits = faits;
    }
    if (Object.keys(rangement).length) s.rangement = rangement;
  }
  return s;
}

/** Une ligne du fichier de suivi : sans retour à la ligne ni caractère de contrôle, et bornée. */
function ligneDeSuivi(msg, max) {
  return String(msg == null ? '' : msg).replace(/\r\n?|\n/g, ' ⏎ ').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max || 4000);
}

module.exports = { PDF, JUSTIFICATIFS, nomPropre, nomAdmis, estDans, cleDossier, creerApprobations, reglagesPropres, ligneDeSuivi };
