// L'impression : ce qui sort de l'imprimante, feuille par feuille.
//
// Le moteur d'impression de Chromium est celui qui découpe les feuilles, dans
// le navigateur comme dans l'application Windows. On l'interroge ici en lui
// faisant « imprimer » la feuille préparée en PDF (page.pdf) : chaque page de
// ce PDF est une feuille qui serait sortie du bac.
const { test, expect, PAGE, App, pdfVide } = require('./aide');

// window.print ne fait rien ici : il garde la feuille d'impression en place
// pour que le test la fasse passer par le moteur d'impression.
async function intercepterPrint(page) {
  await page.evaluate(() => {
    window.__imprime = 0;
    window.print = () => {
      const h = document.querySelector('.feuille-impression');
      h.remove = () => {};
      window.__imprime++;
    };
  });
}

// Les feuilles produites, en points, dans l'ordre.
async function feuillesImprimees(page) {
  await page.waitForFunction(() => window.__imprime > 0, null, { timeout: 60000 });
  await page.evaluate(() => document.documentElement.classList.add('en-impression'));
  await page.emulateMedia({ media: 'print' });
  const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  await page.emulateMedia({ media: 'screen' });
  await page.evaluate(() => {
    document.documentElement.classList.remove('en-impression');
    document.querySelectorAll('.feuille-impression').forEach((h) => h.parentNode && h.parentNode.removeChild(h));
  });
  return page.evaluate(async (b64) => {
    const bin = atob(b64);
    const data = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
    const doc = await window.pdfjsLib.getDocument({ data }).promise;
    const out = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const v = (await doc.getPage(i)).getViewport({ scale: 1 });
      out.push([Math.round(v.width), Math.round(v.height)]);
    }
    await doc.destroy();
    return out;
  }, pdf.toString('base64'));
}

async function ouvrirImprimer(page) {
  await page.keyboard.press('Control+p');
  await expect(page.locator('.dialog .dlg-head')).toContainText('Imprimer');
}
const imprimer = (page) => page.click('.dialog .dlg-foot .tb-btn.primary');

// Un PDF aux pages de formats différents, fabriqué par le pdf-lib de la page.
async function pdfMele(page, formats) {
  const b64 = await page.evaluate(async (f) => {
    const d = await window.PDFLib.PDFDocument.create();
    const police = await d.embedFont(window.PDFLib.StandardFonts.Helvetica);
    f.forEach(([l, h], i) => d.addPage([l, h]).drawText('Page ' + (i + 1), { x: 40, y: h - 60, size: 18, font: police }));
    const o = await d.save();
    let s = '';
    for (let i = 0; i < o.length; i++) s += String.fromCharCode(o[i]);
    return btoa(s);
  }, formats);
  return Buffer.from(b64, 'base64');
}

const proche = (a, b) => Math.abs(a[0] - b[0]) <= 1 && Math.abs(a[1] - b[1]) <= 1;

// Ces formats faisaient sortir une feuille blanche après chaque page : l'image
// de la page dépassait sa feuille d'un cheveu.
for (const [nom, l, h] of [['A4', 595, 842], ['A5', 419.5, 595.3], ['Letter', 612, 792], ['hors norme', 500.7, 700.3], ['A4 paysage', 842, 595]]) {
  test('une page du document = une feuille, sans blanche entre deux (' + nom + ')', async ({ app, page }) => {
    await app.ouvrir('rapport.pdf', pdfVide(5, { largeur: l, hauteur: h }));
    await intercepterPrint(page);
    await ouvrirImprimer(page);
    await imprimer(page);
    const feuilles = await feuillesImprimees(page);
    expect(feuilles.length, '5 pages, 5 feuilles').toBe(5);
    feuilles.forEach((f) => expect(proche(f, [l, h]), 'feuille ' + f + ' au format de la page').toBe(true));
  });
}

test('formats mêlés : chaque feuille garde le format de sa page, sans blanche', async ({ app, page }) => {
  await app.pretAvecExemple();
  const formats = [[595, 842], [842, 595], [595, 842], [420, 595], [612, 792]];
  await app.ouvrir('mele.pdf', await pdfMele(page, formats));
  await intercepterPrint(page);
  await ouvrirImprimer(page);
  await imprimer(page);
  const feuilles = await feuillesImprimees(page);
  expect(feuilles.length).toBe(formats.length);
  feuilles.forEach((f, i) => expect(proche(f, formats[i]), 'feuille ' + (i + 1) + ' : ' + f).toBe(true));
});

test('en « Taille », le papier A4 choisi est bien celui qui sort, pas seulement dans l\'aperçu', async ({ app, page }) => {
  await app.ouvrir('lettre.pdf', pdfVide(3, { largeur: 612, hauteur: 792 }));
  await intercepterPrint(page);
  await ouvrirImprimer(page);
  await page.selectOption('#imp-papier', 'a4');
  await imprimer(page);
  const feuilles = await feuillesImprimees(page);
  expect(feuilles).toEqual([[595, 842], [595, 842], [595, 842]]);
});

test('en « Taille », l\'orientation Paysage choisie est bien celle qui sort', async ({ app, page }) => {
  await app.ouvrir('rapport.pdf', pdfVide(2));
  await intercepterPrint(page);
  await ouvrirImprimer(page);
  await page.selectOption('#imp-papier', 'a4');
  await page.click('#imp-orient [data-value="paysage"]');
  await imprimer(page);
  const feuilles = await feuillesImprimees(page);
  expect(feuilles).toEqual([[842, 595], [842, 595]]);
});

test('plusieurs pages par feuille : une feuille par groupe, sans blanche', async ({ app, page }) => {
  await app.ouvrir('rapport.pdf', pdfVide(8));
  await intercepterPrint(page);
  await ouvrirImprimer(page);
  await page.click('.imp-mode[data-mode="nup"]');
  await imprimer(page);
  const feuilles = await feuillesImprimees(page);
  expect(feuilles.length, '8 pages à 4 par feuille').toBe(2);
});

// ---------------------------------------------------------------------------
//  L'application Windows : la page parle à Electron par window.BlonayDesktop.
//  On le remplace par un témoin qui note ce qu'il reçoit.
// ---------------------------------------------------------------------------
async function ouvrirEnBureau(page) {
  await page.addInitScript(() => {
    const rien = () => {};
    window.__envois = [];
    window.__proprietes = [];
    window.BlonayDesktop = {
      version: '2.0.0', construction: 'essai', electron: 'essai',
      onOuvrir: rien, onOuvrirOnglet: rien, onCommande: rien, onEnregistre: rien,
      fichiersInitiaux: async () => [], recupListe: async () => [],
      imprimantes: async () => [
        { name: 'Bureau RDC', displayName: 'Bureau RDC', isDefault: true },
        { name: 'Couleur 1er', displayName: 'Couleur 1er', isDefault: false },
      ],
      proprietesImprimante: async (nom) => { window.__proprietes.push(nom); return { ok: true }; },
      imprimer: async (o) => {
        // Ce que le moteur d'impression verrait à cet instant.
        const vues = Array.from(document.querySelectorAll('.feuille-impression .page-impression'))
          .filter((f) => !f.classList.contains('hors-lot'));
        window.__envois.push({ o, feuilles: vues.length, derniere: !!(vues.length && vues[vues.length - 1].classList.contains('derniere')) });
        return { ok: true };
      },
    };
  });
  const erreurs = [];
  page.on('pageerror', (e) => erreurs.push(String(e.message)));
  await page.goto(PAGE);
  await page.waitForSelector('#app-toolbar', { state: 'visible', timeout: 60000 });
  return { app: new App(page), erreurs };
}

test('Propriétés… ouvre directement les préférences de l\'imprimante choisie, sans fenêtre d\'impression', async ({ page }) => {
  const { app, erreurs } = await ouvrirEnBureau(page);
  await app.ouvrir('rapport.pdf', pdfVide(2));
  await ouvrirImprimer(page);
  await expect(page.locator('#imp-imprimante option')).toHaveCount(2);
  await page.selectOption('#imp-imprimante', 'Couleur 1er');
  await page.click('#imp-proprietes');
  await expect.poll(() => page.evaluate(() => window.__proprietes)).toEqual(['Couleur 1er']);
  // La fenêtre de l'application reste ouverte, et rien n'est parti.
  await expect(page.locator('.dialog .dlg-head')).toContainText('Imprimer');
  expect(await page.evaluate(() => window.__envois.length)).toBe(0);
  // Il n'y a plus de chemin par la fenêtre d'impression du système.
  await expect(page.locator('.dialog .dlg-foot button', { hasText: 'Propriétés' })).toHaveCount(0);
  expect(erreurs).toEqual([]);
});

test('recto verso, copies, couleur et papier choisis partent tels quels à l\'imprimante', async ({ page }) => {
  const { app, erreurs } = await ouvrirEnBureau(page);
  await app.ouvrir('rapport.pdf', pdfVide(3));
  await ouvrirImprimer(page);
  await expect(page.locator('#imp-imprimante option')).toHaveCount(2);
  await page.selectOption('#imp-imprimante', 'Couleur 1er');
  await page.selectOption('#imp-duplex', 'longEdge');
  await page.fill('#imp-copies', '3');
  await page.selectOption('#imp-couleur', 'gris');
  await imprimer(page);
  await expect.poll(() => page.evaluate(() => window.__envois.length)).toBe(1);
  const [envoi] = await page.evaluate(() => window.__envois);
  expect(envoi.o).toMatchObject({ imprimante: 'Couleur 1er', duplex: 'longEdge', copies: 3, couleur: 'gris', paysage: false });
  expect([Math.round(envoi.o.largeurMm), Math.round(envoi.o.hauteurMm)], 'une A4').toEqual([210, 297]);
  expect(envoi.o.dialogue, 'jamais la fenêtre d\'impression du système').toBeFalsy();
  expect(envoi.feuilles).toBe(3);
  expect(envoi.derniere).toBe(true);
  expect(erreurs).toEqual([]);
});

test('formats mêlés : un envoi par suite de même format, chacun avec son papier', async ({ page }) => {
  const { app, erreurs } = await ouvrirEnBureau(page);
  await page.waitForFunction(() => window.PDFLib);
  await app.ouvrir('mele.pdf', await pdfMele(page, [[595, 842], [595, 842], [842, 595], [595, 842]]));
  await ouvrirImprimer(page);
  await imprimer(page);
  await expect.poll(() => page.evaluate(() => window.__envois.length)).toBe(3);
  const envois = await page.evaluate(() => window.__envois);
  expect(envois.map((e) => [e.feuilles, e.o.paysage, Math.round(e.o.largeurMm), Math.round(e.o.hauteurMm)])).toEqual([
    [2, false, 210, 297], [1, true, 297, 210], [1, false, 210, 297],
  ]);
  envois.forEach((e) => expect(e.derniere).toBe(true));
  expect(erreurs).toEqual([]);
});
