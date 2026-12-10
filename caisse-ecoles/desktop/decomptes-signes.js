'use strict';
/*
 * Les décomptes signés qui attendent dans les deux dossiers « à faire » (camps, courses d'école ;
 * voir rangement.js) : la fiche DECOMPTE signée, suivie du dossier de l'enseignant·e, revenue du
 * copieur et jointe à sa pièce. C'est exactement ce que Décompte DGEO lit : la page de Décompte DGEO les
 * montre (dgeo-signes.js), prêts à être analysés d'un clic, sans aller chercher le fichier.
 *
 * Ces dossiers sont sur le serveur (choisis par la personne, ou dans les données de la caisse) :
 * les mêmes pour tous les postes. Ce module ne fait que lire, et seulement là : un nom venu de la
 * page ne désigne jamais un fichier ailleurs.
 *
 * `dossiers` : { Camp: <dossier>, "Course d'école": <dossier> }.
 */
const fs = require('fs');
const path = require('path');

/** Les deux sous-dossiers du bac, et le type d'activité que Décompte DGEO attend pour chacun. */
const GENRES = { Camp: 'camp', "Course d'école": 'course' };

// Un nom de fichier simple, en .pdf : ni dossier, ni remontée, ni caractère refusé par Windows.
// eslint-disable-next-line no-control-regex
const nomPropre = (nom) => typeof nom === 'string' && nom.length <= 200 && /\.pdf$/i.test(nom) && !/[\\/:*?"<>|\u0000-\u001f]/.test(nom) && !/^\./.test(nom);
const genreConnu = (genre) => typeof genre === 'string' && Object.prototype.hasOwnProperty.call(GENRES, genre);

/** Les scans du bac, par n° (le nom commence par le n° de la pièce, sur trois chiffres). */
function lister(dossiers) {
  const out = [];
  for (const genre of Object.keys(GENRES)) {
    const dir = dossiers && dossiers[genre];
    if (!dir) continue;
    let noms = [];
    try { noms = fs.readdirSync(dir); } catch (e) { continue; } // pas encore de bac : rien à faire
    for (const nom of noms) {
      if (!nomPropre(nom)) continue;
      let st;
      // lstat : un lien nommé « x.pdf » ferait lire un fichier d'ailleurs
      try { st = fs.lstatSync(path.join(dir, nom)); } catch (e) { continue; }
      if (!st.isFile()) continue;
      out.push({ genre, type: GENRES[genre], nom, taille: st.size, modifie: st.mtime.toISOString() });
    }
  }
  return out.sort((a, b) => a.nom.localeCompare(b.nom, 'fr', { numeric: true }));
}

/** Le chemin du scan désigné, s'il est bien dans le bac ; sinon null. */
function chemin(dossiers, genre, nom) {
  if (!genreConnu(genre) || !nomPropre(nom) || !dossiers || !dossiers[genre]) return null;
  const dir = path.resolve(dossiers[genre]);
  const f = path.join(dir, nom);
  if (path.dirname(f) !== dir) return null;
  try { return fs.lstatSync(f).isFile() ? f : null; } catch (e) { return null; }
}

module.exports = { GENRES, lister, chemin };
