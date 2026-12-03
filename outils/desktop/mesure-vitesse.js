/*
 * Mesure de la vitesse : lancement de l'application et ouverture de documents.
 *
 *   node mesure-vitesse.js                              # source (electron .)
 *   node mesure-vitesse.js chemin/vers/BlonayPDF.exe    # exécutable empaqueté
 *
 * Ce n'est pas un test : les chiffres dépendent de la machine. Il donne, pour
 * chaque situation, le temps écoulé depuis le lancement du programme :
 *  - premier lancement (dossier de données vierge), puis lancements suivants :
 *    fenêtre visible, barre d'outils utilisable ;
 *  - un long document (250 pages de texte) et un gros scan (20 pages A4 à
 *    300 dpi) passés au lancement, comme au double-clic : première page
 *    affichée pour de bon (un second rendu de la même page compte), puis
 *    ouverture terminée (plus de sablier).
 * Les documents d'essai sont fabriqués par l'application elle-même, avec des
 * mots inventés : rien d'autre à installer, aucune donnée réelle.
 *
 * Avec BLONAY_MESURE_SORTIE=fichier.md, le tableau y est aussi ajouté
 * (le résumé d'une exécution GitHub Actions, par exemple).
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { _electron: electron } = require('playwright-core');

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const exe = process.argv[2];
const REPETITIONS = Number(process.env.BLONAY_MESURE_FOIS) || 3;

const lancer = (env, fichiers) => electron.launch(exe
  ? { executablePath: exe, args: fichiers, env }
  : { args: [path.join(__dirname), ...fichiers, '--no-sandbox'], env });

async function fermer(app) {
  try { await Promise.race([app.close(), dormir(15000)]); } catch (e) { /* déjà fermée */ }
  try { app.process().kill(); } catch (e) { /* déjà partie */ }
}

// Les documents d'essai, dessinés dans la page avec ses propres bibliothèques.
async function fabriquer(dossier) {
  const env = { ...process.env, BLONAY_SMOKE_DIR: path.join(dossier, 'fabrique') };
  delete env.BLONAY_DOSSIER_APP;
  const app = await lancer(env, []);
  const win = await app.firstWindow();
  await win.waitForSelector('#app-toolbar', { state: 'visible', timeout: 120000 });
  const [long, scan] = await win.evaluate(async () => {
    const { PDFDocument, StandardFonts } = window.PDFLib;
    const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
    let graine = 7;
    const hasard = () => { graine = (graine * 16807) % 2147483647; return graine / 2147483647; };
    const mot = () => Array.from({ length: 2 + Math.floor(hasard() * 8) }, () => 'abcdefghijlmnoprstuv'[Math.floor(hasard() * 20)]).join('');
    const d1 = await PDFDocument.create();
    const f = await d1.embedFont(StandardFonts.Helvetica);
    for (let i = 0; i < 250; i++) {
      const p = d1.addPage([595.28, 841.89]);
      for (let l = 0; l < 50; l++) p.drawText(Array.from({ length: 11 }, mot).join(' '), { x: 50, y: 800 - l * 15, size: 10, font: f });
    }
    const d2 = await PDFDocument.create();
    const c = document.createElement('canvas'); c.width = 2480; c.height = 3508;
    const cx = c.getContext('2d');
    for (let i = 0; i < 20; i++) {
      cx.fillStyle = '#eceae4'; cx.fillRect(0, 0, c.width, c.height);
      const bruit = cx.getImageData(0, 0, c.width, 600);
      for (let k = 0; k < bruit.data.length; k += 4) { const v = (hasard() * 40) | 0; bruit.data[k] -= v; bruit.data[k + 1] -= v; bruit.data[k + 2] -= v; }
      for (let y = 0; y < c.height; y += 600) cx.putImageData(bruit, 0, y);
      cx.fillStyle = '#222'; cx.font = '38px serif';
      for (let y = 220; y < 3300; y += 62) cx.fillText(Array.from({ length: 12 }, mot).join(' '), 180, y);
      const jpg = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
      const img = await d2.embedJpg(await jpg.arrayBuffer());
      d2.addPage([595.28, 841.89]).drawImage(img, { x: 0, y: 0, width: 595.28, height: 841.89 });
    }
    return [b64(await d1.save()), b64(await d2.save())];
  });
  await fermer(app);
  const fLong = path.join(dossier, 'long-250-pages.pdf');
  const fScan = path.join(dossier, 'scan-20-pages.pdf');
  fs.writeFileSync(fLong, Buffer.from(long, 'base64'));
  fs.writeFileSync(fScan, Buffer.from(scan, 'base64'));
  return { fLong, fScan };
}

// Un lancement chronométré. Tout est compté depuis le démarrage du programme.
// BLONAY_DOSSIER_APP fait passer un dossier d'essai pour le dossier portable :
// le démarrage suit alors le même chemin que chez l'utilisatrice (choix du
// dossier de données, création de data/ au premier lancement).
async function chronometrer(dossierApp, fichier) {
  fs.mkdirSync(dossierApp, { recursive: true });
  const env = { ...process.env, BLONAY_DOSSIER_APP: dossierApp, BLONAY_MAJ_DELAI: '600000' };
  delete env.BLONAY_SMOKE_DIR;
  const t0 = Date.now();
  const app = await lancer(env, fichier ? [fichier] : []);
  const r = {};
  const visible = (async () => {
    const limite = Date.now() + 120000;
    while (r.visible === undefined && Date.now() < limite) {
      try {
        if (await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isVisible()))) r.visible = Date.now() - t0;
      } catch (e) { return; }
      await dormir(15);
    }
  })();
  const win = await app.firstWindow();
  await win.waitForSelector('#app-toolbar', { state: 'visible', timeout: 120000 });
  r.barre = Date.now() - t0;
  if (fichier) {
    // La première page : affichée, et pour de bon. Si elle est peinte une
    // seconde fois, c'est le second rendu qui compte.
    let affichee = false;
    const limite = Date.now() + 300000;
    while (Date.now() < limite) {
      const e = await win.evaluate(() => {
        const f = document.querySelector('.feuille-vue');
        const a = f && f.querySelector('.attente');
        const cv = f && f.querySelector('canvas');
        return {
          page: !!(a && a.hidden && cv && cv.width > 1),
          occupe: !!document.querySelector('#last .spinner') || !document.querySelector('#progress').hidden,
        };
      });
      const t = Date.now() - t0;
      if (e.page && !affichee) r.premierePage = t;
      affichee = e.page;
      if (!e.occupe && r.fini === undefined && affichee) r.fini = t;
      if (e.occupe) delete r.fini;
      // Deux secondes et demie sans changement après la fin : plus rien ne viendra.
      if (r.fini !== undefined && affichee) { if (t - r.fini > 2500) break; }
      await dormir(25);
    }
  }
  await visible;
  await fermer(app);
  return r;
}

const mediane = (l) => { const s = l.filter((x) => typeof x === 'number').sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };
const sec = (ms) => (ms == null ? '—' : (ms / 1000).toFixed(2).replace('.', ',') + ' s');

(async () => {
  const dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'blonay-mesure-'));
  const lignes = [];
  try {
    const { fLong, fScan } = await fabriquer(dossier);
    console.log('documents d\'essai :', path.basename(fLong), fs.statSync(fLong).size, 'octets ;', path.basename(fScan), fs.statSync(fScan).size, 'octets');

    // Premier lancement : dossier portable fraîchement décompressé, sans data/.
    const premier = await chronometrer(path.join(dossier, 'vierge'), null);
    console.log('premier lancement', JSON.stringify(premier));
    lignes.push(['Premier lancement (sans dossier data)', premier.visible, premier.barre, null, null]);

    const suite = [];
    const donnees = path.join(dossier, 'portable');
    await chronometrer(donnees, null); // data/ existe désormais
    for (let i = 0; i < REPETITIONS; i++) { const r = await chronometrer(donnees, null); console.log('lancement', JSON.stringify(r)); suite.push(r); }
    lignes.push(['Lancement suivant', mediane(suite.map((r) => r.visible)), mediane(suite.map((r) => r.barre)), null, null]);

    for (const [nom, f] of [['Long document, 250 pages', fLong], ['Gros scan, 20 pages A4 300 dpi', fScan]]) {
      const l = [];
      for (let i = 0; i < REPETITIONS; i++) { const r = await chronometrer(donnees, f); console.log(nom, JSON.stringify(r)); l.push(r); }
      lignes.push([nom + ' (au double-clic)', mediane(l.map((r) => r.visible)), mediane(l.map((r) => r.barre)), mediane(l.map((r) => r.premierePage)), mediane(l.map((r) => r.fini))]);
    }
  } finally {
    for (let essai = 0; essai < 5; essai++) { try { fs.rmSync(dossier, { recursive: true, force: true }); break; } catch (e) { await dormir(500); } }
  }
  const tableau = ['| Situation (médiane, depuis le lancement) | Fenêtre visible | Barre d\'outils | Première page | Ouverture terminée |',
    '|---|---|---|---|---|',
    ...lignes.map(([n, a, b, c, d]) => '| ' + n + ' | ' + sec(a) + ' | ' + sec(b) + ' | ' + sec(c) + ' | ' + sec(d) + ' |')].join('\n');
  console.log('\n' + tableau);
  if (process.env.BLONAY_MESURE_SORTIE) fs.appendFileSync(process.env.BLONAY_MESURE_SORTIE, '\n### Vitesse de Blonay PDF (' + os.platform() + ')\n\n' + tableau + '\n');
})().catch((e) => { console.error(e); process.exit(1); });
