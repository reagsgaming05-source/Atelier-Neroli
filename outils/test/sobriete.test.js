// Sobriété de l'interface : les vingt marques d'une interface « faite par une
// IA » ne doivent pas revenir. Chaque test lit la source (outils/src/) telle
// qu'elle sera assemblée ; la liste complète est dans le README.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = path.join(__dirname, '..', 'src');
const css = fs.readFileSync(path.join(SRC, 'style.css'), 'utf8');
const page = fs.readFileSync(path.join(SRC, 'page.html'), 'utf8');
const modules = fs.readdirSync(SRC).filter(f => f.endsWith('.js'))
  .map(f => ({ f, s: fs.readFileSync(path.join(SRC, f), 'utf8') }));
const build = fs.readFileSync(path.join(__dirname, '..', 'build.js'), 'utf8');

// Les règles « sélecteur { déclarations } » de la feuille, commentaires ôtés.
const regles = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map(m => ({ sel: m[1].trim(), decl: m[2] }));
const valeurs = prop => [...css.matchAll(new RegExp('(?:^|[;{\\s])' + prop + ':\\s*([^;}]+)', 'g'))].map(m => m[1].trim());
const variable = nom => (css.match(new RegExp('--' + nom + ':\\s*([^;]+);')) || [])[1];

test('1. aucune police téléchargée : ni Google Fonts, ni Geist, ni Inter', () => {
  for (const s of [page, css]) assert.doesNotMatch(s, /fonts\.googleapis|fonts\.gstatic|Geist|\bInter\b/);
  assert.match(build, /aucune police en ligne/);
});
test('2. pas de titre en serif décoratif dans l\'interface', () => {
  assert.doesNotMatch(css, /Instrument Serif|Iowan|Georgia/);
  assert.doesNotMatch(css, /var\(--titre\)/);
});
test('3. pas de petites capitales espacées', () => {
  assert.doesNotMatch(css, /text-transform:\s*uppercase/);
  for (const v of valeurs('letter-spacing')) assert.equal(v, '0', 'letter-spacing: ' + v);
});
test('4. pas d\'effet de verre dépoli', () => {
  assert.doesNotMatch(css, /backdrop-filter/);
});
test('5. pas de dégradé ni de lueur décorative sur les fonds', () => {
  assert.doesNotMatch(css, /radial-gradient|linear-gradient|conic-gradient/);
});
test('6. ombres courtes, une couche : pas d\'éléments qui « flottent »', () => {
  const ombres = valeurs('box-shadow').concat(['ombre-feuille', 'ombre-levee', 'ombre-flottante'].map(variable));
  for (const o of ombres) {
    for (const px of (o.match(/-?\d+(\.\d+)?px/g) || [])) assert.ok(Math.abs(parseFloat(px)) <= 6, 'ombre trop large : ' + o);
  }
});
test('7. angles de 6 px au plus (le rond seulement pour la roue d\'attente et les pastilles)', () => {
  for (const v of valeurs('border-radius').concat([variable('rond'), variable('rond-petit')])) {
    if (v === '50%' || v.startsWith('var(')) continue;
    for (const px of v.match(/\d+(\.\d+)?px/g) || []) assert.ok(parseFloat(px) <= 6, 'border-radius: ' + v);
  }
});
test('8. pas de pastille teintée ni de point lumineux à halo', () => {
  const pastilles = regles.filter(r => /\.badge|\.dot\b/.test(r.sel));
  assert.ok(pastilles.length >= 2);
  for (const r of pastilles) assert.doesNotMatch(r.decl, /color-mix|box-shadow|border-radius: 50%/, r.sel);
});
test('9. une seule animation : la roue d\'attente', () => {
  const noms = [...css.matchAll(/@keyframes\s+([\w-]+)/g)].map(m => m[1]);
  assert.deepEqual(noms, ['tourne']);
  assert.doesNotMatch(variable('elan'), /cubic-bezier/);
  for (const { s, f } of modules) assert.doesNotMatch(s, /animationDelay/, f);
});
test('10. rien ne saute ni ne grossit au survol ou au clic', () => {
  for (const r of regles) {
    if (/:hover|:active/.test(r.sel)) assert.doesNotMatch(r.decl, /transform/, r.sel);
  }
});
test('11. le logo ne « respire » pas pendant le chargement', () => {
  const boot = regles.filter(r => /\.boot/.test(r.sel)).map(r => r.decl).join(';');
  assert.doesNotMatch(boot, /animation/);
});
test('12. pas de halo coloré autour des boutons ni des champs', () => {
  assert.doesNotMatch(css, /box-shadow:[^;]*var\(--bleu-ombre\)/);
  // Un liseré net (0 0 0 2px) dessine un contour ; un flou coloré est un halo.
  for (const v of valeurs('box-shadow')) {
    for (const couche of v.split(/,(?![^(]*\))/)) {
      const l = couche.trim().match(/^(inset )?(-?[\d.]+(?:px)?) (-?[\d.]+(?:px)?) ([\d.]+)px (?!-?[\d.]+px)(.*)$/);
      if (l && parseFloat(l[4]) > 0) assert.doesNotMatch(l[5], /--bleu|--vert|--ambre|--rouge/, 'halo : ' + v);
    }
  }
});
test('13. la barre de sélection est posée sur toute la largeur, pas en pilule flottante', () => {
  const sel = regles.find(r => r.sel === '.selbar').decl;
  assert.match(sel, /left: 0; right: 0/);
  assert.doesNotMatch(sel, /translateX|border-radius|box-shadow/);
});
test('14. l\'écran vide n\'a ni illustration de feuilles en éventail ni grand titre accrocheur', () => {
  assert.doesNotMatch(page + css, /dz-art/);
  assert.match(page, /<p class="dz-title">Aucun document ouvert<\/p>/);
});
test('15. pas de texte publicitaire : pas d\'énumération de verbes à l\'impératif', () => {
  assert.doesNotMatch(page, /Réorganisez, retirez, pivotez/);
  assert.doesNotMatch(page, /Déposez vos PDF ici/);
});
test('16. aucun emoji dans l\'interface', () => {
  const emoji = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{26FF}\u{2B00}-\u{2BFF}\u{2728}\u{2B50}]/u;
  assert.doesNotMatch(page, emoji);
  for (const { s, f } of modules) assert.doesNotMatch(s, emoji, f);
});
test('17. pas de police à chasse fixe pour les chiffres et les noms de fichiers', () => {
  assert.equal(variable('chiffre'), 'var(--ui)');
  for (const { s, f } of modules) assert.doesNotMatch(s, /fontFamily = 'var\(--chiffre\)'/, f);
});
test('18. le message passager n\'a pas de barre de couleur sur le côté', () => {
  assert.doesNotMatch(css, /border-left: 3px/);
  assert.doesNotMatch(css, /border-left-color/);
});
test('19. les icônes d\'outils ne sont pas coloriées une à une', () => {
  const panneau = modules.find(m => m.f === '96-panneau.js').s;
  assert.doesNotMatch(panneau, /TEINTES_OUTILS|ic\.style\.color/);
});
test('20. tailles de texte en pixels entiers, 11 px au moins', () => {
  for (const v of valeurs('font-size')) {
    const m = v.match(/^(\d+(?:\.\d+)?)px$/);
    if (!m) continue;
    assert.ok(Number.isInteger(+m[1]) && +m[1] >= 11, 'font-size: ' + v);
  }
});
