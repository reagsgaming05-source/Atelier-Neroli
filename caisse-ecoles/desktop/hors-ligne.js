/*
 * Compta Blonay ne parle qu'au PC lui-même. Chromium, lui, sort tout seul sur Internet s'il le
 * peut : le correcteur d'orthographe allait chercher son dictionnaire français chez Google au
 * premier lancement (redirector.gvt1.com), alors qu'aucune page ne s'en servait.
 *
 * Deux gardes, posées avant la première fenêtre :
 *  - le correcteur d'orthographe est éteint, sans aucune langue, et l'adresse de ses
 *    dictionnaires ne mène nulle part ;
 *  - toute requête qui quitterait le PC est refusée et notée dans le fichier de suivi technique.
 * Les fichiers locaux, les pages produites par l'application (data:, blob:) et les serveurs
 * locaux (Décompte DGEO et sa passerelle, sur 127.0.0.1) passent.
 *
 * Les liens qu'on ouvre exprès dans le navigateur (shell.openExternal) ne passent pas par ici :
 * c'est le navigateur de la personne qui les ouvre, à sa demande.
 */

// Domaine en .invalid : n'existe nulle part (RFC 2606).
const DICTIONNAIRES_NULLE_PART = 'http://dictionnaires.compta-blonay.invalid/';

const SCHEMAS_LOCAUX = new Set(['file:', 'data:', 'blob:', 'about:', 'devtools:', 'chrome:', 'chrome-extension:', 'chrome-error:']);
const HOTES_LOCAUX = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/** Vrai si l'adresse reste sur ce PC. Une adresse illisible est traitée comme sortante. */
function resteSurLePC(url) {
  let u;
  try { u = new URL(String(url)); } catch (e) { return false; }
  if (SCHEMAS_LOCAUX.has(u.protocol)) return true;
  return HOTES_LOCAUX.has(u.hostname.toLowerCase());
}

/**
 * Pose les deux gardes sur une session Electron. `noter` reçoit une ligne pour le fichier de suivi.
 * Renvoie la fonction à appeler depuis le seul onBeforeRequest de la session (Electron n'en garde
 * qu'un par session : la passerelle DGEO s'y greffe).
 */
function couperInternet(session, noter) {
  // Éteindre ne suffit pas : Chromium télécharge quand même le dictionnaire de la langue du poste
  // (vu : fr-fr-3-0.bdic). Sans aucune langue, il n'en demande aucun. L'adresse en .invalid est une
  // seconde ceinture : même demandé, un dictionnaire ne partirait pas chez Google.
  session.setSpellCheckerEnabled(false);
  session.setSpellCheckerDictionaryDownloadURL(DICTIONNAIRES_NULLE_PART);
  try { session.setSpellCheckerLanguages([]); } catch (e) { /* macOS : le correcteur du système, rien à télécharger */ }
  const dejaNotes = new Set();
  return function refuserSiSortante(details) {
    if (resteSurLePC(details.url)) return false;
    let hote = '?';
    try { hote = new URL(details.url).host; } catch (e) { /* adresse illisible */ }
    if (!dejaNotes.has(hote)) { dejaNotes.add(hote); if (noter) noter(`connexion vers ${hote} refusée : Compta Blonay ne sort pas du PC`); }
    return true;
  };
}

module.exports = { resteSurLePC, couperInternet, DICTIONNAIRES_NULLE_PART };
