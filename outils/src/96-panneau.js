  // =====================================================================
  //  Tool panel
  // =====================================================================
  // La colonne d'actions : tout ce que l'application sait faire, écrit en
  // mots et rangé par famille, visible sans rien ouvrir. Un nom dit ce qu'on
  // obtient ; la précision passe dans l'info-bulle. Les identifiants
  // (data-tool) ne changent pas : les tests, le mode d'emploi et l'aide s'y
  // réfèrent.
  function toolGroups() {
    return [
      { title: 'Document', items: [
        { id: 'ajouter', name: 'Ajouter un document', sub: 'Un PDF ou une image, à la suite des pages', icon: IC.plus, run: () => el.btnAdd.click() },
        { id: 'images', name: 'Ajouter des images', sub: 'JPEG, PNG, WebP en pages', icon: IC.image, run: toolImages },
        { id: 'dossier', name: 'Constituer un dossier', sub: 'Intercalaires, pièces numérotées, sommaire', icon: IC.dossier, need: 'pages', run: toolDossier },
        { id: 'props', name: 'Propriétés', sub: 'Titre, auteur, mots-clés', icon: IC.info, need: 'pages', run: toolProperties, active: () => !!(state.meta.title || state.meta.author || state.meta.subject || state.meta.keywords) },
      ] },
      { title: 'Pages', items: [
        { id: 'blank', name: 'Insérer des pages vierges', sub: 'Une ou plusieurs pages blanches, au format voulu', icon: IC.doc, run: toolBlank },
        { id: 'split', name: 'Diviser le document', sub: 'Un ou plusieurs fichiers', icon: IC.split, need: 'pages', run: toolSplit },
        { id: 'vides', name: 'Détecter les pages vides', sub: 'Nettoyer un document scanné', icon: IC.vide, need: 'pages', run: toolPagesVides },
        { id: 'resize', name: 'Redimensionner', sub: 'A4, Letter, marges', icon: IC.resize, need: 'pages', run: toolResize },
        { id: 'number', name: 'Numéroter les pages', sub: 'Numérotation simple ou Bates', icon: IC.hash, need: 'pages', run: () => toolStamp('number'), active: () => !!(state.stamp && (state.stamp.footerCenter || '').includes('{p}')) },
        { id: 'stamp', name: 'En-tête et pied de page', sub: 'Texte, date, nom du fichier', icon: IC.header, need: 'pages', run: () => toolStamp(), active: () => !!state.stamp },
      ] },
      { title: 'Protéger', items: [
        { id: 'caviarder', name: 'Caviarder', sub: 'Tracez un rectangle sur ce qui doit disparaître : le texte dessous est effacé du fichier', icon: IC.redact, need: 'pages', run: () => editerAvec('redact') },
        { id: 'password', name: 'Mot de passe', sub: 'Chiffrement et autorisations', icon: IC.lock, need: 'pages', run: toolPassword, active: () => !!state.security },
        { id: 'watermark', name: 'Filigrane', sub: 'Texte en surimpression', icon: IC.water, need: 'pages', run: toolWatermark, active: () => !!state.watermark },
        { id: 'flatten', name: 'Aplatir', sub: 'Figer les champs et les annotations', icon: IC.flat, need: 'pages', run: toolFlatten, active: () => state.flatten || state.figerAnnotations },
      ] },
      { title: 'Signer et annoter', items: [
        { id: 'signer', name: 'Signer', sub: 'Votre signature, dessinée ou en image', icon: IC.pencil, need: 'pages', run: () => editerAvec('sign') },
        { id: 'surligner', name: 'Surligner', sub: 'Faites glisser sur le texte', icon: IC.highlight, need: 'pages', run: () => editerAvec('highlight') },
        { id: 'tamponner', name: 'Tamponner', sub: 'Reçu le, Payé, Copie conforme, Visé…', icon: IC.stamp, need: 'pages', run: () => editerAvec('tampon') },
        { id: 'edit', name: 'Modifier une page', sub: 'Texte, cadres, dessin, champs à remplir', icon: IC.editText, need: 'pages', run: () => openEditor(pageCouranteId()) },
        { id: 'form', name: 'Remplir le formulaire', sub: 'Champs, cases, listes', icon: IC.form, need: 'pages', run: toolForm, active: () => state.sources.some(s => s.formValues && Object.keys(s.formValues).length) },
        { id: 'commentaires', name: 'Commentaires reçus', sub: 'Ceux déjà dans le PDF reçu : lister, retirer', icon: IC.text, need: 'pages', run: toolCommentaires, active: () => state.pages.some(p => p.retraits && p.retraits.length) },
      ] },
      { title: 'Chercher', items: [
        { id: 'search', name: 'Rechercher, remplacer', sub: 'Ou caviarder, dans tout le document', icon: IC.search, need: 'pages', run: toolSearch },
        { id: 'ocr', name: 'Reconnaître le texte', sub: 'OCR local : un scan devient cherchable', icon: IC.ocr, need: 'pages', run: toolOcr, active: () => state.pages.some(p => p.ocr) },
        { id: 'tableau', name: 'Copier un tableau', sub: 'Vers Excel, en colonnes', icon: IC.tableau, need: 'pages', run: toolTableau },
        { id: 'comparer', name: 'Comparer deux versions', sub: 'Côte à côte, mots ajoutés ou retirés', icon: IC.compare, need: 'pages', run: toolComparer },
      ] },
      { title: 'Envoyer', items: [
        { id: 'compress', name: 'Réduire la taille', sub: 'Compression des pages', icon: IC.zap, need: 'pages', run: toolCompress },
        { id: 'exp-img', name: 'Exporter en images', sub: 'PNG ou JPEG', icon: IC.image, need: 'pages', run: toolExportImages },
        { id: 'exp-txt', name: 'Extraire le texte', sub: 'Fichier .txt', icon: IC.txt, need: 'pages', run: toolExportText },
        { id: 'lots', name: 'Traiter plusieurs fichiers', sub: 'Pages vides, compression, numérotation… en série', icon: IC.lots, run: toolLots },
      ] },
    ];
  }

  // Les gestes de l'éditeur qu'on cherche le plus, à portée de clic : il
  // s'ouvre sur la page en cours, l'outil déjà pris.
  function editerAvec(outil) {
    openEditor(pageCouranteId());
    const b = ed.root && ed.root.querySelector('.ed-tool[data-tool="' + outil + '"]');
    if (b) b.click();
  }

  // L'action dont la fenêtre est ouverte se voit dans la colonne, tant que la
  // fenêtre reste ouverte : dialog() demande laquelle au moment d'ouvrir, et
  // la rend en refermant. Une demande trop vieille ne vaut plus rien : une
  // action qui n'ouvre pas de fenêtre ne doit pas marquer la suivante.
  let demande = null, outilOuvert = '';
  function outilDemande() {
    const d = demande; demande = null;
    if (!d || Date.now() - d.quand > 5000) return '';
    outilOuvert = d.id;
    $$('.tool').forEach(b => b.classList.toggle('on', b.dataset.tool === outilOuvert));
    return d.id;
  }
  function outilReferme(id) {
    if (!id || outilOuvert !== id) return;
    outilOuvert = '';
    $$('.tool.on').forEach(b => b.classList.toggle('on', false));
  }

  function renderTools() {
    const host = $('#tool-groups');
    host.replaceChildren();
    toolGroups().forEach(group => {
      const g = document.createElement('div'); g.className = 'tool-group';
      const h = document.createElement('h3'); h.textContent = group.title;
      g.appendChild(h);
      group.items.forEach(item => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'tool' + (item.id === outilOuvert ? ' on' : '');
        b.dataset.tool = item.id;
        b.title = item.sub;
        if (item.need) b.dataset.need = item.need;
        b.appendChild(icon(item.icon));
        const n = document.createElement('span'); n.className = 't-name'; n.textContent = item.name;
        b.appendChild(n);
        // Un réglage posé sur le document (filigrane, mot de passe…) : une
        // coche, sans rond ni couleur de fond.
        if (item.active && item.active()) { const d = document.createElement('i'); d.className = 'dot'; d.title = 'Actif'; b.appendChild(d); }
        b.addEventListener('click', () => {
          if (b.disabled) return;
          demande = { id: item.id, quand: Date.now() };
          item.run();
        });
        g.appendChild(b);
      });
      host.appendChild(g);
    });
    syncButtons();
  }
