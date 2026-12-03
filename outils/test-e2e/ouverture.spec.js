// Ouvrir vite : la première page d'abord, chaque page peinte une seule fois,
// et rien de relu pour rien.
const { test, expect, pdfDe, pdfVide } = require('./aide');

// Chaque fois qu'une page finit d'être peinte, son sablier se cache : on note
// lesquelles, dans quel ordre, et combien de fois. Les pages de l'exemple
// chargé au démarrage ne comptent pas : seules celles du document ouvert sont
// rapportées, par leur rang.
async function guetterLesRendus(page) {
  await page.evaluate(() => {
    window.__rendus = [];
    new MutationObserver((liste) => {
      liste.forEach((m) => {
        const a = m.target;
        if (!a.classList || !a.classList.contains('attente') || !a.hidden) return;
        const f = a.closest('.feuille-vue');
        if (f) window.__rendus.push(f.dataset.id);
      });
    }).observe(document.querySelector('#lecture'), { subtree: true, attributes: true, attributeFilter: ['hidden'] });
  });
}

// Plus rien ne se peint depuis une seconde et demie.
async function attendreLeCalme(page) {
  let avant = -1;
  for (let i = 0; i < 40; i++) {
    const n = await page.evaluate(() => window.__rendus.length);
    if (n > 0 && n === avant) return;
    avant = n;
    await page.waitForTimeout(1500);
  }
  throw new Error('les rendus ne s\'arrêtent pas');
}

test('un long document : la première page arrive en premier, peinte une seule fois', async ({ app, page }) => {
  // Des pages à l'italienne : un format que l'application ne peut pas
  // deviner. Dessinée avant de connaître le format, la vue se reposait ensuite
  // à une autre échelle, et chaque page visible était peinte deux fois.
  const pages = Array.from({ length: 120 }, (_, i) => [{ x: 60, y: 500, taille: 28, texte: 'Feuille ' + (i + 1) }]);
  await guetterLesRendus(page);
  await app.ouvrir('registre.pdf', pdfDe(pages, { largeur: 842, hauteur: 595 }));
  await attendreLeCalme(page);
  const rendus = await page.evaluate(() => {
    const ids = Array.from(document.querySelectorAll('#lecture .feuille-vue')).map((f) => f.dataset.id);
    return window.__rendus.map((id) => ids.indexOf(id)).filter((r) => r >= 0);
  });
  expect(rendus[0], 'la première page est la première peinte').toBe(0);
  expect(rendus.filter((r) => r === 0).length, 'la première page n\'est peinte qu\'une fois').toBe(1);
  const parPage = new Map();
  rendus.forEach((r) => parPage.set(r, (parPage.get(r) || 0) + 1));
  expect(Math.max(...parPage.values()), 'aucune page n\'est peinte deux fois').toBe(1);
  // Seulement les pages proches de la vue, pas les cent vingt.
  expect(parPage.size).toBeLessThan(20);
  // La feuille a le format de la page : plus large que haute.
  const boite = await page.locator('#lecture .feuille-vue').first().boundingBox();
  expect(boite.width).toBeGreaterThan(boite.height);
  expect(await app.dernier()).toContain('120 pages ajoutées');
});

test('après un très long document, le message « pages ajoutées » reste affiché', async ({ app, page }) => {
  // Au-delà de 400 pages, la lecture des formats montre sa progression. Le
  // message de fin était effacé avec elle.
  await app.ouvrir('archives.pdf', pdfVide(450));
  await expect(page.locator('#last')).toHaveText(/450 pages ajoutées/);
  await expect(page.locator('#progress')).toBeHidden();
});

test('un document sans formulaire n\'est pas relu en entier ; un formulaire est reconnu', async ({ app, page }) => {
  // pdf-lib relit tout le fichier pour lister les champs : sur un gros scan,
  // c'était une seconde lecture complète pour rien.
  await page.evaluate(() => {
    window.__lectures = 0;
    const charger = window.PDFLib.PDFDocument.load;
    window.PDFLib.PDFDocument.load = function () { window.__lectures++; return charger.apply(this, arguments); };
  });
  await app.ouvrir('lettre.pdf', pdfDe([[{ x: 72, y: 760, texte: 'Une lettre sans champ' }]]));
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => window.__lectures), 'pdf-lib n\'a pas relu le document').toBe(0);
  await expect(page.locator('#doc-list .badge.form')).toHaveCount(0);

  // Un vrai formulaire, fabriqué par pdf-lib dans la page.
  const b64 = await page.evaluate(async () => {
    const { PDFDocument } = window.PDFLib;
    const doc = await PDFDocument.create();
    const p = doc.addPage([595, 842]);
    const champ = doc.getForm().createTextField('nom');
    champ.addToPage(p, { x: 72, y: 700, width: 200, height: 24 });
    const o = await doc.save();
    let s = '';
    o.forEach((c) => { s += String.fromCharCode(c); });
    return btoa(s);
  });
  await app.ouvrir('formulaire.pdf', Buffer.from(b64, 'base64'));
  await expect(page.locator('#doc-list .badge.form')).toHaveCount(1);
});
