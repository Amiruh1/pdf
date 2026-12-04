{
  'use strict';

  /* ===================== Configuración ===================== */
  const MAX_FILES = 25;
  const PDFJS_URL = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.2.108/build/pdf.min.mjs';
  const PDFJS_WORKER_URL = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.2.108/build/pdf.worker.min.mjs';

  const TOOLS = {
    merge: {
      title: 'Unir PDF',
      desc: 'Junta varios PDF en uno solo. El primero de la lista será el inicio. En cada archivo puedes elegir qué páginas usar; con uno solo, sirve para extraer páginas.',
      accept: '.pdf,application/pdf', exts: ['pdf'], label: '.pdf',
      button: 'Unir PDF', min: 1
    },
    word2pdf: {
      title: 'Word a PDF',
      desc: 'Convierte documentos .docx a PDF respetando el formato del Word: tamaño de letra, márgenes, encabezados, pies de página, imágenes y saltos de página. Los enlaces del índice funcionan dentro del PDF.',
      accept: '.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document', exts: ['docx'], label: '.docx',
      button: 'Convertir a PDF', min: 1
    },
    pdf2word: {
      title: 'PDF a Word',
      desc: 'Convierte cada PDF en un documento .docx que puedes abrir y editar en Word.',
      accept: '.pdf,application/pdf', exts: ['pdf'], label: '.pdf',
      button: 'Convertir a Word', min: 1
    },
    pdf2ppt: {
      title: 'PDF a PPT',
      desc: 'Convierte cada PDF en una presentación de PowerPoint (.pptx): una diapositiva por página, del mismo tamaño que la página.',
      accept: '.pdf,application/pdf', exts: ['pdf'], label: '.pdf',
      button: 'Convertir a PowerPoint', min: 1
    }
  };

  const state = {
    tool: 'merge',
    files: { merge: [], word2pdf: [], pdf2word: [], pdf2ppt: [] },
    results: [],
    busy: false
  };
  let uid = 0;

  /* ===================== Elementos ===================== */
  const $ = (id) => document.getElementById(id);
  const el = {
    tabs: document.querySelectorAll('.tabs button'),
    title: $('tool-title'), desc: $('tool-desc'),
    drop: $('drop'), picker: $('picker'), acceptLabel: $('accept-label'),
    optMerge: $('opt-merge'), optPdf2word: $('opt-pdf2word'), optPdf2ppt: $('opt-pdf2ppt'), pptNotes: $('ppt-notes'), outName: $('out-name'),
    list: $('list'), empty: $('empty'), hint: $('hint'), count: $('count'), clear: $('clear'),
    run: $('run'), progress: $('progress'), bar: $('bar'), status: $('status'),
    resultsBand: $('results-band'), results: $('results'), zip: $('zip'),
    toast: $('toast'), renderArea: $('render-area'), optWord2pdf: $('opt-word2pdf'),
    pm: $('picker-modal'), pmFile: $('pm-file'), pmGrid: $('pm-grid'), pmCount: $('pm-count'),
    pmDone: $('pm-done'), pmAll: $('pm-all'), pmNone: $('pm-none'), pmClose: $('pm-close')
  };

  /* ===================== Utilidades ===================== */
  const extOf = (name) => { const m = /\.([^.]+)$/.exec(name); return m ? m[1].toLowerCase() : ''; };
  const baseName = (name) => name.replace(/\.[^.]+$/, '');
  const cleanName = (name) => name.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'documento';

  function formatSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' KB';
    return (bytes / 1024 / 1024).toFixed(1) + ' MB';
  }

  let toastTimer = null;
  function toast(msg, isError) {
    el.toast.textContent = msg;
    el.toast.classList.toggle('err', !!isError);
    el.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.remove('show'), isError ? 6000 : 3500);
  }

  function setProgress(fraction, text) {
    el.progress.hidden = false;
    el.bar.style.width = Math.round(Math.max(0, Math.min(1, fraction)) * 100) + '%';
    el.status.textContent = text;
  }

  const nextFrame = () => new Promise((r) => setTimeout(r, 0));

  /* ===================== Descargas ===================== */
  // Dentro de claude.ai se usa la capacidad "downloads"; fuera, un enlace normal.
  let downloader = null;
  if (window.claude && typeof window.claude.use === 'function') {
    window.claude.use('downloads').then((ns) => { downloader = ns; }).catch(() => {});
  }

  async function saveFile(name, blob) {
    if (downloader) {
      try {
        await downloader.save({ filename: name, data: blob });
        toast('Descargado: ' + name);
      } catch (e) {
        const code = e && e.code;
        if (code === 'declined') toast('Descarga cancelada.');
        else if (code === 'rate_limited') toast('Hay una descarga pendiente. Inténtalo en un momento.', true);
        else if (code === 'host_unavailable') toast('Esta app no permite guardar archivos. Ábrela en un navegador.', true);
        else toast('No se pudo descargar el archivo.', true);
      }
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  /* ===================== Pestañas ===================== */
  function selectTool(tool) {
    if (state.busy) return;
    state.tool = tool;
    const cfg = TOOLS[tool];
    el.tabs.forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tool === tool)));
    el.title.textContent = cfg.title;
    el.desc.textContent = cfg.desc;
    el.acceptLabel.textContent = cfg.label;
    el.picker.accept = cfg.accept;
    el.optMerge.hidden = tool !== 'merge';
    el.optPdf2word.hidden = tool !== 'pdf2word';
    el.optPdf2ppt.hidden = tool !== 'pdf2ppt';
    el.optWord2pdf.hidden = tool !== 'word2pdf';
    el.progress.hidden = true;
    el.resultsBand.hidden = true;
    state.results = [];
    render();
  }

  /* ===================== Lista de archivos ===================== */
  function addFiles(fileList) {
    if (state.busy) return;
    const cfg = TOOLS[state.tool];
    const arr = state.files[state.tool];
    let wrongType = 0, oldDoc = 0, overLimit = 0, added = 0;

    for (const file of fileList) {
      const ext = extOf(file.name);
      if (!cfg.exts.includes(ext)) {
        if (ext === 'doc') oldDoc++; else wrongType++;
        continue;
      }
      if (arr.length >= MAX_FILES) { overLimit++; continue; }
      const item = { id: ++uid, file, selected: null };
      arr.push(item);
      if (state.tool === 'merge' && window.PDFLib) countPages(item);
      added++;
    }

    if (overLimit) toast(`Máximo ${MAX_FILES} documentos. Se omitieron ${overLimit}.`, true);
    else if (oldDoc) toast('Los archivos .doc antiguos no se pueden convertir. Guárdalos como .docx en Word.', true);
    else if (wrongType) toast(`Solo se aceptan archivos ${cfg.label}. Se omitieron ${wrongType}.`, true);
    else if (added) toast(added === 1 ? 'Archivo agregado.' : `${added} archivos agregados.`);
    render();
  }

  function moveItem(from, to) {
    const arr = state.files[state.tool];
    if (to < 0 || to >= arr.length || from === to) return;
    const [item] = arr.splice(from, 1);
    arr.splice(to, 0, item);
    render();
  }

  const ICONS = {
    up: '<svg viewBox="0 0 24 24"><path d="M6 15l6-6 6 6"/></svg>',
    down: '<svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>',
    del: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>'
  };

  function iconButton(kind, label, disabled, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'icon' + (kind === 'del' ? ' del' : '');
    b.innerHTML = ICONS[kind];
    b.setAttribute('aria-label', label);
    b.title = label;
    b.disabled = disabled;
    b.addEventListener('click', onClick);
    return b;
  }

  let dragIndex = null;

  function render() {
    const cfg = TOOLS[state.tool];
    const arr = state.files[state.tool];
    const n = arr.length;

    el.list.replaceChildren();
    arr.forEach((item, i) => {
      const li = document.createElement('li');
      li.className = 'file';

      const grip = document.createElement('span');
      grip.className = 'grip';
      grip.textContent = '⋮⋮';
      grip.setAttribute('aria-hidden', 'true');

      const num = document.createElement('span');
      num.className = 'num';
      num.textContent = String(i + 1);

      const name = document.createElement('span');
      name.className = 'fname';
      name.textContent = item.file.name;
      name.title = item.file.name;

      const size = document.createElement('span');
      size.className = 'fsize';
      size.textContent = formatSize(item.file.size);

      const btns = document.createElement('span');
      btns.className = 'btns';
      btns.append(
        iconButton('up', 'Subir', state.busy || i === 0, () => moveItem(i, i - 1)),
        iconButton('down', 'Bajar', state.busy || i === n - 1, () => moveItem(i, i + 1)),
        iconButton('del', 'Quitar', state.busy, () => { arr.splice(i, 1); render(); })
      );

      li.append(grip, num, name, size, btns);

      // Solo se arrastra desde el asa, para no interferir con el campo de páginas
      grip.addEventListener('pointerdown', () => { if (!state.busy) li.draggable = true; });
      grip.addEventListener('pointerup', () => { li.draggable = false; });

      if (state.tool === 'merge') {
        const sel = document.createElement('div');
        sel.className = 'pagesel';
        const info = document.createElement('span');
        info.className = 'pinfo';
        const pick = document.createElement('button');
        pick.type = 'button';
        pick.className = 'pick';
        pick.textContent = 'Elegir páginas';
        pick.disabled = state.busy;
        pick.addEventListener('click', () => openPicker(item));
        item.refresh = () => {
          const st = rangeStatus(item);
          info.textContent = st.error || st.text;
          li.classList.toggle('bad', !!st.error);
          pick.disabled = state.busy || !!item.loadError;
        };
        sel.append(info, pick);
        li.appendChild(sel);
        item.refresh();
      }

      li.addEventListener('dragstart', (e) => {
        dragIndex = i;
        li.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        try { e.dataTransfer.setData('text/plain', String(i)); } catch (_) {}
      });
      li.addEventListener('dragend', () => { dragIndex = null; li.draggable = false; li.classList.remove('dragging'); });
      li.addEventListener('dragover', (e) => {
        if (dragIndex === null) return;
        e.preventDefault();
        li.classList.add('target');
      });
      li.addEventListener('dragleave', () => li.classList.remove('target'));
      li.addEventListener('drop', (e) => {
        if (dragIndex === null) return;
        e.preventDefault();
        e.stopPropagation();
        li.classList.remove('target');
        moveItem(dragIndex, i);
      });

      el.list.appendChild(li);
    });

    el.empty.hidden = n > 0;
    el.hint.hidden = n < 2 && state.tool !== 'merge';
    el.hint.textContent = state.tool === 'merge'
      ? 'Ordena los archivos con el asa o las flechas. Con “Elegir páginas” marcas en la vista previa cuáles unir.'
      : 'Arrastra las filas o usa las flechas para cambiar el orden.';
    el.count.textContent = `${n}/${MAX_FILES}`;
    el.count.classList.toggle('full', n >= MAX_FILES);
    el.clear.disabled = n === 0 || state.busy;
    el.run.textContent = cfg.button;
    updateRunButton();
  }

  function updateRunButton() {
    const cfg = TOOLS[state.tool];
    const n = state.files[state.tool].length;
    const invalid = state.tool === 'merge' && mergeHasErrors();
    el.run.disabled = state.busy || n < cfg.min || invalid;
    el.run.title = invalid ? 'Revisa las páginas marcadas en rojo' : '';
  }

  /* ===================== Unir PDF ===================== */
  // Resume una lista de páginas (base 0) como "1-3, 5, 8-10"
  function compactPages(list) {
    const parts = [];
    for (let i = 0; i < list.length; i++) {
      let j = i;
      while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++;
      parts.push(j > i ? `${list[i] + 1}-${list[j] + 1}` : String(list[i] + 1));
      i = j;
    }
    return parts.join(', ');
  }

  // Estado de la selección de páginas de un archivo
  function rangeStatus(item) {
    if (item.loadError) return { error: item.loadError };
    if (item.pageCount == null) return { pending: true, text: 'Leyendo páginas…' };
    if (!item.selected) return { text: `Todas las páginas (${item.pageCount})` };
    if (!item.selected.length) return { error: 'No elegiste ninguna página' };
    const summary = compactPages(item.selected);
    const short = summary.length > 28 ? summary.slice(0, 26) + '…' : summary;
    return { text: `${item.selected.length} de ${item.pageCount} pág. · ${short}` };
  }

  function mergeHasErrors() {
    return state.files.merge.some((it) => rangeStatus(it).error);
  }

  async function countPages(item) {
    try {
      const doc = await window.PDFLib.PDFDocument.load(await item.file.arrayBuffer(), { updateMetadata: false });
      item.pageCount = doc.getPageCount();
    } catch (e) {
      item.loadError = /encrypt/i.test(String(e && e.message)) ? 'Protegido con contraseña' : 'No se pudo leer el PDF';
    }
    if (item.refresh) item.refresh();
    updateRunButton();
  }

  /* ----- Ventana de previsualización para elegir páginas ----- */
  const picker = { item: null, task: null, doc: null, sel: null, last: null, obs: null, queue: Promise.resolve(), total: 0 };

  async function openPicker(item) {
    if (state.busy) return;
    closePicker(false);
    picker.item = item;
    picker.last = null;
    el.pmFile.textContent = item.file.name;
    el.pmGrid.replaceChildren();
    el.pmCount.textContent = 'Cargando vista previa…';
    el.pmDone.disabled = true;
    el.pm.hidden = false;
    document.body.classList.add('noscroll');
    el.pmDone.focus();

    let lib;
    try {
      lib = await loadPdfjs();
      const task = lib.getDocument({ data: new Uint8Array(await item.file.arrayBuffer()) });
      picker.task = task;
      const doc = await task.promise;
      if (picker.item !== item) { task.destroy(); return; }
      picker.doc = doc;
    } catch (e) {
      if (picker.item === item) el.pmCount.textContent = 'No se pudo abrir la vista previa de este PDF.';
      return;
    }

    const n = picker.doc.numPages;
    picker.total = n;
    item.pageCount = n;
    picker.sel = new Set(item.selected || Array.from({ length: n }, (_, i) => i));

    const firstVp = (await picker.doc.getPage(1)).getViewport({ scale: 1 });
    const ratio = firstVp.height / firstVp.width;

    picker.obs = new IntersectionObserver((entries) => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        picker.obs.unobserve(en.target);
        const tile = en.target;
        picker.queue = picker.queue.then(() => drawThumb(tile)).catch(() => {});
      }
    }, { root: el.pmGrid, rootMargin: '400px 0px' });

    const frag = document.createDocumentFragment();
    for (let i = 0; i < n; i++) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'thumb';
      b.dataset.i = String(i);
      b.setAttribute('aria-label', `Página ${i + 1}`);
      const box = document.createElement('span');
      box.className = 'tbox';
      box.style.aspectRatio = `1 / ${ratio.toFixed(4)}`;
      const num = document.createElement('span');
      num.className = 'tnum';
      num.textContent = String(i + 1);
      const chk = document.createElement('span');
      chk.className = 'tchk';
      chk.setAttribute('aria-hidden', 'true');
      b.append(box, chk, num);
      b.addEventListener('click', (e) => toggleThumb(i, e.shiftKey));
      frag.appendChild(b);
    }
    el.pmGrid.appendChild(frag);
    [...el.pmGrid.children].forEach((t) => picker.obs.observe(t));
    syncThumbs();
    el.pmDone.disabled = false;
  }

  async function drawThumb(tile) {
    const doc = picker.doc;
    if (!doc || !tile.isConnected) return;
    const page = await doc.getPage(+tile.dataset.i + 1);
    const box = tile.querySelector('.tbox');
    const base = page.getViewport({ scale: 1 });
    const scale = (box.clientWidth * Math.min(2, window.devicePixelRatio || 1)) / base.width;
    const vp = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(vp.width));
    canvas.height = Math.max(1, Math.round(vp.height));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp, canvas }).promise;
    page.cleanup();
    if (doc === picker.doc) box.replaceChildren(canvas);
  }

  function toggleThumb(i, shift) {
    const on = !picker.sel.has(i);
    if (shift && picker.last !== null) {
      const [a, b] = picker.last < i ? [picker.last, i] : [i, picker.last];
      for (let k = a; k <= b; k++) on ? picker.sel.add(k) : picker.sel.delete(k);
    } else {
      on ? picker.sel.add(i) : picker.sel.delete(i);
    }
    picker.last = i;
    syncThumbs();
  }

  function syncThumbs() {
    for (const t of el.pmGrid.children) t.setAttribute('aria-pressed', String(picker.sel.has(+t.dataset.i)));
    const n = picker.sel.size;
    el.pmCount.textContent = n === picker.total
      ? `Todas las páginas (${n})`
      : `${n} de ${picker.total} páginas seleccionadas`;
    el.pmDone.disabled = n === 0;
    el.pmDone.title = n === 0 ? 'Elige al menos una página' : '';
  }

  function setAll(on) {
    if (!picker.sel) return;
    picker.sel = on ? new Set(Array.from({ length: picker.total }, (_, i) => i)) : new Set();
    syncThumbs();
  }

  function closePicker(save) {
    const item = picker.item;
    if (save && item && picker.sel && picker.sel.size) {
      item.selected = picker.sel.size === picker.total ? null : [...picker.sel].sort((a, b) => a - b);
    }
    if (picker.obs) picker.obs.disconnect();
    if (picker.task) picker.task.destroy();
    Object.assign(picker, { item: null, task: null, doc: null, sel: null, obs: null, queue: Promise.resolve(), total: 0 });
    el.pm.hidden = true;
    el.pmGrid.replaceChildren();
    document.body.classList.remove('noscroll');
    if (item && item.refresh) item.refresh();
    updateRunButton();
  }

  async function mergePdfs(items) {
    const { PDFDocument } = window.PDFLib;
    const out = await PDFDocument.create();

    for (let i = 0; i < items.length; i++) {
      const f = items[i].file;
      setProgress(i / items.length, `Agregando ${i + 1} de ${items.length}: ${f.name}`);
      let src;
      try {
        src = await PDFDocument.load(await f.arrayBuffer());
      } catch (e) {
        const locked = /encrypt/i.test(String(e && e.message));
        throw new Error(locked
          ? `"${f.name}" está protegido con contraseña.`
          : `No se pudo leer "${f.name}". Puede estar dañado.`);
      }
      const total = src.getPageCount();
      const chosen = (items[i].selected || src.getPageIndices()).filter((p) => p < total);
      if (!chosen.length) throw new Error(`"${f.name}": no elegiste ninguna página.`);
      const pages = await out.copyPages(src, chosen);
      pages.forEach((p) => out.addPage(p));
    }

    setProgress(0.97, 'Generando el PDF final…');
    const bytes = await out.save();
    const name = cleanName(el.outName.value.replace(/\.pdf$/i, '')) + '.pdf';
    return [{ name, blob: new Blob([bytes], { type: 'application/pdf' }), info: `${out.getPageCount()} páginas` }];
  }

  /* ===================== Word a PDF ===================== */
  /*
    Los navegadores no dibujan un canvas de más de ~32 000 px de alto, así que
    un documento largo no puede convertirse de una sola vez (sale en blanco).
    Por eso el contenido se reparte en hojas A4 y cada hoja se convierte por
    separado; al final se unen todas con pdf-lib.
  */
  const SHEET_W = 680;           // ancho útil de A4 con márgenes de 15 mm, en px
  const SHEET_H = 1008;          // alto útil de esa misma hoja, en px
  const SHEET_PAD = 6;           // pequeño colchón superior en cada hoja
  const BUDGET = SHEET_H - SHEET_PAD - 24; // espacio que se llena con contenido

  function outerHeight(node) {
    const cs = getComputedStyle(node);
    return node.getBoundingClientRect().height + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
  }

  // Reparte elementos medidos en grupos: el primero cabe en "first", los demás en "full"
  function groupItems(items, base, first, full) {
    const groups = [];
    let cur = [], sum = base, room = first;
    for (const it of items) {
      if (cur.length && sum + it.h > room) {
        groups.push({ items: cur, h: sum });
        cur = []; sum = base; room = full;
      } else if (!cur.length && !groups.length && base + it.h > room) {
        groups.push({ items: [], h: 0 }); // no cabe ni una fila en lo que queda de la hoja
        room = full;
      }
      cur.push(it);
      sum += it.h;
    }
    if (cur.length) groups.push({ items: cur, h: sum });
    return groups.filter((g) => g.items.length);
  }

  // Tabla que se puede partir por filas, repitiendo el encabezado y los anchos de columna
  function tableSplitter(table) {
    const head = table.tHead;
    const headH = head ? head.getBoundingClientRect().height : 0;
    const tableW = table.getBoundingClientRect().width;
    const firstRow = table.rows[0];
    const colW = firstRow && ![...firstRow.cells].some((c) => c.colSpan > 1)
      ? [...firstRow.cells].map((c) => c.getBoundingClientRect().width) : [];
    const rows = [...table.rows]
      .filter((r) => !head || r.parentNode !== head)
      .map((r) => ({ node: r, h: r.getBoundingClientRect().height }));
    if (rows.length < 2) return null;
    const extra = outerHeight(table) - table.getBoundingClientRect().height + 2;

    return (first, full) => groupItems(rows, headH + extra, first, full).map((g) => {
      const t = table.cloneNode(false);
      t.style.width = tableW + 'px';
      if (colW.length) {
        t.style.tableLayout = 'fixed';
        const cg = document.createElement('colgroup');
        colW.forEach((w) => { const c = document.createElement('col'); c.style.width = w + 'px'; cg.appendChild(c); });
        t.appendChild(cg);
      }
      if (head) t.appendChild(head.cloneNode(true));
      const body = document.createElement('tbody');
      g.items.forEach((it) => body.appendChild(it.node));
      t.appendChild(body);
      return { node: t, h: g.h };
    });
  }

  // Lista que se puede partir por elementos, manteniendo la numeración
  function listSplitter(list) {
    const items = [...list.children].map((li) => ({ node: li, h: outerHeight(li) }));
    if (items.length < 2) return null;
    const extra = Math.max(0, outerHeight(list) - items.reduce((s, it) => s + it.h, 0));
    const start = list.tagName === 'OL' ? (parseInt(list.getAttribute('start'), 10) || 1) : 0;
    return (first, full) => {
      let offset = 0;
      return groupItems(items, extra, first, full).map((g) => {
        const l = list.cloneNode(false);
        if (start) l.setAttribute('start', String(start + offset));
        offset += g.items.length;
        g.items.forEach((it) => l.appendChild(it.node));
        return { node: l, h: g.h };
      });
    };
  }

  // Mide cada bloque y lo coloca en hojas, partiendo tablas y listas cuando hace falta
  function paginate(page) {
    const blocks = [];
    for (const node of [...page.childNodes]) {
      let n = node;
      if (n.nodeType === 3) {
        if (!n.textContent.trim()) continue;
        const p = document.createElement('p');
        page.insertBefore(p, n);
        p.appendChild(n);
        n = p;
      }
      if (n.nodeType !== 1) continue;
      const tag = n.tagName;
      const splitter = tag === 'TABLE' ? tableSplitter(n) : (tag === 'UL' || tag === 'OL') ? listSplitter(n) : null;
      blocks.push({ node: n, h: outerHeight(n), splitter });
    }

    const sheets = [];
    let cur = [], used = 0;
    const flush = () => { if (cur.length) sheets.push({ nodes: cur, pages: 1 }); cur = []; used = 0; };

    for (const b of blocks) {
      const room = BUDGET - used;
      if (b.h <= room) { cur.push(b.node); used += b.h; continue; }

      if (b.splitter && (b.h > BUDGET || room > BUDGET * 0.4)) {
        for (const piece of b.splitter(room, BUDGET)) {
          if (used + piece.h > BUDGET) flush();
          cur.push(piece.node);
          used += piece.h;
        }
        continue;
      }

      flush();
      if (b.h <= BUDGET) { cur.push(b.node); used = b.h; }
      else sheets.push({ nodes: [b.node], pages: Math.ceil((b.h + SHEET_PAD) / SHEET_H) });
    }
    flush();
    return sheets;
  }

  async function docxToPdfSimple(file, onSheet) {
    const arrayBuffer = await file.arrayBuffer();
    const result = await window.mammoth.convertToHtml(
      { arrayBuffer },
      {
        convertImage: window.mammoth.images.imgElement((image) =>
          image.read('base64').then((data) => ({ src: `data:${image.contentType};base64,${data}` })))
      }
    );

    const page = document.createElement('div');
    page.className = 'doc-page';
    page.innerHTML = result.value || '<p></p>';
    el.renderArea.appendChild(page);

    let sheets;
    try {
      // Espera a que carguen las imágenes incrustadas antes de medir
      await Promise.all([...page.querySelectorAll('img')].map((img) =>
        img.complete ? null : new Promise((r) => { img.onload = img.onerror = r; })));
      sheets = paginate(page);
    } finally {
      page.remove();
    }

    const { PDFDocument } = window.PDFLib;
    const out = await PDFDocument.create();
    const opts = {
      margin: [15, 15, 15, 15],
      image: { type: 'jpeg', quality: 0.92 },
      html2canvas: { scale: 2, backgroundColor: '#ffffff', logging: false },
      jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
      pagebreak: { mode: [] }
    };

    for (let s = 0; s < sheets.length; s++) {
      onSheet(s + 1, sheets.length);
      const sheet = document.createElement('div');
      sheet.className = 'doc-page sheet';
      sheet.style.minHeight = (sheets[s].pages * SHEET_H) + 'px';
      sheets[s].nodes.forEach((n) => sheet.appendChild(n));
      el.renderArea.appendChild(sheet);
      try {
        const bytes = await window.html2pdf().set(opts).from(sheet).outputPdf('arraybuffer');
        const part = await PDFDocument.load(bytes);
        const copied = await out.copyPages(part, part.getPageIndices());
        copied.forEach((p) => out.addPage(p));
      } finally {
        sheet.remove();
      }
      await nextFrame();
    }

    return new Blob([await out.save()], { type: 'application/pdf' });
  }

  /* ----- Conversión fiel: docx-preview dibuja el Word con su formato real ----- */
  const DOCX_PREVIEW_URL = 'https://cdn.jsdelivr.net/npm/docx-preview@0.3/dist/docx-preview.min.js';
  const HTML2CANVAS_URL = 'https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js';
  const PX_TO_PT = 0.75;

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error('No se pudo cargar ' + src));
      document.head.appendChild(s);
    });
  }

  let previewPromise = null;
  function loadDocxPreview() {
    if (!previewPromise) {
      previewPromise = (async () => {
        if (!window.html2canvas) await loadScript(HTML2CANVAS_URL);
        // docx-preview usa el mismo nombre global ("docx") que la librería de PDF a Word:
        // se guarda la otra y se restaura después de cargar.
        const other = window.docx;
        try {
          await loadScript(DOCX_PREVIEW_URL);
          const lib = window.docx;
          if (!lib || typeof lib.renderAsync !== 'function') throw new Error('docx-preview no disponible');
          return lib;
        } finally {
          window.docx = other;
        }
      })();
      previewPromise.catch(() => { previewPromise = null; });
    }
    return previewPromise;
  }

  function waitImages(root) {
    return Promise.all([...root.querySelectorAll('img')].map((img) =>
      img.complete ? null : new Promise((r) => { img.onload = img.onerror = r; })));
  }

  // html2canvas dibuja el subrayado punteado como línea continua: se rehacen los
  // puntos guía de las tabulaciones (índices) como un borde punteado del mismo ancho
  function fixTabLeaders(root) {
    const spans = [...root.querySelectorAll('span')].filter((n) =>
      n.style.textDecorationStyle === 'dotted' || /dotted/.test(n.style.textDecoration));
    const sizes = spans.map((n) => n.getBoundingClientRect().width);
    spans.forEach((n, i) => {
      const w = sizes[i];
      if (!(w > 2)) return;
      n.textContent = '';
      n.style.textDecoration = 'none';
      n.style.wordSpacing = '0';
      n.style.display = 'inline-block';
      n.style.width = w + 'px';
      n.style.height = '0';
      n.style.borderBottom = '1.5px dotted currentColor';
      n.style.verticalAlign = 'baseline';
    });
  }

  const canvasToJpeg = (canvas, quality) => new Promise((resolve, reject) =>
    canvas.toBlob((b) => b ? b.arrayBuffer().then(resolve, reject) : reject(new Error('canvas vacío')), 'image/jpeg', quality));

  // Agrega un enlace (interno o web) a una página del PDF
  function addLinkAnnot(pdf, page, rect, target) {
    const { PDFString } = window.PDFLib;
    const fields = { Type: 'Annot', Subtype: 'Link', Rect: rect, Border: [0, 0, 0] };
    if (target.url) fields.A = { Type: 'Action', S: 'URI', URI: PDFString.of(target.url) };
    else fields.Dest = [target.pageRef, 'XYZ', null, target.top, null];
    page.node.addAnnot(pdf.context.register(pdf.context.obj(fields)));
  }

  async function docxToPdfExact(file, scale, onStep) {
    const lib = await loadDocxPreview();
    const { PDFDocument } = window.PDFLib;

    const host = document.createElement('div');
    host.className = 'docx-host';
    const styleBox = document.createElement('div');
    const body = document.createElement('div');
    host.append(styleBox, body);
    el.renderArea.appendChild(host);

    try {
      onStep('Leyendo el formato del documento…', 0);
      await lib.renderAsync(await file.arrayBuffer(), body, styleBox, {
        className: 'docx', inWrapper: true, ignoreWidth: false, ignoreHeight: false, ignoreFonts: false,
        breakPages: true, ignoreLastRenderedPageBreak: false, experimental: true, trimXmlDeclaration: true,
        useBase64URL: true, renderHeaders: true, renderFooters: true, renderFootnotes: true, renderEndnotes: true,
        renderChanges: false, renderComments: false
      });
      await waitImages(body);
      if (document.fonts && document.fonts.ready) await document.fonts.ready;
      // docx-preview ubica las tabulaciones (los puntos del índice) medio segundo después de dibujar
      onStep('Ajustando tabulaciones e índices…', 0);
      await new Promise((r) => setTimeout(r, 900));
      fixTabLeaders(body);

      const wrapper = body.querySelector('.docx-wrapper') || body;
      const sections = [...wrapper.children].filter((n) => n.tagName === 'SECTION');
      if (!sections.length) throw new Error('El documento no generó páginas');

      // 1) Medir cada página, sus enlaces y los marcadores (destinos del índice)
      const info = sections.map((sec, i) => {
        const r = sec.getBoundingClientRect();
        // El alto viene en pt (p. ej. "842pt"); se convierte a px con la proporción ancho/alto de la hoja
        const cssW = parseFloat(sec.style.width);
        const cssH = parseFloat(sec.style.minHeight) || parseFloat(sec.style.height);
        const pageH = cssW && cssH ? r.width * cssH / cssW : r.width * 297 / 210;
        const links = [];
        sec.querySelectorAll('a[href]').forEach((a) => {
          const href = a.getAttribute('href') || '';
          for (const cr of a.getClientRects()) {
            if (cr.width < 1 || cr.height < 1) continue;
            links.push({ href, x: cr.left - r.left, y: cr.top - r.top, w: cr.width, h: cr.height });
          }
        });
        const h = Math.max(r.height, sec.scrollHeight);
        const over = h / pageH;
        const fit = over > 1.004 && over <= 1.15 ? 1 / over : 1;
        const slices = fit < 1 ? 1 : Math.max(1, Math.ceil((h - 2) / pageH));
        return { sec, w: r.width, h, pageH, links, index: i, fit, dx: (r.width - r.width * fit) / 2, slices };
      });
      const marks = new Map();
      info.forEach((p) => {
        const top = p.sec.getBoundingClientRect().top;
        p.sec.querySelectorAll('[id], a[name]').forEach((n) => {
          const key = n.id || n.getAttribute('name');
          if (key && !marks.has(key)) marks.set(key, { sec: p.index, y: n.getBoundingClientRect().top - top });
        });
      });

      // 2) Dibujar las páginas de una en una (así el navegador nunca pasa su límite)
      sections.forEach((s) => s.remove());
      const out = await PDFDocument.create();
      const firstPdfPage = [];   // índice de la primera página del PDF por sección
      const pdfPages = [];       // { page, sec, offsetY }

      for (const p of info) {
        onStep(`Página ${p.index + 1} de ${info.length}`, (p.index + 1) / info.length);
        wrapper.appendChild(p.sec);
        let canvas;
        try {
          canvas = await window.html2canvas(p.sec, {
            scale, backgroundColor: '#ffffff', useCORS: true, logging: false,
            windowWidth: Math.max(document.documentElement.clientWidth, Math.ceil(p.w) + 40),
            onclone: (doc) => {
              const area = doc.getElementById('render-area');
              if (area) { area.style.left = '0px'; area.style.top = '0px'; }
            }
          });
        } finally {
          p.sec.remove();
        }

        // Si el contenido se pasa un poco de la hoja, se achica para que entre en una sola;
        // si se pasa mucho, se reparte en varias hojas
        const slices = p.slices;
        const sliceH = Math.round(p.pageH * scale);
        firstPdfPage[p.index] = out.getPageCount();
        for (let k = 0; k < slices; k++) {
          let src = canvas;
          if (p.fit < 1) {
            src = document.createElement('canvas');
            src.width = canvas.width;
            src.height = sliceH;
            const ctx = src.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, src.width, src.height);
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(canvas, p.dx * scale, 0, canvas.width * p.fit, canvas.height * p.fit);
          } else if (slices > 1) {
            src = document.createElement('canvas');
            src.width = canvas.width;
            src.height = sliceH;
            const ctx = src.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, src.width, src.height);
            ctx.drawImage(canvas, 0, -k * sliceH);
          }
          const jpg = await out.embedJpg(await canvasToJpeg(src, 0.88));
          const page = out.addPage([p.w * PX_TO_PT, p.pageH * PX_TO_PT]);
          page.drawImage(jpg, { x: 0, y: 0, width: p.w * PX_TO_PT, height: p.pageH * PX_TO_PT });
          pdfPages.push({ page, sec: p.index, offsetY: k * p.pageH, pageH: p.pageH });
          if (src !== canvas) src.width = src.height = 0;
        }
        canvas.width = canvas.height = 0;
        await nextFrame();
      }

      // 3) Enlaces: los del índice saltan a su página dentro del PDF; los web abren el navegador
      const pdfPageFor = (sec, y) => {
        const p = info[sec];
        if (p.fit < 1) return { idx: firstPdfPage[sec], y: y * p.fit, pageH: p.pageH };
        const k = Math.min(Math.floor(y / p.pageH), p.slices - 1);
        return { idx: firstPdfPage[sec] + k, y: y - k * p.pageH, pageH: p.pageH };
      };
      for (const p of info) {
        for (const l of p.links) {
          let target = null;
          if (l.href.startsWith('#')) {
            let key = l.href.slice(1);
            try { key = decodeURIComponent(key); } catch (_) {}
            const m = marks.get(key);
            if (!m) continue;
            const d = pdfPageFor(m.sec, m.y);
            const destPage = pdfPages[d.idx].page;
            target = { pageRef: destPage.ref, top: (d.pageH - Math.max(0, d.y - 6)) * PX_TO_PT };
          } else if (/^(https?:|mailto:)/i.test(l.href)) {
            target = { url: l.href };
          } else continue;
          const at = pdfPageFor(p.index, l.y);
          const page = pdfPages[at.idx].page;
          const lx = p.dx + l.x * p.fit, lw = l.w * p.fit, lh = l.h * p.fit;
          const x1 = lx * PX_TO_PT, x2 = (lx + lw) * PX_TO_PT;
          const y2 = (at.pageH - at.y) * PX_TO_PT, y1 = (at.pageH - at.y - lh) * PX_TO_PT;
          addLinkAnnot(out, page, [x1, y1, x2, y2], target);
        }
      }

      onStep('Guardando el PDF…', 1);
      return new Blob([await out.save()], { type: 'application/pdf' });
    } finally {
      host.remove();
    }
  }

  async function wordToPdfAll(items) {
    const scale = document.querySelector('input[name="wq"]:checked')?.value === 'normal' ? 1.5 : 2;
    const out = [];
    let usedSimple = false;
    for (let i = 0; i < items.length; i++) {
      const f = items[i].file;
      const label = `Archivo ${i + 1} de ${items.length}: ${f.name}`;
      setProgress(i / items.length, `${label} (preparando…)`);
      await nextFrame();
      try {
        let blob;
        try {
          blob = await docxToPdfExact(f, scale, (text, frac) =>
            setProgress((i + frac) / items.length, `${label} · ${text}`));
        } catch (e) {
          // Respaldo: conversión simple (solo texto y estructura)
          if (!(window.mammoth && window.html2pdf)) throw e;
          usedSimple = true;
          blob = await docxToPdfSimple(f, (s, total) =>
            setProgress((i + s / total) / items.length, `${label} (modo simple, página ${s} de ${total})`));
        }
        out.push({ name: cleanName(baseName(f.name)) + '.pdf', blob });
      } catch (e) {
        out.push({ name: f.name, error: 'No se pudo convertir (¿archivo dañado o no es .docx?).' });
      }
    }
    if (usedSimple) toast('No se pudo cargar el modo fiel; se usó la conversión simple.', true);
    return out;
  }

  /* ===================== PDF a Word ===================== */
  let pdfjsPromise = null;
  function loadPdfjs() {
    if (!pdfjsPromise) {
      pdfjsPromise = import(PDFJS_URL).then((lib) => {
        // pdf.js crea el worker por su cuenta (y usa uno interno si el navegador lo bloquea)
        lib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
        return lib;
      });
      pdfjsPromise.catch(() => { pdfjsPromise = null; });
    }
    return pdfjsPromise;
  }

  // Agrupa los fragmentos de texto de una página en líneas y luego en párrafos
  function textToParagraphs(items) {
    const frags = [];
    for (const it of items) {
      if (!it.str || !it.transform) continue;
      const [a, b, c, d, x, y] = it.transform;
      const size = Math.hypot(c, d) || Math.hypot(a, b) || 10;
      frags.push({ str: it.str, x, y, size, w: it.width || 0 });
    }
    if (!frags.length) return [];

    frags.sort((p, q) => (q.y - p.y) || (p.x - q.x));
    const lines = [];
    for (const f of frags) {
      const line = lines.find((l) => Math.abs(l.y - f.y) < Math.max(l.size, f.size) * 0.5);
      if (line) { line.items.push(f); line.size = Math.max(line.size, f.size); }
      else lines.push({ y: f.y, size: f.size, items: [f] });
    }
    lines.sort((p, q) => q.y - p.y);

    for (const line of lines) {
      line.items.sort((p, q) => p.x - q.x);
      let text = '', end = null;
      for (const f of line.items) {
        const gap = end === null ? 0 : f.x - end;
        if (text && gap > f.size * 0.2 && !/\s$/.test(text) && !/^\s/.test(f.str)) text += ' ';
        text += f.str;
        end = f.x + f.w;
      }
      line.text = text.replace(/\s+/g, ' ').trim();
    }

    const sizes = lines.map((l) => l.size).sort((p, q) => p - q);
    const body = sizes[Math.floor(sizes.length / 2)] || 11;

    const paras = [];
    let cur = null, prev = null;
    for (const line of lines) {
      if (!line.text) continue;
      const gap = prev ? prev.y - line.y : 0;
      const sameSize = cur && Math.abs(cur.size - line.size) < Math.max(cur.size, line.size) * 0.15;
      if (cur && sameSize && gap < line.size * 1.7) {
        cur.text = /-$/.test(cur.text) && /^[a-záéíóúñ]/.test(line.text)
          ? cur.text.slice(0, -1) + line.text
          : cur.text + ' ' + line.text;
      } else {
        cur = { text: line.text, size: line.size, heading: line.size > body * 1.25 };
        paras.push(cur);
      }
      prev = line;
    }
    return paras;
  }

  async function pdfToDocx(file, mode, onPage) {
    const lib = await loadPdfjs();
    const D = window.docx;
    let pdf;
    const task = lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
    try {
      pdf = await task.promise;
    } catch (e) {
      throw new Error(e && e.name === 'PasswordException' ? 'protegido' : 'ilegible');
    }

    const children = [];
    const A4 = { width: 11906, height: 16838 }; // twips
    const margin = mode === 'image' ? 567 : 1134; // 1 cm o 2 cm

    for (let p = 1; p <= pdf.numPages; p++) {
      onPage(p, pdf.numPages);
      const page = await pdf.getPage(p);
      const breakBefore = p > 1;

      if (mode === 'image') {
        const vp = page.getViewport({ scale: 2 });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(vp.width);
        canvas.height = Math.round(vp.height);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: vp, canvas }).promise;
        const jpg = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.9));
        const data = new Uint8Array(await jpg.arrayBuffer());

        // Área útil de la hoja en píxeles (96 ppp)
        const maxW = (A4.width - margin * 2) / 15;
        const maxH = (A4.height - margin * 2) / 15 - 4;
        const k = Math.min(maxW / canvas.width, maxH / canvas.height);
        children.push(new D.Paragraph({
          pageBreakBefore: breakBefore,
          alignment: D.AlignmentType.CENTER,
          spacing: { before: 0, after: 0 },
          children: [new D.ImageRun({
            type: 'jpg', data,
            transformation: { width: Math.floor(canvas.width * k), height: Math.floor(canvas.height * k) }
          })]
        }));
        canvas.width = canvas.height = 0;
      } else {
        const content = await page.getTextContent();
        const paras = textToParagraphs(content.items);
        if (!paras.length) {
          children.push(new D.Paragraph({
            pageBreakBefore: breakBefore,
            children: [new D.TextRun({ text: `[Página ${p} sin texto seleccionable: prueba el modo “Conservar diseño”]`, italics: true, color: '888888' })]
          }));
        }
        paras.forEach((para, idx) => {
          const half = Math.max(16, Math.min(56, Math.round(para.size * 2)));
          children.push(new D.Paragraph({
            pageBreakBefore: breakBefore && idx === 0,
            spacing: { after: 120 },
            children: [new D.TextRun({ text: para.text, size: half, bold: para.heading })]
          }));
        });
      }
      page.cleanup();
    }
    await task.destroy();

    const doc = new D.Document({
      styles: { default: { document: { run: { font: 'Calibri', size: 22 } } } },
      sections: [{
        properties: { page: { size: A4, margin: { top: margin, bottom: margin, left: margin, right: margin } } },
        children
      }]
    });
    return D.Packer.toBlob(doc);
  }

  async function pdfToWordAll(items) {
    const mode = document.querySelector('input[name="mode"]:checked').value;
    const out = [];
    for (let i = 0; i < items.length; i++) {
      const f = items[i].file;
      try {
        const blob = await pdfToDocx(f, mode, (p, total) => {
          setProgress((i + p / total) / items.length,
            `Archivo ${i + 1} de ${items.length}: ${f.name} (página ${p} de ${total})`);
        });
        out.push({ name: cleanName(baseName(f.name)) + '.docx', blob });
      } catch (e) {
        const msg = e && e.message === 'protegido' ? 'Está protegido con contraseña.'
          : e && e.message === 'ilegible' ? 'No se pudo leer el PDF.'
          : 'No se pudo convertir.';
        out.push({ name: f.name, error: msg });
      }
    }
    return out;
  }

  /* ===================== PDF a PPT ===================== */
  async function pdfToPptx(file, withNotes, onPage) {
    const lib = await loadPdfjs();
    const task = lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
    let pdf;
    try {
      pdf = await task.promise;
    } catch (e) {
      throw new Error(e && e.name === 'PasswordException' ? 'protegido' : 'ilegible');
    }

    const pptx = new window.PptxGenJS();
    // El tamaño de las diapositivas sigue la proporción de la primera página
    const first = (await pdf.getPage(1)).getViewport({ scale: 1 });
    const W = 10; // pulgadas
    const H = +(W * first.height / first.width).toFixed(3);
    pptx.defineLayout({ name: 'PDF', width: W, height: H });
    pptx.layout = 'PDF';
    pptx.title = baseName(file.name);

    for (let p = 1; p <= pdf.numPages; p++) {
      onPage(p, pdf.numPages);
      const page = await pdf.getPage(p);
      const vp = page.getViewport({ scale: 2 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(vp.width);
      canvas.height = Math.round(vp.height);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp, canvas }).promise;
      const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
      canvas.width = canvas.height = 0;

      // Encaja la página en la diapositiva sin deformarla
      const ratio = vp.width / vp.height;
      let w = W, h = W / ratio;
      if (h > H) { h = H; w = H * ratio; }

      const slide = pptx.addSlide();
      slide.background = { color: 'FFFFFF' };
      slide.addImage({ data: dataUrl, x: (W - w) / 2, y: (H - h) / 2, w, h });

      if (withNotes) {
        const content = await page.getTextContent();
        const text = textToParagraphs(content.items).map((t) => t.text).join('\n\n');
        if (text) slide.addNotes(text);
      }
      page.cleanup();
    }
    await task.destroy();
    return pptx.write({ outputType: 'blob' });
  }

  async function pdfToPptAll(items) {
    const withNotes = el.pptNotes.checked;
    const out = [];
    for (let i = 0; i < items.length; i++) {
      const f = items[i].file;
      try {
        const blob = await pdfToPptx(f, withNotes, (p, total) => {
          setProgress((i + p / total) / items.length,
            `Archivo ${i + 1} de ${items.length}: ${f.name} (diapositiva ${p} de ${total})`);
        });
        out.push({ name: cleanName(baseName(f.name)) + '.pptx', blob });
      } catch (e) {
        const msg = e && e.message === 'protegido' ? 'Está protegido con contraseña.'
          : e && e.message === 'ilegible' ? 'No se pudo leer el PDF.'
          : 'No se pudo convertir.';
        out.push({ name: f.name, error: msg });
      }
    }
    return out;
  }

  /* ===================== Ejecutar ===================== */
  function librariesReady(tool) {
    if (tool === 'merge') return !!window.PDFLib;
    if (tool === 'word2pdf') return !!(window.PDFLib && window.JSZip);
    if (tool === 'pdf2ppt') return !!window.PptxGenJS;
    return !!window.docx;
  }

  async function run() {
    const tool = state.tool;
    const items = state.files[tool].slice();
    if (state.busy || items.length < TOOLS[tool].min) return;
    if (!librariesReady(tool)) {
      toast('No se cargaron las librerías necesarias. Revisa tu conexión a internet y recarga la página.', true);
      return;
    }

    state.busy = true;
    render();
    setProgress(0, 'Preparando…');
    try {
      let results;
      if (tool === 'merge') results = await mergePdfs(items);
      else if (tool === 'word2pdf') results = await wordToPdfAll(items);
      else if (tool === 'pdf2word') results = await pdfToWordAll(items);
      else results = await pdfToPptAll(items);

      const ok = results.filter((r) => r.blob).length;
      setProgress(1, ok === results.length
        ? '¡Listo! Tus archivos están abajo.'
        : `Terminado: ${ok} de ${results.length} archivos convertidos.`);
      showResults(results);
    } catch (e) {
      setProgress(0, 'Ocurrió un problema.');
      toast((e && e.message) || 'Ocurrió un error inesperado.', true);
    } finally {
      state.busy = false;
      render();
    }
  }

  /* ===================== Resultados ===================== */
  function uniqueNames(list) {
    const seen = new Map();
    return list.map((r) => {
      if (!r.blob) return r;
      const n = seen.get(r.name) || 0;
      seen.set(r.name, n + 1);
      if (!n) return r;
      const ext = extOf(r.name);
      return { ...r, name: `${baseName(r.name)} (${n + 1}).${ext}` };
    });
  }

  function showResults(list) {
    state.results = uniqueNames(list);
    el.results.replaceChildren();

    for (const r of state.results) {
      const li = document.createElement('li');
      li.className = 'result';

      const type = document.createElement('span');
      const ext = r.blob ? extOf(r.name) : '!';
      type.className = 'ftype ' + ext;
      type.textContent = r.blob ? ext.toUpperCase() : '!';

      const meta = document.createElement('span');
      meta.className = 'meta';
      const n = document.createElement('span');
      n.textContent = r.name;
      n.title = r.name;
      const sub = document.createElement('span');
      sub.textContent = r.blob ? [formatSize(r.blob.size), r.info].filter(Boolean).join(' · ') : r.error;
      meta.append(n, sub);

      li.append(type, meta);
      if (r.blob) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = 'Descargar';
        btn.addEventListener('click', () => saveFile(r.name, r.blob));
        li.appendChild(btn);
      }
      el.results.appendChild(li);
    }

    const okCount = state.results.filter((r) => r.blob).length;
    el.zip.hidden = okCount < 2 || !window.JSZip;
    el.resultsBand.hidden = false;
    el.resultsBand.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  }

  async function downloadZip() {
    const ok = state.results.filter((r) => r.blob);
    if (!ok.length || !window.JSZip) return;
    el.zip.disabled = true;
    try {
      const zip = new window.JSZip();
      ok.forEach((r) => zip.file(r.name, r.blob));
      const blob = await zip.generateAsync({ type: 'blob' });
      const label = { word2pdf: 'word-a-pdf', pdf2word: 'pdf-a-word', pdf2ppt: 'pdf-a-ppt' }[state.tool] || 'documentos';
      await saveFile(`${label}.zip`, blob);
    } finally {
      el.zip.disabled = false;
    }
  }

  /* ===================== Eventos ===================== */
  el.tabs.forEach((b) => b.addEventListener('click', () => selectTool(b.dataset.tool)));

  el.picker.addEventListener('change', () => {
    addFiles(el.picker.files);
    el.picker.value = '';
  });

  ['dragenter', 'dragover'].forEach((type) => el.drop.addEventListener(type, (e) => {
    if (dragIndex !== null) return;
    e.preventDefault();
    el.drop.classList.add('over');
  }));
  ['dragleave', 'dragend'].forEach((type) => el.drop.addEventListener(type, () => el.drop.classList.remove('over')));
  el.drop.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    el.drop.classList.remove('over');
    if (e.dataTransfer && e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
  });

  // Evita que el navegador abra el archivo si se suelta fuera de la zona
  window.addEventListener('dragover', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
  window.addEventListener('drop', (e) => { if (e.dataTransfer && e.dataTransfer.files.length) { e.preventDefault(); addFiles(e.dataTransfer.files); } });

  el.clear.addEventListener('click', () => { state.files[state.tool] = []; el.progress.hidden = true; render(); });
  el.run.addEventListener('click', run);
  el.zip.addEventListener('click', downloadZip);

  el.pmDone.addEventListener('click', () => closePicker(true));
  el.pmClose.addEventListener('click', () => closePicker(false));
  el.pmAll.addEventListener('click', () => setAll(true));
  el.pmNone.addEventListener('click', () => setAll(false));
  el.pm.addEventListener('click', (e) => { if (e.target === el.pm) closePicker(false); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !el.pm.hidden) closePicker(false);
  });

  selectTool('merge');
}
