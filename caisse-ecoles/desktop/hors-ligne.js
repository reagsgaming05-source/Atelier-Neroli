'use strict';
/*
 * Compta Blonay ne parle qu'au PC lui-même.
 *
 * L'application n'ouvre aucune connexion de son propre chef (pas de mise à jour automatique, pas
 * de statistiques, polices et moteurs embarqués). Chromium, lui, sort tout seul sur Internet
 * s'il le peut : le correcteur d'orthographe allait chercher son dictionnaire français chez
 * Google au premier lancement (redirector.gvt1.com), alors qu'aucune page ne s'en servait. Et une
 * page pourrait demander une adresse si un document piégé arrivait à y glisser un lien.
 *
 * Trois gardes, chacune suffisante si une autre cédait :
 *   1. les commutateurs de Chromium, avant même que l'application soit prête : un mandataire qui
 *      n'existe pas pour tout ce qui n'est pas ce PC, aucune résolution de nom, services de fond
 *      éteints ;
 *   2. posés avant la première fenêtre : le correcteur d'orthographe éteint, sans aucune langue,
 *      l'adresse de ses dictionnaires ne menant nulle part ; et un filtre sur chaque requête des
 *      fenêtres — ce qui quitterait le PC est refusé et noté dans le fichier de suivi ;
 *   3. aucun lien n'est confié au navigateur du poste (aucune page n'en a : seul un document
 *      piégé s'en servirait), aucune navigation ne quitte les pages, et aucune permission
 *      (caméra, micro, position…) n'est accordée.
 *
 * Ce module décide ; main.js applique. Il s'éprouve sans Electron (test/hors-ligne.test.js), et
 * le test de fumée relit le journal réseau de Chromium à chaque version (journal-reseau.js).
 */

/** Les commutateurs à poser avant que l'application soit prête : [nom, valeur ou undefined]. */
const COMMUTATEURS = [
  // tout ce qui n'est pas ce PC part vers un mandataire qui n'existe pas (port 9, « discard »)
  ['proxy-server', '127.0.0.1:9'],
  ['proxy-bypass-list', '127.0.0.1;localhost'],
  // aucun nom ne se résout : même une requête qui échapperait au reste ne trouve personne
  ['host-resolver-rules', 'MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost'],
  ['disable-background-networking'],
  ['disable-component-update'],
  ['disable-domain-reliability'],
  ['disable-sync'],
  ['no-pings'],
  ['disable-features', 'OptimizationHints,MediaRouter,NetworkTimeServiceQuerying,InterestFeedContentSuggestions,AutofillServerCommunication,CertificateTransparencyComponentUpdater'],
];
/*
 * Ce qui reste, et qu'aucun réglage n'enlève : la question de la route IPv6. Avant d'ouvrir une
 * connexion — même vers ce PC —, Chromium demande au système s'il dispose d'une route IPv6, en
 * « connectant » une prise UDP à une adresse témoin de Google (2001:4860:4860::8888). Connecter
 * une prise UDP n'envoie rien : c'est une question posée à Windows, pas un paquet. Essayés sur
 * Windows, sans effet : EnableIPv6ReachabilityOverride, puis HappyEyeballsV2/V3 éteints (la sonde
 * vient du résolveur lui-même, quelle que soit la tâche de connexion). On ne laisse donc pas de
 * commutateur inutile ; le test de fumée, lui, vérifie à chaque version que cette prise n'a rien
 * envoyé ni reçu (« route seulement interrogée, aucun octet envoyé ») et échoue au premier octet.
 */

// Domaine en .invalid : n'existe nulle part (RFC 2606).
const DICTIONNAIRES_NULLE_PART = 'http://dictionnaires.compta-blonay.invalid/';

// données en mémoire et pages internes de Chromium (la visionneuse PDF, les pages d'erreur)
const SCHEMAS_LOCAUX = new Set(['data:', 'blob:', 'about:', 'devtools:', 'chrome:', 'chrome-extension:', 'chrome-error:']);
const HOTES_LOCAUX = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/**
 * Vrai si l'adresse reste sur ce PC. Une adresse illisible est traitée comme sortante.
 *  - les données en mémoire et les pages internes de Chromium ;
 *  - un fichier de CE PC : « file://serveur/partage/… » ferait ouvrir à Windows une session sur
 *    le serveur nommé — n'importe lequel — et lui présenterait l'identité de la personne ;
 *  - les serveurs locaux : Décompte DGEO et sa passerelle, qui n'écoutent que 127.0.0.1.
 */
function resteSurLePC(url) {
  let u;
  try { u = new URL(String(url)); } catch (e) { return false; }
  if (SCHEMAS_LOCAUX.has(u.protocol)) return true;
  if (u.protocol === 'file:') return u.host === '';
  return HOTES_LOCAUX.has(u.hostname.toLowerCase());
}

/** L'origine d'une adresse refusée, pour le fichier de suivi (jamais l'adresse entière). */
function origineDe(url) {
  try { const u = new URL(String(url)); return u.protocol === 'file:' ? `file://${u.host}` : `${u.protocol}//${u.host}`; } catch (e) { return 'adresse illisible'; }
}

/**
 * Pose le correcteur éteint sur une session Electron. `noter` reçoit une ligne pour le fichier de
 * suivi. Renvoie la fonction à appeler depuis le seul onBeforeRequest de la session (Electron n'en
 * garde qu'un par session : la passerelle DGEO s'y greffe).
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
    const hote = origineDe(details.url).replace(/^https?:\/\//, '') || '?';
    // une ligne par adresse, pas une par requête — et pas sans fin si une page en invente mille
    if (!dejaNotes.has(hote) && dejaNotes.size < 200) { dejaNotes.add(hote); if (noter) noter(`connexion vers ${hote} refusée : Compta Blonay ne sort pas du PC`); }
    return true;
  };
}

/** Les seules permissions accordées, et seulement à la page de Caisse écoles. */
const PERMISSIONS = new Set([
  'clipboard-sanitized-write', // « Copier l'adresse » du dossier du copieur
  'fileSystem', // « Enregistrer sous… » : le fichier que la personne vient de choisir
]);
const permissionAccordee = (permission, estLaCaisse) => !!estLaCaisse && PERMISSIONS.has(String(permission));

module.exports = { COMMUTATEURS, DICTIONNAIRES_NULLE_PART, resteSurLePC, origineDe, couperInternet, permissionAccordee };
