// Copie l'application autonome construite (dist/Caisse-ecoles.html, version publique sans noms)
// dans desktop/app/, d'où Electron la charge.
const fs = require('fs');
const path = require('path');
const src = path.join(__dirname, '..', 'dist', 'Caisse-ecoles.html');
if (!fs.existsSync(src)) {
  console.error('dist/Caisse-ecoles.html introuvable : lancez d\'abord `npm run build:public` dans caisse-ecoles/');
  process.exit(1);
}
const html = fs.readFileSync(src, 'utf8');
if (/root\.CaisseVocabNoms\s*=/.test(html)) {
  console.error('dist/Caisse-ecoles.html contient les noms de personnes : construisez avec `npm run build:public` avant d\'empaqueter.');
  process.exit(1);
}
fs.mkdirSync(path.join(__dirname, 'app'), { recursive: true });
fs.copyFileSync(src, path.join(__dirname, 'app', 'Caisse-ecoles.html'));
console.log(`OK -> desktop/app/Caisse-ecoles.html (${(html.length / 1024 / 1024).toFixed(2)} Mo)`);
// Polices IBM Plex (SIL OFL) pour la barre du haut et le thème injecté dans Décompte DGEO
const polices = [
  ['@fontsource-variable/ibm-plex-sans', 'ibm-plex-sans-latin-wght-normal.woff2'],
  ['@fontsource-variable/ibm-plex-sans', 'ibm-plex-sans-latin-ext-wght-normal.woff2'],
  ['@fontsource/ibm-plex-mono', 'ibm-plex-mono-latin-400-normal.woff2'],
];
fs.mkdirSync(path.join(__dirname, 'app', 'fonts'), { recursive: true });
for (const [pkg, f] of polices) {
  fs.copyFileSync(path.join(__dirname, '..', 'node_modules', pkg, 'files', f), path.join(__dirname, 'app', 'fonts', f));
}
console.log('OK -> desktop/app/fonts/ (IBM Plex)');
