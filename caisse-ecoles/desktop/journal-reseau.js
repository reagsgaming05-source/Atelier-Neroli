'use strict';
/*
 * Lecture du journal réseau de Chromium (« --log-net-log=fichier ») : qui la fenêtre ET son moteur
 * ont-ils cherché à joindre ? Sert au test de fumée (smoke-test.js) : à chaque version, on lance
 * la vraie application, on s'en sert, et on exige que rien n'ait visé autre chose que ce poste —
 * pas même une tentative arrêtée par la garde (hors-ligne.js). N'est pas livré avec l'application.
 *
 * Le journal est du JSON : { constants, events: [{ params: { url, host, address… } }, …] }.
 * Chromium l'écrit au fil de l'eau ; fermé brutalement, il peut lui manquer « ]} ».
 */

function lire(texte) {
  const t = String(texte == null ? '' : texte);
  try { return JSON.parse(t); } catch (e) { /* tronqué : on le referme */ }
  const coupe = t.replace(/[\s,]+$/, '');
  for (const fin of [']}', '}]}', '"}]}']) {
    try { return JSON.parse(coupe + fin); } catch (e) { /* essai suivant */ }
  }
  return null;
}

const LOCAUX = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
// le mandataire qui n'existe pas (hors-ligne.js) : y arriver, c'est avoir tenté de sortir
const TROU_NOIR = /^127\.0\.0\.1:9$/;
// l'hôte s'arrête au premier caractère qui n'en fait pas partie (« site=http://127.0.0.1; … »)
const AVEC_SCHEMA = /\b(?:https?|wss?|ftp|quic):\/\/([a-z0-9.\-_~\[\]:@%]+)/gi;
// champs qui portent un hôte sans schéma (résolution de nom, socket, groupe de connexions)
const CLES_HOTE = new Set(['host', 'host_and_port', 'address', 'group_id', 'hostname', 'server', 'proxy_server', 'dns_query_name', 'qname']);

function hoteSeul(h) {
  let x = String(h).trim().toLowerCase().replace(/^.*@/, '');
  if (x.startsWith('[')) return x.slice(0, x.indexOf(']') + 1);
  return x.replace(/:\d+$/, '');
}

/** Un hôte nu (« exemple.ch:443 », « 10.0.0.1 », « 127.0.0.1:9 ») sort-il du poste ? */
function sort(h) {
  const x = String(h).trim().toLowerCase();
  if (!x) return false;
  if (TROU_NOIR.test(x)) return true;
  return !LOCAUX.has(hoteSeul(x));
}

/**
 * Les hôtes hors du poste que le journal mentionne, triés, sans doublon ; [] si rien n'est sorti
 * ni n'a tenté de sortir ; null si le journal est illisible (le test doit alors échouer : un
 * contrôle qui ne lit rien ne prouve rien).
 */
function horsDuPoste(texte) {
  const j = lire(texte);
  if (!j || !Array.isArray(j.events)) return null;
  const vus = new Set();
  const noter = (h) => { if (sort(h)) vus.add(String(h).trim().toLowerCase()); };
  const parcourir = (v, cle) => {
    if (v == null) return;
    if (typeof v === 'string') {
      let m; let avecSchema = false;
      AVEC_SCHEMA.lastIndex = 0;
      while ((m = AVEC_SCHEMA.exec(v))) { avecSchema = true; noter(m[1]); }
      // hôte nu : seulement dans les champs faits pour cela, et s'il en a la forme
      if (!avecSchema && cle && CLES_HOTE.has(cle) && /^[a-z0-9.\-\[\]:~_]+$/i.test(v.trim()) && /[.:]/.test(v)) noter(v);
      return;
    }
    if (Array.isArray(v)) { for (const x of v) parcourir(x, cle); return; }
    if (typeof v === 'object') { for (const k of Object.keys(v)) parcourir(v[k], k); }
  };
  for (const e of j.events) parcourir(e && e.params, '');
  return [...vus].sort();
}

module.exports = { lire, horsDuPoste, sort };
