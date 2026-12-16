// Meeting summary
(() => {
  const { $, socket } = App;
  let current = null; // the meeting id on screen

  function render(v) {
    const start = v.startedAt || v.createdAt;
    const end = v.endedAt || v.lastAt;
    $('#sumDate').textContent = `${UI.dayYear(start)} · ${UI.hm(start)}–${UI.hm(end)}${v.endedAt ? '' : ' · not ended'}`;
    $('#sumTitle').textContent = v.title;
    $('#sumLine').textContent = v.line || '';
    $('#sumMembers').innerHTML = v.members.map((m) => `<li>${UI.Avatar(m, 28)}<span>${UI.esc(m.name)}</span></li>`).join('');
    $('#sumIdeasH').textContent = `Ideas the group voted through · ${v.passed} of ${v.voted}`;
    // Three even columns
    const cols = [[], [], []], load = [0, 0, 0];
    for (const g of v.groups) {
      const i = load.indexOf(Math.min(...load));
      cols[i].push(g);
      load[i] += g.notes.length + 1;
    }
    const note = (n) => ({ text: n.text, color: n.color, right: Number.isFinite(n.yes) && Number.isFinite(n.total) ? `${n.yes}/${n.total}` : '' });
    $('#sumCols').innerHTML = cols.map((c) => `<div class="sum-col">${c.map((g) => UI.Cluster(g.name, g.color || 'yellow', g.notes.map(note))).join('')}</div>`).join('');
    $('#sumEmpty').hidden = v.groups.length > 0;
  }

  function load(id) {
    $('#sumErr').textContent = '';
    socket.timeout(10000).emit('meeting:view', { id }, (err, r) => {
      if (err || !r?.ok) { $('#sumErr').textContent = r?.error || 'Could not load the summary. Try again.'; return; }
      if (current === id) render(r.view);
    });
  }

  $('#sumBack').onclick = () => App.show('list');
  $('#sumMeetings').onclick = (e) => { e.preventDefault(); App.show('list'); };
  $('#sumHome').onclick = () => App.show('start');
  $('#sumContinue').onclick = () => {
    if (!current) return;
    const btn = $('#sumContinue');
    btn.disabled = true;
    App.screens.canvas.prime(); // the mic needs a tap
    socket.timeout(15000).emit('meeting:continue', { id: current }, (err, r) => {
      btn.disabled = false;
      if (err || !r?.ok) {
        App.screens.canvas.stopMic();
        $('#sumErr').textContent = r?.error || 'Could not open the board. Try again.';
        return;
      }
      App.openMeeting(r.meeting, r.join, { listen: true });
    });
  };

  App.screens.summary = {
    open({ id } = {}) {
      current = id;
      $('#sumTitle').textContent = '';
      $('#sumLine').textContent = '';
      $('#sumCols').innerHTML = '';
      $('#sumMembers').innerHTML = '';
      $('#sumIdeasH').textContent = '';
      $('#sumDate').textContent = '';
      $('.sum-scroll').scrollTop = 0;
      load(id);
    },
    close() { current = null; },
  };
  App.fillIcons();
})();
