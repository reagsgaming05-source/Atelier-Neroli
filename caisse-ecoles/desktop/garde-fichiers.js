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

/**
 * La clé sous laquelle un dossier est retenu : sans barre finale ; sous Windows, sans casse — pour
 * A à Z seulement. La clé ne doit jamais être plus lâche que l'adresse : rogner les espaces ou
 * replier tout l'alphabet faisait passer « Caisse commune » suivi d'une espace insécable, ou écrit
 * avec le signe kelvin à la place d'un k, pour le dossier déjà accepté — un dossier jumeau, créé
 * à côté du vrai, suivi sans aucune question.
 */
function cleDossier(chemin, win) {
  let k = String(chemin == null ? '' : chemin).replace(/[\\/]+$/, '');
  if (win) {
    k = k.replace(/\//g, '\\').replace(/[A-Z]/g, (c) => c.toLowerCase());
    if (/^[a-z]:$/.test(k)) k += '\\'; // la racine d'un disque reste une racine
  }
  return k;
}

// caractères qui ne se voient pas ou qui changent le sens de lecture : une adresse qui en contient
// ne s'afficherait pas comme elle s'écrit
const INVISIBLES = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff\ufff9-\ufffb]/;
const CHEMIN_MAX = 240;
/** Combien de dossiers de scans la liste commune peut porter. */
const DOSSIERS_MAX = 10;
// Ce dont un nom de dossier peut être fait pour être proposé : l'alphabet latin, accents compris
// (français et voisins), les chiffres, la ponctuation courante, l'espace ordinaire. Ni espace
// spéciale (insécable, cadratin…), ni lettre d'un autre alphabet qui ressemblerait à une des
// nôtres : on doit pouvoir vérifier l'adresse « lettre pour lettre » en la lisant.
const NOM_LISIBLE = /^[\u0020-\u007e\u00a1-\u00ff\u0100-\u017f\u2013\u2014\u2018\u2019\u201c\u201d\u2026\u20ac]+$/;
const INTERDITS_WINDOWS = /[<>:"|?*]/;
// noms que Windows réserve à des périphériques, avec ou sans extension
const PERIPHERIQUE = /^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]|conin\$|conout\$)(\.|$)/i;

/**
 * Une adresse de dossier venue d'un fichier partagé, si elle est NETTE ; null sinon. Nette :
 *  - complète (un disque ou \\serveur\partage sous Windows), déjà dans sa forme finale — ni « . »
 *    ni « .. », ni barre en trop ou à l'envers ;
 *  - lisible : pas de caractère invisible, pas d'espace spéciale, pas d'autre alphabet, pas de
 *    lettre accentuée écrite en deux morceaux (forme NFC), pas de segment finissant par un point
 *    ou une espace (Windows les rogne : on ouvrirait un autre dossier que celui écrit) ;
 *  - sans piège de Windows : ni « : » après le disque (flux cachés), ni nom de périphérique (CON,
 *    NUL…), ni partage système (pipe, mailslot), ni serveur qui serait ce PC lui-même, ni adresse
 *    WebDAV (\\serveur@SSL@443\…) — le nom du serveur est fait de lettres, chiffres, « . - _ » ;
 *  - assez courte pour s'afficher en entier.
 * Ce qui est montré à la personne est alors exactement ce qui sera ouvert.
 */
function cheminNet(x, win) {
  if (typeof x !== 'string' || !x || x.length > CHEMIN_MAX || INVISIBLES.test(x) || x.normalize('NFC') !== x) return null;
  const p = win ? path.win32 : path.posix;
  let segments;
  if (win) {
    if (x.includes('/')) return null;
    const disque = /^[A-Za-z]:\\/.test(x);
    const partage = /^\\\\([^\\]+)\\([^\\]+)(\\|$)/.exec(x);
    if (!disque && !partage) return null;
    if (partage) {
      const serveur = partage[1].toLowerCase();
      // ni \\?\ ni \\.\ (périphériques), ni WebDAV, ni ce PC lui-même sous un autre nom
      if (!/^[a-z0-9][a-z0-9._-]{0,62}$/.test(serveur) || serveur === 'localhost' || /^127\./.test(serveur)) return null;
      if (/^(pipe|mailslot|ipc\$)$/i.test(partage[2])) return null;
    }
    segments = x.slice(disque ? 3 : 2).split('\\');
    if (partage) segments.shift(); // le nom du serveur a déjà été vu
  } else {
    if (!x.startsWith('/')) return null;
    segments = x.slice(1).split('/');
  }
  const sansFin = (t) => (t.length > 3 ? t.replace(/[\\/]+$/, '') : t);
  if (sansFin(p.resolve(x)) !== sansFin(x)) return null;
  for (const seg of segments) {
    if (!seg) continue; // la barre finale
    if (!NOM_LISIBLE.test(seg) || INTERDITS_WINDOWS.test(seg) || PERIPHERIQUE.test(seg) || /[. ]$/.test(seg) || seg.startsWith(' ')) return null;
  }
  return sansFin(x);
}

/**
 * Ce que CE PC a accepté, gardé dans un fichier propre au poste — jamais sur le partage :
 *  - pour chaque caisse (la racine de ses données) : un dossier par usage
 *    (« rangement:caisseCommune », « rangement:faits:2026 ») et les dossiers de scans surveillés ;
 *  - les classeurs qu'il a lui-même enregistrés.
 * Accepter un dossier pour ranger la caisse ne l'accepte pas pour y lire des scans : chaque usage
 * se décide à part, et un dossier remplacé ou oublié ici n'est plus accepté. Par caisse : le jour
 * où le serveur ne répond pas et où ce PC travaille « pour cette fois » sur sa propre caisse, ce
 * qu'il avait accepté pour celle du serveur reste intact.
 * `lire()` rend le texte du fichier ou null ; `ecrire(texte)` le garde.
 */
function creerPoste({ lire, ecrire, win }) {
  let etat = null;
  const cle = (c) => cleDossier(c, win);
  const charger = () => {
    if (etat) return etat;
    etat = { caisses: new Map(), fichiers: new Set() };
    try {
      const j = JSON.parse(lire() || '{}');
      const caisses = j && j.caisses && typeof j.caisses === 'object' && !Array.isArray(j.caisses) ? j.caisses : {};
      for (const racine of Object.keys(caisses).slice(0, 30)) {
        const c = caisses[racine];
        if (!c || typeof c !== 'object' || Array.isArray(c)) continue;
        const une = { usages: new Map(), veille: new Set() };
        if (c.usages && typeof c.usages === 'object' && !Array.isArray(c.usages)) {
          for (const u of Object.keys(c.usages).slice(0, 200)) if (typeof c.usages[u] === 'string' && c.usages[u]) une.usages.set(u, cle(c.usages[u]));
        }
        for (const x of Array.isArray(c.veille) ? c.veille : []) if (typeof x === 'string' && x) une.veille.add(cle(x));
        etat.caisses.set(cle(racine), une);
      }
      for (const x of Array.isArray(j && j.fichiers) ? j.fichiers : []) if (typeof x === 'string' && x) etat.fichiers.add(cle(x));
    } catch (e) { /* fichier absent ou abîmé : rien n'est accepté */ }
    return etat;
  };
  const garder = () => {
    try {
      const caisses = {};
      for (const [racine, c] of etat.caisses) if (c.usages.size || c.veille.size) caisses[racine] = { usages: Object.fromEntries(c.usages), veille: [...c.veille].slice(-50) };
      ecrire(JSON.stringify({ caisses, fichiers: [...etat.fichiers].slice(-500) }, null, 1));
    } catch (e) { /* rien n'est retenu : la proposition restera à accepter */ }
  };
  /** Ce que ce PC a accepté pour la caisse dont les données sont à `racine`. */
  const pour = (racine) => {
    const r = cle(racine);
    const une = () => { charger(); if (!etat.caisses.has(r)) etat.caisses.set(r, { usages: new Map(), veille: new Set() }); return etat.caisses.get(r); };
    return {
      /** Ce PC suit-il `chemin` pour cet usage ? (l'adresse exacte, pas un dossier voisin ni un parent) */
      suit: (usage, chemin) => { const k = cle(chemin); return !!k && une().usages.get(String(usage)) === k; },
      retenir(usage, chemin) { const k = cle(chemin); if (!k) return; une().usages.set(String(usage), k); garder(); },
      oublier(usage) { if (une().usages.delete(String(usage))) garder(); },
      veilleSuit: (chemin) => { const k = cle(chemin); return !!k && une().veille.has(k); },
      veilleListe: () => [...une().veille],
      veilleRetenir(chemin) { const k = cle(chemin); if (!k) return; une().veille.add(k); garder(); },
      veilleOublier(chemin) { if (une().veille.delete(cle(chemin))) garder(); },
      /** Vrai si `chemin` est dans l'un des dossiers de RANGEMENT acceptés sur ce PC pour cette caisse. */
      couvre: (chemin) => [...une().usages.values()].some((d) => estDans(d, win ? String(chemin).replace(/\//g, '\\') : String(chemin), win)),
    };
  };
  return {
    pour,
    /** Un fichier que ce PC a lui-même enregistré (le classeur d'un décompte) : il pourra le rouvrir. */
    retenirFichier(chemin) { const k = cle(chemin); if (!k) return; charger(); etat.fichiers.add(k); garder(); },
    fichierConnu: (chemin) => charger().fichiers.has(cle(chemin)),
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
    scanDossiers: (Array.isArray(j.scanDossiers) ? j.scanDossiers : []).map((x) => texte(x && x.chemin)).filter(Boolean).slice(0, DOSSIERS_MAX).map((chemin) => ({ chemin })),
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

module.exports = { PDF, JUSTIFICATIFS, CHEMIN_MAX, DOSSIERS_MAX, nomPropre, nomAdmis, estDans, cleDossier, cheminNet, creerPoste, reglagesPropres, ligneDeSuivi };
