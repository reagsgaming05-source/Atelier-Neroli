/*
 * Où vivent les données de la caisse.
 *
 * Par défaut, dans le dossier « data » à côté de l'exécutable. Un fichier « donnees.txt » posé à
 * côté de l'exécutable peut les envoyer ailleurs — sur le serveur, typiquement :
 *
 *     \\SERVEUR\Partage\ComptaBlonay-donnees
 *
 * C'est la façon de partager une caisse entre plusieurs postes. Le programme, lui, tourne toujours
 * depuis le poste : ouvert depuis le serveur, il s'y recopie d'abord (voir copie-locale.js), et
 * lit alors ce fichier — ou, sans lui, la caisse du dossier « data » — sur le serveur.
 *
 * Ne partent que les données de la caisse. Le profil interne de Chromium (caches, stockage local,
 * verrou d'instance unique) reste sur le poste : il verrouille ses fichiers, et deux PC sur le
 * même profil se bloqueraient l'un l'autre au démarrage.
 */
'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const FICHIER = 'donnees.txt';

/** Ce que la caisse écrit elle-même, et qui part donc avec les données. */
const DOSSIERS = ['caisse', 'Scans', 'Décomptes'];

/**
 * Le dossier des données demandé, ou null. La variable d'environnement COMPTA_DONNEES passe
 * avant le fichier (pratique pour un déploiement par l'informatique, et pour les tests).
 *
 * Le fichier se tape à la main dans le Bloc-notes : on tolère ce que le Bloc-notes et
 * l'explorateur y mettent — la marque d'ordre des octets, les guillemets de « Copier en tant que
 * chemin d'accès », des lignes de commentaire commençant par #.
 */
function lireEmplacement(dossierReglage, env) {
  const e = env && env.COMPTA_DONNEES ? String(env.COMPTA_DONNEES).trim() : '';
  if (e) return { chemin: path.resolve(dossierReglage, e), source: 'COMPTA_DONNEES' };
  let texte;
  try { texte = fs.readFileSync(path.join(dossierReglage, FICHIER), 'utf8'); } catch (err) { return null; }
  const ligne = texte.replace(/^\uFEFF/, '').split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith('#'));
  if (!ligne) return null;
  const chemin = ligne.replace(/^"(.*)"$/, '$1').trim();
  return chemin ? { chemin: path.resolve(dossierReglage, chemin), source: FICHIER } : null;
}

/**
 * Une adresse où la caisse ne s'ouvre jamais, quoi que dise « donnees.txt » :
 *  - un périphérique ou un canal de Windows (« \\.\… », « \\?\… ») : ce n'est pas un dossier ;
 *  - un serveur écrit « nom@SSL », « nom@8080 »… : Windows y va par le WEB (WebDAV), c'est-à-dire
 *    possiblement hors de l'établissement, en présentant l'identité de la personne. Les données de
 *    la caisse vivent sur un dossier partagé ordinaire (« \\SERVEUR\Partage\… ») ou sur un disque.
 * Rend la raison du refus (une phrase), ou '' si l'adresse est admise.
 */
function adresseRefusee(chemin, win) {
  const c = String(chemin == null ? '' : chemin);
  if (!win) return '';
  const d = c.replace(/\//g, '\\');
  if (/^\\\\[?.]\\/.test(d)) return 'cette adresse désigne un périphérique de Windows, pas un dossier';
  const m = /^\\\\([^\\]+)/.exec(d);
  if (m && m[1].includes('@')) return `« ${m[1]} » désigne un serveur joint par le web (WebDAV) : la caisse ne s'ouvre que sur un dossier partagé ordinaire ou un disque`;
  return '';
}

/**
 * Le dossier est-il utilisable : existe-t-il, ou peut-on le créer, et peut-on y écrire ?
 *
 * On ne se fie pas aux droits annoncés : on écrit vraiment un petit fichier, puis on l'efface.
 * Un partage en lecture seule répond « accessible » à toutes les questions sauf celle-là.
 *
 * Un serveur éteint fait attendre Windows une demi-minute avant de répondre : passé le délai, on
 * dit « injoignable » plutôt que de laisser l'application muette.
 */
async function verifierDossier(chemin, delaiMs) {
  const refus = adresseRefusee(chemin, process.platform === 'win32');
  if (refus) return { ok: false, raison: refus };
  const essai = (async () => {
    await fsp.mkdir(chemin, { recursive: true });
    const f = path.join(chemin, `.essai-ecriture-${process.pid}-${Date.now()}.tmp`);
    await fsp.writeFile(f, 'ok');
    await fsp.unlink(f);
    return { ok: true };
  })().catch((e) => ({ ok: false, raison: `${(e && e.code) || ''} ${(e && e.message) || e}`.trim() }));
  let minuteur;
  const attente = new Promise((resolve) => {
    minuteur = setTimeout(() => resolve({ ok: false, raison: `pas de réponse en ${Math.round((delaiMs || 15000) / 1000)} s (serveur éteint, ou PC hors du réseau ?)` }), delaiMs || 15000);
  });
  try { return await Promise.race([essai, attente]); } finally { clearTimeout(minuteur); }
}

/** Écrit « donnees.txt » (ou l'efface quand `chemin` est vide : retour aux données du PC). */
function ecrireEmplacement(dossierReglage, chemin) {
  const f = path.join(dossierReglage, FICHIER);
  if (!chemin) {
    try { fs.unlinkSync(f); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    return f;
  }
  fs.writeFileSync(f, [
    '# Compta Blonay : où sont les journaux, les justificatifs et les scans.',
    '# Effacez ce fichier pour revenir aux données de ce PC (dossier « data » à côté du programme).',
    chemin,
    '',
  ].join('\r\n'), 'utf8');
  return f;
}

/** Les années qui ont un registre dans ce dossier de données, dans l'ordre. */
function anneesDe(dossier) {
  const racine = path.join(dossier, 'caisse');
  try {
    return fs.readdirSync(racine).filter((d) => /^\d{4}$/.test(d) && fs.existsSync(path.join(racine, d, 'registre.json'))).map(Number).sort();
  } catch (e) { return []; }
}

/**
 * Ce dossier contient-il une caisse EN USAGE : une pièce, un comptage ou un justificatif ?
 * Un dossier « caisse » où il n'y a rien vient d'un « Partir de zéro » (l'application y a écrit
 * un registre vide) : il ne doit pas fermer pour toujours la porte à « Emporter ». Un registre
 * illisible compte comme en usage : dans le doute, on n'écrase rien.
 */
function caisseEnUsage(dossier) {
  const racine = path.join(dossier, 'caisse');
  for (const annee of fs.existsSync(racine) ? fs.readdirSync(racine).filter((d) => /^\d{4}$/.test(d)) : []) {
    const f = path.join(racine, annee, 'registre.json');
    if (fs.existsSync(f)) {
      let reg;
      try { reg = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return true; }
      if (!reg || typeof reg !== 'object') return true;
      if ((Array.isArray(reg.pieces) && reg.pieces.length) || (Array.isArray(reg.comptages) && reg.comptages.length)) return true;
    }
    // un justificatif sans pièce qui le porte : on ne sait pas d'où il vient, on n'y touche pas
    const pieces = path.join(racine, annee, 'pieces');
    try {
      if (fs.readdirSync(pieces).some((p) => { try { return fs.readdirSync(path.join(pieces, p)).length > 0; } catch (e) { return true; } })) return true;
    } catch (e) { /* pas de justificatifs */ }
  }
  return false;
}

/**
 * Emporte les données de ce poste dans le nouveau dossier — mais seulement s'il n'a pas encore de
 * caisse en usage. Une caisse qui a des pièces est celle des collègues : y copier par-dessus
 * mélangerait deux registres. Les données de ce poste, elles, restent où elles sont.
 *
 * Une caisse vide sur place (après « Partir de zéro ») est remplacée par celle de ce poste : sans
 * écraser, ses registres sans pièce restaient et cachaient les vrais.
 *
 * Les scans « en cours de lecture » (Scans\.encours) ne suivent pas : un autre poste les
 * reprendrait pour une lecture interrompue, et le même scan entrerait deux fois.
 */
async function copierSiVide(de, vers) {
  if (path.resolve(de) === path.resolve(vers)) return { copie: false, raison: 'même dossier' };
  if (caisseEnUsage(vers)) return { copie: false, raison: 'le dossier contient déjà une caisse' };
  if (!fs.existsSync(path.join(de, 'caisse'))) return { copie: false, raison: 'rien à emporter' };
  const caisseVideSurPlace = fs.existsSync(path.join(vers, 'caisse'));
  const dossiers = [];
  for (const d of DOSSIERS) {
    const src = path.join(de, d);
    if (!fs.existsSync(src)) continue;
    await fsp.cp(src, path.join(vers, d), {
      recursive: true,
      force: d === 'caisse' && caisseVideSurPlace,
      errorOnExist: false,
      filter: (s) => !s.split(/[\\/]/).includes('.encours'),
    });
    dossiers.push(d);
  }
  return { copie: true, dossiers, annees: anneesDe(de) };
}

/** Ce qui a été emporté, en une phrase : « les registres 2025 et 2026 (avec leurs justificatifs), les scans du copieur ». */
function resumeCopie(copie) {
  if (!copie || !copie.copie) return '';
  const et = (l) => (l.length > 1 ? `${l.slice(0, -1).join(', ')} et ${l[l.length - 1]}` : l[0] || '');
  const a = copie.annees || [];
  const parts = [];
  if (copie.dossiers.includes('caisse')) parts.push(`${a.length > 1 ? 'les journaux' : 'le journal'}${a.length ? ` ${et(a.map(String))}` : ''} (avec ${a.length > 1 ? 'leurs' : 'ses'} justificatifs)`);
  if (copie.dossiers.includes('Scans')) parts.push('les scans du copieur');
  if (copie.dossiers.includes('Décomptes')) parts.push('les décomptes');
  return et(parts);
}

module.exports = { FICHIER, DOSSIERS, lireEmplacement, adresseRefusee, verifierDossier, ecrireEmplacement, copierSiVide, caisseEnUsage, anneesDe, resumeCopie };
