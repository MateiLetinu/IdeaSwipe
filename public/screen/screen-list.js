// Meetings list
(() => {
  const { $, socket, api } = App;
  let rows = [];

  function rowHtml(r) {
    const ideas = `${r.passed} idea${r.passed === 1 ? '' : 's'} passed`;
    const t = UI.esc(r.title);
    return `<li class="row" data-id="${UI.esc(r.id)}">
      <button type="button" class="row-link" data-act="open" aria-label="${t}. ${UI.esc(UI.day(r.createdAt))}, ${ideas}. Show summary">
        ${UI.BoardThumbnail(r.shape)}
        <span class="row-main">
          <span class="row-title">${t}</span>
          <span class="row-line">${UI.esc(r.line || (r.endedAt ? '' : 'Not ended yet'))}</span>
          <span class="row-meta">${r.members.length ? UI.AvatarStack(r.members, { max: 4, size: 24 }) : ''}<span>${UI.esc(UI.day(r.createdAt))} · ${ideas}</span></span>
        </span>
        <span class="row-chev">${UI.icon('chevron')}</span>
      </button>
      <span class="row-div" aria-hidden="true"></span>
      <span class="row-actions">
        ${UI.Button('Open board', { icon: 'board', kind: 'secondary', attrs: `data-act="board" aria-label="Open board: ${t}"` })}
        ${UI.Button('Rename', { icon: 'pencil', kind: 'text', attrs: `data-act="rename" aria-label="Rename ${t}"` })}
        <button type="button" class="btn-text danger" data-act="delete" aria-label="Delete ${t}">${UI.icon('bin', 18)}<span>Delete</span></button>
      </span>
    </li>`;
  }

  function render() {
    $('#listCount').textContent = rows.length ? `${rows.length} meeting${rows.length === 1 ? '' : 's'}` : '';
    $('#listSub').hidden = !rows.length;
    $('#rows').innerHTML = rows.map(rowHtml).join('');
    $('#listEmpty').hidden = rows.length > 0;
  }

  async function load() {
    $('#listErr').textContent = '';
    const r = await api('/meetings');
    if (!r.ok) { $('#listErr').textContent = r.error || 'Could not load the meetings.'; return; }
    rows = r.meetings;
    render();
  }

  /* ---------- rename (inline) ---------- */
  function startRename(li) {
    const id = li.dataset.id;
    const row = rows.find((x) => x.id === id);
    if (!row || li.classList.contains('renaming')) return;
    li.classList.add('renaming');
    const keep = li.innerHTML;
    li.innerHTML = `<form class="rename-form"><label class="sr-only" for="rn-${id}">New name</label>
      <input class="input" id="rn-${id}" maxlength="120" autocomplete="off" value="${UI.esc(row.title)}">
      ${UI.Button('Cancel', { kind: 'secondary', attrs: 'data-r="cancel"' })}
      <button type="submit" class="btn btn-primary">Save</button></form>`;
    const input = li.querySelector('input');
    input.focus(); input.select();
    const done = () => { li.classList.remove('renaming'); li.innerHTML = keep; };
    const save = async () => {
      const title = input.value.replace(/\s+/g, ' ').trim();
      if (!title || title === row.title) return done(); // an empty name keeps the old one
      const r = await api(`/meetings/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ title }) });
      if (r.ok) { row.title = r.title; li.outerHTML = rowHtml(row); } else { done(); $('#listErr').textContent = r.error || 'Could not rename it.'; }
    };
    li.querySelector('form').onsubmit = (e) => { e.preventDefault(); save(); };
    li.querySelector('[data-r="cancel"]').onclick = done;
    input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); done(); } });
  }

  /* ---------- delete ---------- */
  async function remove(li) {
    const row = rows.find((x) => x.id === li.dataset.id);
    if (!row) return;
    const ok = await UI.Dialog({
      title: `Delete “${row.title}”?`,
      body: "The board, transcript and summary are removed from this iPad. This can't be undone.",
      confirm: 'Delete meeting', cancel: 'Cancel', danger: true,
    });
    if (!ok) return;
    const r = await api(`/meetings/${encodeURIComponent(row.id)}`, { method: 'DELETE' });
    if (!r.ok) { $('#listErr').textContent = 'Could not delete it. Try again.'; return; }
    rows = rows.filter((x) => x.id !== row.id);
    render();
  }

  /* ---------- open board ---------- */
  function openBoard(id, btn) {
    btn.disabled = true;
    App.screens.canvas.prime(); // the mic needs a tap
    socket.timeout(15000).emit('meeting:continue', { id }, (err, r) => {
      btn.disabled = false;
      if (err || !r?.ok) {
        App.screens.canvas.stopMic();
        $('#listErr').textContent = r?.error || 'Could not open the board. Try again.';
        return;
      }
      App.openMeeting(r.meeting, r.join, { listen: true });
    });
  }

  $('#rows').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    const li = e.target.closest('.row');
    if (!b || !li) return;
    const act = b.dataset.act;
    if (act === 'open') App.show('summary', { id: li.dataset.id });
    else if (act === 'board') openBoard(li.dataset.id, b);
    else if (act === 'rename') startRename(li);
    else if (act === 'delete') remove(li);
  });
  $('#listBack').onclick = () => App.show('start');
  $('#listNew').onclick = () => { App.show('start'); $('#newBtn').click(); };

  App.screens.list = { open() { $('#rows').innerHTML = ''; $('#listEmpty').hidden = true; load(); } };
  App.fillIcons();
})();
