/*
 * Plusieurs postes sur le même registre.
 *
 * Quand les données vivent sur le serveur, deux collègues peuvent ouvrir la même année. Chaque
 * enregistrement écrit tout le registre d'un bloc : sans précaution, le dernier qui enregistre
 * efface ce que l'autre vient de faire. Une pièce saisie disparaît, et personne ne le voit.
 *
 * Ces tests simulent un disque partagé et deux postes qui travaillent en même temps.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../src/registre.js');

/** Un disque partagé, avec la même règle que le processus principal (desktop/main.js, files:save). */
function disquePartage() {
  const fichiers = new Map();
  const F = {
    dir: async () => '\\\\SERVEUR\\Partage\\ComptaBlonay',
    years: async () => Array.from(fichiers.keys()).map(Number),
    load: async (y) => (fichiers.has(String(y)) ? fichiers.get(String(y)) : null),
    save: async (y, texte, attendu) => {
      const actuel = fichiers.has(String(y)) ? fichiers.get(String(y)) : null;
      if (attendu !== undefined && actuel !== null && actuel !== attendu) return { conflit: true, disque: actuel };
      fichiers.set(String(y), String(texte));
      return true;
    },
    attach: async () => ({}), read: async () => null, remove: async () => true,
  };
  return { fichiers, poste: () => R.fileStorage(F) };
}

function piece(reg, no, montant, extra) {
  const p = R.newPiece(reg);
  Object.assign(p, {
    no, date: `${reg.annee}-03-0${(no % 9) + 1}`, type: 'REMBOURSEMENT', detail: `achat ${no}`,
    personne: 'A. Berger', compte: '51000.3185.00', montant, sens: 'credit',
  }, extra || {});
  return R.upsertPiece(reg, p);
}

async function anneeCommune() {
  const d = disquePartage();
  const depart = R.emptyRegister(2026, { openingAmount: 500 });
  piece(depart, 1, 10);
  piece(depart, 2, 20);
  d.fichiers.set('2026', R.serialize(depart));
  return d;
}

test('deux postes enregistrent chacun une pièce : aucune ne se perd', async () => {
  const d = await anneeCommune();
  const A = d.poste(); const B = d.poste();
  const regA = await A.load(2026); const regB = await B.load(2026);

  piece(regA, 3, 30);
  assert.equal((await A.save(regA)).fusion, null, 'A écrit le premier : rien à fusionner');

  piece(regB, 4, 40, { detail: 'achat de B' });
  const r = await B.save(regB);
  assert.ok(r.fusion, 'B doit s\'apercevoir que A a écrit entre-temps');
  assert.equal(r.fusion.reprises, 1);

  const surDisque = R.parse(d.fichiers.get('2026'));
  assert.deepEqual(surDisque.pieces.map((p) => p.no), [1, 2, 3, 4], 'la pièce de A ET celle de B');
  // et l'écran de B montre aussitôt la pièce de A
  assert.deepEqual(regB.pieces.map((p) => p.no), [1, 2, 3, 4]);
});

test('sans autre poste, rien ne change : pas de fusion', async () => {
  const d = await anneeCommune();
  const A = d.poste();
  const reg = await A.load(2026);
  piece(reg, 3, 30);
  assert.equal((await A.save(reg)).fusion, null);
  piece(reg, 4, 40);
  assert.equal((await A.save(reg)).fusion, null, 'le second enregistrement part de ce que A a écrit lui-même');
});

test('une modification de l\'autre poste est gardée quand ce poste n\'y a pas touché', async () => {
  const d = await anneeCommune();
  const A = d.poste(); const B = d.poste();
  const regA = await A.load(2026); const regB = await B.load(2026);

  const p1 = regA.pieces.find((p) => p.no === 1);
  R.upsertPiece(regA, Object.assign({}, p1, { montant: 11.5 }));
  await A.save(regA);

  piece(regB, 3, 30); // B touche à autre chose
  await B.save(regB);
  const surDisque = R.parse(d.fichiers.get('2026'));
  assert.equal(surDisque.pieces.find((p) => p.no === 1).montant, 11.5, 'la correction de A survit');
  assert.ok(surDisque.pieces.some((p) => p.no === 3));
});

test('la même pièce modifiée des deux côtés : la plus récente l\'emporte, et c\'est dit', async () => {
  const d = await anneeCommune();
  const A = d.poste(); const B = d.poste();
  const regA = await A.load(2026); const regB = await B.load(2026);
  const id = regA.pieces.find((p) => p.no === 2).id;

  R.upsertPiece(regA, Object.assign({}, regA.pieces.find((p) => p.id === id), { montant: 21 }));
  regA.pieces.find((p) => p.id === id).updatedAt = '2026-03-01T10:00:00.000Z';
  await A.save(regA);

  R.upsertPiece(regB, Object.assign({}, regB.pieces.find((p) => p.id === id), { montant: 22 }));
  regB.pieces.find((p) => p.id === id).updatedAt = '2026-03-01T11:00:00.000Z';
  const r = await B.save(regB);

  assert.equal(r.fusion.conflits.length, 1);
  assert.equal(r.fusion.conflits[0].no, 2);
  assert.equal(R.parse(d.fichiers.get('2026')).pieces.find((p) => p.id === id).montant, 22, 'B a modifié en dernier');
});

test('une pièce supprimée d\'un côté mais modifiée de l\'autre est gardée', async () => {
  // une suppression perdue se refait d'un clic ; une saisie perdue ne se retrouve pas
  const d = await anneeCommune();
  const A = d.poste(); const B = d.poste();
  const regA = await A.load(2026); const regB = await B.load(2026);
  const id = regA.pieces.find((p) => p.no === 2).id;

  R.removePiece(regA, id);
  await A.save(regA);

  R.upsertPiece(regB, Object.assign({}, regB.pieces.find((p) => p.id === id), { montant: 99 }));
  const r = await B.save(regB);
  assert.ok(r.fusion.conflits.some((c) => c.supprimeeAilleurs));
  assert.equal(R.parse(d.fichiers.get('2026')).pieces.find((p) => p.id === id).montant, 99);
});

test('une suppression sans autre changement passe', async () => {
  const d = await anneeCommune();
  const A = d.poste(); const B = d.poste();
  const regA = await A.load(2026); const regB = await B.load(2026);
  R.removePiece(regA, regA.pieces.find((p) => p.no === 2).id);
  await A.save(regA);
  piece(regB, 3, 30);
  await B.save(regB);
  assert.deepEqual(R.parse(d.fichiers.get('2026')).pieces.map((p) => p.no), [1, 3]);
});

test('les deux postes prennent « le numéro suivant » : les deux pièces restent, et le doublon est signalé', async () => {
  const d = await anneeCommune();
  const A = d.poste(); const B = d.poste();
  const regA = await A.load(2026); const regB = await B.load(2026);
  piece(regA, 3, 30);
  await A.save(regA);
  piece(regB, 3, 33);
  const r = await B.save(regB);
  assert.deepEqual(r.fusion.doublons, [3]);
  assert.equal(R.parse(d.fichiers.get('2026')).pieces.filter((p) => p.no === 3).length, 2, 'aucune des deux n\'est perdue');
});

test('le solde à nouveau changé par l\'autre poste est repris', async () => {
  const d = await anneeCommune();
  const A = d.poste(); const B = d.poste();
  const regA = await A.load(2026); const regB = await B.load(2026);
  regA.opening.amount = 612.4;
  await A.save(regA);
  piece(regB, 3, 30);
  await B.save(regB);
  assert.equal(R.parse(d.fichiers.get('2026')).opening.amount, 612.4);
});

test('un comptage de caisse fait sur l\'autre poste est gardé', async () => {
  const d = await anneeCommune();
  const A = d.poste(); const B = d.poste();
  const regA = await A.load(2026); const regB = await B.load(2026);
  R.upsertCount(regA, { date: '2026-03-15', counts: { 100: 2 } });
  await A.save(regA);
  piece(regB, 3, 30);
  await B.save(regB);
  assert.equal(R.parse(d.fichiers.get('2026')).comptages.length, 1);
});

test('une restauration de sauvegarde remplace, elle ne fusionne pas', async () => {
  const d = await anneeCommune();
  const A = d.poste(); const B = d.poste();
  const regA = await A.load(2026);
  await B.load(2026);
  piece(regA, 3, 30);
  await A.save(regA);
  // B restaure une sauvegarde qui n'a que la pièce 1 : c'est un remplacement voulu
  const sauvegarde = R.emptyRegister(2026, { openingAmount: 500 });
  piece(sauvegarde, 1, 10);
  const r = await B.save(sauvegarde, { remplacer: true });
  assert.equal(r.fusion, null);
  assert.deepEqual(R.parse(d.fichiers.get('2026')).pieces.map((p) => p.no), [1]);
});

test('un registre illisible sur le disque n\'est jamais écrasé', async () => {
  const d = await anneeCommune();
  const A = d.poste();
  const reg = await A.load(2026);
  d.fichiers.set('2026', '{ ceci n\'est pas du JSON');
  piece(reg, 3, 30);
  await assert.rejects(() => A.save(reg), /illisible/);
  assert.equal(d.fichiers.get('2026'), '{ ceci n\'est pas du JSON', 'le fichier est resté tel quel');
});

test('une année créée des deux côtés garde les pièces des deux', async () => {
  const d = disquePartage();
  const A = d.poste(); const B = d.poste();
  // les deux postes ouvrent une année qui n'existe pas encore
  assert.equal(await A.load(2027), null);
  assert.equal(await B.load(2027), null);
  const regA = R.emptyRegister(2027); piece(regA, 1, 10);
  const regB = R.emptyRegister(2027); piece(regB, 2, 20);
  await A.save(regA);
  const r = await B.save(regB);
  assert.ok(r.fusion);
  assert.deepEqual(R.parse(d.fichiers.get('2027')).pieces.map((p) => p.no), [1, 2]);
});

/* ---- Le fichier rangé sous une année est le journal de CETTE année ---- */

test('un journal rangé sous une année qui en déclare une autre n\'est pas ouvert', async () => {
  const d = disquePartage();
  const A = d.poste();
  const vrai2025 = R.emptyRegister(2025); piece(vrai2025, 1, 4825.55);
  await A.save(vrai2025);
  // quelqu'un pose, dans le dossier de 2026, un journal qui se dit de 2025 et porte une pièce de plus
  const plante = R.emptyRegister(2025); piece(plante, 99, 1);
  d.fichiers.set('2026', R.serialize(plante));
  const lu = await A.loadStored(2026);
  assert.equal(lu.reg, null);
  assert.match(lu.error, /déclare l'année 2025/);
  assert.equal(await A.load(2026), null, 'aucun journal à ouvrir : rien ne pourra être enregistré ailleurs');
  // … et le vrai journal 2025 n'a pas bougé
  assert.deepEqual((await A.load(2025)).pieces.map((p) => p.no), [1]);
});

test('un journal remplacé en cours de route par celui d\'une autre année : rien n\'est écrit, rien n\'est repris', async () => {
  const d = disquePartage();
  const A = d.poste();
  const reg = R.emptyRegister(2026); piece(reg, 1, 10);
  await A.save(reg);
  const ouvert = await A.load(2026);
  const intrus = R.emptyRegister(2025); piece(intrus, 77, 5);
  d.fichiers.set('2026', R.serialize(intrus));
  // relire : le journal ouvert ne reprend rien de l'intrus
  assert.equal(await A.relire(ouvert), null);
  assert.deepEqual(ouvert.pieces.map((p) => p.no), [1]);
  // enregistrer : refus net, le fichier n'est pas écrasé par une fusion des deux années
  piece(ouvert, 2, 20);
  await assert.rejects(() => A.save(ouvert), /déclare maintenant l'année 2025/);
  assert.equal(ouvert.annee, 2026);
  assert.deepEqual(R.parse(d.fichiers.get('2026')).pieces.map((p) => p.no), [77], 'rien n\'a été écrit par-dessus');
});

test('des champs qui ne sont pas du texte n\'empêchent pas d\'ouvrir l\'année', () => {
  const brut = { annee: 2026, caisse: { a: 1 }, visas: { responsable: ['x'], boursier: 12 }, updatedAt: '<b>', opening: { date: 'hier', amount: 'beaucoup' },
    pieces: [{ id: 'p1', no: 1, date: '2026-01-05', type: 1, objet: {}, classe: [1], periode: 5, detail: ['a'], personne: { n: 1 }, libelle: ['x'], compte: 12, montant: 5, sens: 'credit', ref: {}, scanKey: [], doutes: [{}, 'un doute', 3], justificatifs: [{ name: 12 }, { name: 'ticket.pdf', size: 'gros' }, null] },
      { id: 'p2', no: 2, date: '2026-01-06', type: 'FRAIS', objet: 'Matériel', libelle: 'x'.repeat(5000), compte: '51000.3185.00', montant: 7, sens: 'debit' }] };
  const reg = R.normalizeRegister(brut);
  assert.ok(reg);
  assert.equal(reg.caisse, require('../src/parser.js').DEFAULT_CAISSE);
  assert.deepEqual(reg.visas, { responsable: '', boursier: '12' });
  assert.match(reg.updatedAt, /^\d{4}-\d{2}-\d{2}T/);
  const p = reg.pieces.find((x) => x.id === 'p1');
  for (const k of ['type', 'classe', 'periode', 'detail', 'personne', 'libelle', 'compte', 'ref', 'scanKey', 'objet']) assert.equal(typeof p[k], 'string', k);
  assert.equal(p.type, '1'); assert.equal(p.periode, '5'); assert.equal(p.compte, '12'); assert.equal(p.objet, 'Autre'); assert.equal(p.personne, '');
  assert.deepEqual(p.doutes, ['un doute', '3']);
  assert.deepEqual(p.justificatifs.map((j) => j.name), ['ticket.pdf']);
  assert.equal(reg.pieces.find((x) => x.id === 'p2').libelle.length, 500, 'un libellé démesuré est borné');
  // tout ce qui s'en sert tourne sans lever : le journal, le contrôle, le texte enregistré
  assert.doesNotThrow(() => R.journal(reg));
  assert.doesNotThrow(() => { for (const x of reg.pieces) R.validate(x, reg); });
  assert.doesNotThrow(() => R.serialize(reg));
});
