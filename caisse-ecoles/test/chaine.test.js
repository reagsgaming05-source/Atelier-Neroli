'use strict';
/*
 * La chaîne qui fabrique et publie le zip (.github/workflows/build-caisse-windows.yml). C'est elle
 * qui décide de ce que l'école télécharge : ses règles de sécurité sont tenues ici, pour qu'une
 * retouche ne les défasse pas sans que cela se voie.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

// (fins de ligne ramenées à « \n » : sous Windows, git rend les fichiers en « \r\n »)
const flux = fs.readFileSync(path.join(__dirname, '..', '..', '.github', 'workflows', 'build-caisse-windows.yml'), 'utf8').replace(/\r\n?/g, '\n');
// les tâches, découpées à leur titre (« build: », « publier: », au second niveau de « jobs: »)
const taches = (() => {
  const corps = flux.slice(flux.indexOf('\njobs:\n') + 7);
  const out = {};
  let nom = null;
  for (const ligne of corps.split('\n')) {
    const m = /^ {2}([A-Za-z_][\w-]*):\s*$/.exec(ligne);
    if (m) { nom = m[1]; out[nom] = ''; } else if (nom) out[nom] += `${ligne}\n`;
  }
  return out;
})();

test('le jeton ne peut écrire que dans la tâche qui publie', () => {
  assert.deepEqual(Object.keys(taches), ['build', 'publier']);
  // pour toute la chaîne : lecture seule
  assert.match(flux, /\npermissions:\n {2}contents: read\n/);
  assert.equal((flux.match(/contents: write/g) || []).length, 1, 'le droit d\'écrire est donné à plus d\'un endroit');
  assert.match(taches.publier, /^ {4}permissions:\n {6}contents: write\n {6}actions: read\n/m);
  assert.doesNotMatch(taches.build, /permissions:/, '« build » ne doit recevoir aucun droit de plus');
  // la construction ne laisse pas le jeton dans son dossier de travail
  assert.match(taches.build, /uses: actions\/checkout@[0-9a-f]{40}[^\n]*\n {8}with:\n(?: {10}#[^\n]*\n)* {10}persist-credentials: false/);
  // elle n'utilise le jeton nulle part
  assert.doesNotMatch(taches.build, /github\.token|GH_TOKEN|GITHUB_TOKEN|secrets\./);
});

test('la tâche qui publie ne lance rien d\'autre que la publication', () => {
  const p = taches.publier;
  assert.match(p, /^ {4}needs: build$/m);
  assert.match(p, /^ {4}if: github\.event_name == 'push' \|\| github\.event_name == 'workflow_dispatch'$/m);
  // ni dépendances, ni tests, ni programme téléchargé, ni le code du dépôt
  for (const interdit of [/\bnpm\b/, /\bnpx\b/, /\bnode\b/, /actions\/checkout/, /\bpip\b/, /Invoke-WebRequest/, /\bwget\b/, /\bbash -c\b/, /\beval\b/]) assert.doesNotMatch(p, interdit, String(interdit));
  // elle reprend le zip construit, et vérifie que c'est bien lui avant de le déposer
  assert.match(p, /gh run download "\$GITHUB_RUN_ID"[^\n]*--name ComptaBlonay-windows/);
  assert.match(p, /ATTENDUE: \$\{\{ needs\.build\.outputs\.empreinte \}\}/);
  assert.match(p, /\[ "\$lue" != "\$ATTENDUE" \][^\n]*exit 1/);
  assert.match(taches.build, /^ {4}outputs:\n {6}empreinte: \$\{\{ steps\.zip\.outputs\.empreinte \}\}$/m);
  // ce qui est publié est relu au bout du lien de téléchargement, puis son empreinte est inscrite sur la page
  assert.match(p, /servi\(\)/);
  assert.match(p, /Empreinte SHA-256 du zip : \$empreinte/);
});

test('chaque action est figée à un commit, et rien de téléchargé n\'entre dans le zip sans son empreinte', () => {
  const actions = flux.match(/^\s*-?\s*uses: .*$/gm) || [];
  assert.ok(actions.length >= 4);
  for (const a of actions) assert.match(a, /uses: [\w.-]+\/[\w.-]+@[0-9a-f]{40}( |$)/, `action non figée à un commit : ${a.trim()}`);
  // Tesseract et ses deux modèles, le zip de Décompte DGEO, le moteur Electron
  assert.equal((taches.build.match(/Verifier-Empreinte \S+ "[0-9a-f]{64}"/g) || []).length, 3, 'Tesseract et ses modèles');
  assert.match(taches.build, /\$attendue = "[0-9a-f]{64}"[^\n]*\n\s*\$lue = \(Get-FileHash decompte\.zip -Algorithm SHA256\)\.Hash\.ToLower\(\)\n\s*if \(\$lue -ne \$attendue\) \{ throw/);
  assert.ok(taches.build.indexOf('Get-FileHash decompte.zip') < taches.build.indexOf('Expand-Archive decompte.zip'), 'le zip de Décompte DGEO est ouvert avant d\'être vérifié');
  assert.match(taches.build, /checksums\.json[\s\S]{0,600}Get-FileHash \$zip\.FullName -Algorithm SHA256[\s\S]{0,200}throw "Empreinte inattendue/);
  // aucune adresse « la dernière version » : ce qui est téléchargé est une version précise
  assert.doesNotMatch(taches.build, /releases\/latest\b/);
  // les dépendances viennent du fichier de verrou, pas de « la dernière qui convient »
  assert.doesNotMatch(flux, /\bnpm install\b/);
  assert.ok((taches.build.match(/\bnpm ci\b/g) || []).length >= 2);
});

test('rien d\'un poste ni d\'une caisse ne part dans le zip', () => {
  const b = taches.build;
  const garde = b.indexOf('Rien d\'un poste ni d\'une caisse dans le dossier à publier');
  assert.ok(garde > 0 && garde < b.indexOf('- name: Archive zip'), 'le contrôle doit précéder la mise en zip');
  for (const nom of ['data', 'donnees.txt', 'serveur.txt', 'vocabulaire-noms.js', 'registre.json', 'caisse.log']) assert.ok(b.slice(garde).includes(`'${nom}'`), nom);
  assert.match(b.slice(garde), /if \(\$restes\) \{ throw/);
  // la page est construite sans les noms de personnes
  assert.match(b, /npm run build:public/);
});
