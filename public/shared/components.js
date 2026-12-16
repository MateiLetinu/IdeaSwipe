// Shared UI pieces
const UI = (() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const NOTE_COLORS = { yellow: '#FFD45E', orange: '#FFAB6B', pink: '#FF8FB1', purple: '#C4A3FF', blue: '#85C1FF', green: '#8FE0A6' };
  const hex = (c) => NOTE_COLORS[c] || (String(c).startsWith('#') ? c : NOTE_COLORS.yellow);

  /* ---------- icons ---------- */
  const P = {
    plus: '<path d="M12 5v14M5 12h14"/>',
    x: '<path d="M7 7l10 10M17 7L7 17"/>',
    history: '<path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1"/><path d="M3.5 4.5v4h4"/><path d="M12 7.5V12l3 2"/>',
    back: '<path d="M15 5l-7 7 7 7"/>',
    chevron: '<path d="M9 5l7 7-7 7"/>',
    board: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><rect x="6.5" y="7.5" width="5" height="4" rx="1"/><rect x="13" y="7.5" width="4.5" height="7" rx="1"/><rect x="6.5" y="13.5" width="5" height="3" rx="1"/>',
    pencil: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
    bin: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
    home: '<path d="M4 11l8-7 8 7"/><path d="M6 9.5V20h12V9.5"/><path d="M10 20v-5h4v5"/>',
    transcript: '<rect x="4" y="3.5" width="16" height="17" rx="2.5"/><path d="M8 8.5h8M8 12h8M8 15.5h5"/>',
    qr: '<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><path d="M14 14h2v2M20 14v6h-6"/>',
    send: '<path d="M12 19V5M6 11l6-6 6 6"/>',
    select: '<path d="M6 3.5l12.5 7.2-5.6 1.7-2.7 5.6z"/>',
    note: '<path d="M5 4h14v10l-5 6H5z"/><path d="M14 20v-6h5"/>',
    cluster: '<rect x="3" y="3" width="18" height="18" rx="4" stroke-dasharray="3 3"/><rect x="7.5" y="8" width="5" height="5" rx="1"/>',
    sparkle: '<path d="M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z"/>',
    fit: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
    arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    phone: '<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/>',
    pen: '<path d="M4 20l1.5-5L16 4.5a2.1 2.1 0 0 1 3 3L8.5 18z"/><path d="M14 6.5l3.5 3.5"/>',
    eraser: '<path d="M8 20h12"/><path d="M5.5 14.5l8-8a2 2 0 0 1 2.8 0l2.2 2.2a2 2 0 0 1 0 2.8L11 19H8z"/><path d="M9.5 10.5l4.5 4.5"/>',
    ungroup: '<rect x="3" y="3" width="18" height="18" rx="4" stroke-dasharray="3 3"/><path d="M9 9l6 6M15 9l-6 6"/>',
  };
  const icon = (name, size = 20) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || ''}</svg>`;

  /* ---------- buttons ---------- */
  // Button(label, { icon, kind: primary|secondary|danger|text, id, attrs, iconAfter })
  function Button(label, { icon: ic, kind = 'secondary', id, attrs = '', iconAfter = false } = {}) {
    const cls = kind === 'text' ? 'btn-text' : `btn btn-${kind}`;
    const i = ic ? icon(ic, 18) : '';
    return `<button type="button" class="${cls}"${id ? ` id="${id}"` : ''} ${attrs}>${iconAfter ? '' : i}<span>${esc(label)}</span>${iconAfter ? i : ''}</button>`;
  }
  // IconButton(icon, ariaLabel, { id, pressed, attrs })
  function IconButton(ic, label, { id, pressed, attrs = '' } = {}) {
    return `<button type="button" class="icon-btn"${id ? ` id="${id}"` : ''} aria-label="${esc(label)}" title="${esc(label)}"${pressed !== undefined ? ` aria-pressed="${pressed}"` : ''} ${attrs}>${icon(ic)}</button>`;
  }

  /* ---------- avatars ---------- */
  const initial = (n) => (String(n || '').trim()[0] || '?').toUpperCase();
  function Avatar(m, size = 32) {
    return `<span class="av${m.online === false ? ' away' : ''}" style="--size:${size}px;background:${esc(m.color || '#A3A4AB')}" title="${esc(m.name)}" aria-hidden="true">${esc(initial(m.name))}</span>`;
  }
  function AvatarStack(members, { max = 5, size = 32 } = {}) {
    const shown = members.slice(0, max);
    const more = members.length - shown.length;
    const names = members.map((m) => m.name).join(', ');
    return `<span class="av-stack" role="img" aria-label="${esc(members.length ? `Members: ${names}` : 'No members yet')}">${shown.map((m) => Avatar(m, size)).join('')}${more > 0 ? `<span class="av more" style="--size:${size}px">+${more}</span>` : ''}</span>`;
  }

  /* ---------- notes and clusters ---------- */
  function StickyNote(text, colour, rightText) {
    return `<div class="note" style="--nc:${hex(colour)}"><span class="note-text">${esc(text)}</span>${rightText ? `<span class="note-right">${esc(rightText)}</span>` : ''}</div>`;
  }
  // notes: [{ text, color, right }]
  function Cluster(name, colour, notes) {
    return `<section class="cl" style="--cc:${hex(colour)}"><h3 class="cl-name">${esc(name)}</h3><div class="cl-notes">${notes.map((n) => StickyNote(n.text, n.color || colour, n.right)).join('')}</div></section>`;
  }

  /* ---------- board thumbnail ---------- */
  // shape: { clusters: [{ color, n }], loose: [color, ...] }
  function BoardThumbnail(shape) {
    const cls = (shape?.clusters || []).filter((c) => c.n > 0);
    const loose = shape?.loose || [];
    if (!cls.length && !loose.length) return '<div class="thumb" aria-hidden="true"><span class="thumb-empty">Empty board</span></div>';
    const frames = cls.slice(0, 8).map((c) => {
      const n = Math.min(c.n, 6);
      const cols = n > 2 ? 2 : n; // small frames
      return `<span class="thumb-cl" style="--cc:${hex(c.color)};width:${cols * 14 + (cols - 1) * 2 + 8}px">${'<i class="thumb-n"></i>'.repeat(n)}</span>`;
    }).join('');
    const singles = loose.slice(0, 6).map((c) => `<i class="thumb-n" style="--cc:${hex(c)}"></i>`).join('');
    return `<div class="thumb" aria-hidden="true">${frames}${singles}</div>`;
  }

  /* ---------- dialog ---------- */
  // Dialog({ title, body, confirm, cancel, danger }) -> Promise<boolean>
  function Dialog({ title, body = '', confirm = 'OK', cancel = 'Cancel', danger = false }) {
    return new Promise((resolve) => {
      const back = document.createElement('div');
      back.className = 'dlg-back';
      back.innerHTML = `<div class="dlg" role="alertdialog" aria-modal="true" aria-labelledby="dlgT" aria-describedby="dlgB">
        <h2 id="dlgT">${esc(title)}</h2>${body ? `<p id="dlgB">${esc(body)}</p>` : ''}
        <div class="dlg-actions">${cancel ? Button(cancel, { kind: 'secondary', attrs: 'data-r="0"' }) : ''}${Button(confirm, { kind: danger ? 'danger' : 'primary', attrs: 'data-r="1"' })}</div></div>`;
      const done = (v) => { removeEventListener('keydown', key, true); back.remove(); resolve(v); };
      const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(false); } };
      back.addEventListener('click', (e) => {
        const b = e.target.closest('[data-r]');
        if (b) done(b.dataset.r === '1');
        else if (e.target === back) done(false);
      });
      addEventListener('keydown', key, true);
      document.body.append(back);
      back.querySelector('[data-r="0"]')?.focus() || back.querySelector('[data-r="1"]').focus();
    });
  }

  /* ---------- dates ---------- */
  const DAY = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  const DAYY = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const HM = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
  const day = (t) => DAY.format(new Date(t)).replace(',', '');
  const dayYear = (t) => DAYY.format(new Date(t)).replace(',', '');
  const hm = (t) => HM.format(new Date(t));

  return { esc, hex, icon, Button, IconButton, Avatar, AvatarStack, StickyNote, Cluster, BoardThumbnail, Dialog, day, dayYear, hm, NOTE_COLORS };
})();
