// Meeting screen
(() => {
  const { $, socket, plural } = App;
  let meeting = null;
  let join = null;
  let voteOpen = false; // a vote is running
  let userPaused = false; // paused by hand (tap on the status)
  let shownVote = null; // idea id on the overlay
  const ideasByLine = new Map(); // lineId -> idea (for highlights)

  /* ---------- board ---------- */
  const ask = (ev, data, ms = 60000) => new Promise((resolve) => {
    socket.timeout(ms).emit(ev, data, (err, r) => resolve(err ? { ok: false, error: 'No answer from the laptop. Try again.' } : r));
  });
  const board = new Board({
    send: (ops) => socket.emit('board:ops', ops),
    sort: () => ask('board:sort', null, 120000),
    replace: (b) => ask('board:replace', b),
  });
  socket.on('board:ops', (ops) => board.applyOps(ops));

  /* ---------- listening ---------- */
  const recorder = new Recorder({ socket, onState: renderStatus, onLevel: () => {} });

  function sync() {
    const want = !voteOpen && !userPaused;
    if (want) { if (recorder.state === 'paused' || recorder.state === 'listening' || recorder.state === 'starting') recorder.resume(); }
    else if (recorder.state === 'listening' || recorder.state === 'starting') recorder.pause();
    renderStatus();
  }

  function renderStatus() {
    const b = $('#listenStatus');
    const s = recorder.state;
    let state, text;
    if (voteOpen) { state = 'vote'; text = 'Paused for vote'; }
    else if (userPaused) { state = 'paused'; text = 'Paused · tap to resume'; }
    else if (s === 'listening') { state = 'listening'; text = 'Listening…'; }
    else if (s === 'starting') { state = 'starting'; text = 'Connecting…'; }
    else if (s === 'error') { state = 'error'; text = 'Mic problem · tap to retry'; }
    else { state = 'off'; text = 'Mic off · tap to start'; }
    b.dataset.state = state;
    $('#lsText').textContent = text;
    b.disabled = voteOpen; // off during a vote
    b.setAttribute('aria-label', voteOpen ? 'Paused for vote' : state === 'listening' ? 'Listening. Tap to pause.' : text);
    const err = s === 'error' ? recorder.lastError : '';
    if (err) showError(err);
    if (s === 'paused' || s === 'error') pauseMark(voteOpen ? 'Paused for vote' : s === 'error' ? 'Stopped' : 'Paused', s === 'error');
  }
  // Keep the last error
  const origSet = recorder.set.bind(recorder);
  recorder.set = (state, detail) => { if (state === 'error') recorder.lastError = detail; origSet(state, detail); };

  $('#listenStatus').onclick = () => {
    if (voteOpen) return;
    const s = recorder.state;
    if (s === 'off' || s === 'error') { // the mic needs a tap
      hideError();
      userPaused = false;
      socket.emit('listen:resume', null, () => {});
      recorder.start();
      return renderStatus();
    }
    userPaused = !userPaused;
    socket.emit(userPaused ? 'listen:pause' : 'listen:resume', null, () => {});
    sync();
  };

  /* ---------- transcript ---------- */
  const feed = $('#feed');
  const liveEls = new Map(); // partial turn id -> element
  const time = (at) => UI.hm(at);
  const nearBottom = () => feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80;
  function stick(wasNear) {
    if (wasNear) { feed.scrollTop = feed.scrollHeight; $('#jump').hidden = true; } else $('#jump').hidden = false;
  }
  feed.addEventListener('scroll', () => { if (nearBottom()) $('#jump').hidden = true; });
  $('#jump').onclick = () => { feed.scrollTo({ top: feed.scrollHeight, behavior: 'smooth' }); $('#jump').hidden = true; };

  function lineEl(line, live) {
    const el = document.createElement('div');
    el.className = 'line' + (live ? ' live' : '');
    if (line.id) el.dataset.id = line.id;
    el.innerHTML = `<span class="t mono">${time(line.at || Date.now())}</span><p><span class="tx"></span>${line.source === 'typed' ? ' <span class="tag">· typed</span>' : ''}</p>`;
    el.querySelector('.tx').textContent = line.text;
    paintLine(el);
    return el;
  }
  function paintLine(el) {
    const idea = ideasByLine.get(el.dataset.id);
    el.classList.toggle('idea', !!idea && idea.status !== 'voting');
    el.classList.toggle('voting', idea?.status === 'voting');
    let tag = el.querySelector('.tag.vt');
    if (idea?.status === 'voting') {
      if (!tag) { tag = document.createElement('span'); tag.className = 'tag vt'; tag.textContent = ' · voting'; el.querySelector('p').append(tag); }
    } else tag?.remove();
  }
  function setIdea(idea) {
    if (!idea?.lineId) return;
    ideasByLine.set(idea.lineId, idea);
    const el = feed.querySelector(`.line[data-id="${CSS.escape(idea.lineId)}"]`);
    if (el) paintLine(el);
  }
  function renderTranscript(lines, ideas) {
    ideasByLine.clear();
    for (const i of ideas || []) if (i.lineId) ideasByLine.set(i.lineId, i);
    liveEls.clear();
    feed.innerHTML = '';
    if (!lines.length) { feed.innerHTML = '<p class="tr-empty" id="trEmpty">What people say appears here. You can also type a note or an idea below.</p>'; return; }
    for (const l of lines) feed.append(lineEl(l));
    feed.scrollTop = feed.scrollHeight;
  }
  const clearEmpty = () => $('#trEmpty')?.remove();
  function addLine(line) {
    if (feed.querySelector(`.line[data-id="${CSS.escape(line.id)}"]`)) return;
    const near = nearBottom();
    clearEmpty();
    feed.append(lineEl(line));
    meeting?.transcript.push(line);
    stick(near);
  }
  socket.on('stt:partial', ({ id, text }) => {
    if (!meeting) return;
    const near = nearBottom();
    let el = liveEls.get(id);
    if (!text) { el?.remove(); liveEls.delete(id); return; }
    clearEmpty();
    if (!el) { el = lineEl({ text }, true); liveEls.set(id, el); feed.append(el); } else el.querySelector('.tx').textContent = text;
    stick(near);
  });
  socket.on('stt:final', ({ id, line }) => {
    if (!meeting) return;
    const el = liveEls.get(id);
    liveEls.delete(id);
    if (el) {
      const near = nearBottom();
      const fresh = lineEl(line);
      el.replaceWith(fresh);
      meeting.transcript.push(line);
      stick(near);
    } else addLine(line);
  });
  socket.on('transcript:line', ({ line }) => { if (meeting) addLine(line); });
  socket.on('idea:update', setIdea);

  function pauseMark(label, endLive) {
    if (endLive) { for (const el of liveEls.values()) el.classList.remove('live'); liveEls.clear(); }
    const last = feed.lastElementChild;
    if (!last || last.classList.contains('pausemark') || last.id === 'trEmpty') return;
    const near = nearBottom();
    const m = document.createElement('div');
    m.className = 'pausemark';
    m.textContent = label;
    feed.append(m);
    stick(near);
  }

  // Typed lines
  $('#writeForm').onsubmit = (e) => {
    e.preventDefault();
    const input = $('#writeIn');
    const text = input.value.trim();
    if (!text) return;
    const btn = e.target.querySelector('.send-btn');
    btn.disabled = true;
    socket.timeout(8000).emit('transcript:typed', { text }, (err, r) => {
      btn.disabled = false;
      if (err || !r?.ok) return board.toast(r?.error || 'Could not send. Try again.');
      input.value = '';
    });
  };

  function showError(msg) { $('#trErr').textContent = msg; $('#trErr').hidden = false; }
  function hideError() { $('#trErr').hidden = true; }
  let aiErrTimer = 0;
  socket.on('ai:error', (msg) => { showError(msg); clearTimeout(aiErrTimer); aiErrTimer = setTimeout(hideError, 9000); });

  $('#trToggle').onclick = () => {
    const open = $('#trPanel').hidden;
    $('#trPanel').hidden = !open;
    $('#trToggle').setAttribute('aria-pressed', String(open));
    requestAnimationFrame(() => board.updateSelbar());
  };

  /* ---------- votes ---------- */
  function showVote(st) {
    const ov = $('#voteOv');
    if (!st) { ov.hidden = true; shownVote = null; return; }
    if (shownVote !== st.idea.id) {
      shownVote = st.idea.id;
      $('#voteTitle').textContent = st.idea.title;
      const note = ov.querySelector('.vote-note');
      note.style.animation = 'none'; void note.offsetWidth; note.style.animation = '';
      $('#closeVote').disabled = false;
    }
    renderProgress(st);
    ov.hidden = false;
  }
  function renderProgress(st) {
    const received = st.received ?? 0, total = st.total || 0;
    $('#voteCount').textContent = total ? `${received} of ${total} voted` : 'Waiting for people to join on their phones';
    $('#voteFill').style.width = total ? `${(100 * received) / total}%` : '0%';
    $('#voteBar').setAttribute('aria-valuemax', String(total));
    $('#voteBar').setAttribute('aria-valuenow', String(received));
    $('#voteQueue').textContent = st.queued ? `${plural(st.queued, 'more idea', 'more ideas')} waiting` : '';
  }
  socket.on('vote:start', (st) => {
    voteOpen = true;
    setIdea({ ...st.idea, status: 'voting' });
    showVote(st);
    sync();
  });
  socket.on('vote:progress', (st) => { if (st && st.idea.id === shownVote) renderProgress(st); });
  socket.on('vote:result', ({ idea, passed }) => {
    setIdea(idea);
    showVote(null);
    board.toast(passed ? 'Added to the board' : 'Not added');
  });
  socket.on('vote:none', () => { voteOpen = false; showVote(null); sync(); });
  $('#closeVote').onclick = () => {
    if (!shownVote) return;
    $('#closeVote').disabled = true;
    socket.emit('vote:close', { ideaId: shownVote }, (r) => { if (!r?.ok) $('#closeVote').disabled = false; });
  };

  /* ---------- top bar ---------- */
  function renderTop() {
    $('#cvTitle').textContent = meeting.title || 'Meeting';
    $('#joinBtnCode').textContent = meeting.code;
    $('#joinBtn').setAttribute('aria-label', `Join code ${meeting.code.split('').join(' ')}. Show QR code`);
    $('#joinPopQr').innerHTML = join?.qr || '';
    $('#joinPopHost').textContent = (join?.url || '').replace(/^https?:\/\//, '').replace(/\?.*$/, '');
    $('#joinPopCode').textContent = meeting.code;
    members(meeting.members || []);
  }
  function members(list) {
    if (!meeting) return;
    meeting.members = list;
    $('#cvStack').innerHTML = list.length ? UI.AvatarStack(list, { max: 6, size: 28 }) : '<span class="none">No one yet</span>';
    $('#cvStack').setAttribute('aria-label', `Members: ${list.length}`);
    $('#memCount').textContent = list.length ? `· ${list.length}` : '';
    $('#memList').innerHTML = list.length
      ? list.map((m) => `<li>${UI.Avatar(m, 32)}<span class="nm">${UI.esc(m.name)}</span>${m.online ? '' : '<span class="st">away</span>'}`
        + `<button type="button" class="mem-rm" data-id="${UI.esc(m.id)}" aria-label="Remove ${UI.esc(m.name)} from the meeting">Remove</button></li>`).join('')
      : '<li class="t-meta">Share the join code so people can join.</li>';
  }

  // Remove a member
  $('#memList').onclick = async (e) => {
    const b = e.target.closest('.mem-rm');
    if (!b || !meeting) return;
    $('#memPop').hidden = true;
    const r = await App.removeMember(b.dataset.id);
    if (r) board.toast(r.ok ? `${r.name} left the meeting` : r.error || 'Could not remove them. Try again.');
  };

  function togglePop(id) {
    const pop = $(id);
    const open = pop.hidden;
    document.querySelectorAll('.popover').forEach((p) => { p.hidden = true; });
    pop.hidden = !open;
  }
  $('#joinBtn').onclick = (e) => { e.stopPropagation(); togglePop('#joinPop'); };
  $('#cvStack').onclick = (e) => { e.stopPropagation(); togglePop('#memPop'); };
  document.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('.popover,#joinBtn,#cvStack')) document.querySelectorAll('.popover').forEach((p) => { p.hidden = true; });
  });
  addEventListener('keydown', (e) => { if (e.key === 'Escape') document.querySelectorAll('.popover').forEach((p) => { p.hidden = true; }); });

  // Title and AI context
  $('#cvTitle').onclick = () => {
    $('#titleIn2').value = meeting.topic || '';
    $('#contextIn2').value = meeting.guidance || '';
    $('#titleDlg').hidden = false;
    setTimeout(() => $('#titleIn2').focus(), 30);
  };
  $('#titleCancel').onclick = () => { $('#titleDlg').hidden = true; };
  $('#titleForm').onsubmit = (e) => {
    e.preventDefault();
    const topic = $('#titleIn2').value.replace(/\s+/g, ' ').trim();
    const guidance = $('#contextIn2').value.trim();
    socket.emit('meeting:setup', { topic, guidance }, (r) => {
      if (!r?.ok) return;
      Object.assign(meeting, { topic: r.topic, guidance: r.guidance, title: r.title });
      $('#cvTitle').textContent = r.title;
    });
    $('#titleDlg').hidden = true;
  };

  /* ---------- end ---------- */
  $('#endBtn').onclick = async () => {
    const ok = await UI.Dialog({
      title: 'End the meeting?',
      body: voteOpen ? 'The open vote closes with the votes cast so far. Everyone gets the summary on their phone, and the meeting is saved.' : 'Listening stops. Everyone gets the summary on their phone, and the meeting is saved.',
      confirm: 'End meeting', cancel: 'Keep going', danger: true,
    });
    if (!ok) return;
    socket.emit('screen:end', null, (r) => {
      if (!r?.ok) return board.toast('Could not end the meeting. Try again.');
      recorder.stop();
      $('#endBusy').hidden = false;
    });
  };
  socket.on('meeting:summary', () => {
    if ($('#s-canvas').hidden || !meeting) return;
    const id = meeting.id;
    $('#endBusy').hidden = true;
    App.leaveMeeting();
    App.show('summary', { id, fromEnd: true });
  });

  /* ---------- the screen ---------- */
  const screen = {
    // The mic needs a tap
    prime() { userPaused = false; recorder.start(); },
    stopMic() { recorder.stop(); },
    open({ meeting: m, join: j, listen }) {
      meeting = m; join = j;
      userPaused = !!m.userPaused;
      voteOpen = !!m.vote;
      hideError();
      renderTop();
      renderTranscript(m.transcript || [], m.ideas || []);
      board.load(m.board);
      showVote(m.vote);
      if (listen && !userPaused && recorder.state === 'off') recorder.start();
      sync();
    },
    // Reconnected
    resumed(m, j) {
      Object.assign(meeting, { title: m.title, topic: m.topic, guidance: m.guidance, code: m.code });
      join = j;
      voteOpen = !!m.vote;
      userPaused = !!m.userPaused;
      renderTop();
      members(m.members);
      showVote(m.vote);
      recorder.relink();
      sync();
    },
    members,
    close() {
      recorder.stop();
      showVote(null);
      document.querySelectorAll('.popover').forEach((p) => { p.hidden = true; });
      $('#titleDlg').hidden = true;
      $('#endBusy').hidden = true;
      meeting = null;
    },
  };
  App.screens.canvas = screen;
  addEventListener('pagehide', () => recorder.stop());
  window.ideaCanvas = { recorder, board }; // handy for debugging in the console
  App.fillIcons();
})();
