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

const inverse = (o) => { const m = new Map(); for (const k of Object.keys(o && typeof o === 'object' ? o : {})) m.set(o[k], k); return m; };

/**
 * Le journal, source par source. Rend null s'il est illisible (le test doit alors échouer : un
 * contrôle qui ne lit rien ne prouve rien), sinon :
 *  - dehors : les hôtes hors du poste que quelque chose a cherché à joindre, triés, sans doublon ;
 *  - sondes : les adresses qu'une prise UDP a seulement « visées » sans rien envoyer. Chromium
 *    demande ainsi au système s'il a une route IPv6 (adresse témoin 2001:4860:4860::8888) : aucun
 *    octet ne part, mais on le dit plutôt que de le taire ;
 *  - details : pour chaque source en cause, son genre, ses événements et ce qui l'a déclenchée.
 */
function analyser(texte) {
  const j = lire(texte);
  if (!j || !Array.isArray(j.events)) return null;
  const evenements = inverse(j.constants && j.constants.logEventTypes);
  const genres = inverse(j.constants && j.constants.logSourceType);
  const sources = new Map();
  let sansSource = 0;
  const source = (e) => {
    const id = e && e.source && e.source.id != null ? `s${e.source.id}` : `sans-source-${sansSource++}`;
    if (!sources.has(id)) sources.set(id, { genre: (e && e.source && genres.get(e.source.type)) || '', evenements: new Set(), hotes: new Set(), origine: null, noms: new Set() });
    return sources.get(id);
  };
  for (const e of j.events) {
    const s = source(e);
    if (e && e.type != null && evenements.has(e.type)) s.evenements.add(evenements.get(e.type));
    const p = e && e.params;
    if (p && p.source_dependency && p.source_dependency.id != null) s.origine = `s${p.source_dependency.id}`;
    for (const k of ['host', 'url', 'qname', 'dns_query_name']) if (p && typeof p[k] === 'string') s.noms.add(p[k].slice(0, 120));
    const noter = (h) => { if (sort(h)) s.hotes.add(String(h).trim().toLowerCase()); };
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
    parcourir(p, '');
  }
  const dehors = new Set(); const sondes = new Set(); const details = [];
  const ECHANGE = ['UDP_BYTES_SENT', 'UDP_BYTES_RECEIVED', 'UDP_SEND_ERROR'];
  // Une prise UDP apparaît sous deux sources : l'enveloppe (UDP_CLIENT_SOCKET : ouverte, connectée)
  // et la prise elle-même (UDP_SOCKET), qui porte les octets envoyés ou reçus. L'enveloppe n'a rien
  // échangé si aucune des prises qu'elle a ouvertes n'a rien échangé.
  const UDP = new Set(['UDP_SOCKET', 'UDP_CLIENT_SOCKET']);
  const ouvertesPar = new Map();
  for (const [id, s] of sources) if (s.origine) { if (!ouvertesPar.has(s.origine)) ouvertesPar.set(s.origine, []); ouvertesPar.get(s.origine).push(id); }
  const aEchange = (id, niveau) => {
    const s = sources.get(id);
    if (!s) return false;
    if (ECHANGE.some((n) => s.evenements.has(n))) return true;
    return niveau < 3 && (ouvertesPar.get(id) || []).some((e) => UDP.has(sources.get(e).genre) && aEchange(e, niveau + 1));
  };
  for (const [id, s] of sources) {
    if (!s.hotes.size) continue;
    // une prise UDP « connectée » qui n'a rien envoyé ni reçu : rien n'est parti sur le réseau
    const sonde = UDP.has(s.genre) && !aEchange(id, 0);
    for (const h of s.hotes) (sonde ? sondes : dehors).add(h);
    const o = s.origine && sources.get(s.origine);
    details.push({ hotes: [...s.hotes].sort(), genre: s.genre || '?', sonde, evenements: [...s.evenements].sort().slice(0, 12),
      declenchePar: o ? { genre: o.genre || '?', noms: [...o.noms].slice(0, 4), evenements: [...o.evenements].sort().slice(0, 8) } : null });
  }
  for (const h of dehors) sondes.delete(h); // vu ailleurs que dans une sonde : c'est une sortie
  return { dehors: [...dehors].sort(), sondes: [...sondes].sort(), details: details.slice(0, 20) };
}

/**
 * Les hôtes hors du poste que le journal mentionne, triés, sans doublon ; [] si rien n'est sorti
 * ni n'a tenté de sortir ; null si le journal est illisible.
 */
function horsDuPoste(texte) {
  const a = analyser(texte);
  return a ? a.dehors : null;
}

module.exports = { lire, analyser, horsDuPoste, sort };
