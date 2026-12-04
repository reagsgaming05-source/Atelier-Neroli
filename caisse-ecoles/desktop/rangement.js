'use strict';
/*
 * Où ranger les scans de la caisse : quatre dossiers, choisis une fois par la personne qui tient
 * la caisse (Boîte de réception → « Où ranger les scans »), le plus souvent sur le serveur.
 *
 *   caisseCommune  le scan complet de chaque pile, « PCE 1-100.pdf » (premier et dernier n° de
 *                  pièce de la pile) — à côté du fichier Excel de l'année ;
 *   aFaireCamp     les pièces choisies comme décompte à faire, camp ;
 *   aFaireCourse   idem, course d'école ;
 *   faits          les décomptes marqués « Fait », un dossier par année (« Décomptes 2026 »).
 *
 * Tant que rien n'est choisi, chacun a sa place dans les données de la caisse (sur le serveur
 * quand elles y sont) : rien ne se perd, et l'écran dit qu'il reste à choisir. Les deux dossiers
 * « à faire » par défaut sont ceux d'avant (Décomptes\À faire\Camp, …\Course d'école).
 *
 * Ce module ne touche pas au disque : il décide et il nomme (test/rangement.test.js).
 */
const path = require('path');

const CLES = ['caisseCommune', 'aFaireCamp', 'aFaireCourse', 'faits'];
const LIBELLES = {
  caisseCommune: 'Caisse commune',
  aFaireCamp: 'Décomptes à faire — camps',
  aFaireCourse: 'Décomptes à faire — courses d\'école',
  faits: 'Décomptes faits',
};

function parDefaut(donnees, cle, annee) {
  switch (cle) {
    case 'caisseCommune': return path.join(donnees, 'Caisse commune');
    case 'aFaireCamp': return path.join(donnees, 'Décomptes', 'À faire', 'Camp');
    case 'aFaireCourse': return path.join(donnees, 'Décomptes', 'À faire', 'Course d\'école');
    case 'faits': return path.join(donnees, 'Décomptes', String(annee || 'sans année'));
    default: return null;
  }
}

/** Le dossier d'une clé : { chemin, choisi } — choisi = réglé par la personne. null si la clé est inconnue. */
function dossier(reglage, donnees, cle, annee) {
  if (!CLES.includes(cle)) return null;
  const r = reglage && typeof reglage === 'object' ? reglage : {};
  const choix = cle === 'faits'
    ? (r.faits && typeof r.faits === 'object' && annee != null ? r.faits[String(annee)] : null)
    : r[cle];
  return typeof choix === 'string' && choix.trim()
    ? { chemin: choix, choisi: true }
    : { chemin: parDefaut(donnees, cle, annee), choisi: false };
}

/** Le réglage avec un dossier choisi (celui des décomptes faits vaut pour une année). */
function avecChoix(reglage, cle, annee, chemin) {
  const r = Object.assign({}, reglage && typeof reglage === 'object' ? reglage : {});
  if (cle === 'faits') r.faits = Object.assign({}, r.faits && typeof r.faits === 'object' ? r.faits : {}, { [String(annee)]: chemin });
  else if (CLES.includes(cle)) r[cle] = chemin;
  return r;
}

/** « PCE 1-100.pdf » : le premier et le dernier n° de pièce de la pile ; null sans aucun n°. */
function nomPce(nos) {
  const n = (Array.isArray(nos) ? nos : []).map(Number).filter((x) => Number.isInteger(x) && x > 0);
  if (!n.length) return null;
  const a = Math.min(...n);
  const b = Math.max(...n);
  return a === b ? `PCE ${a}.pdf` : `PCE ${a}-${b}.pdf`;
}

/** Un nom libre dans le dossier : « PCE 1-100 (2).pdf » si le premier est pris. On n'écrase jamais. */
function nomLibre(dir, nom, existe) {
  if (!existe(path.join(dir, nom))) return nom;
  const ext = path.extname(nom);
  const tige = nom.slice(0, nom.length - ext.length);
  for (let k = 2; k < 10000; k++) {
    const autre = `${tige} (${k})${ext}`;
    if (!existe(path.join(dir, autre))) return autre;
  }
  throw new Error(`trop de fichiers « ${nom} » dans ${dir}`);
}

module.exports = { CLES, LIBELLES, parDefaut, dossier, avecChoix, nomPce, nomLibre };
