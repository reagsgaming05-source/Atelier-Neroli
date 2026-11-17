// Correction fidèle d'un scan : les calculs qui découpent les lettres, placent
// la correction et effacent l'ancien mot. Testés sur de petites images
// fabriquées ici, sans navigateur.
const test = require('node:test');
const assert = require('node:assert/strict');
const { extraire } = require('./aide');
const S = extraire('  // ---- Clonage : calculs purs', '  // ---- Clonage : fin des calculs purs',
  '{ scanMasque, scanColonnes, scanLettres, scanLettresSures, scanBase, scanHauteurX, scanEpaisseur, scanEcart, scanPlan, scanPoser, scanEffacer }');

// Une image de w × h pixels, blanche, et de quoi y poser des blocs d'encre.
function image(w, h) {
  const d = new Uint8ClampedArray(w * h * 4).fill(255);
  return {
    w, h, d,
    bloc(x0, y0, x1, y1, v) {
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const i = (y * w + x) * 4; d[i] = d[i + 1] = d[i + 2] = v == null ? 20 : v;
      }
    },
  };
}
const BLANC = [255, 255, 255], NOIR = [20, 20, 20];

test('le masque d\'encre retient l\'encre et laisse le papier', () => {
  const im = image(4, 1);
  im.bloc(1, 0, 1, 0, 20);   // encre
  im.bloc(2, 0, 2, 0, 240);  // grain du papier
  const m = S.scanMasque(im.d, 4, 1, BLANC, NOIR);
  assert.deepEqual(Array.from(m), [0, 1, 0, 0]);
});

test('une colonne vide sépare deux lettres, une poussière ne fait pas une lettre', () => {
  const im = image(30, 12);
  im.bloc(2, 2, 6, 10);   // une lettre
  im.bloc(9, 2, 13, 10);  // une autre
  im.bloc(20, 1, 20, 1);  // une poussière
  const m = S.scanMasque(im.d, 30, 12, BLANC, NOIR);
  const segs = S.scanColonnes(m, 30, 0, 29, 0, 11, 4);
  assert.deepEqual(segs.map(s => [s.a, s.b, s.haut, s.bas]), [[2, 6, 2, 10], [9, 13, 2, 10]]);
});

test('un mot sert de modèle seulement si chaque lettre a son bloc', () => {
  const segs = [{ a: 0, b: 4, haut: 0, bas: 9 }, { a: 6, b: 9, haut: 3, bas: 9 }];
  assert.equal(S.scanLettres('abc', segs), null, 'deux blocs pour trois lettres : lettres soudées');
  assert.deepEqual(S.scanLettres('ab', segs).map(l => l.c + l.a), ['a0', 'b6']);
});

test('dans un mot aux lettres soudées, les lettres sûres des deux bouts restent utilisables', () => {
  // « oure » : le r et le e sont soudés en un seul bloc ; o, u se lisent.
  const largeur = c => ({ o: 10, u: 10, r: 6, e: 10 })[c];
  const segs = [{ a: 0, b: 9 }, { a: 12, b: 21 }, { a: 24, b: 41 }];
  const sures = S.scanLettresSures('oure', segs, largeur);
  assert.deepEqual(sures.map(l => (l ? l.c : null)), ['o', 'u', null, null]);
});

test('la ligne de base ignore les jambages et la hauteur d\'x les hampes', () => {
  const lettres = [
    { c: 'p', haut: 10, bas: 30 }, { c: 'a', haut: 10, bas: 22 }, { c: 'd', haut: 0, bas: 22 },
    { c: 'o', haut: 9, bas: 23 }, { c: 'n', haut: 10, bas: 22 },
  ];
  const base = S.scanBase(lettres);
  assert.equal(base, 23);
  assert.equal(S.scanHauteurX(lettres, base), 13);
});

test('le trait se mesure sur les jambes des lettres, pas sur les barres', () => {
  // Deux jambes de 3 px et une barre horizontale de 15 px sur la même rangée.
  const w = 40;
  const m = new Uint8Array(w * 3);
  const pose = (x0, x1, y) => { for (let x = x0; x <= x1; x++) m[y * w + x] = 1; };
  [0, 1, 2].forEach(y => { pose(2, 4, y); pose(10, 12, y); });
  pose(20, 34, 1);
  assert.equal(S.scanEpaisseur(m, w, 0, w - 1, [0, 1, 2]), 3);
});

test('l\'écart entre deux textes est le passage entre le début et la fin communs', () => {
  assert.deepEqual(S.scanEcart('Madame Jean', 'Monsieur Jean'), { debut: 1, finAvant: 6, finApres: 8 });
  assert.deepEqual(S.scanEcart('abc', 'abc'), { debut: 3, finAvant: 3, finApres: 3 });
});

// Une police d'essai : chaque lettre avance de 10 px, son encre commence à 1 px.
const mesure = s => s.length * 10;
const gauche = () => 1;
// « Madame Jean » posé sur la bande : lettres découpées, encre à pen + 1.
function ligne(texte, depart) {
  const mots = [];
  let i = 0;
  texte.split(' ').forEach(t => {
    const x = depart + i * 10;
    mots.push({ i, t, x0: x + 1, x1: x + t.length * 10 - 2,
      lettres: Array.from(t).map((c, n) => ({ c, a: x + n * 10 + 1, b: x + n * 10 + 8 })) });
    i += t.length + 1;
  });
  return mots;
}

test('le plan garde le début intact et glisse la suite de la différence de longueur', () => {
  const plan = S.scanPlan(ligne('Madame Jean', 100), 'Madame Jean', 'Monsieur Jean', mesure, gauche);
  assert.equal(plan.r, 'onsieur ', 'seules les lettres changées sont reprises, le M reste');
  assert.equal(plan.effaceDe, 110, 'on efface à partir du a');
  assert.equal(plan.queueDe, 171, 'la suite commence au J');
  assert.equal(plan.decalage, 20, 'Monsieur a deux lettres de plus que Madame');
  assert.deepEqual(plan.glyphes.map(g => g.c + g.x), ['o111', 'n121', 's131', 'i141', 'e151', 'u161', 'r171']);
});

test('un mot mal découpé est repris en entier', () => {
  const mots = ligne('Madame Jean', 100);
  mots[0].lettres = null;
  mots[0].x0 = 101;
  const plan = S.scanPlan(mots, 'Madame Jean', 'Monsieur Jean', mesure, gauche);
  assert.equal(plan.r, 'Monsieur ');
  assert.equal(plan.effaceDe, 100);
  assert.equal(plan.glyphes[0].c + plan.glyphes[0].x, 'M101');
});

test('une correction qui ajoute un retour à la ligne ne se fait pas sur le scan', () => {
  const plan = S.scanPlan(ligne('Madame Jean', 100), 'Madame Jean', 'Madame\nJean', mesure, gauche);
  assert.ok(plan.raison);
});

test('poser une lettre ajoute son encre sans emporter son papier', () => {
  const dest = image(6, 1), src = image(6, 1);
  dest.bloc(0, 0, 0, 0, 30);    // de l'encre déjà là
  src.bloc(0, 0, 1, 0, 250);    // papier un peu gris dans le modèle
  src.bloc(2, 0, 2, 0, 10);     // encre du modèle
  S.scanPoser(dest.d, 6, 1, src.d, 6, 0, 0, 0, 0, 3, 1, false);
  assert.deepEqual([0, 1, 2].map(x => dest.d[x * 4]), [30, 250, 10]);
});

test('l\'effacement prend la lettre et son halo, mais pas le papier plus loin', () => {
  const w = 30, h = 10;
  const im = image(w, h);
  im.bloc(5, 2, 8, 7, 20);      // la lettre
  im.bloc(9, 2, 9, 7, 200);     // son halo lissé, à peine teinté
  im.bloc(20, 5, 20, 5, 200);   // une tache du papier, loin
  const out = new Uint8ClampedArray(im.d);
  const fort = S.scanMasque(im.d, w, h, BLANC, NOIR);
  const faible = S.scanMasque(im.d, w, h, BLANC, NOIR, 0.08);
  S.scanEffacer(out, { w, h }, fort, faible, 0, w - 1, 0, h - 1, BLANC, 2);
  assert.equal(out[(4 * w + 6) * 4], 255, 'la lettre est effacée');
  assert.equal(out[(4 * w + 9) * 4], 255, 'son halo aussi');
  assert.equal(out[(5 * w + 20) * 4], 200, 'le grain du papier reste');
});
