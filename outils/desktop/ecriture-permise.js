// Où « Enregistrer » a le droit d'écrire.
//
// « Enregistrer » réécrit le fichier ouvert sans boîte de dialogue : la page
// donne un chemin, le processus principal écrit. Si la page pouvait donner
// n'importe quel chemin, une page détournée (une faille dans une bibliothèque,
// un PDF piégé) pourrait déposer un fichier n'importe où sur le poste — dans
// le dossier Démarrage de Windows, par exemple. La confirmation « Remplacer ? »
// ne protège pas : elle est affichée par la page elle-même.
//
// La règle tient donc ici, du côté qui écrit : seulement un PDF qui existe
// déjà, et que l'application a elle-même ouvert ou enregistré — remis par
// Windows (double-clic, Ouvrir, Récents) ou choisi dans la boîte
// « Enregistrer sous ». La liste des récents compte aussi : un document
// récupéré après un plantage se réenregistre là où il était.

const path = require('path');

const WINDOWS = process.platform === 'win32';

/** Un chemin sous une forme comparable : absolu, normalisé, sans casse sous Windows. */
function cle(chemin, windows = WINDOWS) {
  const p = (windows ? path.win32 : path.posix).resolve(String(chemin));
  return windows ? p.toLowerCase() : p;
}

/** Un registre des chemins que l'application a elle-même ouverts ou enregistrés. */
function registre(windows = WINDOWS) {
  const connus = new Set();
  return {
    retenir(chemin) { if (typeof chemin === 'string' && chemin) connus.add(cle(chemin, windows)); },
    connait(chemin) { return connus.has(cle(chemin, windows)); },
  };
}

/**
 * La décision. Rend '' si l'écriture est permise, sinon la raison du refus.
 * - chemin : ce que la page demande ;
 * - connu(chemin) : l'application l'a-t-elle ouvert ou enregistré ;
 * - recents : la liste des fichiers récents ;
 * - existe(chemin) : le fichier est-il là.
 */
function refusEcriture(chemin, { connu, recents = [], existe, windows = WINDOWS }) {
  const p = windows ? path.win32 : path.posix;
  if (typeof chemin !== 'string' || !chemin || chemin.includes('\0')) return 'chemin invalide';
  if (!p.isAbsolute(chemin)) return 'chemin invalide';
  if (p.extname(chemin).toLowerCase() !== '.pdf') return 'seul un PDF peut être enregistré sur place';
  if (!existe(chemin)) return 'ce fichier n\'existe plus : utilisez « Enregistrer sous… »';
  const c = cle(chemin, windows);
  const dansRecents = recents.some((r) => typeof r === 'string' && cle(r, windows) === c);
  if (!connu(chemin) && !dansRecents) return 'ce fichier n\'a pas été ouvert ici : utilisez « Enregistrer sous… »';
  return '';
}

module.exports = { cle, registre, refusEcriture };
