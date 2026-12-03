// Netteté : la page est dessinée à la finesse de l'écran — zoom de Windows
// compris — et non dessinée petite puis étirée, ce qui la rendait floue et
// pixelisée dès qu'on l'agrandissait.
const { test, expect, pdfDe } = require('./aide');

// Un écran réglé à 150 % dans Windows : 1,5 pixel par point CSS.
test.use({ deviceScaleFactor: 1.5 });

const texte = (n) => Array.from({ length: n }, (_, i) => [{ x: 60, y: 760, taille: 11, texte: 'Procès-verbal, page ' + (i + 1) }]);

// La toile de la première feuille, comparée à sa taille à l'écran.
const finesse = (page) => page.evaluate(() => {
  const f = document.querySelector('#lecture .feuille-vue');
  const c = f.querySelector('canvas');
  const b = c.getBoundingClientRect();
  return { voulu: Math.round(b.width * devicePixelRatio), dessine: c.width, peinte: f.querySelector('.attente').hidden };
});

async function attendrePeinte(page) {
  await page.waitForFunction(() => {
    const f = document.querySelector('#lecture .feuille-vue');
    return f && f.querySelector('.attente').hidden;
  }, null, { timeout: 60000 });
}

test('à 150 %, la page a un point par pixel de l\'écran, même agrandie à 300 %', async ({ app, page }) => {
  await app.ouvrir('proces-verbal.pdf', pdfDe(texte(3)));
  await attendrePeinte(page);
  let f = await finesse(page);
  expect(Math.abs(f.dessine - f.voulu), 'à l\'ouverture : ' + JSON.stringify(f)).toBeLessThanOrEqual(1);
  // 300 % : 595 points × 3 × 1,5 = 2678 pixels de large. L'ancien plafond
  // dessinait 1720 pixels et étirait l'image.
  await page.selectOption('#zoom-niveau', '3');
  await page.waitForFunction(() => {
    const f = document.querySelector('#lecture .feuille-vue');
    const c = f.querySelector('canvas');
    return f.querySelector('.attente').hidden && Math.abs(c.width - Math.round(c.getBoundingClientRect().width * devicePixelRatio)) <= 1;
  }, null, { timeout: 60000 });
  f = await finesse(page);
  expect(f.dessine).toBeGreaterThan(2600);
});

test('les vignettes sont nettes jusqu\'à la plus grande taille', async ({ app, page }) => {
  await app.ouvrir('proces-verbal.pdf', pdfDe(texte(2)));
  await app.vue('organiser');
  await page.evaluate(() => { const z = document.querySelector('#zoom'); z.value = z.max; z.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.waitForFunction(() => {
    const img = document.querySelector('#pages .tile img');
    return img && img.complete && img.naturalWidth > 0;
  }, null, { timeout: 60000 });
  const v = await page.evaluate(() => {
    const img = document.querySelector('#pages .tile img');
    return { naturelle: img.naturalWidth, affichee: img.getBoundingClientRect().width * devicePixelRatio };
  });
  // Une page en hauteur n'avait que 212 × 1,5 pixels de large pour 300 × 1,5 à remplir.
  expect(v.naturelle, JSON.stringify(v)).toBeGreaterThanOrEqual(Math.floor(v.affichee) - 1);
});

test('les pages loin de la vue rendent leur image, et se repeignent au retour', async ({ app, page }) => {
  await app.ouvrir('registre.pdf', pdfDe(texte(80)));
  await attendrePeinte(page);
  // Tout en bas du document, puis on laisse les pages du bas se peindre.
  await page.evaluate(() => { const c = document.querySelector('#canvas'); c.scrollTop = c.scrollHeight; });
  await page.waitForFunction(() => {
    const l = document.querySelectorAll('#lecture .feuille-vue');
    return l[l.length - 1].querySelector('.attente').hidden;
  }, null, { timeout: 60000 });
  await page.waitForFunction(() => document.querySelector('#lecture .feuille-vue canvas').width <= 1, null, { timeout: 20000 });
  // Combien de pages gardent une image : seulement celles autour de la vue.
  const gardees = await page.evaluate(() => Array.from(document.querySelectorAll('#lecture .feuille-vue .attente')).filter((a) => a.hidden).length);
  expect(gardees).toBeLessThan(20);
  // Retour en haut : la première page se repeint, nette.
  await page.evaluate(() => { document.querySelector('#canvas').scrollTop = 0; });
  await attendrePeinte(page);
  const f = await finesse(page);
  expect(Math.abs(f.dessine - f.voulu)).toBeLessThanOrEqual(1);
});
