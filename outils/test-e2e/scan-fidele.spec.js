// Corriger un mot sur un scan : les lettres du mot corrigé sont reprises du
// scan lui-même, le reste de la ligne garde ses pixels et glisse juste de ce
// qu'il faut, et le reste de la page ne bouge pas d'un pixel. Le texte
// exporté (invisible, sous le scan) dit bien le nouveau mot.
//
// Le « scan » est fabriqué dans la page : une image de texte posée seule sur
// une page, sans aucun texte PDF. Les noms sont inventés.
const { test, expect, texteDuPdf } = require('./aide');

const DPI = 200;
const PT = DPI / 72;
// Les lignes du faux scan : x, ligne de base (en points depuis le haut),
// corps en points, gras, texte.
const LIGNES = [
  [70, 120, 11, false, 'Attestation d\'études'],
  [70, 170, 11, true, 'Madame Jean Exemple'],
  [70, 195, 13, true, 'né le 3 mars 2001'],
  [70, 220, 11, true, 'originaire de Montreux,'],
  [70, 270, 11, false, 'est inscrit dans notre établissement depuis le 21 août 2023.'],
  [70, 290, 11, false, 'Il effectue durant l\'année scolaire un stage en entreprise.'],
];

// Fabrique le PDF du faux scan dans la page (canvas, puis pdf-lib).
async function fauxScan(page) {
  const b64 = await page.evaluate(async ({ LIGNES, DPI, PT }) => {
    const cv = document.createElement('canvas');
    cv.width = Math.round(595 * PT); cv.height = Math.round(842 * PT);
    const c = cv.getContext('2d');
    c.fillStyle = '#fdfdfb'; c.fillRect(0, 0, cv.width, cv.height);
    c.fillStyle = '#1a1a1a';
    LIGNES.forEach(([x, b, corps, gras, t]) => {
      c.font = (gras ? '700 ' : '400 ') + (corps * PT).toFixed(1) + 'px Arial, "Liberation Sans", Helvetica, sans-serif';
      c.fillText(t, x * PT, b * PT);
    });
    const jpg = cv.toDataURL('image/jpeg', 0.9);
    const doc = await PDFLib.PDFDocument.create();
    const pg = doc.addPage([595, 842]);
    const img = await doc.embedJpg(jpg);
    pg.drawImage(img, { x: 0, y: 0, width: 595, height: 842 });
    const octets = await doc.save();
    let s = '';
    for (let i = 0; i < octets.length; i++) s += String.fromCharCode(octets[i]);
    return btoa(s);
  }, { LIGNES, DPI, PT });
  return Buffer.from(b64, 'base64');
}

// Rend la première page d'un PDF en niveaux de gris, à 2 px par point.
async function rendre(page, octets) {
  return page.evaluate(async (b64) => {
    const bin = atob(b64);
    const data = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
    const doc = await window.pdfjsLib.getDocument({ data }).promise;
    const pg = await doc.getPage(1);
    const vp = pg.getViewport({ scale: 2 });
    const cv = document.createElement('canvas');
    cv.width = Math.ceil(vp.width); cv.height = Math.ceil(vp.height);
    const c = cv.getContext('2d');
    await pg.render({ canvasContext: c, viewport: vp }).promise;
    const d = c.getImageData(0, 0, cv.width, cv.height).data;
    const gris = [];
    for (let i = 0; i < d.length; i += 4) gris.push(Math.round((d[i] + d[i + 1] + d[i + 2]) / 3));
    await doc.destroy();
    return { w: cv.width, h: cv.height, gris };
  }, Buffer.from(octets).toString('base64'));
}

async function reconnaitre(page, app) {
  await app.outil('ocr');
  await page.selectOption('#ocr-quoi', 'toutes');
  await page.click('.dialog .btn.primary, .dialog button:has-text("Reconnaître")');
  await expect.poll(() => app.dernier(), { timeout: 110000 }).toMatch(/Texte reconnu/);
}

async function corriger(page, app, x, base, ancien, nouveau) {
  await app.vue('organiser');
  await page.dblclick('#pages .tile:nth-child(1)');
  await expect(page.locator('.editor')).toBeVisible();
  await page.click('.ed-tool[data-tool="edittext"]');
  const feuille = await page.locator('.ed-sheet').boundingBox();
  const k = feuille.height / 842;
  await page.mouse.click(feuille.x + (x + 8) * k, feuille.y + (base - 3) * k);
  const zone = page.locator('.ed-riche');
  await expect(zone).toBeVisible();
  await expect(zone).toContainText(ancien);
  // On remplace le mot dans la zone de saisie, comme au clavier.
  await zone.evaluate((el, [a, n]) => {
    const marche = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let t;
    while ((t = marche.nextNode())) {
      const i = t.nodeValue.indexOf(a);
      if (i >= 0) {
        const r = document.createRange();
        r.setStart(t, i); r.setEnd(t, i + a.length);
        const s = document.getSelection(); s.removeAllRanges(); s.addRange(r);
        return;
      }
    }
  }, [ancien, nouveau]);
  await page.keyboard.type(nouveau);
  await page.keyboard.press('Escape');
}

test('un mot corrigé sur un scan reprend les lettres du scan, à sa place', async ({ app, page }) => {
  test.setTimeout(240000);
  const scan = await fauxScan(page);
  await app.ouvrir('attestation-essai.pdf', scan);
  await reconnaitre(page, app);
  await corriger(page, app, 70, 170, 'Madame', 'Monsieur');
  await expect.poll(() => app.dernier(), { timeout: 60000 }).toMatch(/Correction fidèle au scan : (toutes|\d)|Correction posée avec/);
  const dit = await app.dernier();
  // « Monsieur » : le M reste, o n i e u r viennent des lignes du scan ; le
  // s n'existe nulle part en gras sur la page, il est dessiné.
  expect(dit, 'les lettres trouvées sur la page sont reprises du scan').toMatch(/6 lettre\(s\) reprise\(s\) du scan, 1 dessinée/);
  await expect(page.locator('.ed-sheet [data-cliche]')).toHaveCount(1);
  await page.locator('.ed-sheet').screenshot({ path: test.info().outputPath('editeur.png') });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.locator('.editor')).toBeHidden();

  const { octets } = await app.exporter();
  const lu = await texteDuPdf(page, octets);
  expect(lu, 'le nouveau mot se lit dans le PDF').toContain('Monsieur');
  expect(lu, 'l\'ancien mot a disparu du texte').not.toContain('Madame');
  expect(lu, 'le reste de la page garde son texte reconnu').toContain('Montreux');

  require('fs').writeFileSync(test.info().outputPath('corrige.pdf'), octets);
  require('fs').writeFileSync(test.info().outputPath('scan.pdf'), scan);
  const avant = await rendre(page, scan);
  const apres = await rendre(page, octets);
  expect(apres.w).toBe(avant.w);
  const W = avant.w, K = 2;
  const px = (r, x, y) => r.gris[y * W + x];
  // Hors de la ligne corrigée, la page n'a pas bougé.
  const haut = Math.round((170 - 13) * K), bas = Math.round((170 + 5) * K);
  let ecarts = 0;
  for (let y = 0; y < avant.h; y += 1) {
    if (y >= haut && y <= bas) continue;
    for (let x = 0; x < W; x += 2) if (Math.abs(px(avant, x, y) - px(apres, x, y)) > 24) ecarts++;
  }
  expect(ecarts, 'aucun pixel ne bouge hors de la ligne corrigée').toBe(0);
  // Le début de la ligne (le M) est intact.
  let debut = 0;
  for (let y = haut; y <= bas; y++) for (let x = 60 * K; x < 79 * K; x++) if (Math.abs(px(avant, x, y) - px(apres, x, y)) > 24) debut++;
  expect(debut, 'le M d\'origine est resté en place').toBe(0);
  // « Jean Exemple » : les mêmes pixels, glissés de la différence de longueur.
  // Le glissement tombe rarement sur un pixel entier du rendu : on le cherche
  // au quart de pixel près.
  const queue = { x0: Math.round(118 * K), x1: Math.round(190 * K) };
  const lu2 = (r, x, y) => { const x0 = Math.floor(x), t = x - x0; return px(r, x0, y) * (1 - t) + px(r, x0 + 1, y) * t; };
  let meilleur = { dx: 0, err: Infinity };
  for (let dx = 0; dx <= 30 * K; dx += 0.25) {
    let err = 0;
    for (let y = haut; y <= bas; y++) for (let x = queue.x0; x <= queue.x1; x++) err += Math.abs(px(avant, x, y) - lu2(apres, x + dx, y));
    if (err < meilleur.err) meilleur = { dx, err };
  }
  const aire = (bas - haut + 1) * (queue.x1 - queue.x0 + 1);
  let sansGlisser = 0;
  for (let y = haut; y <= bas; y++) for (let x = queue.x0; x <= queue.x1; x++) sansGlisser += Math.abs(px(avant, x, y) - px(apres, x, y));
  expect(meilleur.dx, 'la suite de la ligne a glissé vers la droite').toBeGreaterThan(4 * K);
  // Ce qui reste d'écart vient du rééchantillonnage des bords de lettres :
  // une suite redessinée ou mal placée s'écarterait bien davantage.
  expect(meilleur.err / aire, 'la suite de la ligne garde ses pixels').toBeLessThan(8);
  expect(meilleur.err, 'le glissement retrouve la suite d\'origine').toBeLessThan(sansGlisser / 5);
});

test('la correction revient à la police quand le texte n\'a plus la place', async ({ app, page }) => {
  test.setTimeout(240000);
  const scan = await fauxScan(page);
  await app.ouvrir('attestation-essai.pdf', scan);
  await reconnaitre(page, app);
  await corriger(page, app, 70, 270, 'établissement', 'établissement scolaire public intercommunal de la région Riviera');
  await expect.poll(() => app.dernier(), { timeout: 60000 }).toMatch(/Correction posée avec une police proche \((pas la place|la ligne sortirait|la correction)/);
  await expect(page.locator('.ed-sheet [data-cliche]')).toHaveCount(0);
});

// Un scanner qui lit la feuille tête en bas laisse une couche de texte à
// l'envers, illisible : la page doit quand même être proposée à la
// reconnaissance, sans quoi on ne pourrait jamais y corriger un mot.
test('une page dont le seul texte est à l\'envers reste à reconnaître', async ({ app, page }) => {
  test.setTimeout(240000);
  const b64 = await page.evaluate(async () => {
    const doc = await PDFLib.PDFDocument.create();
    const pg = doc.addPage([595, 842]);
    const f = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
    pg.drawText('emadaM', { x: 70, y: 420, size: 11, font: f });
    pg.setRotation(PDFLib.degrees(180));
    const o = await doc.save();
    let s = '';
    for (let i = 0; i < o.length; i++) s += String.fromCharCode(o[i]);
    return btoa(s);
  });
  await app.ouvrir('tete-en-bas.pdf', Buffer.from(b64, 'base64'));
  await app.outil('ocr');
  // Le choix par défaut : les pages sans texte lisible.
  await expect(page.locator('#ocr-quoi')).toHaveValue('sans');
  await page.click('.dialog .btn.primary, .dialog button:has-text("Reconnaître")');
  await expect.poll(() => app.dernier(), { timeout: 110000 }).toMatch(/Texte reconnu|Reconnaissance/);
  expect(await app.dernier()).not.toMatch(/portent déjà du texte/);
});
