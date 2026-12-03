/*
 * L'impression directe, côté Windows : ce que la fenêtre d'impression de
 * l'application demande devient les réglages que Chromium remet au pilote.
 *
 * Deux décisions, isolées ici pour être testées sans imprimante :
 *
 * - le papier part sous son nom (A4, A3, Letter…) dès qu'il en a un. Un
 *   format « personnalisé » au dixième de millimètre fait basculer beaucoup
 *   de pilotes sur le bac manuel, et certains y coupent le recto verso ;
 *
 * - « Propriétés… » ouvre directement les préférences d'impression de
 *   l'imprimante choisie, celles du pilote (printui.dll, livré avec
 *   Windows), sans passer par la fenêtre d'impression du système. Seule une
 *   imprimante que Windows vient de nous lister est acceptée.
 */
const path = require('path');

// Les formats que Chromium connaît par leur nom, en millimètres (portrait).
const FORMATS = [
  ['A5', 148, 210], ['A4', 210, 297], ['A3', 297, 420],
  ['Letter', 215.9, 279.4], ['Legal', 215.9, 355.6], ['Tabloid', 279.4, 431.8],
];
const TOLERANCE_MM = 1.5;

// Un format de page, en mm, devient le papier à demander à l'imprimante.
function papierPour(lmm, hmm) {
  const a = Math.min(+lmm, +hmm), b = Math.max(+lmm, +hmm);
  if (!(a > 0) || !(b > 0)) return null;
  for (const [nom, l, h] of FORMATS) {
    if (Math.abs(a - l) <= TOLERANCE_MM && Math.abs(b - h) <= TOLERANCE_MM) return nom;
  }
  // Chromium refuse une page de moins de 353 microns de côté.
  return { width: Math.max(353, Math.round(a * 1000)), height: Math.max(353, Math.round(b * 1000)) };
}

const DUPLEX = ['simplex', 'shortEdge', 'longEdge'];

// Les options de webContents.print, toujours sans fenêtre : l'imprimante, le
// recto verso, les copies, la couleur et le papier sont ceux choisis dans
// l'application.
function optionsImpression(o) {
  o = o || {};
  const opts = {
    silent: true,
    printBackground: true,
    color: o.couleur !== 'gris',
    copies: Math.max(1, Math.min(99, parseInt(o.copies, 10) || 1)),
    collate: true,
    landscape: !!o.paysage,
    duplexMode: DUPLEX.includes(o.duplex) ? o.duplex : 'simplex',
    margins: { marginType: 'none' },
  };
  if (typeof o.imprimante === 'string' && o.imprimante) opts.deviceName = o.imprimante;
  const papier = papierPour(o.largeurMm, o.hauteurMm);
  if (papier) opts.pageSize = papier;
  return opts;
}

// La commande qui ouvre les préférences d'impression d'une imprimante, ou
// null si le nom n'est pas celui d'une imprimante que Windows connaît.
function commandeProprietes(nom, connues, systemRoot) {
  if (typeof nom !== 'string' || !nom || /["\r\n\0]/.test(nom)) return null;
  if (!Array.isArray(connues) || !connues.includes(nom)) return null;
  const racine = systemRoot || 'C:\\Windows';
  return {
    fichier: path.win32.join(racine, 'System32', 'rundll32.exe'),
    // « /e » : les préférences d'impression (bac, qualité, finition…) ;
    // « /n » : l'imprimante visée.
    args: ['printui.dll,PrintUIEntry', '/e', '/n', nom],
  };
}

module.exports = { papierPour, optionsImpression, commandeProprietes, FORMATS };
