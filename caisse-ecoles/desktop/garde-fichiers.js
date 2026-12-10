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
 *   2. un dossier écrit dans les réglages PARTAGÉS (reglages.json, sur le serveur) n'est qu'une
 *      proposition. Il n'est suivi sur ce PC que si quelqu'un l'a choisi ici dans la fenêtre de
 *      Windows, ou accepté ici, pour CET usage-là (ranger la caisse, lire les scans du copieur…)
 *      et sous cette adresse exacte. Sans cela, qui peut écrire ce fichier ferait lire à chaque
 *      PC les PDF de n'importe quel dossier, et les ferait ranger où il veut. Et une adresse
 *      n'est retenue que si elle est nette : entière, sans « .. », sans caractère qui la
 *      maquillerait à l'affichage ;
 *   3. ce qu'on déplace ou qu'on remplace est un fichier ordinaire : ni dossier, ni lien.
 *
 * Tout est éprouvé sans Electron (test/garde-fichiers.test.js).
 */
const path = require('path');

const PDF = ['pdf'];
/** Ce que la fiche attache à une pièce : justificatifs (PDF, JPG, PNG) et copies de sécurité. */
const JUSTIFICATIFS = ['pdf', 'jpg', 'jpeg', 'png', 'json'];

// noms que Windows réserve à des périphériques, avec ou sans extension
const RESERVES = /^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]|conin\$|conout\$)(\.|$)/i;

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
  if (base.length > 240) throw new Error('nom de fichier trop long');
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

// caractères qui ne se voient pas ou qui changent le sens de lecture : une adresse qui en contient
// ne s'afficherait pas comme elle s'écrit
const INVISIBLES = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff\ufff9-\ufffb]/;
const CHEMIN_MAX = 240;

/**
 * Une adresse de dossier venue d'un fichier partagé, si elle est NETTE ; null sinon. Nette :
 * complète (un disque ou \\serveur\partage sous Windows), déjà dans sa forme finale — ni « . »
 * ni « .. », ni barre en trop ou à l'envers —, sans caractère invisible, sans segment finissant
 * par un point ou une espace (Windows les rogne : on ouvrirait un autre dossier que celui écrit),
 * et assez courte pour s'afficher en entier. Ce qui est montré à la personne est alors exactement
 * ce qui sera ouvert.
 */
function cheminNet(x, win) {
  if (typeof x !== 'string' || !x || x.length > CHEMIN_MAX || INVISIBLES.test(x)) return null;
  const p = win ? path.win32 : path.posix;
  if (win) {
    if (x.includes('/')) return null;
    // un disque (C:\…) ou un partage (\\serveur\partage…) ; ni \\?\ ni \\.\ (périphériques)
    if (!/^[A-Za-z]:\\/.test(x) && !/^\\\\[^\\?.][^\\]*\\[^\\]+/.test(x)) return null;
  } else if (!x.startsWith('/')) return null;
  const sansFin = (t) => (t.length > 3 ? t.replace(/[\\/]+$/, '') : t);
  if (sansFin(p.resolve(x)) !== sansFin(x)) return null;
  for (const seg of x.split(p.sep)) if (seg && (/[. ]$/.test(seg) || seg.startsWith(' '))) return null;
  return sansFin(x);
}

/**
 * Ce que CE PC a accepté, gardé dans un fichier propre au poste — jamais sur le partage :
 *  - un dossier par usage (« rangement:caisseCommune », « rangement:faits:2026 ») ;
 *  - les dossiers de scans qu'il surveille ;
 *  - les classeurs qu'il a lui-même enregistrés.
 * Accepter un dossier pour ranger la caisse ne l'accepte pas pour y lire des scans : chaque usage
 * se décide à part, et un dossier remplacé ou oublié ici n'est plus accepté.
 * `lire()` rend le texte du fichier ou null ; `ecrire(texte)` le garde.
 */
function creerPoste({ lire, ecrire, win }) {
  let etat = null;
  const cle = (c) => cleDossier(c, win);
  const charger = () => {
    if (etat) return etat;
    etat = { usages: new Map(), veille: new Set(), fichiers: new Set() };
    try {
      const j = JSON.parse(lire() || '{}');
      if (j && j.usages && typeof j.usages === 'object' && !Array.isArray(j.usages)) {
        for (const u of Object.keys(j.usages).slice(0, 200)) if (typeof j.usages[u] === 'string' && j.usages[u].trim()) etat.usages.set(u, cle(j.usages[u]));
      }
      for (const k of ['veille', 'fichiers']) for (const x of Array.isArray(j && j[k]) ? j[k] : []) if (typeof x === 'string' && x.trim()) etat[k].add(cle(x));
    } catch (e) { /* fichier absent ou abîmé : rien n'est accepté */ }
    return etat;
  };
  const garder = () => {
    try {
      ecrire(JSON.stringify({ usages: Object.fromEntries(etat.usages), veille: [...etat.veille].slice(-50), fichiers: [...etat.fichiers].slice(-500) }, null, 1));
    } catch (e) { /* rien n'est retenu : la proposition restera à accepter */ }
  };
  return {
    /** Ce PC suit-il `chemin` pour cet usage ? (l'adresse exacte, pas un dossier voisin ni un parent) */
    suit: (usage, chemin) => { const k = cle(chemin); return !!k && charger().usages.get(String(usage)) === k; },
    retenir(usage, chemin) { const k = cle(chemin); if (!k) return; charger(); etat.usages.set(String(usage), k); garder(); },
    oublier(usage) { charger(); if (etat.usages.delete(String(usage))) garder(); },
    veilleSuit: (chemin) => { const k = cle(chemin); return !!k && charger().veille.has(k); },
    veilleListe: () => [...charger().veille],
    veilleRetenir(chemin) { const k = cle(chemin); if (!k) return; charger(); etat.veille.add(k); garder(); },
    veilleOublier(chemin) { charger(); if (etat.veille.delete(cle(chemin))) garder(); },
    /** Un fichier que ce PC a lui-même enregistré (le classeur d'un décompte) : il pourra le rouvrir. */
    retenirFichier(chemin) { const k = cle(chemin); if (!k) return; charger(); etat.fichiers.add(k); garder(); },
    fichierConnu: (chemin) => charger().fichiers.has(cle(chemin)),
    /** Vrai si `chemin` est dans l'un des dossiers de RANGEMENT acceptés sur ce PC. */
    couvre: (chemin) => [...charger().usages.values()].some((d) => estDans(d, win ? String(chemin).replace(/\//g, '\\') : String(chemin), win)),
  };
}

/**
 * Les réglages partagés, ramenés à ce que l'application y écrit elle-même : tout le reste est
 * ignoré (une clé inconnue, un nombre à la place d'un texte, un intervalle d'une milliseconde).
 */
function reglagesPropres(brut, defaut, win) {
  const j = brut && typeof brut === 'object' && !Array.isArray(brut) ? brut : {};
  const d = defaut || {};
  // une adresse de dossier n'est gardée que nette (cheminNet) : ce qui s'affiche est ce qui s'ouvre
  const texte = (x) => cheminNet(x, win);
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

module.exports = { PDF, JUSTIFICATIFS, CHEMIN_MAX, nomPropre, nomAdmis, estDans, cleDossier, cheminNet, creerPoste, reglagesPropres, ligneDeSuivi };
