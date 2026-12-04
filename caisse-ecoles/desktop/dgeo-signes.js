/*
 * Posé dans la page de Décompte DGEO par Compta Blonay (main.js, à chaque chargement), comme
 * son thème : rien n'est modifié dans Décompte DGEO lui-même.
 *
 * Au-dessus de « Glissez le PDF ici », la liste des décomptes signés revenus du copieur (le bac
 * « Décomptes\À faire » de la caisse, servi par la passerelle : /compta/decomptes-signes). Un clic
 * sur « Analyser » donne le scan à Décompte DGEO comme si on l'avait déposé, avec le type
 * d'activité déjà choisi : plus besoin d'aller chercher le fichier dans l'Explorateur.
 */
(function () {
  'use strict';
  if (window.__comptaSignes) { window.__comptaSignes.rafraichir(); return; }
  const drop = document.getElementById('drop');
  const section = drop && drop.closest('section');
  if (!section) return; // page d'attente, ou une autre version de Décompte DGEO

  const boite = document.createElement('div');
  boite.id = 'compta-signes';
  boite.className = 'bandeau info';
  boite.hidden = true;
  section.insertBefore(boite, section.querySelector('.row') || drop);

  const style = document.createElement('style');
  style.textContent = '#compta-signes{display:flex;flex-direction:column;gap:8px;margin:10px 0 14px}'
    + '#compta-signes .cs-titre{font-weight:650}'
    + '#compta-signes .cs-ligne{display:flex;align-items:center;gap:10px;flex-wrap:wrap}'
    + '#compta-signes .cs-nom{flex:1;min-width:200px}'
    + '#compta-signes .cs-genre{font-size:11.5px;font-weight:600;padding:1px 8px;border-radius:999px;background:rgba(0,0,0,.06)}'
    + '#compta-signes .cs-note{font-size:12px;opacity:.75}'
    + '#compta-signes .cs-erreur{color:#b3261e}';
  document.head.appendChild(style);

  const el = (tag, cls, texte) => { const n = document.createElement(tag); if (cls) n.className = cls; if (texte != null) n.textContent = texte; return n; };
  let erreur = '';

  async function dejaLus() {
    try {
      const r = await fetch('/api/dossiers', { cache: 'no-store' });
      return r.ok ? new Set((await r.json()).map((d) => d.filename)) : new Set();
    } catch (e) { return new Set(); }
  }

  async function rafraichir() {
    let liste = [];
    try {
      const r = await fetch('/compta/decomptes-signes', { cache: 'no-store' });
      if (r.ok) liste = await r.json();
    } catch (e) { /* passerelle absente : rien à montrer */ }
    const lus = liste.length ? await dejaLus() : new Set();
    boite.textContent = '';
    boite.hidden = !liste.length && !erreur;
    if (!liste.length && !erreur) return;
    const n = liste.length;
    boite.append(el('div', 'cs-titre', n ? `${n} décompte${n > 1 ? 's' : ''} signé${n > 1 ? 's' : ''} revenu${n > 1 ? 's' : ''} du copieur` : 'Décomptes signés revenus du copieur'));
    for (const s of liste) {
      const ligne = el('div', 'cs-ligne');
      ligne.append(el('span', 'cs-genre', s.genre), el('span', 'cs-nom', s.nom.replace(/\.pdf$/i, '')));
      const lu = lus.has(s.nom);
      if (lu) ligne.append(el('span', 'cs-note', 'déjà lu sur ce PC : à reprendre dans la liste plus haut'));
      const b = el('button', 'small' + (lu ? '' : ' primary'), lu ? 'Relire' : 'Analyser');
      b.type = 'button';
      b.title = `Lire ce dossier dans Décompte DGEO (type : ${s.genre})`;
      b.addEventListener('click', () => analyser(s.genre, s.nom));
      ligne.append(b);
      boite.append(ligne);
    }
    if (erreur) boite.append(el('div', 'cs-erreur', erreur));
    boite.append(el('div', 'cs-note', 'Ce sont les fiches DECOMPTE marquées « Décompte à faire », revenues signées du copieur (dossier Décomptes\\À faire de la caisse). « Fait », dans la Boîte de réception de la caisse, les retire de cette liste.'));
  }

  async function analyser(genre, nom) {
    erreur = '';
    let fichier;
    try {
      const r = await fetch(`/compta/decompte-signe?genre=${encodeURIComponent(genre)}&nom=${encodeURIComponent(nom)}`, { cache: 'no-store' });
      if (!r.ok) throw new Error(((await r.json().catch(() => ({}))).detail) || r.statusText);
      fichier = new File([await r.blob()], nom, { type: 'application/pdf' });
    } catch (e) {
      erreur = `« ${nom} » n'a pas pu être ouvert : ${e.message}`;
      await rafraichir();
      return false;
    }
    const type = document.getElementById('type-select');
    if (type) type.value = genre === 'Camp' ? 'camp' : 'course';
    const input = document.getElementById('file');
    const dt = new DataTransfer();
    dt.items.add(fichier);
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    drop.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return true;
  }

  // la lecture finie, « déjà lu » se met à jour (la barre d'attente perd sa classe « on »)
  const attente = document.getElementById('progress');
  if (attente) {
    let enCours = attente.classList.contains('on');
    new MutationObserver(() => {
      const on = attente.classList.contains('on');
      if (enCours && !on) rafraichir();
      enCours = on;
    }).observe(attente, { attributes: true, attributeFilter: ['class'] });
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) rafraichir(); });
  setInterval(() => { if (!document.hidden) rafraichir(); }, 30000);

  window.__comptaSignes = { rafraichir, analyser };
  rafraichir();
})();
