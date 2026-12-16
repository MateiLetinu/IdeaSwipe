// The idea board
class Board {
  constructor({ send, sort, replace }) {
    this.send = send; // (ops) => void
    this.sortRequest = sort; // () => Promise<{ok, board, error}>
    this.replaceRequest = replace; // (board) => Promise<{ok, board}>
    const $ = (s) => document.querySelector(s);
    this.$ = $;
    this.stage = $('#stage');
    this.world = $('#world');
    this.layers = { clusters: $('#cLayer'), strokes: $('#ink'), notes: $('#kLayer') };
    this.selbar = $('#selbar');
    this.b = Geom.emptyBoard();
    this.els = { clusters: {}, notes: {}, strokes: {} };
    this.sel = new Set(); this.selC = new Set(); this.selK = new Set();
    this.penColor = '#F2F2F3';
    this.pan = { x: 60, y: 60 }; this.zoom = 0.8;
    this.userMoved = false;
    this.tool = 'select';
    this.cur = null; // current drag
    this.touches = new Map();
    this.lastTap = { id: null, t: 0 };
    this.space = false;
    this.undoStack = []; this.redoStack = [];
    this.remoteSeq = 0; this.remoteIds = new Map(); // changed by the AI, not undoable
    this.wire();
    this.applyView();
  }

  /* ---------- helpers ---------- */

  hex(name) { return Geom.NOTE_COLORS[name] || Geom.NOTE_COLORS.yellow; }
  clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  uid(p) { return p + Math.random().toString(16).slice(2, 10) + Date.now().toString(16).slice(-4); }
  notesIn(cid) { return Geom.notesIn(this.b, cid); }
  size(cid) { return Geom.clusterSize(this.notesIn(cid).length); }
  clusterIds() { return Object.keys(this.b.clusters); }
  isEmpty() { return ['notes', 'clusters', 'strokes'].every((k) => !Object.keys(this.b[k]).length); }
  anySel() { return this.sel.size + this.selC.size + this.selK.size > 0; }
  strokeBox(s) {
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    for (const [x, y] of s.points) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    const r = s.width / 2;
    return { x0: x0 - r, y0: y0 - r, x1: x1 + r, y1: y1 + r };
  }

  /* ---------- loading and server ops ---------- */

  load(board) {
    this.b = Geom.normalize(JSON.parse(JSON.stringify(board || {})));
    for (const k in this.layers) this.layers[k].innerHTML = '';
    this.els = { clusters: {}, notes: {}, strokes: {} };
    this.sel.clear(); this.selC.clear(); this.selK.clear();
    for (const c of Object.values(this.b.clusters)) this.clusterEl(c);
    for (const s of Object.values(this.b.strokes)) this.strokeEl(s);
    for (const n of Object.values(this.b.notes)) this.noteEl(n);
    this.layout(false);
    this.renderSel();
    this.userMoved = false;
    this.undoStack = []; this.redoStack = [];
    requestAnimationFrame(() => this.fit(false));
  }

  // Changes from the server
  applyOps(ops) {
    let fresh = null;
    this.remoteSeq++;
    for (const op of ops) {
      const id = op.cluster?.id || op.note?.id;
      if (id) this.remoteIds.set(id, this.remoteSeq);
      if (op.t === 'cluster') {
        this.b.clusters[op.cluster.id] = op.cluster;
        if (!this.els.clusters[op.cluster.id]) this.clusterEl(op.cluster, true); else this.paintCluster(op.cluster);
      } else if (op.t === 'note') {
        this.b.notes[op.note.id] = op.note;
        if (!this.els.notes[op.note.id]) this.noteEl(op.note, op.fresh); else this.paint(op.note);
        if (op.fresh) fresh = op.note;
      }
    }
    this.layout();
    this.onChange?.();
    if (fresh) {
      if (!this.userMoved) setTimeout(() => this.fit(true), 60);
      else {
        const c = this.b.clusters[fresh.cid];
        this.toast(c ? `New note in “${c.name}”` : 'New note on the board', { label: 'Show', action: () => this.focusNote(fresh.id) });
      }
    }
  }

  push(ops) { if (ops.length) this.send(ops); this.onChange?.(); }
  noteOp(n) { return { t: 'note', note: n }; }
  clusterOp(c) { return { t: 'cluster', cluster: c }; }

  /* ---------- undo / redo ---------- */

  snapshot() {
    const { clusters, notes, strokes } = this.b;
    return { ...JSON.parse(JSON.stringify({ clusters, notes, strokes })), seq: this.remoteSeq };
  }
  // Run fn as one undoable action.
  record(fn) { const before = this.snapshot(); const r = fn(); this.commit(before); return r; }
  commit(before) {
    const after = this.snapshot();
    const diff = [];
    for (const col of ['clusters', 'notes', 'strokes']) {
      const ids = new Set([...Object.keys(before[col]), ...Object.keys(after[col])]);
      for (const id of ids) {
        if ((this.remoteIds.get(id) || 0) > before.seq) continue; // placed by the AI
        const a = before[col][id] || null, b = after[col][id] || null;
        if (JSON.stringify(a) !== JSON.stringify(b)) diff.push({ col, id, before: a, after: b });
      }
    }
    if (!diff.length) return null;
    this.undoStack.push(diff);
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
    return diff;
  }
  undo() { const d = this.undoStack.pop(); if (!d) return; this.applyDiff(d, 'before'); this.redoStack.push(d); }
  redo() { const d = this.redoStack.pop(); if (!d) return; this.applyDiff(d, 'after'); this.undoStack.push(d); }
  applyDiff(diff, side) {
    document.activeElement?.isContentEditable && document.activeElement.blur();
    const REG = {
      clusters: { op: 'cluster', del: 'delCluster', make: (o) => this.clusterEl(o, true), paint: (o) => this.paintCluster(o) },
      notes: { op: 'note', del: 'delNote', make: (o) => this.noteEl(o, true), paint: (o) => this.paint(o) },
      strokes: { op: 'stroke', del: 'delStroke', make: (o) => this.strokeEl(o), paint: (o) => this.paintStroke(o) },
    };
    const ups = [], dels = [];
    for (const e of diff) {
      const obj = e[side];
      const reg = REG[e.col];
      if (obj) {
        this.b[e.col][e.id] = JSON.parse(JSON.stringify(obj));
        if (this.els[e.col][e.id]) reg.paint(this.b[e.col][e.id]); else reg.make(this.b[e.col][e.id]);
        ups.push({ t: reg.op, [reg.op]: this.b[e.col][e.id] });
      } else if (this.b[e.col][e.id]) {
        this.removeEl(e.col, e.id); // also drops it from the selection
        dels.push({ t: reg.del, id: e.id, col: e.col });
      }
    }
    // Clusters first, deletions last
    const order = { cluster: 0, stroke: 1, note: 2 };
    ups.sort((a, b) => order[a.t] - order[b.t]);
    dels.sort((a, b) => (a.t === 'delCluster') - (b.t === 'delCluster'));
    this.layout();
    this.push([...ups, ...dels.map(({ t, id }) => ({ t, id }))]);
    this.renderSel();
  }

  /* ---------- view ---------- */

  applyView(ease) {
    this.world.classList.toggle('ease', !!ease);
    this.stage.classList.toggle('ease', !!ease);
    this.world.style.transform = `translate(${this.pan.x}px,${this.pan.y}px) scale(${this.zoom})`;
    const g = 24 * this.zoom;
    this.stage.style.backgroundSize = `${g}px ${g}px`;
    this.stage.style.backgroundPosition = `${this.pan.x}px ${this.pan.y}px`;
    if (ease) { this.selbar.classList.remove('show'); setTimeout(() => this.updateSelbar(), 470); } else this.updateSelbar();
  }
  toWorld(e) {
    const r = this.stage.getBoundingClientRect();
    return { x: (e.clientX - r.left - this.pan.x) / this.zoom, y: (e.clientY - r.top - this.pan.y) / this.zoom };
  }
  zoomAt(sx, sy, z, ease) {
    z = this.clamp(z, 0.2, 2.5);
    this.pan.x = sx - ((sx - this.pan.x) * z) / this.zoom;
    this.pan.y = sy - ((sy - this.pan.y) * z) / this.zoom;
    this.zoom = z;
    this.applyView(ease);
  }
  bounds() {
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    const grow = (a, b, c, d) => { x0 = Math.min(x0, a); y0 = Math.min(y0, b); x1 = Math.max(x1, c); y1 = Math.max(y1, d); };
    for (const c of Object.values(this.b.clusters)) { const s = this.size(c.id); grow(c.x, c.y, c.x + s.w, c.y + s.h); }
    for (const n of Object.values(this.b.notes)) if (!n.cid) grow(n.x, n.y, n.x + Geom.CW, n.y + Geom.CH);
    for (const s of Object.values(this.b.strokes)) { const k = this.strokeBox(s); grow(k.x0, k.y0, k.x1, k.y1); }
    return x1 < x0 ? null : { x0, y0, x1, y1 };
  }
  fit(ease = true) {
    const b = this.bounds();
    const r = this.stage.getBoundingClientRect();
    if (!b || !r.width) { this.zoom = 0.8; this.pan = { x: 60, y: 60 }; return this.applyView(ease); }
    const m = 56, bottom = 96;
    const z = this.clamp(Math.min((r.width - m * 2) / (b.x1 - b.x0 || 1), (r.height - m - bottom) / (b.y1 - b.y0 || 1)), 0.3, 1);
    this.zoom = z;
    this.pan.x = (r.width - (b.x1 - b.x0) * z) / 2 - b.x0 * z;
    this.pan.y = m * 0.75 + (r.height - m - bottom - (b.y1 - b.y0) * z) / 2 - b.y0 * z;
    this.applyView(ease);
  }
  viewCenter() {
    const r = this.stage.getBoundingClientRect();
    return { x: (r.width / 2 - this.pan.x) / this.zoom, y: (r.height / 2 - this.pan.y) / this.zoom };
  }
  focusNote(id) {
    const el = this.els.notes[id], n = this.b.notes[id];
    if (!el || !n) return;
    const r = this.stage.getBoundingClientRect();
    if (this.zoom < 0.7) this.zoom = 0.85;
    this.pan.x = r.width / 2 - (n.x + Geom.CW / 2) * this.zoom;
    this.pan.y = r.height / 2 - (n.y + Geom.CH / 2) * this.zoom;
    this.selectOnly('notes', id);
    this.applyView(true);
    el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
  }

  /* ---------- elements ---------- */

  clusterEl(c, fresh) {
    const el = document.createElement('div');
    el.className = 'cluster' + (fresh ? ' fresh' : '');
    el.dataset.id = c.id;
    el.innerHTML = '<div class="chead"><span class="ctitle" spellcheck="false"></span><span class="cbadge"></span></div><div class="ehint">Drop notes here</div>';
    this.layers.clusters.append(el);
    this.els.clusters[c.id] = el;
    this.paintCluster(c);
  }
  paintCluster(c) {
    const el = this.els.clusters[c.id];
    if (!el) return;
    el.style.setProperty('--cc', this.hex(c.color));
    const t = el.querySelector('.ctitle');
    if (t.contentEditable !== 'true') t.textContent = c.name;
  }
  noteEl(n, fresh) {
    const el = document.createElement('div');
    el.className = 'card' + (fresh ? ' pop' : '');
    el.dataset.id = n.id;
    el.innerHTML = '<div class="ctext"></div><div class="cfoot"></div>';
    el.style.left = n.x + 'px';
    el.style.top = n.y + 'px';
    el.addEventListener('animationend', () => el.classList.remove('pop', 'flash'));
    this.layers.notes.append(el);
    this.els.notes[n.id] = el;
    this.paint(n);
  }
  paint(n) {
    const el = this.els.notes[n.id];
    if (!el) return;
    el.style.background = this.hex(n.color);
    const t = el.querySelector('.ctext');
    if (t.contentEditable !== 'true') t.textContent = n.text;
    el.querySelector('.cfoot').innerHTML = n.src === 'ai' ? `<span class="src">${UI.icon('mic', 12)}Voted in</span>` : '';
    el.classList.toggle('sel', this.sel.has(n.id));
  }
  strokePath(pts) {
    if (!pts.length) return '';
    if (pts.length === 1) { const [x, y] = pts[0]; return `M${x} ${y}l0.01 0`; }
    let d = `M${pts[0][0]} ${pts[0][1]}`;
    for (let i = 1; i < pts.length - 1; i++) {
      const [x, y] = pts[i], [nx, ny] = pts[i + 1];
      d += ` Q${x} ${y} ${(x + nx) / 2} ${(y + ny) / 2}`;
    }
    const [lx, ly] = pts[pts.length - 1];
    return d + ` L${lx} ${ly}`;
  }
  // Pencil line with a wide tap area
  strokeEl(s) {
    const NS = 'http://www.w3.org/2000/svg';
    const g = document.createElementNS(NS, 'g');
    g.dataset.id = s.id;
    g.setAttribute('class', 'stk');
    const hit = document.createElementNS(NS, 'path'); hit.setAttribute('class', 'stk-hit');
    const line = document.createElementNS(NS, 'path'); line.setAttribute('class', 'stk-line');
    g.append(hit, line);
    this.layers.strokes.append(g);
    this.els.strokes[s.id] = g;
    this.paintStroke(s);
    return g;
  }
  paintStroke(s) {
    const g = this.els.strokes[s.id];
    if (!g) return;
    const d = this.strokePath(s.points);
    const [hit, line] = g.children;
    hit.setAttribute('d', d);
    hit.setAttribute('stroke-width', Math.max(22, s.width + 16));
    line.setAttribute('d', d);
    line.setAttribute('stroke', s.color);
    line.setAttribute('stroke-width', s.width);
    line.setAttribute('stroke-opacity', s.alpha ?? 1);
  }

  /* ---------- layout ---------- */

  // Keep clusters from overlapping
  resolve() {
    const moved = [];
    const list = Object.values(this.b.clusters).map((c) => ({ c, s: this.size(c.id) })).sort((a, b) => a.c.y - b.c.y || a.c.x - b.c.x);
    for (let i = 0; i < list.length; i++) {
      const B = list[i];
      for (let j = 0; j < i; j++) {
        const A = list[j];
        if (A.c.x < B.c.x + B.s.w + 20 && B.c.x < A.c.x + A.s.w + 20 && B.c.y < A.c.y + A.s.h + 28 && B.c.y + B.s.h > A.c.y - 28) {
          B.c.y = A.c.y + A.s.h + 28;
          if (!moved.includes(B.c)) moved.push(B.c);
        }
      }
    }
    return moved;
  }
  layout(tidy = true) {
    if (tidy) {
      const moved = this.resolve();
      if (moved.length) this.send(moved.map((c) => this.clusterOp(c)));
    }
    for (const c of Object.values(this.b.clusters)) {
      const notes = this.notesIn(c.id);
      const { cols, w, h } = Geom.clusterSize(notes.length);
      const el = this.els.clusters[c.id];
      if (!el) continue;
      Object.assign(el.style, { left: c.x + 'px', top: c.y + 'px', width: w + 'px', height: h + 'px' });
      el.querySelector('.cbadge').textContent = notes.length || '';
      el.querySelector('.ehint').hidden = notes.length > 0;
      notes.forEach((n, i) => {
        n.x = c.x + Geom.PAD + (i % cols) * (Geom.CW + Geom.GAP);
        n.y = c.y + Geom.HEAD + Math.floor(i / cols) * (Geom.CH + Geom.GAP);
      });
    }
    for (const n of Object.values(this.b.notes)) {
      const el = this.els.notes[n.id];
      if (!el || el.classList.contains('dragging')) continue;
      el.style.left = n.x + 'px';
      el.style.top = n.y + 'px';
    }
    this.$('#blank').hidden = !this.isEmpty();
    this.updateSelbar();
  }

  /* ---------- selection ---------- */

  setsFor(col) { return { notes: this.sel, clusters: this.selC, strokes: this.selK }[col]; }
  selectOnly(col, id) {
    this.sel.clear(); this.selC.clear(); this.selK.clear();
    if (id) this.setsFor(col).add(id);
    this.renderSel();
  }
  renderSel() {
    for (const [col, set] of [['notes', this.sel], ['clusters', this.selC], ['strokes', this.selK]]) {
      for (const id of [...set]) if (!this.b[col][id]) set.delete(id);
      for (const id in this.els[col]) this.els[col][id].classList.toggle(col === 'clusters' ? 'csel' : 'sel', set.has(id));
    }
    this.updateSelbar();
  }
  clearSel() { if (this.anySel()) { this.sel.clear(); this.selC.clear(); this.selK.clear(); this.renderSel(); } }
  editing() { return !!document.querySelector('#stage [contenteditable=true]'); }

  updateSelbar() {
    const bar = this.selbar;
    const live = (set, col) => [...set].filter((id) => this.b[col][id]);
    const notes = live(this.sel, 'notes'), cls = live(this.selC, 'clusters'), strokes = live(this.selK, 'strokes');
    const total = notes.length + cls.length + strokes.length;
    if (!total || this.dragging || this.marq || this.editing() || this.tool !== 'select') { bar.classList.remove('show'); return; }
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    const grow = (a, b, c, d) => { x0 = Math.min(x0, a); y0 = Math.min(y0, b); x1 = Math.max(x1, c); y1 = Math.max(y1, d); };
    notes.forEach((id) => { const n = this.b.notes[id]; grow(n.x, n.y, n.x + Geom.CW, n.y + Geom.CH); });
    cls.forEach((id) => { const c = this.b.clusters[id], s = this.size(id); grow(c.x, c.y, c.x + s.w, c.y + s.h); });
    strokes.forEach((id) => { const k = this.strokeBox(this.b.strokes[id]); grow(k.x0, k.y0, k.x1, k.y1); });
    const nameOf = (hex) => Geom.COLOR_NAMES.find((c) => this.hex(c).toLowerCase() === String(hex).toLowerCase()) || hex;
    const colors = [...notes.map((id) => this.b.notes[id].color), ...cls.map((id) => this.b.clusters[id].color), ...strokes.map((id) => nameOf(this.b.strokes[id].color))];
    const same = colors.every((c) => c === colors[0]);
    this.$('#scount').textContent = `${total} selected`;
    this.$('#scount').hidden = total < 2;
    this.$('#ssep').hidden = total < 2;
    bar.querySelectorAll('.sw').forEach((s) => s.classList.toggle('on', same && s.dataset.color === colors[0]));
    const only = (n) => total === n;
    bar.querySelector('[data-act=edit]').hidden = !(only(1) && notes.length);
    bar.querySelector('[data-act=rename]').hidden = !(only(1) && cls.length);
    bar.querySelector('[data-act=group]').hidden = !(notes.length && notes.length === total);
    bar.querySelector('[data-act=ungroup]').hidden = !(cls.length && cls.length === total);
    bar.classList.add('show');
    const bw = bar.offsetWidth, bh = bar.offsetHeight;
    const cx = ((x0 + x1) / 2) * this.zoom + this.pan.x;
    const top = y0 * this.zoom + this.pan.y - 12, bot = y1 * this.zoom + this.pan.y + 12;
    bar.style.left = this.clamp(cx, bw / 2 + 8, this.stage.clientWidth - bw / 2 - 8) + 'px';
    bar.style.top = (top - bh < 8 ? Math.min(bot, this.stage.clientHeight - bh - 100) : top - bh) + 'px';
  }

  /* ---------- editing ---------- */

  setColor(color) {
    this.record(() => {
      const ops = [];
      for (const id of this.selC) {
        const c = this.b.clusters[id];
        if (!c) continue;
        c.color = color; // notes follow the cluster colour
        this.paintCluster(c); ops.push(this.clusterOp(c));
        for (const n of this.notesIn(id)) { n.color = color; this.paint(n); ops.push(this.noteOp(n)); }
      }
      for (const id of this.sel) { const n = this.b.notes[id]; if (n && n.color !== color) { n.color = color; this.paint(n); ops.push(this.noteOp(n)); } }
      for (const id of this.selK) { const s = this.b.strokes[id]; if (s) { s.color = this.hex(color); this.paintStroke(s); ops.push({ t: 'stroke', stroke: s }); } }
      this.push(ops);
    });
    this.updateSelbar();
  }

  addNote() {
    // Add to the selected cluster
    const cid = this.selC.size === 1 && !this.sel.size ? [...this.selC][0] : null;
    const c = cid && this.b.clusters[cid];
    const center = this.viewCenter();
    const inC = c ? this.notesIn(c.id) : [];
    const n = {
      id: this.uid('n'), text: '', color: c ? c.color : 'yellow', cid: c ? c.id : null,
      ord: inC.length ? inC[inC.length - 1].ord + 1 : 0,
      x: Math.round(center.x - Geom.CW / 2 + (Math.random() * 40 - 20)), y: Math.round(center.y - Geom.CH / 2 + (Math.random() * 40 - 20)),
      src: 'user',
    };
    this.record(() => {
      this.b.notes[n.id] = n;
      this.noteEl(n, true);
      this.layout();
      this.push([this.noteOp(n)]);
    });
    this.startEdit(n.id, true);
  }

  addCluster() {
    if (this.sel.size) return this.groupSelection();
    const center = this.viewCenter();
    const c = { id: this.uid('c'), name: 'New cluster', color: Geom.freeColor(this.b), x: Math.round(center.x - 120), y: Math.round(center.y - 90) };
    this.record(() => {
      this.b.clusters[c.id] = c;
      this.clusterEl(c, true);
      this.layout();
      this.push([this.clusterOp(c)]);
    });
    this.selectOnly('clusters', c.id);
    this.editTitle(c.id);
  }

  groupSelection() {
    const ids = [...this.sel].filter((id) => this.b.notes[id]);
    if (!ids.length) return;
    ids.sort((a, b) => this.b.notes[a].y - this.b.notes[b].y || this.b.notes[a].x - this.b.notes[b].x);
    const x0 = Math.min(...ids.map((i) => this.b.notes[i].x)), y0 = Math.min(...ids.map((i) => this.b.notes[i].y));
    const first = this.b.notes[ids[0]];
    const c = { id: this.uid('c'), name: 'New cluster', color: first.color, x: Math.round(x0 - Geom.PAD), y: Math.round(y0 - Geom.HEAD) };
    this.record(() => {
      this.b.clusters[c.id] = c;
      this.clusterEl(c, true);
      const ops = [this.clusterOp(c)];
      ids.forEach((id, i) => { const n = this.b.notes[id]; n.cid = c.id; n.ord = i; ops.push(this.noteOp(n)); });
      this.layout();
      this.push(ops);
    });
    this.selectOnly('clusters', c.id);
    this.editTitle(c.id);
  }

  // Remove clusters, keep notes
  ungroup(ids = [...this.selC]) {
    let removed = 0;
    this.record(() => {
      const ops = [];
      for (const id of ids) {
        if (!this.b.clusters[id]) continue;
        this.layout(false);
        for (const n of this.notesIn(id)) { n.cid = null; ops.push(this.noteOp(n)); }
        delete this.b.clusters[id];
        this.els.clusters[id]?.remove(); delete this.els.clusters[id];
        ops.push({ t: 'delCluster', id });
        removed++;
      }
      this.layout();
      this.push(ops);
    });
    this.renderSel();
    if (removed) this.toast(removed > 1 ? 'Clusters removed, notes kept' : 'Cluster removed, notes kept', { label: 'Undo', action: () => this.undo() });
  }

  deleteSelection() {
    const notes = [...this.sel], cls = [...this.selC], strokes = [...this.selK];
    if (!notes.length && !cls.length && !strokes.length) return;
    let count = 0;
    this.record(() => {
      const ops = [];
      // Deletes the notes inside too
      for (const id of cls) {
        for (const n of this.notesIn(id)) { this.removeEl('notes', n.id); ops.push({ t: 'delNote', id: n.id }); count++; }
        this.removeEl('clusters', id);
        ops.push({ t: 'delCluster', id });
      }
      for (const id of notes) if (this.b.notes[id]) { this.removeEl('notes', id); ops.push({ t: 'delNote', id }); count++; }
      for (const id of strokes) if (this.b.strokes[id]) { this.removeEl('strokes', id); ops.push({ t: 'delStroke', id }); count++; }
      this.layout();
      this.push(ops);
    });
    this.renderSel();
    const msg = cls.length ? (cls.length > 1 ? `${cls.length} clusters deleted` : 'Cluster deleted') : count > 1 ? `${count} items deleted` : 'Deleted';
    this.toast(msg, { label: 'Undo', action: () => this.undo() });
  }

  removeEl(col, id) {
    delete this.b[col][id];
    this.els[col][id]?.remove(); delete this.els[col][id];
    this.setsFor(col).delete(id);
  }

  // Edit a note
  startEdit(id, isNew) {
    const el = this.els.notes[id];
    if (!el) return;
    this.selectOnly('notes', id);
    const before = isNew ? null : this.snapshot();
    const t = el.querySelector('.ctext');
    el.classList.add('editing');
    this.editable(t, (v, save) => {
      el.classList.remove('editing');
      const n = this.b.notes[id];
      if (!n) return;
      if (!v && (save || isNew)) { // empty: remove the note
        if (isNew) { this.dropCreation(id); this.removeEl('notes', id); this.layout(); this.push([{ t: 'delNote', id }]); this.renderSel(); return; }
        this.removeEl('notes', id); this.layout(); this.push([{ t: 'delNote', id }]); this.renderSel();
        this.commit(before);
        this.toast('Empty note removed', { label: 'Undo', action: () => this.undo() });
        return;
      }
      const b0 = before || this.snapshot();
      if (save && v !== n.text) { n.text = v.slice(0, 300); this.push([this.noteOp(n)]); }
      this.paint(n);
      if (isNew) this.mergeIntoCreation(id); else this.commit(b0);
      this.updateSelbar();
    }, 300);
  }

  // Enter = done, Escape = cancel
  editable(t, done) {
    t.contentEditable = 'true';
    t.focus({ preventScroll: true });
    const range = document.createRange();
    range.selectNodeContents(t);
    const s = getSelection(); s.removeAllRanges(); s.addRange(range);
    this.updateSelbar();
    let finished = false;
    const finish = (save) => {
      if (finished) return;
      finished = true;
      t.removeEventListener('keydown', kd);
      t.removeEventListener('blur', bl);
      const v = t.innerText.replace(/\s+/g, ' ').trim();
      t.contentEditable = 'false';
      done(v, save);
    };
    const kd = (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); t.blur(); }
      else if (ev.key === 'Escape') { finish(false); t.blur(); }
    };
    const bl = () => finish(true);
    t.addEventListener('keydown', kd);
    t.addEventListener('blur', bl);
  }
  // Same undo step as creating it
  mergeIntoCreation(id) {
    const top = this.undoStack[this.undoStack.length - 1];
    const e = top?.find((x) => x.id === id && !x.before);
    if (e && this.b.notes[id]) e.after = JSON.parse(JSON.stringify(this.b.notes[id]));
  }
  dropCreation(id) {
    const top = this.undoStack[this.undoStack.length - 1];
    if (top?.some((x) => x.id === id && !x.before)) this.undoStack.pop();
  }

  editTitle(cid) {
    const t = this.els.clusters[cid]?.querySelector('.ctitle');
    if (!t) return;
    this.titleBefore = this.snapshot();
    t.contentEditable = 'true';
    t.focus({ preventScroll: true });
    const range = document.createRange();
    range.selectNodeContents(t);
    const s = getSelection(); s.removeAllRanges(); s.addRange(range);
    this.updateSelbar();
  }

  /* ---------- Sort with AI ---------- */

  async sortAll() {
    const btn = this.$('#sortBtn');
    if (btn.disabled) return;
    const before = JSON.parse(JSON.stringify(this.b));
    btn.disabled = true;
    btn.classList.add('busy');
    try {
      const r = await this.sortRequest();
      if (!r?.ok) { this.toast(r?.error || 'Could not sort the board.'); return; }
      this.load(r.board);
      this.onChange?.();
      this.toast('Board sorted by the AI', {
        label: 'Undo',
        action: async () => { const u = await this.replaceRequest(before); if (u?.ok) { this.load(u.board); this.onChange?.(); } },
      });
    } finally {
      btn.disabled = false;
      btn.classList.remove('busy');
    }
  }

  /* ---------- toast ---------- */

  toast(msg, act) {
    const t = this.$('#toast');
    this.$('#tmsg').textContent = msg;
    const b = this.$('#tact');
    b.hidden = !act;
    if (act) { b.textContent = act.label; b.onclick = () => { t.classList.remove('show'); act.action(); }; }
    t.classList.add('show');
    clearTimeout(this.tt);
    this.tt = setTimeout(() => t.classList.remove('show'), act ? 6000 : 2800);
  }

  /* ---------- pointer handling ---------- */

  drag(e, { move, up, cancel, threshold = 4 }) {
    const sx = e.clientX, sy = e.clientY, pid = e.pointerId;
    let on = false;
    const mv = (ev) => {
      if (ev.pointerId !== pid) return;
      if (!on && Math.hypot(ev.clientX - sx, ev.clientY - sy) < threshold) return;
      on = true;
      move(ev);
    };
    const cleanup = () => {
      removeEventListener('pointermove', mv);
      removeEventListener('pointerup', end);
      removeEventListener('pointercancel', end);
      if (this.cur?.pid === pid) this.cur = null;
    };
    const end = (ev) => { if (ev.pointerId !== pid) return; cleanup(); up(ev, on); };
    addEventListener('pointermove', mv);
    addEventListener('pointerup', end);
    addEventListener('pointercancel', end);
    this.cur = { pid, cancel: () => { cleanup(); cancel?.(); } };
  }

  hitCluster(x, y, skip) {
    const ids = this.clusterIds();
    for (let i = ids.length - 1; i >= 0; i--) {
      const c = this.b.clusters[ids[i]];
      if (skip && skip.has(c.id)) continue;
      const s = this.size(c.id);
      if (x > c.x - 12 && x < c.x + s.w + 12 && y > c.y - 12 && y < c.y + s.h + 12) {
        const row = Math.max(0, Math.floor((y - c.y - Geom.HEAD) / (Geom.CH + Geom.GAP)));
        const col = this.clamp(Math.round((x - c.x - Geom.PAD) / (Geom.CW + Geom.GAP)), 0, s.cols - 1);
        return { c, idx: row * s.cols + col };
      }
    }
    return null;
  }

  wire() {
    const stage = this.stage;

    stage.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.dock,.toast,.selbar,.vote-ov,[contenteditable=true]')) return;
      if (e.pointerType === 'touch') this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.touches.size === 2) { this.cur?.cancel(); return this.pinch(); }
      if (this.touches.size > 2) return;
      const a = document.activeElement;
      if (a && a !== document.body && a.isContentEditable) a.blur();
      if (e.button === 1 || (e.button === 0 && this.space)) { e.preventDefault(); return this.panDrag(e); }
      if (e.button !== 0) return;
      e.preventDefault();
      if (this.tool === 'pen') return this.draw(e);
      if (this.tool === 'eraser') return this.erase(e);
      const card = e.target.closest('.card'), cl = e.target.closest('.cluster');
      if (card) return this.cardDown(e, card);
      const stk = e.target.closest('.stk');
      if (stk) { // pencil line: tap to select
        const id = stk.dataset.id;
        if (e.shiftKey || e.metaKey || e.ctrlKey) { if (this.selK.has(id)) this.selK.delete(id); else this.selK.add(id); return this.renderSel(); }
        return this.selectOnly('strokes', id);
      }
      if (cl) return this.clusterDown(e, cl, e.target.closest('.ctitle'));
      if (e.pointerType === 'touch') return this.emptyTouch(e);
      this.marquee(e);
    });
    const untouch = (e) => this.touches.delete(e.pointerId);
    addEventListener('pointerup', untouch);
    addEventListener('pointercancel', untouch);
    stage.addEventListener('pointermove', (e) => { if (this.touches.has(e.pointerId)) this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY }); });

    stage.addEventListener('wheel', (e) => {
      if (e.target.closest('.vote-ov')) return;
      e.preventDefault();
      this.userMoved = true;
      const r = stage.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) this.zoomAt(e.clientX - r.left, e.clientY - r.top, this.zoom * Math.exp(-e.deltaY * 0.01));
      else { this.pan.x -= e.deltaX; this.pan.y -= e.deltaY; this.applyView(); }
    }, { passive: false });

    // Trackpad pinch
    let g0 = null;
    stage.addEventListener('gesturestart', (e) => { e.preventDefault(); if (this.touches.size) return; g0 = { z: this.zoom, x: e.clientX, y: e.clientY }; });
    stage.addEventListener('gesturechange', (e) => {
      e.preventDefault();
      if (!g0 || this.touches.size) return;
      const r = stage.getBoundingClientRect();
      this.userMoved = true;
      this.zoomAt(g0.x - r.left, g0.y - r.top, g0.z * e.scale);
    });
    stage.addEventListener('gestureend', (e) => { e.preventDefault(); g0 = null; });

    this.layers.notes.addEventListener('dblclick', (e) => { const c = e.target.closest('.card'); if (c && this.tool === 'select') this.startEdit(c.dataset.id); });

    // Cluster titles
    this.layers.clusters.addEventListener('keydown', (e) => {
      if (!e.target.classList.contains('ctitle')) return;
      e.stopPropagation();
      if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); e.target.blur(); }
    });
    this.layers.clusters.addEventListener('focusout', (e) => {
      if (!e.target.classList.contains('ctitle')) return;
      const c = this.b.clusters[e.target.closest('.cluster').dataset.id];
      e.target.contentEditable = 'false';
      if (!c) return;
      const v = e.target.innerText.replace(/\s+/g, ' ').trim().slice(0, 40) || 'Untitled cluster';
      if (v !== c.name) { c.name = v; this.push([this.clusterOp(c)]); }
      e.target.textContent = c.name;
      e.target.scrollLeft = 0;
      if (this.titleBefore) { this.commit(this.titleBefore); this.titleBefore = null; }
      this.updateSelbar();
    });
    for (const layer of [this.layers.clusters, this.layers.notes]) {
      layer.addEventListener('paste', (e) => {
        if (!e.target.closest('[contenteditable=true]')) return;
        e.preventDefault();
        document.execCommand('insertText', false, (e.clipboardData.getData('text') || '').replace(/\s+/g, ' '));
      });
    }

    // Selection toolbar
    this.$('#swatches').innerHTML = Geom.COLOR_NAMES.map((c) => `<button type="button" class="sw" data-color="${c}" style="background:${this.hex(c)}" aria-label="${c[0].toUpperCase() + c.slice(1)}"></button>`).join('');
    this.selbar.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.selbar.addEventListener('click', (e) => {
      const sw = e.target.closest('.sw');
      if (sw) return this.setColor(sw.dataset.color);
      const a = e.target.closest('[data-act]');
      if (!a) return;
      const act = a.dataset.act;
      if (act === 'edit') this.startEdit([...this.sel][0]);
      else if (act === 'rename') this.editTitle([...this.selC][0]);
      else if (act === 'group') this.groupSelection();
      else if (act === 'ungroup') this.ungroup();
      else if (act === 'del') this.deleteSelection();
    });

    // Floating toolbar
    const on = (id, fn) => { const el = this.$(id); if (el) el.onclick = fn; };
    on('#addNote', () => { this.setTool('select'); this.addNote(); });
    on('#addCluster', () => { this.setTool('select'); this.addCluster(); });
    on('#fitBtn', () => { this.userMoved = false; this.fit(true); });
    on('#sortBtn', () => this.sortAll());
    document.querySelectorAll('[data-tool]').forEach((b) => (b.onclick = () => this.setTool(this.tool === b.dataset.tool && b.dataset.tool !== 'select' ? 'select' : b.dataset.tool)));
    this.renderTool();

    // Keyboard
    addEventListener('keydown', (e) => {
      if (this.editing() || e.target.closest?.('input,textarea')) return;
      if (document.querySelector('#s-canvas')?.hidden) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); return e.shiftKey ? this.redo() : this.undo(); }
      if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); return this.redo(); }
      if (e.key === ' ' && !this.space) { this.space = true; stage.classList.add('space'); }
      if ((e.key === 'Delete' || e.key === 'Backspace') && this.anySel()) { e.preventDefault(); this.deleteSelection(); }
      else if (e.key === 'Escape') { this.setTool('select'); this.clearSel(); }
      else if (e.key === 'Enter' && this.sel.size === 1 && !this.selC.size) { e.preventDefault(); this.startEdit([...this.sel][0]); }
    });
    addEventListener('keyup', (e) => { if (e.key === ' ') { this.space = false; stage.classList.remove('space'); } });
    addEventListener('resize', () => this.updateSelbar());
  }

  setTool(t) {
    this.tool = t;
    if (t !== 'select') this.clearSel();
    this.renderTool();
    this.updateSelbar();
  }
  renderTool() {
    document.querySelectorAll('[data-tool]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === this.tool)));
    this.stage.dataset.tool = this.tool;
  }

  /* ---------- pan / pinch ---------- */

  panDrag(e) {
    const p0 = { ...this.pan }, sx = e.clientX, sy = e.clientY;
    this.stage.classList.add('panning');
    this.drag(e, {
      threshold: 0,
      move: (ev) => { this.pan.x = p0.x + ev.clientX - sx; this.pan.y = p0.y + ev.clientY - sy; this.userMoved = true; this.applyView(); },
      up: () => this.stage.classList.remove('panning'),
      cancel: () => this.stage.classList.remove('panning'),
    });
  }

  pinch() {
    const pts = () => [...this.touches.values()];
    const [a, b] = pts();
    const r = this.stage.getBoundingClientRect();
    const d0 = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    const m0 = { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top };
    const z0 = this.zoom, p0 = { ...this.pan };
    const wx = (m0.x - p0.x) / z0, wy = (m0.y - p0.y) / z0;
    this.userMoved = true;
    const mv = () => {
      if (this.touches.size < 2) return;
      const [p, q] = pts();
      const d = Math.hypot(p.x - q.x, p.y - q.y);
      const m = { x: (p.x + q.x) / 2 - r.left, y: (p.y + q.y) / 2 - r.top };
      const z = this.clamp((z0 * d) / d0, 0.2, 2.5);
      this.zoom = z;
      this.pan.x = m.x - wx * z;
      this.pan.y = m.y - wy * z;
      this.applyView();
    };
    const end = () => {
      if (this.touches.size >= 2) return;
      this.stage.removeEventListener('pointermove', mv);
      removeEventListener('pointerup', end);
      removeEventListener('pointercancel', end);
    };
    this.stage.addEventListener('pointermove', mv);
    addEventListener('pointerup', end);
    addEventListener('pointercancel', end);
  }

  // Drag = pan, hold = select
  emptyTouch(e) {
    const p0 = { ...this.pan }, sx = e.clientX, sy = e.clientY;
    let mode = 'wait';
    let mq = null;
    const timer = setTimeout(() => {
      if (mode !== 'wait') return;
      mode = 'marq';
      navigator.vibrate?.(8);
      mq = this.marqueeStart(e);
    }, 420);
    this.drag(e, {
      threshold: 0,
      move: (ev) => {
        if (mode === 'wait' && Math.hypot(ev.clientX - sx, ev.clientY - sy) > 6) { mode = 'pan'; clearTimeout(timer); this.stage.classList.add('panning'); }
        if (mode === 'pan') { this.pan.x = p0.x + ev.clientX - sx; this.pan.y = p0.y + ev.clientY - sy; this.userMoved = true; this.applyView(); }
        else if (mode === 'marq') mq.move(ev);
      },
      up: () => {
        clearTimeout(timer);
        this.stage.classList.remove('panning');
        if (mode === 'marq') mq.end(true);
        else if (mode === 'wait') this.clearSel(); // a tap on empty canvas
      },
      cancel: () => { clearTimeout(timer); this.stage.classList.remove('panning'); if (mq) mq.end(false); },
    });
  }

  /* ---------- selection box ---------- */

  marqueeStart(e, additive) {
    const base = additive
      ? { n: new Set(this.sel), c: new Set(this.selC), k: new Set(this.selK) }
      : { n: new Set(), c: new Set(), k: new Set() };
    const a = this.toWorld(e), box = this.$('#marquee');
    this.marq = true;
    const move = (ev) => {
      const b = this.toWorld(ev);
      const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x), y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
      Object.assign(box.style, { display: 'block', left: x0 * this.zoom + this.pan.x + 'px', top: y0 * this.zoom + this.pan.y + 'px', width: (x1 - x0) * this.zoom + 'px', height: (y1 - y0) * this.zoom + 'px' });
      const hits = (x, y, w, h) => x < x1 && x + w > x0 && y < y1 && y + h > y0;
      this.sel = new Set(base.n);
      for (const n of Object.values(this.b.notes)) if (hits(n.x, n.y, Geom.CW, Geom.CH)) this.sel.add(n.id);
      // Only fully covered clusters
      this.selC = new Set(base.c);
      for (const c of Object.values(this.b.clusters)) { const s = this.size(c.id); if (c.x >= x0 && c.y >= y0 && c.x + s.w <= x1 && c.y + s.h <= y1) this.selC.add(c.id); }
      this.selK = new Set(base.k);
      for (const s of Object.values(this.b.strokes)) { const k = this.strokeBox(s); if (k.x0 < x1 && k.x1 > x0 && k.y0 < y1 && k.y1 > y0) this.selK.add(s.id); }
      this.renderSel();
    };
    const end = () => { box.style.display = 'none'; this.marq = false; this.renderSel(); };
    return { move, end };
  }

  marquee(e, onClick) {
    const add = e.shiftKey || e.metaKey || e.ctrlKey;
    const mq = this.marqueeStart(e, add);
    this.drag(e, {
      threshold: 3,
      move: (ev) => mq.move(ev),
      up: (ev, moved) => {
        mq.end();
        if (!moved) { if (onClick) onClick(); else if (!add) this.clearSel(); }
      },
      cancel: () => mq.end(),
    });
  }

  /* ---------- notes and clusters ---------- */

  tapCheck(id) {
    const now = Date.now();
    const dbl = this.lastTap.id === id && now - this.lastTap.t < 380;
    this.lastTap = { id: dbl ? null : id, t: now };
    return dbl;
  }

  cardDown(e, el) {
    const id = el.dataset.id;
    if (e.shiftKey || e.metaKey || e.ctrlKey) {
      if (this.sel.has(id)) this.sel.delete(id); else this.sel.add(id);
      return this.renderSel();
    }
    const was = this.sel.has(id);
    if (!was) this.selectOnly('notes', id);
    this.moveSelection(e, () => {
      if (this.tapCheck(id)) return this.startEdit(id);
      if (was && this.anySelOther('notes', id)) this.selectOnly('notes', id);
    });
  }
  anySelOther(col, id) {
    const set = this.setsFor(col);
    return this.sel.size + this.selC.size + this.selK.size - (set.has(id) ? 1 : 0) > 0;
  }

  /* ---------- eraser: removes pencil lines only ---------- */

  erase(e) {
    const before = this.snapshot();
    let gone = 0;
    const hit = (ev) => {
      const w = this.toWorld(ev);
      const reach = 12 / this.zoom; // finger-sized, whatever the zoom
      for (const s of Object.values(this.b.strokes)) {
        const k = this.strokeBox(s);
        if (w.x < k.x0 - reach || w.x > k.x1 + reach || w.y < k.y0 - reach || w.y > k.y1 + reach) continue;
        const r = s.width / 2 + reach;
        let near = false;
        for (let i = 0; i < s.points.length && !near; i++) {
          const [x1, y1] = s.points[i], [x2, y2] = s.points[Math.min(i + 1, s.points.length - 1)];
          const dx = x2 - x1, dy = y2 - y1, L = dx * dx + dy * dy;
          const t = L ? this.clamp(((w.x - x1) * dx + (w.y - y1) * dy) / L, 0, 1) : 0;
          if (Math.hypot(w.x - (x1 + t * dx), w.y - (y1 + t * dy)) < r) near = true;
        }
        if (near) { this.removeEl('strokes', s.id); this.send([{ t: 'delStroke', id: s.id }]); gone++; }
      }
    };
    hit(e);
    this.drag(e, {
      threshold: 0,
      move: (ev) => { const evs = ev.getCoalescedEvents ? ev.getCoalescedEvents() : [ev]; (evs.length ? evs : [ev]).forEach(hit); },
      up: () => {
        if (!gone) return;
        this.commit(before);
        this.layout(false);
        this.onChange?.();
        this.toast(gone > 1 ? `${gone} lines erased` : 'Line erased', { label: 'Undo', action: () => this.undo() });
      },
    });
  }

  /* ---------- pencil ---------- */

  draw(e) {
    const before = this.snapshot();
    const s = { id: this.uid('s'), color: this.penColor, width: 3, alpha: 1, points: [] };
    const el = this.strokeEl(s);
    const add = (ev) => {
      const w = this.toWorld(ev);
      const last = s.points[s.points.length - 1];
      if (last && Math.hypot(w.x - last[0], w.y - last[1]) < 1.5 / this.zoom) return;
      s.points.push([Math.round(w.x * 10) / 10, Math.round(w.y * 10) / 10]);
      this.paintStroke(s);
    };
    this.b.strokes[s.id] = s;
    add(e);
    this.drag(e, {
      threshold: 0,
      move: (ev) => {
        // Smooth Apple Pencil lines
        const evs = ev.getCoalescedEvents ? ev.getCoalescedEvents() : [ev];
        (evs.length ? evs : [ev]).forEach(add);
      },
      up: () => {
        this.push([{ t: 'stroke', stroke: s }]);
        this.commit(before);
        this.$('#blank').hidden = true;
      },
      cancel: () => { delete this.b.strokes[s.id]; el.remove(); delete this.els.strokes[s.id]; },
    });
  }

  clusterDown(e, el, onTitle) {
    const id = el.dataset.id;
    if (e.shiftKey || e.metaKey || e.ctrlKey) return this.marquee(e, () => { if (this.selC.has(id)) this.selC.delete(id); else this.selC.add(id); this.renderSel(); });
    const was = this.selC.has(id);
    if (!was) this.selectOnly('clusters', id);
    this.moveSelection(e, () => {
      const dbl = this.tapCheck('c:' + id);
      if (onTitle && (was || dbl)) this.editTitle(id);
      else if (was && this.anySelOther('clusters', id)) this.selectOnly('clusters', id);
    });
  }

  // Move the selection
  moveSelection(e, onClick) {
    const before = this.snapshot();
    const full = [...this.selC].map((i) => this.b.clusters[i]).filter(Boolean);
    const carried = new Set(full.flatMap((c) => this.notesIn(c.id).map((n) => n.id)));
    const skip = new Set(full.map((c) => c.id));
    const c0 = full.map((c) => ({ c, x: c.x, y: c.y }));
    const loose = [...this.sel].filter((i) => this.b.notes[i] && !carried.has(i));
    const w0 = this.toWorld(e);
    const starts = loose.map((i) => ({ i, x: this.b.notes[i].x, y: this.b.notes[i].y, cid: this.b.notes[i].cid }));
    let target = null, idx = 0;
    const setTarget = (next) => {
      if (next === target) return;
      if (target) this.els.clusters[target.id]?.classList.remove('target');
      target = next;
      if (target) this.els.clusters[target.id]?.classList.add('target');
    };
    const reset = () => {
      this.dragging = false;
      c0.forEach((o) => { o.c.x = o.x; o.c.y = o.y; this.els.clusters[o.c.id]?.classList.remove('moving'); });
      starts.forEach((s) => this.els.notes[s.i]?.classList.remove('dragging'));
      setTarget(null);
      this.layout(false);
    };
    this.drag(e, {
      move: (ev) => {
        this.dragging = true;
        const w = this.toWorld(ev), dx = w.x - w0.x, dy = w.y - w0.y;
        c0.forEach((o) => {
          o.c.x = Math.round(o.x + dx); o.c.y = Math.round(o.y + dy);
          this.els.clusters[o.c.id].classList.add('moving');
          this.notesIn(o.c.id).forEach((n) => this.els.notes[n.id]?.classList.add('nomove'));
        });
        if (c0.length) this.layout(false);
        starts.forEach((s) => { const k = this.els.notes[s.i]; k.classList.add('dragging'); k.style.left = s.x + dx + 'px'; k.style.top = s.y + dy + 'px'; });
        if (!starts.length) return;
        const hit = this.hitCluster(w.x, w.y, skip);
        setTarget(hit ? hit.c : null);
        idx = hit ? hit.idx : 0;
      },
      up: (ev, moved) => {
        this.dragging = false;
        if (!moved) { onClick?.(); this.updateSelbar(); return; }
        c0.forEach((o) => { this.els.clusters[o.c.id]?.classList.remove('moving'); this.notesIn(o.c.id).forEach((n) => this.els.notes[n.id]?.classList.remove('nomove')); });
        starts.forEach((s) => this.els.notes[s.i]?.classList.remove('dragging'));
        const w = this.toWorld(ev), dx = w.x - w0.x, dy = w.y - w0.y;
        const ops = c0.map((o) => this.clusterOp(o.c));
        if (target) {
          this.els.clusters[target.id]?.classList.remove('target');
          const moving = [...starts].sort((a, b) => a.y - b.y || a.x - b.x).map((s) => s.i);
          const rest = this.notesIn(target.id).filter((n) => !moving.includes(n.id));
          const at = this.clamp(idx, 0, rest.length);
          const order = [...rest.slice(0, at).map((n) => n.id), ...moving, ...rest.slice(at).map((n) => n.id)];
          order.forEach((id, i) => { const n = this.b.notes[id]; n.cid = target.id; n.ord = i; ops.push(this.noteOp(n)); });
        } else {
          starts.forEach((s) => {
            const n = this.b.notes[s.i];
            n.cid = null;
            n.x = Math.round(s.x + dx); n.y = Math.round(s.y + dy);
            ops.push(this.noteOp(n));
          });
        }
        this.layout();
        this.push(ops);
        this.commit(before);
      },
      cancel: reset,
    });
  }
}
