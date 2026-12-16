// Phone: join with name and colour
(() => {
  const $ = (s) => document.querySelector(s);
  const initial = (n) => (String(n).trim()[0] || '?').toUpperCase();
  const COLORS = ['#ffd45e', '#ffab6b', '#ff8fb1', '#c4a3ff', '#85c1ff', '#8fe0a6', '#6fd6cf', '#ff7b7b'];
  const STORE = 'ic.member';
  const store = {
    get() { try { return JSON.parse(localStorage.getItem(STORE) || 'null'); } catch { return null; } },
    set(v) { try { v ? localStorage.setItem(STORE, JSON.stringify(v)) : localStorage.removeItem(STORE); } catch {} },
  };

  const socket = io();
  const params = new URLSearchParams(location.search);
  const urlCode = (params.get('c') || '').replace(/\D/g, '').slice(0, 4);
  // From /tap (the NFC tags) while no meeting is open yet: wait for one.
  const urlWait = params.has('wait') && !urlCode;
  let me = null; // { meetingId, memberId, code, name, color }
  let color = COLORS[Math.floor(Math.random() * COLORS.length)];

  function show(id) {
    for (const v of ['#joinView', '#calmView', '#voteView', '#msgView', '#sumView']) $(v).hidden = v !== id;
    if (id === '#calmView' || id === '#voteView') keepAwake(); else letSleep();
  }

  // Keep the phone screen on during the meeting so vote cards show up without unlocking
  let wakeLock = null;
  async function keepAwake() {
    if (wakeLock || document.hidden || !navigator.wakeLock) return;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch {}
  }
  function letSleep() { wakeLock?.release().catch(() => {}); wakeLock = null; }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && (!$('#calmView').hidden || !$('#voteView').hidden)) keepAwake();
  });

  

  $('#colors').innerHTML = COLORS.map((c, i) =>
    `<button type="button" class="sw" role="radio" aria-label="Colour ${i + 1}" data-c="${c}" style="background:${c}"></button>`).join('');

  function paint() {
    document.querySelectorAll('.sw').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.c === color)));
    $('#preview').style.background = color;
    $('#preview').textContent = initial($('#name').value);
  }
  $('#colors').onclick = (e) => {
    const b = e.target.closest('.sw');
    if (b) { color = b.dataset.c; paint(); }
  };
  $('#name').oninput = () => { $('#name').classList.remove('bad'); paint(); };
  $('#code').oninput = () => {
    $('#code').value = $('#code').value.replace(/\D/g, '').slice(0, 4);
    $('#code').classList.remove('bad');
  };

  function showForm({ code = urlCode, err = '' } = {}) {
    $('#code').value = code;
    $('#codeField').hidden = !!code && !err;
    $('#err').textContent = err;
    if (!$('#name').value && me?.name) $('#name').value = me.name;
    paint();
    show('#joinView');
  }

  $('#form').onsubmit = (e) => {
    e.preventDefault();
    const code = $('#code').value;
    const name = $('#name').value.trim();
    if (code.length !== 4) {
      $('#codeField').hidden = false;
      $('#code').classList.add('bad');
      $('#err').textContent = 'Enter the 4-digit code shown on the iPad.';
      return $('#code').focus();
    }
    if (!name) {
      $('#name').classList.add('bad');
      $('#err').textContent = 'Please enter your name.';
      return $('#name').focus();
    }
    $('#joinBtn').disabled = true;
    $('#err').textContent = '';
    socket.emit('member:join', { code, name, color }, (r) => {
      $('#joinBtn').disabled = false;
      if (!r?.ok) {
        $('#codeField').hidden = false;
        if (/code/i.test(r?.error || '')) $('#code').classList.add('bad');
        $('#err').textContent = r?.error || 'Could not join. Try again.';
        return;
      }
      me = { meetingId: r.meetingId, memberId: r.member.id, code, name: r.member.name, color: r.member.color };
      store.set(me);
      showCalm();
    });
  };

  //neutral screen

  function showCalm() {
    $('#meAv').style.background = me.color;
    $('#meAv').textContent = initial(me.name);
    $('#meName').textContent = me.name;
    show('#calmView');
  }

  $('#leaveBtn').onclick = () => {
    socket.emit('member:leave', null, () => {
      vote = null;
      store.set(null);
      const keepName = me?.name;
      me = null;
      $('#name').value = keepName || '';
      showForm({ code: '' });
      $('#codeField').hidden = false;
    });
  };

  //card for voting

  let vote = null; 
  let sending = false;
  const card = $('#vcard');
  const CHECK = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7"/></svg>';

  function showVote() {
    if (!vote) return showCalm();
    $('#vtitle').textContent = vote.idea.title;
    $('#vquote').textContent = vote.idea.quote ? `“${vote.idea.quote}”` : '';
    const done = vote.mine !== null;
    $('#voteView').classList.toggle('done', done);
    card.hidden = done;
    $('#vdone').hidden = !done;
    if (done) {
      $('#vok').innerHTML = `${CHECK} You voted ${vote.mine ? 'yes' : 'no'}`;
    } else {
      resetCard();
    }
    show('#voteView');
  }

  function resetCard() {
    card.className = 'vcard';
    card.style.transform = '';
    card.style.opacity = '';
    paintDrag(0);
    // restart the pop-in animation
    card.style.animation = 'none';
    void card.offsetWidth;
    card.style.animation = '';
    sending = false;
  }

  function paintDrag(dy) {
    const k = Math.min(1, Math.abs(dy) / 110);
    $('#stampYes').style.opacity = dy < 0 ? k : 0;
    $('#stampNo').style.opacity = dy > 0 ? k : 0;
    $('#hintUp').classList.toggle('hot', dy < -40);
    $('#hintDown').classList.toggle('hot', dy > 40);
  }

  function cast(yes) {
    if (!vote || sending) return;
    sending = true;
    navigator.vibrate?.(12);
    card.classList.remove('settle');
    card.classList.add('fly');
    card.style.transform = `translateY(${yes ? -120 : 120}vh) rotate(${yes ? -6 : 6}deg)`;
    card.style.opacity = '0';
    paintDrag(yes ? -110 : 110);
    const ideaId = vote.idea.id;
    socket.timeout(8000).emit('member:vote', { ideaId, yes }, (err, r) => {
      if (!vote || vote.idea.id !== ideaId) return; // vote already ended
      if (err || !r?.ok) {
        if (r?.error) { vote = null; return showCalm(); } // vote ended meanwhile
        sending = false; // network trouble: put the card back so they can try again
        return showVote();
      }
      vote.mine = yes;
      setTimeout(showVote, 200);
    });
  }

  // swipe: up = yes, down = no
  let drag = null;
  card.addEventListener('pointerdown', (e) => {
    if (sending) return;
    drag = { y0: e.clientY, dy: 0, lastY: e.clientY, lastT: performance.now(), v: 0 };
    card.setPointerCapture(e.pointerId);
    card.classList.remove('settle');
  });
  card.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const now = performance.now();
    const dt = Math.max(1, now - drag.lastT);
    drag.v = 0.8 * ((e.clientY - drag.lastY) / dt) + 0.2 * drag.v; // px/ms, smoothed
    drag.lastY = e.clientY;
    drag.lastT = now;
    drag.dy = e.clientY - drag.y0;
    card.style.transform = `translateY(${drag.dy}px) rotate(${drag.dy * 0.025}deg)`;
    paintDrag(drag.dy);
  });
  function endDrag() {
    if (!drag) return;
    const { dy, v } = drag;
    drag = null;
    if (dy < -110 || (dy < -30 && v < -0.6)) return cast(true);
    if (dy > 110 || (dy > 30 && v > 0.6)) return cast(false);
    card.classList.add('settle');
    card.style.transform = '';
    paintDrag(0);
  }
  card.addEventListener('pointerup', endDrag);
  card.addEventListener('pointercancel', endDrag);

  $('#yesBtn').onclick = () => cast(true);
  $('#noBtn').onclick = () => cast(false);
  $('#changeBtn').onclick = () => { if (vote) { vote.mine = null; showVote(); } };

  socket.on('vote:card', ({ idea, mine }) => {
    if (!me?.memberId) return; // still on the join form
    vote = { idea, mine: mine === undefined ? null : mine };
    sending = false;
    showVote();
  });
  socket.on('vote:end', ({ ideaId }) => {
    if (vote && vote.idea.id === ideaId) {
      vote = null;
      if (me?.memberId) showCalm();
    }
  });

  //tapping nfc before meeting started

  let waitTimer = null;
  function waitForMeeting() {
    showMsg('Waiting for the meeting', 'No meeting is open on the iPad yet. This page continues by itself as soon as one is.', 'Type a code instead', true);
    clearInterval(waitTimer);
    const ask = () => socket.emit('member:open', null, (r) => {
      if (!r?.ok || !waitTimer) return;
      stopWaiting();
      history.replaceState(null, '', `/join?c=${r.code}`); // a reload now goes to this meeting
      showForm({ code: r.code });
    });
    waitTimer = setInterval(ask, 3000);
    ask();
  }
  function stopWaiting() { clearInterval(waitTimer); waitTimer = null; }

  //meeting over
  //again: show the button (true = "Join another meeting", or its label).
  //action: what the button does (default: the join form with an empty code).
  let msgAction = null;
  function showMsg(title, text, again, busy, action = null) {
    $('#msgTitle').textContent = title;
    $('#msgText').textContent = text;
    $('#msgBtn').hidden = !again;
    $('#msgBtn').textContent = typeof again === 'string' ? again : 'Join another meeting';
    $('#msgBusy').hidden = !busy;
    msgAction = action;
    show('#msgView');
  }
  $('#msgBtn').onclick = () => {
    stopWaiting();
    if (msgAction) return msgAction();
    showForm({ code: '' });
    $('#codeField').hidden = false;
  };

  //remove person from meeting
  socket.on('member:removed', () => {
    vote = null;
    const code = me?.code || '';
    store.set(null);
    me = me && { name: me.name };
    showMsg('You\'re no longer in this meeting', 'The iPad took you out of the meeting. You can join again whenever you like.', 'Join again', false, () => showForm({ code }));
  });

  const showEnding = () => showMsg('The meeting has ended', 'Writing the summary of the ideas you agreed on…', false, true);

  const SUM_COLORS = ['#ffd45e', '#85c1ff', '#8fe0a6', '#ff8fb1', '#c4a3ff', '#ffab6b'];
  function showSummary(s) {
    vote = null;
    if (!s) return showMsg('The meeting has ended', 'Thanks for taking part.', true);
    const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    $('#sTitle').textContent = s.title || 'Brainstorm';
    $('#sDate').textContent = new Date(s.endedAt || Date.now()).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
    $('#sOver').textContent = s.overview || '';
    $('#sCount').textContent = s.count ? `${s.count} idea${s.count === 1 ? '' : 's'} in ${s.clusters.length} group${s.clusters.length === 1 ? '' : 's'}` : '';
    $('#sClusters').innerHTML = (s.clusters || []).map((c, k) => `
      <section class="scl" style="--cc:${SUM_COLORS[k % SUM_COLORS.length]}">
        <h2>${esc(c.name)} <small>${c.ideas.length}</small></h2>
        ${c.summary ? `<p>${esc(c.summary)}</p>` : ''}
        <ul>${c.ideas.map((i) => `<li><i></i><span>${esc(i)}</span></li>`).join('')}</ul>
      </section>`).join('');
    show('#sumView');
    scrollTo(0, 0);
  }
  $('#sAgain').onclick = () => {
    store.set(null);
    me = me && { name: me.name };
    showForm({ code: '' });
    $('#codeField').hidden = false;
  };

  socket.on('meeting:ending', () => { vote = null; showEnding(); });
  socket.on('meeting:summary', showSummary);

  //connection

  let firstConnect = true;
  socket.on('connect', () => {
    $('#conn').hidden = true;
    const saved = me?.memberId ? me : store.get();
    const sameMeeting = saved?.memberId && (!urlCode || urlCode === saved.code || !firstConnect);
    if (sameMeeting) {
      socket.emit('member:rejoin', { meetingId: saved.meetingId, memberId: saved.memberId }, (r) => {
        // Tapped a tag while no meeting is open: an old, finished meeting is not what they want.
        if (urlWait && firstConnect && (!r?.ok || r.ended)) { store.set(null); me = { name: saved.name }; firstConnect = false; return waitForMeeting(); }
        if (r?.ok && r.ended) { me = saved; showSummary(r.summary); }
        else if (r?.ok && r.ending) { me = saved; showEnding(); }
        else if (r?.ok) { me = saved; showCalm(); }
        else { store.set(null); me = { name: saved.name }; if (firstConnect || !$('#calmView').hidden) showForm(); }
        firstConnect = false;
      });
    } else {
      if (firstConnect) {
        if (saved?.name) me = { name: saved.name };
        if (urlWait) { firstConnect = false; return waitForMeeting(); }
        showForm();
        if (urlCode) socket.emit('member:check', { code: urlCode }, (r) => {
          if (!r?.ok) showForm({ code: urlCode, err: 'That meeting is not open any more. Check the code on the iPad.' });
        });
      }
      firstConnect = false;
    }
  });
  socket.on('disconnect', () => ($('#conn').hidden = false));
})();
