/*
 * Test de fumée de l'application fenêtrée : la fenêtre s'ouvre avec son menu, un PDF
 * passé sur la ligne de commande (comme au double-clic) s'ouvre, les imprimantes sont
 * lues, « Enregistrer sous… » écrit un vrai PDF, « Enregistrer » réécrit ce fichier
 * après confirmation, le travail en cours survit à un arrêt brutal (récupération),
 * et un second double-clic ouvre sa propre fenêtre.
 *
 *   node smoke-test.js                              # source (electron .)
 *   node smoke-test.js chemin/vers/BlonayPDF.exe    # exécutable empaqueté
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { _electron: electron } = require('playwright-core');

// Un PDF de trois pages, écrit à la main : rien à installer pour le produire.
function fabriquerPdf(n) {
  const objets = ['<< /Type /Catalog /Pages 2 0 R >>'];
  const kids = Array.from({ length: n }, (_, i) => (3 + i) + ' 0 R').join(' ');
  objets.push('<< /Type /Pages /Kids [' + kids + '] /Count ' + n + ' >>');
  for (let i = 0; i < n; i++) objets.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>');
  let corps = '%PDF-1.4\n';
  const decalages = [];
  objets.forEach((o, i) => { decalages.push(corps.length); corps += (i + 1) + ' 0 obj\n' + o + '\nendobj\n'; });
  const xref = corps.length;
  corps += 'xref\n0 ' + (objets.length + 1) + '\n0000000000 65535 f \n' + decalages.map((d) => String(d).padStart(10, '0') + ' 00000 n \n').join('');
  corps += 'trailer\n<< /Size ' + (objets.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  return Buffer.from(corps, 'latin1');
}
const compterPages = (octets) => (octets.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
const compterTournees = (octets) => (octets.toString('latin1').match(/\/Rotate\s+90\b/g) || []).length;
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
// Sous Windows, un fichier du dossier de données peut rester tenu quelques
// instants après la fermeture. Ranger le dossier d'essai est du ménage : cela
// ne doit jamais décider du verdict du test.
async function menage(dossier) {
  for (let essai = 1; essai <= 6; essai++) {
    try { fs.rmSync(dossier, { recursive: true, force: true }); return; }
    catch (e) { await dormir(essai * 400); }
  }
  console.log('  (dossier d\'essai laissé sur place, Windows le tenait encore : ' + dossier + ')');
}
async function attendre(cond, delai, quoi) {
  const fin = Date.now() + delai;
  while (Date.now() < fin) { if (await cond()) return true; await dormir(400); }
  throw new Error('délai dépassé : ' + quoi);
}
const lancer = (exe, dossier, env, fichiers) => electron.launch(exe
  ? { executablePath: exe, args: fichiers, env }
  : { args: [path.join(__dirname), ...fichiers, '--no-sandbox'], env });
// Un plantage : tout l'arbre de processus disparaît d'un coup. Sous Windows,
// tuer le seul processus principal laisserait ses enfants (GPU, rendu) tenir
// le dossier de données, et la relance croirait l'application encore ouverte.
function tuer(app) {
  const pid = app.process().pid;
  if (process.platform === 'win32') require('child_process').spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore' });
  else app.process().kill('SIGKILL');
}
// Relancer après le plantage : le système peut mettre quelques secondes à
// libérer le verrou d'instance unique ; on réessaie, sans rien changer d'autre.
async function relancer(exe, dossier, env, fichiers) {
  let derniere = null;
  for (let essai = 1; essai <= 4; essai++) {
    await dormir(essai === 1 ? 1500 : 3000);
    try { return await lancer(exe, dossier, env, fichiers); }
    catch (e) { derniere = e; console.log('  relance ' + essai + ' : ' + String(e && e.message).split('\n')[0]); }
  }
  throw derniere;
}
async function fenetrePrete(app) {
  const win = await app.firstWindow();
  win.on('pageerror', (e) => console.log('[pageerror]', e.message));
  await win.waitForLoadState('domcontentloaded');
  await win.waitForSelector('#app-toolbar', { state: 'visible', timeout: 60000 });
  return win;
}
const dernier = (win) => win.evaluate(() => document.querySelector('#last').textContent);
const menuClic = (app, id) => app.evaluate(({ Menu }, id) => { const it = Menu.getApplicationMenu().getMenuItemById(id); if (!it) throw new Error('menu absent : ' + id); it.click(); }, id);
// Sélectionne la n-ième page (vue Organiser) et la pivote par la barre de sélection.
async function tournerPage(win, n) {
  await win.keyboard.press('Control+2');
  await win.keyboard.press('Escape');   // un clic sur une vignette l'ajoute à la sélection : on repart de rien
  await win.click('#pages .tile:nth-child(' + n + ')');
  await win.click('#sel-rot-right');
  await win.waitForFunction(() => /modifié/.test(document.querySelector('#summary').textContent), null, { timeout: 10000 });
  console.log('  page ' + n + ' pivotée · drapeaux :', JSON.stringify(await win.evaluate(() => Array.from(document.querySelectorAll('#pages .tile')).map((t) => Array.from(t.querySelectorAll('.flag')).map((f) => f.textContent).join('/')))));
}

(async () => {
  const exe = process.argv[2];
  const dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'blonay-fumee-'));
  const pdf = path.join(dossier, 'essai.pdf');
  fs.writeFileSync(pdf, fabriquerPdf(3));
  // BLONAY_SMOKE_DIR : les enregistrements y vont sans boîte de dialogue, et les
  // données (récents, récupération) dans son sous-dossier « donnees ».
  const env = { ...process.env, BLONAY_SMOKE_DIR: dossier };
  const sortie = path.join(dossier, 'essai-modifie.pdf');
  let ok = true;
  const verifier = (cond, quoi) => { if (!cond) { ok = false; console.log('ÉCHEC :', quoi); } };

  const lancement = Date.now();
  let app = await lancer(exe, dossier, env, [pdf]);
  // La fenêtre se montre dès que la page est lue : elle attendait avant le
  // premier dessin complet, souvent près d'une seconde après que tout était prêt.
  let montree = null;
  const guet = (async () => {
    while (montree === null && Date.now() - lancement < 120000) {
      try { if (await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isVisible()))) montree = Date.now() - lancement; } catch (e) { return; }
      await dormir(20);
    }
  })();
  let win = await fenetrePrete(app);
  const prete = Date.now() - lancement;
  await guet;
  console.log('fenêtre montrée après', montree, 'ms ; barre d\'outils visible après', prete, 'ms');
  verifier(montree !== null && montree <= prete + 600, 'fenêtre montrée dès que la page est prête');
  // le document de la ligne de commande s'ouvre (3 pages), à la place de l'exemple
  await win.waitForFunction(() => document.querySelectorAll('#pages .tile').length === 3, null, { timeout: 60000 });
  const title = await win.title();
  const menu = await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.map((i) => i.label));
  const info = await win.evaluate(async () => ({
    bureau: !!window.BlonayDesktop,
    docs: Array.from(document.querySelectorAll('#doc-list .doc-name')).map((e) => e.textContent),
    exemple: !!document.querySelector('#doc-list .badge'),
    imprimantes: Array.isArray(await window.BlonayDesktop.imprimantes()),
    // « Propriétés… » n'ouvre que les préférences d'une imprimante que
    // Windows a listée : un nom inventé est refusé, sans rien lancer.
    proprietes: await window.BlonayDesktop.proprietesImprimante('Imprimante inventée 0000'),
    bouton: document.querySelector('#btn-export .lbl').textContent,
  }));
  const donnees = await app.evaluate(({ app }) => app.getPath('userData'));
  console.log('titre :', title, '| menu :', JSON.stringify(menu), '| données :', donnees);
  console.log(JSON.stringify(info));
  verifier(title === 'Blonay PDF' && JSON.stringify(menu) === JSON.stringify(['Fichier', 'Affichage', 'Outils', 'Aide']), 'titre ou menu');
  verifier(info.bureau && info.docs.length === 1 && /essai\.pdf/.test(info.docs[0]) && !info.exemple && info.imprimantes, 'document du lancement');
  verifier(info.bouton === 'Enregistrer', 'bouton Enregistrer');
  verifier(info.proprietes && info.proprietes.ok === false
    && (process.platform === 'win32' ? /inconnue/.test(info.proprietes.erreur) : /Windows/.test(info.proprietes.erreur)), 'Propriétés… refuse une imprimante inconnue');
  verifier(donnees === path.join(dossier, 'donnees'), 'dossier de données du test');

  // 1. Enregistrer sous… (menu) écrit un vrai PDF de 3 pages, sans boîte de dialogue en fumée
  await menuClic(app, 'enregistrer-sous');
  await win.waitForFunction(() => /Enregistré/.test(document.querySelector('#last').textContent), null, { timeout: 60000 });
  let octets = fs.existsSync(sortie) ? fs.readFileSync(sortie) : Buffer.alloc(0);
  console.log('enregistrer sous :', path.basename(sortie), octets.length, 'octets,', compterPages(octets), 'page(s) |', await dernier(win));
  verifier(octets.slice(0, 5).toString() === '%PDF-' && compterPages(octets) === 3 && compterTournees(octets) === 0, 'enregistrer sous');

  // 2. Enregistrer (Ctrl+S / bouton) : après confirmation, le fichier est réécrit sur place
  await tournerPage(win, 1);
  await win.click('#btn-export');
  await win.waitForSelector('#ecr-remplacer', { state: 'visible', timeout: 10000 });
  const question = await win.evaluate(() => document.querySelector('.dialog h2').textContent);
  await win.click('#ecr-remplacer');
  await attendre(() => fs.existsSync(sortie) && compterTournees(fs.readFileSync(sortie)) === 1, 60000, 'réécriture du fichier');
  await win.waitForFunction(() => !/modifié/.test(document.querySelector('#summary').textContent), null, { timeout: 10000 });
  octets = fs.readFileSync(sortie);
  const fichiers = fs.readdirSync(dossier).filter((f) => f.endsWith('.pdf')).sort();
  console.log('enregistrer :', question, '|', compterPages(octets), 'page(s),', compterTournees(octets), 'tournée(s) | fichiers :', JSON.stringify(fichiers), '|', await dernier(win));
  verifier(/essai-modifie\.pdf/.test(question) && compterPages(octets) === 3 && compterTournees(octets) === 1, 'enregistrer sur place');
  verifier(JSON.stringify(fichiers) === JSON.stringify(['essai-modifie.pdf', 'essai.pdf']), 'aucun fichier en plus');
  verifier(/Enregistré : .*essai-modifie\.pdf/.test(await dernier(win)), 'message Enregistré');

  // 2 bis. « Enregistrer » ne réécrit que ce que l'application a ouvert : un chemin
  //    jamais ouvert ni choisi est refusé, quoi que la page demande.
  const intrus = path.join(dossier, 'jamais-ouvert.pdf');
  fs.writeFileSync(intrus, 'original');
  const intrusCmd = path.join(dossier, 'depose.cmd');
  const refus = await win.evaluate(async ([a, b]) => [
    await window.BlonayDesktop.ecrire(a, new Uint8Array([37, 80, 68, 70])),
    await window.BlonayDesktop.ecrire(b, new Uint8Array([64])),
  ], [intrus, intrusCmd]);
  console.log('écriture hors des fichiers ouverts :', JSON.stringify(refus));
  verifier(refus.every((r) => r && r.ok === false) && fs.readFileSync(intrus, 'utf8') === 'original' && !fs.existsSync(intrusCmd), 'écriture refusée hors des fichiers ouverts');
  fs.unlinkSync(intrus);

  // 3. Récupération : une modification non enregistrée est mise de côté, puis
  //    l'application est tuée (comme un plantage) et relancée.
  await tournerPage(win, 2);
  const dossierRecup = path.join(donnees, 'recuperation');
  const manifestes = () => { try { return fs.readdirSync(dossierRecup).map((c) => path.join(dossierRecup, c, 'manifeste.json')).filter((f) => fs.existsSync(f)); } catch (e) { return []; } };
  await attendre(() => manifestes().length === 1, 60000, 'dépôt de récupération');
  const manifeste = JSON.parse(fs.readFileSync(manifestes()[0], 'utf8'));
  console.log('récupération :', manifeste.titre, '|', manifeste.pages.length, 'pages,', manifeste.pages.filter((p) => p.rot === 90).length, 'tournée(s) | fichier :', manifeste.chemin);
  verifier(manifeste.pages.length === 3 && manifeste.pages.filter((p) => p.rot === 90).length === 2 && manifeste.chemin === sortie, 'manifeste de récupération');
  tuer(app);
  app = await relancer(exe, dossier, env, []);
  win = await fenetrePrete(app);
  await win.waitForSelector('#recup-ok', { state: 'visible', timeout: 60000 });
  const proposition = await win.evaluate(() => document.querySelector('.dialog').textContent);
  await win.click('#recup-ok');
  await win.waitForFunction(() => document.querySelectorAll('#pages .tile').length === 3 && /modifié/.test(document.querySelector('#summary').textContent), null, { timeout: 60000 });
  await attendre(() => manifestes().length === 1, 5000, 'dépôt conservé après récupération');
  // le document récupéré s'enregistre comme avant : les deux pages tournées y sont
  await menuClic(app, 'enregistrer-sous');
  await win.waitForFunction(() => /Enregistré/.test(document.querySelector('#last').textContent), null, { timeout: 60000 });
  await attendre(() => manifestes().length === 0, 10000, 'dépôt effacé après enregistrement');
  octets = fs.readFileSync(sortie);
  const docsRecup = await win.evaluate(() => Array.from(document.querySelectorAll('#doc-list .doc-name')).map((e) => e.textContent));
  console.log('récupéré :', /retrouvé/.test(proposition) ? 'proposé' : 'NON PROPOSÉ', '|', JSON.stringify(docsRecup), '|', compterPages(octets), 'page(s),', compterTournees(octets), 'tournée(s) |', await dernier(win));
  verifier(/retrouvé/.test(proposition) && docsRecup.length === 1 && /essai\.pdf/.test(docsRecup[0]), 'proposition de récupération');
  verifier(compterPages(octets) === 3 && compterTournees(octets) === 2, 'document récupéré enregistré');

  // 4. un second double-clic (seconde instance) ouvre SA fenêtre, sans toucher à la première
  const pdf2 = path.join(dossier, 'autre.pdf');
  fs.writeFileSync(pdf2, fabriquerPdf(2));
  const { spawn } = require('child_process');
  const seconde = exe ? spawn(exe, [pdf2], { env, stdio: 'ignore' }) : spawn(require('electron'), [path.join(__dirname), pdf2, '--no-sandbox'], { env, stdio: 'ignore' });
  seconde.on('error', () => {});
  const win2 = await app.waitForEvent('window', { timeout: 60000 });
  await win2.waitForSelector('#app-toolbar', { state: 'visible', timeout: 60000 });
  await win2.waitForFunction(() => document.querySelectorAll('#pages .tile').length === 2, null, { timeout: 60000 });
  const docs2 = await win2.evaluate(() => Array.from(document.querySelectorAll('#doc-list .doc-name')).map((e) => e.textContent));
  const docs1 = await win.evaluate(() => Array.from(document.querySelectorAll('#doc-list .doc-name')).map((e) => e.textContent));
  console.log('seconde fenêtre :', JSON.stringify(docs2), '| première inchangée :', JSON.stringify(docs1), '| fenêtres :', app.windows().length);
  verifier(app.windows().length === 2 && docs2.length === 1 && /autre\.pdf/.test(docs2[0]) && docs1.length === 1 && /essai\.pdf/.test(docs1[0]), 'seconde instance');
  // les récents connaissent les deux documents et le fichier enregistré
  const recents = JSON.parse(fs.readFileSync(path.join(donnees, 'recents.json'), 'utf8'));
  console.log('récents :', JSON.stringify(recents.map((c) => path.basename(c))));
  verifier(recents.includes(pdf) && recents.includes(pdf2) && recents.includes(sortie), 'fichiers récents');

  // 5. « Toujours ouvrir en onglet » : le même double-clic n'ouvre plus une
  //    seconde fenêtre, il ajoute un onglet à celle qui est déjà là.
  const docsPartout = async () => {
    const out = [];
    for (const w of app.windows()) {
      try { out.push(...await w.evaluate(() => Array.from(document.querySelectorAll('#doc-list .doc-name')).map((e) => e.textContent))); } catch (e) { /* fenêtre en cours de fermeture */ }
    }
    return out;
  };
  fs.writeFileSync(path.join(donnees, 'reglages.json'), JSON.stringify({ toujoursEnOnglet: true }));
  const fenetresAvant = app.windows().length;
  const pdf3 = path.join(dossier, 'troisieme.pdf');
  fs.writeFileSync(pdf3, fabriquerPdf(4));
  const troisieme = exe ? spawn(exe, [pdf3], { env, stdio: 'ignore' }) : spawn(require('electron'), [path.join(__dirname), pdf3, '--no-sandbox'], { env, stdio: 'ignore' });
  troisieme.on('error', () => {});
  await attendre(async () => (await docsPartout()).some((t) => /troisieme\.pdf/.test(t)), 60000, 'document ouvert en onglet');
  // Le processus lancé a passé la main à l'instance unique : on attend qu'il
  // ait vraiment rendu l'âme, sinon Windows tient encore le dossier de données.
  await Promise.all([seconde, troisieme].map((p) => new Promise((r) => { if (p.exitCode !== null) return r(); p.once('exit', r); setTimeout(r, 8000); })));
  const fenetresApres = app.windows().length;
  console.log('toujours en onglet : fenêtres', fenetresAvant, '->', fenetresApres, '| documents :', JSON.stringify(await docsPartout()));
  verifier(fenetresApres === fenetresAvant, 'aucune fenêtre de plus quand le réglage est actif');

  await app.close();
  await menage(dossier);
  console.log(ok ? 'SMOKE OK' : 'SMOKE ÉCHEC');
  process.exit(ok ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
