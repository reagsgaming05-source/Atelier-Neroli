// Sobriété de l'interface : les marques d'une interface « faite par une IA »
// ne doivent pas revenir, et le style validé (peu de couleurs tirées d'objets
// réels, angles droits, actions en feuille, grands chiffres en condensé,
// listes à filets, ombre longue réservée aux pages, noir assumé) doit tenir.
// Chaque test lit la source (outils/src/) telle qu'elle sera assemblée ; la
// liste complète est dans le README.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = path.join(__dirname, '..', 'src');
const css = fs.readFileSync(path.join(SRC, 'style.css'), 'utf8');
const page = fs.readFileSync(path.join(SRC, 'page.html'), 'utf8');
const marque = fs.readFileSync(path.join(SRC, 'marque.svg'), 'utf8');
const modules = fs.readdirSync(SRC).filter(f => f.endsWith('.js'))
  .map(f => ({ f, s: fs.readFileSync(path.join(SRC, f), 'utf8') }));
const panneau = modules.find(m => m.f === '96-panneau.js').s;
const build = fs.readFileSync(path.join(__dirname, '..', 'build.js'), 'utf8');

// Les règles « sélecteur { déclarations } » de la feuille, commentaires ôtés.
const regles = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map(m => ({ sel: m[1].trim(), decl: m[2] }));
const regle = sel => { const r = regles.find(x => x.sel === sel); assert.ok(r, 'règle ' + sel); return r.decl; };
const valeurs = prop => [...css.matchAll(new RegExp('(?:^|[;{\\s])' + prop + ':\\s*([^;}]+)', 'g'))].map(m => m[1].trim());
const variable = nom => (css.match(new RegExp('--' + nom + ':\\s*([^;]+);')) || [])[1];
// Le thème clair, tel que l'impose le réglage de l'application.
const blocClair = (css.match(/:root\[data-theme="light"\] \{([^}]*)\}/) || [])[1] || '';
const clair = nom => (blocClair.match(new RegExp('--' + nom + ':\\s*([^;]+);')) || [])[1];

test('1. aucune police téléchargée : ni Google Fonts, ni Geist, ni Inter', () => {
  for (const s of [page, css]) assert.doesNotMatch(s, /fonts\.googleapis|fonts\.gstatic|Geist|\bInter\b/);
  assert.match(build, /aucune police en ligne/);
  // La seule police ajoutée vient de la page elle-même.
  assert.doesNotMatch(css, /@font-face[^}]*url\((?!data:)/);
  assert.match(build, /font-src data:;/);
});
test('2. pas de titre en serif décoratif dans l\'interface', () => {
  assert.doesNotMatch(css, /Instrument Serif|Iowan|Georgia/);
  assert.doesNotMatch(css, /var\(--titre\)/);
});
test('3. pas de petites capitales espacées : on serre les titres, on n\'espace jamais', () => {
  assert.doesNotMatch(css, /text-transform:\s*uppercase/);
  for (const v of valeurs('letter-spacing')) {
    assert.ok(v === '0' || /^-\.?\d*\.?\d+em$/.test(v), 'letter-spacing: ' + v);
  }
});
test('4. pas d\'effet de verre dépoli', () => {
  assert.doesNotMatch(css, /backdrop-filter/);
});
test('5. pas de dégradé ni de lueur décorative sur les fonds', () => {
  assert.doesNotMatch(css, /radial-gradient|linear-gradient|conic-gradient/);
});
test('6. plat partout : l\'ombre longue est réservée aux pages du document', () => {
  // La page porte une ombre longue, comme une feuille posée sur la table.
  for (const nom of ['ombre-feuille', 'ombre-vignette']) {
    assert.ok(Math.max(...variable(nom).match(/-?\d+px/g).map(parseFloat)) >= 30, '--' + nom + ' est une ombre longue');
  }
  const PAGE = /\.feuille-vue|\.sheet|\.ed-sheet|\.cmp-page canvas|\.imp-vue canvas/;
  for (const r of regles.filter(x => /box-shadow:/.test(x.decl))) {
    const v = r.decl.match(/box-shadow:\s*([^;]+)/)[1];
    if (/var\(--ombre-(feuille|vignette)\)/.test(v)) { assert.match(r.sel, PAGE, 'ombre longue hors d\'une page : ' + r.sel); continue; }
    if (/var\(--ombre-flottante\)/.test(v)) continue;
    for (const px of (v.match(/-?\d+(\.\d+)?px/g) || [])) assert.ok(Math.abs(parseFloat(px)) <= 6, 'ombre trop large : ' + r.sel + ' ' + v);
  }
  for (const px of variable('ombre-flottante').match(/-?\d+(\.\d+)?px/g)) assert.ok(Math.abs(parseFloat(px)) <= 6, '--ombre-flottante reste courte');
});
test('7. angles droits pour la structure, la feuille pour les actions et elles seules', () => {
  for (const nom of ['rond', 'rond-petit']) assert.equal(variable(nom), '2px', '--' + nom);
  for (const v of valeurs('border-radius')) {
    if (v === '50%' || v === '0' || v.startsWith('var(')) continue;
    for (const px of v.match(/\d+(\.\d+)?px/g) || []) assert.ok(parseFloat(px) <= 2, 'border-radius: ' + v);
  }
  // La feuille : un coin sur deux arrondi, jamais les quatre.
  assert.match(variable('feuille'), /^(\d+)px 0 \1px 0$/);
  const feuilles = regles.filter(r => /var\(--feuille\)/.test(r.decl));
  assert.ok(feuilles.length >= 2, 'le bouton principal et l\'action ouverte sont en feuille');
  for (const r of feuilles) assert.match(r.sel, /\.primary|\.tool\.on/, 'la feuille hors d\'une action : ' + r.sel);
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
  assert.doesNotMatch(css, /box-shadow:[^;]*var\(--foret-ombre\)/);
  // Un liseré net (0 0 0 2px) dessine un contour ; un flou coloré est un halo.
  for (const v of valeurs('box-shadow')) {
    for (const couche of v.split(/,(?![^(]*\))/)) {
      const l = couche.trim().match(/^(inset )?(-?[\d.]+(?:px)?) (-?[\d.]+(?:px)?) ([\d.]+)px (?!-?[\d.]+px)(.*)$/);
      if (l && parseFloat(l[4]) > 0) assert.doesNotMatch(l[5], /--foret|--vert|--a-faire|--rouge|--surligneur|--choisi/, 'halo : ' + v);
    }
  }
});
test('13. la barre de sélection est posée dans la page, sur toute la largeur, pas en pilule flottante', () => {
  const sel = regle('.selbar');
  assert.doesNotMatch(sel, /position:\s*(fixed|absolute)|translateX|border-radius|box-shadow|width:|left:|right:/);
  // Elle prend sa place entre l'espace de travail et la barre d'état : elle
  // ne recouvre ni les pages ni le bouton Exporter.
  const i = page.indexOf('id="selbar"');
  assert.ok(page.indexOf('</main>') < i && i < page.indexOf('id="app-status"'), 'entre l\'espace de travail et la barre d\'état');
  assert.equal(variable('barre'), '#000000', 'noire en thème sombre');
  assert.equal(clair('barre'), '#111111', 'noire en thème clair');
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
test('17. les chiffres : police du système au courant, condensé pour les grands, jamais de chasse fixe', () => {
  assert.equal(variable('chiffre'), 'var(--ui)');
  for (const { s, f } of modules) assert.doesNotMatch(s, /fontFamily = 'var\(--chiffre\)'/, f);
  const grand = variable('grand-chiffre');
  assert.match(grand, /^"Barlow Condensed"/);
  assert.doesNotMatch(grand, /mono|Consolas|Courier/i);
  // Le condensé ne sert qu'aux grands nombres, à côté d'un petit libellé gras.
  const usages = regles.filter(r => /var\(--grand-chiffre\)/.test(r.decl) && !/^:root/.test(r.sel));
  assert.ok(usages.length >= 3, 'la page, le zoom et la sélection sont en grands chiffres');
  for (const r of usages) {
    const t = (r.decl.match(/font-size:\s*(\d+)px/) || [])[1];
    assert.ok(t && +t >= 18, 'condensé trop petit : ' + r.sel);
  }
});
test('18. le message passager n\'a pas de barre de couleur sur le côté', () => {
  assert.doesNotMatch(css, /border-left: 3px/);
  assert.doesNotMatch(css, /border-left-color/);
});
test('19. les icônes d\'outils ne sont pas coloriées une à une', () => {
  assert.doesNotMatch(panneau, /TEINTES_OUTILS|ic\.style\.color/);
});
test('20. tailles de texte en pixels entiers, 11 px au moins', () => {
  for (const v of valeurs('font-size')) {
    const m = v.match(/^(\d+(?:\.\d+)?)px$/);
    if (!m) continue;
    assert.ok(Number.isInteger(+m[1]) && +m[1] >= 11, 'font-size: ' + v);
  }
});
test('21. peu de couleurs, tirées d\'objets réels : le thème clair s\'en tient à la palette', () => {
  // Papier, traits, encre, vert forêt, noir, rouge « à faire », surligneur.
  const PALETTE = ['#FFFFFF', '#F3F3F1', '#DCDCD8', '#EAEAE6', '#000000', '#52524F', '#6F6F6A',
    '#2D5A3D', '#224630', '#111111', '#C9C9C4', '#C8211F', '#F2C94C'];
  const hex = blocClair.match(/#[0-9A-Fa-f]{6}\b/g) || [];
  assert.ok(hex.length >= 15, 'le thème clair est lu');
  for (const h of hex) assert.ok(PALETTE.includes(h.toUpperCase()), 'couleur hors palette : ' + h);
  // Le réglage « clair » et le clair du système donnent la même chose.
  const systeme = (css.match(/:root:not\(\[data-theme="dark"\]\) \{([^}]*)\}/) || [])[1] || '';
  assert.equal(systeme.replace(/\s+/g, ' ').trim(), blocClair.replace(/\s+/g, ' ').trim());
  assert.equal(clair('table'), '#F3F3F1', 'la table est un blanc cassé neutre, sans vert sauge');
  assert.equal(clair('foret'), '#2D5A3D', 'agir : vert forêt');
  assert.equal(clair('a-faire'), '#C8211F', 'ce qui reste à faire : rouge');
  // Ni orange terre cuite, ni ambre, ni le bleu d'avant.
  assert.doesNotMatch(css + marque, /--ambre|--bleu|#B3502C|#E0A33C|#D4322A|#0B5CAD|#4A8AD8/i);
});
test('22. listes à filets : un trait noir de 2 px en haut, un filet fin entre les lignes', () => {
  for (const [liste, ligne] of [['.doc-list', '.doc'], ['.signets', '.signet'], ['.list', '.list-item']]) {
    assert.match(regle(liste), /border-top: 2px solid var\(--texte\)/, liste);
    assert.match(regle(ligne), /border-bottom: 1px solid var\(--trait-fin\)/, ligne);
  }
});
test('23. du noir assumé pour ce qui est choisi', () => {
  assert.equal(clair('choisi'), '#111111');
  for (const sel of ['.vue-mode[aria-pressed="true"]', '.ed-tool[aria-pressed="true"]', '.seg button[aria-pressed="true"]']) {
    assert.match(regle(sel), /background: var\(--choisi\)/, sel);
  }
  // Les boutons secondaires ont une bordure noire de 2 px.
  const second = regles.find(r => r.sel.includes('.dlg-foot .tb-btn:not(.primary)') && /border:/.test(r.decl));
  assert.ok(second, 'les boutons secondaires des fenêtres sont lus');
  assert.match(second.decl, /border: 2px solid var\(--texte\)/);
});
test('24. titres gras et serrés', () => {
  for (const sel of ['.dlg-head h2', '.dz-title', '.brand .name']) {
    const d = regle(sel);
    assert.match(d, /font-weight: 700/, sel);
    assert.match(d, /letter-spacing: -\.0\dem/, sel);
  }
});
test('25. toutes les actions en mots, à gauche : la colonne d\'actions s\'ouvre la première', () => {
  const onglets = [...page.matchAll(/<button class="tab" id="(tab-[a-z]+)"[^>]*aria-selected="(true|false)"[^>]*>([^<]+)<\/button>/g)];
  assert.deepEqual(onglets.map(m => [m[1], m[2], m[3]]),
    [['tab-tools', 'true', 'Actions'], ['tab-docs', 'false', 'Documents'], ['tab-plan', 'false', 'Plan']]);
  assert.match(page, /<div class="pane" id="pane-tools" role="tabpanel" aria-labelledby="tab-tools">/);
  assert.match(page, /<div class="pane" id="pane-docs" role="tabpanel" aria-labelledby="tab-docs" hidden>/);
  // Chaque action a un nom en mots et un identifiant à elle.
  const ids = [...panneau.matchAll(/\{ id: '([a-z-]+)', name: '([^']+)'/g)];
  assert.ok(ids.length >= 25, 'la colonne porte toutes les actions : ' + ids.length);
  assert.equal(new Set(ids.map(m => m[1])).size, ids.length, 'deux actions ne partagent pas un identifiant');
  for (const m of ids) assert.match(m[2], /^[A-ZÉÈ][a-zéèêàâçîôûù ,'-]+$/, 'un nom en mots : ' + m[2]);
  // Exporter est au bas de la colonne, sous le nom du fichier, pas dans la barre du haut.
  const toolbar = page.slice(page.indexOf('<header class="toolbar"'), page.indexOf('</header>'));
  assert.doesNotMatch(toolbar, /id="btn-export"|id="filename"/);
  const envoi = page.slice(page.indexOf('<div class="envoi"'), page.indexOf('</aside>'));
  assert.ok(envoi.indexOf('id="filename"') > 0 && envoi.indexOf('id="filename"') < envoi.indexOf('id="btn-export"'));
});
test('26. la marque est au vert forêt de l\'application', () => {
  assert.match(marque, /<rect width="26" height="26" rx="\d" fill="#2D5A3D"\/>/);
  assert.equal(clair('foret'), '#2D5A3D');
});
