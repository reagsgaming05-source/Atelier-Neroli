  // =====================================================================
  //  Correction fidèle d'une page scannée
  // =====================================================================
  // Sur un scan, corriger un mot en le réécrivant dans une police proche se
  // voit toujours : la graisse, le grain, l'épaisseur du trait ne sont pas
  // ceux du papier. Ici, on fait comme un retoucheur. Les lettres du mot
  // corrigé sont découpées dans le scan lui-même, sur la même ligne si
  // possible, sinon ailleurs sur la page dans le même corps et la même
  // graisse. Une lettre introuvable est dessinée dans la police la plus
  // proche, à la taille et à la graisse mesurées. Le reste de la ligne garde
  // ses pixels d'origine et glisse juste de ce qu'il faut. Le résultat est un
  // cliché de la ligne, posé exactement à sa place.

  // ---- Clonage : calculs purs (testés hors navigateur) ----
  // Masque d'encre : 1 là où le pixel s'écarte du fond vers l'encre. La part
  // dit à quelle distance entre les deux on bascule.
  function scanMasque(d, w, h, fond, encre, part) {
    const m = new Uint8Array(w * h);
    const ecart = Math.max(40, Math.hypot(encre[0] - fond[0], encre[1] - fond[1], encre[2] - fond[2]));
    const seuil = ecart * (part == null ? 0.5 : part);
    for (let i = 0, j = 0; i < m.length; i++, j += 4) {
      if (Math.hypot(d[j] - fond[0], d[j + 1] - fond[1], d[j + 2] - fond[2]) > seuil) m[i] = 1;
    }
    return m;
  }

  // Les colonnes d'encre d'une zone, regroupées en lettres : deux lettres
  // sont séparées par au moins une colonne vide. Une poussière isolée (une
  // tache du scanner) ne compte pas pour une lettre.
  function scanColonnes(m, w, x0, x1, y0, y1, poussiere) {
    const segs = [];
    let cur = null;
    const seuil = poussiere == null ? 6 : poussiere;
    for (let x = Math.max(0, x0); x <= Math.min(w - 1, x1); x++) {
      let n = 0, haut = -1, bas = -1;
      for (let y = y0; y <= y1; y++) {
        if (m[y * w + x]) { n++; if (haut < 0) haut = y; bas = y; }
      }
      if (n) {
        if (!cur) { cur = { a: x, b: x, haut, bas, n: 0 }; segs.push(cur); }
        cur.b = x; cur.n += n;
        cur.haut = Math.min(cur.haut, haut); cur.bas = Math.max(cur.bas, bas);
      } else cur = null;
    }
    return segs.filter(s => s.n >= seuil);
  }

  // Les lettres d'un mot, quand le découpage tombe juste : autant de blocs
  // d'encre que de caractères. Deux lettres soudées par le scanner (« rn »,
  // « re ») font un bloc de moins : le mot ne sert alors pas à placer la
  // correction.
  function scanLettres(t, segs) {
    const cars = Array.from(t);
    if (!cars.length || cars.length !== segs.length) return null;
    return cars.map((c, i) => ({ c, a: segs[i].a, b: segs[i].b, haut: segs[i].haut, bas: segs[i].bas }));
  }

  // Quand le compte n'y est pas, on garde quand même les lettres sûres pour
  // servir de modèles : en partant de chaque bout du mot, tant que chaque
  // bloc a la largeur attendue pour sa lettre. Les lettres soudées, au
  // milieu, restent de côté (null).
  function scanLettresSures(t, segs, largeur) {
    const cars = Array.from(t);
    const out = cars.map(() => null);
    if (!cars.length || !segs.length || !largeur) return out;
    const va = (c, s) => {
      const l = largeur(c);
      return l > 0 && Math.abs((s.b - s.a + 1) - l) <= Math.max(2, l * 0.3);
    };
    const pose = (i, s) => { out[i] = { c: cars[i], a: s.a, b: s.b, haut: s.haut, bas: s.bas }; };
    let i = 0, j = 0;
    while (i < cars.length && j < segs.length && va(cars[i], segs[j])) { pose(i, segs[j]); i++; j++; }
    let ir = cars.length - 1, jr = segs.length - 1;
    while (ir >= i && jr >= j && va(cars[ir], segs[jr])) { pose(ir, segs[jr]); ir--; jr--; }
    return out;
  }

  // La ligne de base d'un mot découpé : le bas le plus fréquent des lettres
  // qui posent sur la ligne (les rondes la dépassent d'un pixel, les
  // jambages de beaucoup).
  const SCAN_JAMBAGES = /[gjpqyQJ,;çµ]/;
  function scanBase(lettres) {
    const compte = new Map();
    lettres.forEach(l => { if (!SCAN_JAMBAGES.test(l.c)) compte.set(l.bas, (compte.get(l.bas) || 0) + 1); });
    let best = null, n = 0;
    compte.forEach((v, k) => { if (v > n || (v === n && k < best)) { best = k; n = v; } });
    return best == null ? null : best + 1;
  }

  // La hauteur d'x mesurée sur les minuscules sans hampe ni jambage.
  const SCAN_COURTES = /[acemnorsuvwxz]/;
  function scanHauteurX(lettres, base) {
    const h = lettres.filter(l => SCAN_COURTES.test(l.c)).map(l => base - l.haut).sort((p, q) => p - q);
    return h.length ? h[Math.floor(h.length / 2)] : null;
  }

  // L'épaisseur du trait : la longueur médiane des passages d'encre sur
  // quelques rangées. La médiane écarte les barres horizontales (celle du
  // « e », du « t ») qui allongeraient une moyenne. C'est elle qui distingue
  // le gras du maigre.
  function scanEpaisseur(m, w, x0, x1, ys) {
    const runs = [];
    ys.forEach(y => {
      let run = 0;
      for (let x = Math.max(0, x0); x <= Math.min(w - 1, x1) + 1; x++) {
        if (x <= Math.min(w - 1, x1) && m[y * w + x]) run++;
        else if (run) { runs.push(run); run = 0; }
      }
    });
    if (!runs.length) return null;
    runs.sort((p, q) => p - q);
    return runs[Math.floor(runs.length / 2)];
  }
  // Gras ou maigre : le rapport du trait à la hauteur d'x vaut environ
  // 0,18 pour un caractère maigre, 0,25 à 0,29 pour un gras.
  const scanGras = (ep, hx) => !!(ep && hx && ep / hx > 0.225);
  // Les rangées où lire l'épaisseur : au tiers, à mi-hauteur et aux deux
  // tiers de la hauteur d'x.
  const scanRangs = (base, hx) => [0.3, 0.5, 0.7].map(f => base - Math.round(hx * f));

  // Ce qui a changé entre l'ancien et le nouveau texte : un seul passage,
  // entre le début commun et la fin commune.
  function scanEcart(avant, apres) {
    const n = Math.min(avant.length, apres.length);
    let i = 0;
    while (i < n && avant[i] === apres[i]) i++;
    let k = 0;
    while (k < n - i && avant[avant.length - 1 - k] === apres[apres.length - 1 - k]) k++;
    return { debut: i, finAvant: avant.length - k, finApres: apres.length - k };
  }

  // Le plan de la retouche, en pixels de la bande rendue. mots : les mots de
  // la ligne, dans l'ordre, avec leur place dans le texte (i), leurs bords
  // d'encre (x0, x1) et, si le découpage a réussi, leurs lettres. mesure(s)
  // donne l'avance d'une chaîne, gauche(c) le blanc avant l'encre d'une
  // lettre, dans la police de repli calée sur le scan.
  function scanPlan(mots, avant, apres, mesure, gauche) {
    if (!mots.length) return { raison: 'aucun mot sur la ligne' };
    const e = scanEcart(avant, apres);
    let debut = e.debut, fin = e.finAvant;
    const premier = mots[0].i, dernier = mots[mots.length - 1];
    const finLigne = dernier.i + dernier.t.length;
    if (debut < premier || fin > finLigne) return { raison: 'la correction déborde de la ligne' };
    const motDe = idx => mots.find(m => idx >= m.i && idx < m.i + m.t.length) || null;
    const lettre = (m, idx) => (m.lettres ? m.lettres[idx - m.i] : null);
    // Le début : une lettre découpée, sinon le début de son mot. Dans un
    // blanc, on recule jusqu'à la dernière lettre du mot précédent.
    let md = motDe(debut);
    if (!md) {
      const prec = mots.filter(m => m.i + m.t.length <= debut).pop();
      if (!prec) return { raison: 'début introuvable' };
      md = prec;
      debut = prec.lettres ? prec.i + prec.t.length - 1 : prec.i;
    } else if (!md.lettres) debut = md.i;
    // La fin (la première lettre gardée) : une lettre découpée, sinon le
    // mot suivant tout entier ; dans un blanc, le mot qui suit.
    if (fin < debut) fin = debut;
    let mf = fin < finLigne ? motDe(fin) : null;
    if (fin < finLigne && !mf) {
      mf = mots.find(m => m.i >= fin) || null;
      fin = mf ? mf.i : finLigne;
    } else if (mf && !mf.lettres && fin > mf.i) {
      const suite = mots.find(m => m.i > mf.i) || null;
      fin = suite ? suite.i : finLigne;
      mf = suite;
    }
    const r = apres.slice(debut, e.finApres + (fin - e.finAvant));
    if (/\n/.test(r)) return { raison: 'la correction ajoute un retour à la ligne' };
    // Où commence chaque lettre dans la bande : son encre, moins le blanc
    // que la police met devant.
    const encreDe = idx => {
      const m = motDe(idx);
      if (!m) return null;
      const l = lettre(m, idx);
      if (l) return l.a;
      return idx === m.i ? m.x0 : null;
    };
    const xDebut = encreDe(debut);
    if (xDebut == null) return { raison: 'début introuvable' };
    const penDebut = xDebut - gauche(avant[debut]);
    const theorique = mesure(avant.slice(debut, fin));
    let ancienne = theorique;
    let queueDe = null;
    if (fin < finLigne) {
      const xf = encreDe(fin);
      if (xf == null) return { raison: 'fin introuvable' };
      queueDe = xf;
      // L'écart réel, mesuré sur le scan, entre le début et la fin.
      const vu = (xf - gauche(avant[fin])) - penDebut;
      if (vu > 0) ancienne = vu;
    }
    // La police de repli n'a pas tout à fait les proportions du scan : on
    // corrige l'avance par le rapport observé sur l'ancien passage.
    const f = theorique > 0 && ancienne > 0 ? Math.min(1.15, Math.max(0.87, ancienne / theorique)) : 1;
    const glyphes = [];
    Array.from(r).forEach((c, j) => {
      if (/\s/.test(c)) return;
      glyphes.push({ c, x: penDebut + mesure(r.slice(0, j)) * f + gauche(c) });
    });
    const nouvelle = mesure(r) * f;
    return {
      debut, fin, r,
      effaceDe: Math.floor(xDebut) - 1,
      queueDe,
      finEncre: dernier.lettres ? dernier.lettres[dernier.lettres.length - 1].b : dernier.x1,
      decalage: Math.round(nouvelle - ancienne),
      glyphes,
    };
  }

  // Pose un modèle de lettre sur l'image : l'encre s'ajoute sans emporter le
  // fond du modèle (on garde, pixel à pixel, le plus foncé des deux, ou le
  // plus clair pour une encre claire sur fond sombre).
  function scanPoser(dest, dw, dh, src, sw, x0, y0, sx, sy, w, h, clair) {
    for (let y = 0; y < h; y++) {
      const ty = y0 + y, fy = sy + y;
      if (ty < 0 || ty >= dh) continue;
      for (let x = 0; x < w; x++) {
        const tx = x0 + x;
        if (tx < 0 || tx >= dw) continue;
        const i = (ty * dw + tx) * 4, j = (fy * sw + sx + x) * 4;
        for (let c = 0; c < 3; c++) dest[i + c] = clair ? Math.max(dest[i + c], src[j + c]) : Math.min(dest[i + c], src[j + c]);
      }
    }
  }
  // Efface l'encre d'un rectangle : les pixels nettement encrés, et leur
  // halo (les pixels à peine teintés à moins de r pixels d'une lettre :
  // lissage, compression JPEG). Le papier plus loin des lettres garde son
  // grain.
  function scanEffacer(out, bande, fort, faible, xA, xB, y0, y1, fond, r) {
    const w = bande.w, h = bande.h;
    const pres = new Uint8Array(w * h);
    // Dilatation du masque fort, en deux passes (lignes puis colonnes).
    const tmp = new Uint8Array(w * h);
    for (let y = Math.max(0, y0 - r); y <= Math.min(h - 1, y1 + r); y++) {
      for (let x = Math.max(0, xA - r); x <= Math.min(w - 1, xB + r); x++) {
        let v = 0;
        for (let dx = -r; dx <= r && !v; dx++) { const xx = x + dx; if (xx >= 0 && xx < w && fort[y * w + xx]) v = 1; }
        tmp[y * w + x] = v;
      }
    }
    for (let y = y0; y <= y1; y++) {
      for (let x = xA; x <= xB; x++) {
        let v = 0;
        for (let dy = -r; dy <= r && !v; dy++) { const yy = y + dy; if (yy >= 0 && yy < h && tmp[yy * w + x]) v = 1; }
        pres[y * w + x] = v;
      }
    }
    for (let y = y0; y <= y1; y++) {
      for (let x = xA; x <= xB; x++) {
        const n = y * w + x;
        if (!fort[n] && !(faible[n] && pres[n])) continue;
        const i = n * 4;
        out[i] = fond[0]; out[i + 1] = fond[1]; out[i + 2] = fond[2];
      }
    }
  }
  // ---- Clonage : fin des calculs purs ----

  const SCAN_POLICE = 'Arial, "Liberation Sans", Helvetica, sans-serif';

  // Une bande de la page, rendue à l'échelle voulue.
  async function scanRendu(p, zone, k) {
    const src = srcById(p.src);
    const g = pageGeom(p);
    const page = await src.pdfjs.getPage(p.index + 1);
    const vp = page.getViewport({ scale: k, rotation: g.total });
    const cv = document.createElement('canvas');
    cv.width = Math.max(2, Math.ceil(zone.w * k));
    cv.height = Math.max(2, Math.ceil(zone.h * k));
    const ctx = cv.getContext('2d', { alpha: false, willReadFrequently: true });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.translate(-zone.x * k, -zone.y * k);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    page.cleanup();
    const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
    return { cv, d, w: cv.width, h: cv.height, echelle: k, x0: zone.x, y0: zone.y };
  }

  // Les mots d'une bande, découpés en lettres quand c'est possible.
  function scanMotsDe(bande, masque, mots, largeur) {
    const k = bande.echelle;
    // L'OCR lit la page en plus basse définition : ses boîtes peuvent rogner
    // un bord de lettre. On les élargit d'un demi-point.
    const mx = Math.ceil(k * 0.5), my = Math.ceil(k * 0.6);
    return mots.map(m => {
      const x0 = Math.floor((m.x - bande.x0) * k) - mx, x1 = Math.ceil((m.x + m.w - bande.x0) * k) + mx;
      const y0 = Math.max(0, Math.floor((m.y - bande.y0) * k) - my);
      const y1 = Math.min(bande.h - 1, Math.ceil((m.y + m.h - bande.y0) * k) + my);
      const segs = scanColonnes(masque, bande.w, x0, x1, y0, y1, Math.max(4, Math.round(k * k * 0.2)));
      const lettres = scanLettres(m.t, segs);
      // Les modèles : toutes les lettres, ou à défaut les lettres sûres.
      const sures = lettres || scanLettresSures(m.t, segs, largeur).filter(Boolean);
      const base = sures.length ? scanBase(sures) : null;
      return Object.assign({}, m, {
        x0: segs.length ? segs[0].a : Math.round((m.x - bande.x0) * k),
        x1: segs.length ? segs[segs.length - 1].b : Math.round((m.x + m.w - bande.x0) * k),
        y0, y1, segs, lettres, modeles: sures, base: base != null ? base : Math.round((m.base - bande.y0) * k),
        hx: sures.length && base != null ? scanHauteurX(sures, base) : null,
      });
    });
  }

  // La police de repli, calée sur le scan : taille d'après la hauteur d'x,
  // graisse d'après l'épaisseur du trait.
  function scanPoliceCalee(hx, epaisseur, corpsPx) {
    const cv = document.createElement('canvas');
    const ctx = cv.getContext('2d');
    const essai = gras => {
      ctx.font = (gras ? '700 ' : '400 ') + '100px ' + SCAN_POLICE;
      const mx = ctx.measureText('x');
      const ratioX = (mx.actualBoundingBoxAscent || 52) / 100;
      return { gras, px: hx ? hx / ratioX : corpsPx };
    };
    const gras = scanGras(epaisseur, hx);
    const r = essai(gras);
    const font = (r.gras ? '700 ' : '400 ') + r.px.toFixed(2) + 'px ' + SCAN_POLICE;
    // Le trait de la police, mesuré comme celui du scan : s'il est plus
    // fin, les lettres dessinées seront renforcées d'autant (un scan épaissit
    // toujours un peu le trait).
    let renfort = 0;
    try {
      const W = Math.ceil(r.px * 4), H = Math.ceil(r.px * 1.4), b = Math.ceil(r.px);
      cv.width = W; cv.height = H;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
      ctx.font = font; ctx.fillStyle = '#000';
      ctx.fillText('nnoo', 2, b);
      const d = ctx.getImageData(0, 0, W, H).data;
      const mk = new Uint8Array(W * H);
      for (let i = 0; i < mk.length; i++) if (d[i * 4] < 128) mk[i] = 1;
      const hxP = ctx.measureText('x').actualBoundingBoxAscent || r.px * 0.52;
      const ep = scanEpaisseur(mk, W, 0, W - 1, scanRangs(b, hxP));
      if (ep && epaisseur && epaisseur > ep + 0.5) renfort = Math.min(epaisseur - ep, r.px * 0.08);
    } catch (_) { renfort = 0; }
    ctx.font = font;
    return {
      font, gras: r.gras, px: r.px, renfort,
      mesure: s => (s ? ctx.measureText(s).width : 0),
      gauche: c => (c ? -(ctx.measureText(c).actualBoundingBoxLeft || 0) : 0),
      largeur: c => { const m = ctx.measureText(c); return (m.actualBoundingBoxLeft || 0) + (m.actualBoundingBoxRight || 0) + renfort; },
      hauteur: c => { const m = ctx.measureText(c); return (m.actualBoundingBoxAscent || 0) + (m.actualBoundingBoxDescent || 0) + renfort; },
    };
  }

  // Une lettre dessinée dans la police de repli, prête à poser : son image
  // et sa ligne de base.
  function scanLettreDessinee(c, police, encre, clair) {
    const cv = document.createElement('canvas');
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.font = police.font;
    const m = ctx.measureText(c);
    const g = Math.ceil((m.actualBoundingBoxLeft || 0) + police.renfort) + 2;
    const w = Math.max(2, Math.ceil((m.actualBoundingBoxLeft || 0) + (m.actualBoundingBoxRight || m.width) + police.renfort * 2) + 4);
    const asc = Math.ceil((m.actualBoundingBoxAscent || police.px) + police.renfort) + 2;
    const h = Math.max(2, asc + Math.ceil((m.actualBoundingBoxDescent || 0) + police.renfort) + 2);
    cv.width = w; cv.height = h;
    // Le fond neutre de la pose : blanc sous une encre foncée, noir sous une
    // encre claire (la pose garde le plus foncé, ou le plus clair).
    ctx.fillStyle = clair ? '#000' : '#fff'; ctx.fillRect(0, 0, w, h);
    ctx.font = police.font;
    ctx.fillStyle = encre;
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(c, g, asc);
    if (police.renfort > 0) {
      ctx.strokeStyle = encre; ctx.lineWidth = police.renfort; ctx.lineJoin = 'round';
      ctx.strokeText(c, g, asc);
    }
    // L'encre commence là où la police la pose : on ne garde que la boîte
    // utile, comme pour une lettre découpée dans le scan.
    return { d: ctx.getImageData(0, 0, w, h).data, w, h, sx: Math.round(g - (m.actualBoundingBoxLeft || 0) - police.renfort / 2), base: asc, dessinee: true };
  }

  // Cherche, pour chaque lettre voulue, un modèle sur la page : la ligne
  // corrigée d'abord, puis les autres lignes du même corps et de la même
  // graisse. Un modèle est une boîte de pixels et sa ligne de base.
  async function scanModeles(p, voulues, ligne, bande, masque, mesures, fond, encre) {
    // Chaque modèle garde sa note : 0 pour une lettre de la ligne même,
    // l'écart de hauteur d'x et de trait pour une lettre prise ailleurs. On
    // garde, pour chaque lettre, le modèle le plus proche.
    const modeles = new Map();
    // Une lettre plus haute (ou plus basse) que prévu porte une poussière ou
    // un bout de la ligne voisine : elle perd des points.
    const prendre = (b, mot, l, note) => {
      if (!voulues.has(l.c)) return;
      const attendu = mesures.hauteur ? mesures.hauteur(l.c) : 0;
      if (attendu > 0) note += Math.abs((l.bas - l.haut + 1) - attendu) / attendu;
      const deja = modeles.get(l.c);
      if (deja && deja.note <= note) return;
      modeles.set(l.c, { note, d: b.d, w: b.w, sx: l.a, sy: Math.max(mot.y0, l.haut - 1), lw: l.b - l.a + 1, lh: Math.min(mot.y1, l.bas + 1) - Math.max(mot.y0, l.haut - 1) + 1, base: mot.base });
    };
    ligne.forEach(mot => (mot.modeles || []).forEach(l => prendre(bande, mot, l, 0)));
    // On cherche ailleurs ce qui manque, et ce que la ligne n'offre qu'en
    // mauvais état.
    const manque = () => Array.from(voulues).filter(c => !modeles.has(c) || modeles.get(c).note > 0.12);
    if (!manque().length || !p.ocr || !p.ocr.mots) return modeles;
    const k = bande.echelle;
    const cherchees = new Set(manque());
    const autres = p.ocr.mots
      .filter(m => !ligne.some(l => Math.abs(l.x - m.x) < 0.5 && Math.abs(l.y - m.y) < 0.5) && Array.from(m.t).some(c => cherchees.has(c)))
      // Le corps lu par l'OCR suit la hauteur de la ligne, hampes et jambages
      // compris : il ne sert qu'à écarter l'évidence. C'est la hauteur d'x,
      // mesurée ensuite, qui tranche.
      .filter(m => Math.abs(ocrCorps(m) - mesures.corps) <= mesures.corps * 0.4)
      // Les lignes voisines d'abord : un même bloc garde souvent la même
      // police.
      .sort((x, y) => Math.abs(x.y - mesures.y) - Math.abs(y.y - mesures.y))
      .slice(0, 60);
    for (const m of autres) {
      const zone = { x: m.x - 2, y: m.y - 2, w: m.w + 4, h: m.h + 4 };
      const b = await scanRendu(p, zone, k);
      const mk = scanMasque(b.d, b.w, b.h, fond, encre);
      const [mot] = scanMotsDe(b, mk, [{ t: m.t, x: m.x, y: m.y, w: m.w, h: m.h, base: ocrBase(m) }], mesures.largeur);
      if (!mot.modeles.length || mot.hx == null) continue;
      // Même corps et même graisse, à quelques pour cent près : sinon la
      // lettre détonnerait autant qu'une police étrangère.
      if (mesures.hx && Math.abs(mot.hx - mesures.hx) > Math.max(1, mesures.hx * 0.05)) continue;
      const ep = scanEpaisseur(mk, b.w, mot.x0, mot.x1, scanRangs(mot.base, mot.hx));
      if (mesures.epaisseur && ep && (Math.abs(ep - mesures.epaisseur) > mesures.epaisseur * 0.15
        || scanGras(ep, mot.hx) !== scanGras(mesures.epaisseur, mesures.hx))) continue;
      const note = (mesures.hx ? Math.abs(mot.hx - mesures.hx) / mesures.hx : 0)
        + (mesures.epaisseur && ep ? Math.abs(ep - mesures.epaisseur) / mesures.epaisseur : 0) + 0.001;
      mot.modeles.forEach(l => { if (cherchees.has(l.c)) prendre(b, mot, l, note); });
    }
    return modeles;
  }


  // Fabrique le cliché d'une ligne corrigée. Rend { img, x, y, w, h, texte }
  // ou { raison } quand la correction ne peut pas se faire de cette façon.
  async function scanCliche(p, a, texte) {
    const scan = a.scan;
    const avant = a.origine && a.origine.texte;
    if (!scan || avant == null) return { raison: 'pas une page reconnue par l\'OCR' };
    if (scanStyle(a.runs) !== scan.style) return { raison: 'la mise en forme a changé' };
    const e = scanEcart(avant, texte);
    // La ligne touchée : celle du premier caractère changé (ou du dernier
    // gardé avant lui). La correction doit y rester.
    const touche = scan.mots.filter(m => m.i + m.t.length >= e.debut && m.i <= Math.max(e.debut, e.finAvant)).map(m => m.ligne);
    if (!touche.length) return { raison: 'mot introuvable' };
    const li = touche[0];
    if (touche.some(x => x !== li)) return { raison: 'la correction touche plusieurs lignes' };
    const motsLigne = scan.mots.filter(m => m.ligne === li);
    const corps = scan.size;
    const k = Math.min(8, Math.max(4, Math.round(66 / Math.max(4, corps))));
    const g = pageGeom(p);
    const haut = Math.min.apply(null, motsLigne.map(m => m.y)) - corps * 0.2;
    const bas = Math.max.apply(null, motsLigne.map(m => m.y + m.h)) + corps * 0.2;
    // La bande est calée sur la grille des pixels du rendu : le cliché, posé
    // à la même échelle, retombe pixel pour pixel sur la page, sans flou.
    const cale = v => Math.floor(Math.max(0, v) * k) / k;
    const gaucheLigne = cale(motsLigne[0].x - corps * 0.5);
    const hautCale = cale(haut);
    const zone = { x: gaucheLigne, y: hautCale, w: g.Wd - gaucheLigne, h: Math.min(g.Hd, bas) - hautCale };
    const bande = await scanRendu(p, zone, k);
    const coul = edCouleurs({ x: zone.x, y: zone.y, w: Math.min(zone.w, motsLigne[motsLigne.length - 1].x + motsLigne[motsLigne.length - 1].w - zone.x + 2), h: zone.h },
      { cv: bande.cv, echelle: k, x0: zone.x, y0: zone.y });
    const fond = lireHex((coul && coul.fond) || '#FFFFFF');
    const encre = lireHex((coul && coul.encre) || '#111111');
    const clair = lumRVB(encre) > lumRVB(fond);
    const masque = scanMasque(bande.d, bande.w, bande.h, fond, encre);
    const ligne = scanMotsDe(bande, masque, motsLigne);
    // Mesures de la ligne : hauteur d'x, épaisseur du trait, ligne de base.
    const hxs = ligne.map(m => m.hx).filter(v => v != null).sort((x, y) => x - y);
    const hx = hxs.length ? hxs[Math.floor(hxs.length / 2)] : null;
    const bases = ligne.filter(m => m.lettres).map(m => m.base).sort((x, y) => x - y);
    const base = bases.length ? bases[Math.floor(bases.length / 2)] : Math.round((motsLigne[0].base - zone.y) * k);
    const epaisseur = hx ? scanEpaisseur(masque, bande.w, ligne[0].x0, ligne[ligne.length - 1].x1, scanRangs(base, hx)) : null;
    const police = scanPoliceCalee(hx, epaisseur, corps * k);
    // Maintenant que la police est calée, les mots mal découpés de la ligne
    // prêtent quand même leurs lettres sûres.
    ligne.forEach(m => { if (!m.lettres) m.modeles = scanLettresSures(m.t, m.segs, police.largeur).filter(Boolean); });
    // Le texte de la ligne, recalé sur le texte entier.
    const plan = scanPlan(ligne, avant, texte, police.mesure, police.gauche);
    if (plan.raison) return plan;
    // Place libre au bout de la ligne : la queue ne doit rien recouvrir.
    const marge = 2;
    const finNeuve = plan.finEncre + plan.decalage;
    if (finNeuve + marge >= bande.w) return { raison: 'la ligne sortirait de la page' };
    if (plan.decalage > 0) {
      for (let x = plan.finEncre + marge + 1; x <= finNeuve + marge; x++) {
        for (let y = 0; y < bande.h; y++) if (masque[y * bande.w + x]) return { raison: 'pas la place au bout de la ligne' };
      }
    }
    const voulues = new Set(plan.glyphes.map(gl => gl.c));
    const modeles = await scanModeles(p, voulues, ligne, bande, masque, { corps, hx, epaisseur, largeur: police.largeur, hauteur: police.hauteur, y: motsLigne[0].y }, fond, encre);
    // L'image corrigée : on part des pixels d'origine, on efface l'encre de
    // la ligne depuis le premier caractère changé, puis on repose la queue
    // décalée et les lettres neuves.
    const out = new Uint8ClampedArray(bande.d);
    const y0 = Math.max(0, Math.min.apply(null, ligne.map(m => m.y0)));
    const y1 = Math.min(bande.h - 1, Math.max.apply(null, ligne.map(m => m.y1)));
    const xA = Math.max(0, plan.effaceDe), xB = Math.min(bande.w - 1, plan.finEncre + marge);
    scanEffacer(out, bande, masque, scanMasque(bande.d, bande.w, bande.h, fond, encre, 0.08), xA, xB, y0, y1, fond, Math.max(2, Math.round(k * 0.5)));
    if (plan.queueDe != null) {
      const qa = Math.max(0, plan.queueDe - 1);
      scanPoser(out, bande.w, bande.h, bande.d, bande.w, qa + plan.decalage, y0, qa, y0, xB - qa + 1, y1 - y0 + 1, clair);
    }
    let dessinees = 0;
    const encreHex = hexRVB(encre);
    plan.glyphes.forEach(gl => {
      const x = Math.round(gl.x);
      const md = modeles.get(gl.c);
      if (md) {
        scanPoser(out, bande.w, bande.h, md.d, md.w, x, base - (md.base - md.sy), md.sx, md.sy, md.lw, md.lh, clair);
      } else {
        const l = scanLettreDessinee(gl.c, police, encreHex, clair);
        dessinees++;
        scanPoser(out, bande.w, bande.h, l.d, l.w, x - l.sx, base - l.base, 0, 0, l.w, l.h, clair);
      }
    });
    // Le cliché couvre juste ce qui a changé, de la première lettre touchée
    // au bout de la ligne (ou à son nouveau bout, s'il s'allonge).
    const cx0 = Math.max(0, xA - 2), cx1 = Math.min(bande.w - 1, Math.max(xB, finNeuve + marge) + 2);
    const cw = cx1 - cx0 + 1, ch = y1 - y0 + 1;
    const cv = document.createElement('canvas');
    cv.width = cw; cv.height = ch;
    const img = new ImageData(cw, ch);
    for (let y = 0; y < ch; y++) img.data.set(out.subarray(((y0 + y) * bande.w + cx0) * 4, ((y0 + y) * bande.w + cx0 + cw) * 4), y * cw * 4);
    cv.getContext('2d').putImageData(img, 0, 0);
    return {
      img: cv.toDataURL('image/png'),
      x: zone.x + cx0 / k, y: zone.y + y0 / k, w: cw / k, h: ch / k,
      base: zone.y + base / k,
      texte, dessinees, lettres: plan.glyphes.length,
      // Le texte qui part, invisible, sous le cliché : du premier mot
      // touché au bout de la ligne, pour que la page reste cherchable.
      invisible: (() => {
        const premier = motsLigne.find(m => m.i + m.t.length > plan.debut) || motsLigne[0];
        const der = motsLigne[motsLigne.length - 1];
        const finNeuf = der.i + der.t.length + (texte.length - avant.length);
        const x = Math.min(premier.x, zone.x + cx0 / k);
        return { t: texte.slice(premier.i, finNeuf), x, base: zone.y + base / k, w: zone.x + (cx0 + cw) / k - x };
      })(),
    };
  }

  // Ce qui, dans la mise en forme, doit rester tel quel pour que le cliché
  // dise vrai : corps, graisse, italique, couleur.
  function scanStyle(runs) {
    return JSON.stringify(Array.from(new Set((runs || []).map(r => [Math.round(r.size * 100), r.gras ? 1 : 0, r.italique ? 1 : 0, r.color].join('|')))).sort());
  }

  // Le cliché vaut tant que le texte et la mise en forme sont ceux pour
  // lesquels il a été fabriqué.
  function scanClicheValide(a) {
    return !!(a && a.type === 'edit' && a.cliche && a.cliche.img && a.scan
      && a.cliche.texte === runsTexte(a.runs) && scanStyle(a.runs) === a.scan.style);
  }

  // Les mots reconnus d'un bloc, avec leur place dans le texte du bloc :
  // c'est ce qui permet de retrouver, sur le scan, la lettre à changer.
  function scanNoter(a, cible, p) {
    if (!p || !p.ocr || !p.ocr.mots) return;
    const mots = [];
    let pos = 0, tout = true;
    (cible.lignesBouts || []).forEach((bs, li) => {
      const base = cible.lignesBase && cible.lignesBase[li] != null ? cible.lignesBase[li] : cible.base;
      bs.forEach(b => (b.pos || []).forEach(q => {
        if (!q.ocr) tout = false;
        const lead = (q.t.match(/^\s*/) || [''])[0].length;
        const t = q.t.trim();
        if (t && q.ocr) mots.push({ i: pos + lead, t, x: q.x, w: q.w, y: q.ocr.y, h: q.ocr.h, base, ligne: li });
        pos += q.t.length;
      }));
    });
    if (!tout || !mots.length || pos !== (a.origine && a.origine.texte || '').length) return;
    a.scan = { mots, size: cible.size, style: scanStyle(a.runs) };
  }

  // Après une saisie : on fabrique le cliché, ou on dit pourquoi la
  // correction reste posée avec une police.
  async function scanApresSaisie(a, p) {
    if (!a || !a.scan || !p) return;
    const texte = runsTexte(a.runs);
    if (a.origine && texte === a.origine.texte) {
      if (a.cliche) { a.cliche = null; edDrawOverlay(); }
      return;
    }
    if (scanClicheValide(a)) return;
    let r = null;
    try {
      setLast('Correction fidèle au scan : recherche des lettres…');
      r = await scanCliche(p, a, texte);
    } catch (e) { signaler('Correction fidèle au scan', e); r = { raison: 'erreur' }; }
    // Le texte a encore changé entre-temps : ce cliché ne vaut plus.
    if (runsTexte(a.runs) !== texte) return;
    if (r && r.img) {
      a.cliche = r;
      setLast(r.dessinees
        ? 'Correction fidèle au scan : ' + (r.lettres - r.dessinees) + ' lettre(s) reprise(s) du scan, ' + r.dessinees + ' dessinée(s) dans la police la plus proche.'
        : 'Correction fidèle au scan : toutes les lettres sont reprises du scan.');
    } else {
      a.cliche = null;
      setLast('Correction posée avec une police proche (' + ((r && r.raison) || 'raison inconnue') + ').');
    }
    state.touched = true;
    edDrawOverlay();
  }
