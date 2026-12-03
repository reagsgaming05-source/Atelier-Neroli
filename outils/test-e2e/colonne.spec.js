// La disposition validée : toutes les actions écrites en mots dans la colonne
// de gauche, ouverte d'emblée ; l'action dont la fenêtre est ouverte se
// détache ; les gestes de l'éditeur qu'on cherche le plus l'ouvrent sur la
// page en cours, l'outil déjà pris ; « Exporter » reste visible en bas de la
// colonne, même quand la barre de sélection apparaît.
const { test, expect, pdfVide } = require('./aide');

test('la colonne d\'actions est ouverte d\'emblée, en mots, par famille', async ({ app, page }) => {
  await app.ouvrir('rapport.pdf', pdfVide(2));
  await expect(page.locator('#tab-tools')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#pane-tools')).toBeVisible();
  await expect(page.locator('#tool-groups h3')).toHaveText(['Document', 'Pages', 'Protéger', 'Signer et annoter', 'Chercher', 'Envoyer']);
  await expect(page.locator('.tool[data-tool="caviarder"] .t-name')).toHaveText('Caviarder');
  // La précision est dans l'info-bulle, pas sur une deuxième ligne.
  await expect(page.locator('.tool[data-tool="caviarder"]')).toHaveAttribute('title', /texte dessous est effacé/);
});

test('l\'action dont la fenêtre est ouverte se détache, jusqu\'à ce qu\'elle se referme', async ({ app, page }) => {
  await app.ouvrir('rapport.pdf', pdfVide(2));
  await page.click('[data-tool="props"]');
  await expect(page.locator('.dialog')).toBeVisible();
  await expect(page.locator('.tool.on')).toHaveCount(1);
  await expect(page.locator('.tool.on')).toHaveAttribute('data-tool', 'props');
  await page.keyboard.press('Escape');
  await expect(page.locator('.dialog')).toHaveCount(0);
  await expect(page.locator('.tool.on')).toHaveCount(0);
});

test('une fenêtre ouverte autrement ne marque aucune action', async ({ app, page }) => {
  await app.ouvrir('rapport.pdf', pdfVide(2));
  await page.keyboard.press('Control+f');
  await expect(page.locator('.dialog')).toBeVisible();
  await expect(page.locator('.tool.on')).toHaveCount(0);
});

test('Caviarder ouvre l\'éditeur sur la page en cours, l\'outil déjà pris', async ({ app, page }) => {
  await app.ouvrir('rapport.pdf', pdfVide(3));
  await page.fill('#page-num', '2');
  await page.press('#page-num', 'Enter');
  // Le défilement arrivé, le numéro lu sous la page est bien 2.
  await page.evaluate(() => document.activeElement.blur());
  await expect.poll(() => page.inputValue('#page-num'), { timeout: 20000 }).toBe('2');
  await page.waitForTimeout(400);
  expect(await page.inputValue('#page-num')).toBe('2');
  await page.click('[data-tool="caviarder"]');
  await expect(page.locator('.editor')).toBeVisible();
  await expect(page.locator('#ed-label')).toHaveText('2 / 3');
  await expect(page.locator('.ed-tool[data-tool="redact"]')).toHaveAttribute('aria-pressed', 'true');
});

test('Surligner ouvre l\'éditeur avec le surligneur', async ({ app, page }) => {
  await app.ouvrir('rapport.pdf', pdfVide(2));
  await page.click('[data-tool="surligner"]');
  await expect(page.locator('.editor')).toBeVisible();
  await expect(page.locator('.ed-tool[data-tool="highlight"]')).toHaveAttribute('aria-pressed', 'true');
});

test('Signer ouvre l\'éditeur et la fenêtre de signature', async ({ app, page }) => {
  await app.ouvrir('rapport.pdf', pdfVide(2));
  await page.click('[data-tool="signer"]');
  await expect(page.locator('.editor')).toBeVisible();
  await expect(page.locator('.dialog')).toBeVisible();
});

test('la barre de sélection ne recouvre pas le bouton Exporter', async ({ app, page }) => {
  await app.ouvrir('rapport.pdf', pdfVide(4));
  await app.vue('organiser');
  await app.selectionner(1, 2);
  await expect(page.locator('#selbar')).toBeVisible();
  const r = await page.evaluate(() => {
    const b = (s) => document.querySelector(s).getBoundingClientRect();
    const e = b('#btn-export');
    const dessus = document.elementFromPoint(e.left + e.width / 2, e.top + e.height / 2);
    return { selHaut: b('#selbar').top, expBas: e.bottom, atteint: !!(dessus && dessus.closest('#btn-export')) };
  });
  expect(r.expBas, 'Exporter est au-dessus de la barre de sélection').toBeLessThanOrEqual(r.selHaut);
  expect(r.atteint, 'rien ne recouvre Exporter').toBe(true);
});

test('la barre de vue donne la page ; sans document, elle s\'efface', async ({ app, page }) => {
  await app.ouvrir('rapport.pdf', pdfVide(3));
  await expect(page.locator('#vuebar')).toBeVisible();
  await expect(page.locator('#page-total')).toHaveText('/ 3');
  await expect(page.locator('#vue-aide')).toContainText('Ctrl + molette');
  await page.click('#tab-docs');
  await page.click('#doc-list .doc-rm');
  await expect(page.locator('#dropzone')).toBeVisible();
  await expect(page.locator('#vuebar')).toBeHidden();
});

// La barre de vue apparaît avec le premier document : « Page entière » doit
// se calculer sur la place qui reste, pas sur celle d'avant.
test('à l\'ouverture, « Page entière » tient sous la barre de vue', async ({ app, page }) => {
  await app.pretAvecExemple();
  await page.click('#tab-docs');
  await page.click('#doc-list .doc-rm');
  await expect(page.locator('#vuebar')).toBeHidden();
  await app.ouvrir('rapport.pdf', pdfVide(1));
  await expect(page.locator('#vuebar')).toBeVisible();
  await expect(page.locator('#zoom-niveau')).toHaveValue('page');
  const r = await page.evaluate(() => {
    const b = (s) => document.querySelector(s).getBoundingClientRect();
    return { table: b('#canvas'), feuille: b('#lecture .feuille-vue') };
  });
  expect(r.feuille.top, 'le haut de la page est visible').toBeGreaterThanOrEqual(r.table.top);
  expect(r.feuille.bottom, 'le bas de la page est visible').toBeLessThanOrEqual(r.table.bottom);
});
