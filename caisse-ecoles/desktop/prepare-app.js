// Copie l'application autonome construite (dist/Caisse-ecoles.html, version publique sans noms)
// dans desktop/app/, d'où Electron la charge.
const fs = require('fs');
const path = require('path');

/**
 * La page telle que l'application la charge : celle du fichier autonome, à une règle près.
 *
 * Ouvert seul dans un navigateur, le fichier ne peut pas lancer de worker (le navigateur le refuse
 * à une page ouverte depuis un fichier) : le lecteur de PDF charge alors son moteur comme un
 * script, depuis un « blob: », qu'il faut donc admettre parmi les scripts. Dans l'application, les
 * workers démarrent : « blob: » n'a rien à faire parmi les scripts, et un document fabriqué en
 * mémoire ne doit pas pouvoir en servir. On le retire, et rien d'autre ne change — ni les scripts,
 * ni leurs empreintes.
 */
function pagePourLApplication(html) {
  const REGLE = /(<meta http-equiv="Content-Security-Policy" content="[^"]*?script-src [^;"]*?) blob:(;)/;
  if (!REGLE.test(html)) throw new Error('règle « script-src … blob: » introuvable dans la page : sa règle de sécurité a changé ?');
  const page = html.replace(REGLE, '$1$2');
  const regle = (/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(page) || [])[1] || '';
  const scripts = (/(?:^|;)\s*script-src ([^;]*)/.exec(regle) || [])[1] || '';
  if (!scripts || /blob:|data:|unsafe-inline|https?:|\*/.test(scripts)) throw new Error(`règle des scripts de l'application trop large : ${scripts.slice(0, 200)}`);
  if (!/(?:^|;)\s*worker-src blob:(;|$)/.test(regle)) throw new Error('les workers (lecture des PDF, OCR) ne sont plus autorisés');
  return page;
}
module.exports = { pagePourLApplication };
if (require.main !== module) return;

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
fs.writeFileSync(path.join(__dirname, 'app', 'Caisse-ecoles.html'), pagePourLApplication(html));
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
