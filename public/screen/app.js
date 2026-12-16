// iPad app: Start and Connect screens
const App = (() => {
  const $ = (s, root = document) => root.querySelector(s);
  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch {} },
  };
  const MEETING = 'ic.screen.meeting';

  // Mac-style arrow cursor for a trackpad
  const AP = 'M5 3.6 21 12.4 12.7 14.9 8 21.4Z';
  const ARROW = `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28"><path d="${AP}" transform="translate(.6 1)" fill="rgba(0,0,0,.28)" stroke="rgba(0,0,0,.28)" stroke-width="4" stroke-linejoin="round"/><path d="${AP}" fill="#fff" stroke="#fff" stroke-width="3.8" stroke-linejoin="round"/><path d="${AP}" fill="#111" stroke="#111" stroke-width="1.2" stroke-linejoin="round"/></svg>`;
  document.documentElement.style.setProperty('--arrow', `url("data:image/svg+xml,${encodeURIComponent(ARROW)}") 4 3, default`);
  document.addEventListener('gesturestart', (e) => e.preventDefault()); // no page pinch-zoom

  // Fill in the icons
  function fillIcons(root = document) {
    root.querySelectorAll('[data-icon]:not([data-filled])').forEach((el) => {
      const big = el.classList.contains('sb-icon');
      el.insertAdjacentHTML('afterbegin', UI.icon(el.dataset.icon, big ? 30 : 20));
      el.dataset.filled = '1';
    });
  }

  /* ---------- screen key ---------- */
  // Kept in the address for the home screen
  const KEY = 'ic.screen.key';
  const fromHash = (location.hash.match(/[#&]k=([\w-]+)/) || [])[1];
  if (fromHash) store.set(KEY, fromHash);
  const key = fromHash || store.get(KEY);
  if (key && !fromHash) history.replaceState(null, '', `${location.pathname}${location.search}#k=${key}`);

  const socket = io({ auth: { key } });

  /* ---------- screens ---------- */
  const screens = {}; // name -> { open?(arg), close?() }
  let current = null;
  function show(name, arg) {
    if (current && current !== name) screens[current]?.close?.();
    document.querySelectorAll('.screen').forEach((s) => { s.hidden = s.id !== `s-${name}`; });
    current = name;
    screens[name]?.open?.(arg);
  }

  /* ---------- 1. Start ---------- */
  function buildDemo() {
    const demo = $('#demo');
    if (demo.childElementCount) return;
    const sets = [
      { name: 'Food stalls', color: 'green', notes: ['Salad bar', 'Vegan option daily', 'Fruit at the till'], x: 6, y: 8, rot: -2, dur: 26 },
      { name: 'Getting there', color: 'blue', notes: ['Bike racks by the door', 'Later bus on Fridays'], x: 72, y: 10, rot: 1.5, dur: 22 },
      { name: 'Tickets', color: 'yellow', notes: ['Student discount', 'Pay at the door'], x: 4, y: 62, rot: 1, dur: 24 },
      { name: 'Music and stage', color: 'pink', notes: ['Open mic hour', 'Quiet room'], x: 74, y: 60, rot: -1.5, dur: 28 },
      { name: 'Volunteers', color: 'purple', notes: ['Sign-up sheet', 'Shift swaps'], x: 40, y: 82, rot: .5, dur: 25 },
    ];
    demo.innerHTML = sets.map((s, i) => {
      const html = UI.Cluster(s.name, s.color, s.notes.map((t) => ({ text: t })));
      return html.replace('<section class="cl"', `<section class="cl" style="left:${s.x}%;top:${s.y}%;--rot:${s.rot}deg;--dur:${s.dur}s;--dx:${i % 2 ? -26 : 22}px;--dy:${i % 2 ? 16 : -20}px;--cc:${UI.hex(s.color)}"`);
    }).join('');
    // Notes fade in and out
    [...demo.querySelectorAll('.note')].forEach((n, i) => { n.style.setProperty('--delay', `${(i * 1.1) % 14}s`); });
  }
  screens.start = { open() { buildDemo(); $('#startErr').textContent = ''; } };

  $('#newBtn').onclick = () => {
    $('#newBtn').disabled = true;
    socket.timeout(10000).emit('screen:new', null, (err, r) => {
      $('#newBtn').disabled = false;
      if (err || !r?.ok) { $('#startErr').textContent = r?.error || 'Could not reach the laptop. Try again.'; return; }
      openMeeting(r.meeting, r.join);
    });
  };
  $('#loadBtn').onclick = () => show('list');

  /* ---------- 2. Connect ---------- */
  let meeting = null; // { id, code, title, topic, guidance, started, members, ... }
  let join = null; // { url, qr }
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  function renderConnect() {
    $('#qr').innerHTML = join.qr;
    $('#joinHost').textContent = join.url.replace(/^https?:\/\//, '').replace(/\?.*$/, '');
    $('#joinCode').textContent = meeting.code;
    $('#joinCode').setAttribute('aria-label', `Meeting code ${meeting.code.split('').join(' ')}`);
    renderMembers(meeting.members);
  }

  function renderMembers(list) {
    if (meeting) meeting.members = list;
    const n = list.length;
    $('#joinedCount').textContent = plural(n, 'person', 'people');
    $('#joinedList').innerHTML = list.map((m) => `<li class="${m.online ? '' : 'away'}">${UI.Avatar(m, 30)}<span class="nm">${UI.esc(m.name)}</span>`
      + `<button type="button" class="mem-rm" data-id="${UI.esc(m.id)}" aria-label="Remove ${UI.esc(m.name)} from the meeting" title="Remove">${UI.icon('x', 16)}</button></li>`).join('');
    $('#waitingText').textContent = n ? 'Waiting for more people…' : 'Waiting for people to join…';
    $('#startMeetingBtn').disabled = n === 0;
    screens.canvas?.members?.(list);
  }
  socket.on('members', renderMembers);

  // Remove a member
  async function removeMember(id) {
    const m = (meeting?.members || []).find((x) => x.id === id);
    if (!m) return null;
    const ok = await UI.Dialog({
      title: `Remove ${m.name}?`,
      body: 'They leave this meeting and no longer count for votes. Their ideas and votes so far stay. They can join again with the code.',
      confirm: 'Remove', danger: true,
    });
    if (!ok) return null;
    return new Promise((resolve) => socket.timeout(8000).emit('member:remove', { memberId: m.id }, (err, r) =>
      resolve(err ? { ok: false, error: 'No answer from the laptop. Try again.' } : { ...r, name: m.name })));
  }
  $('#joinedList').onclick = async (e) => {
    const b = e.target.closest('.mem-rm');
    if (!b) return;
    const r = await removeMember(b.dataset.id);
    if (r && !r.ok) $('#connectErr').textContent = r.error || 'Could not remove them. Try again.';
  };

  function saveSetup() {
    if (!meeting) return Promise.resolve();
    const topic = $('#titleIn').value.replace(/\s+/g, ' ').trim();
    const guidance = $('#contextIn').value.trim();
    if (topic === (meeting.topic || '') && guidance === (meeting.guidance || '')) return Promise.resolve();
    return new Promise((resolve) => socket.emit('meeting:setup', { topic, guidance }, (r) => {
      if (r?.ok) Object.assign(meeting, { topic: r.topic, guidance: r.guidance, title: r.title });
      resolve();
    }));
  }
  $('#titleIn').addEventListener('change', saveSetup);
  $('#contextIn').addEventListener('change', saveSetup);
  $('#titleIn').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#contextIn').focus(); } });

  $('#startMeetingBtn').onclick = async () => {
    const btn = $('#startMeetingBtn');
    btn.disabled = true;
    $('#connectErr').textContent = '';
    // The microphone needs a tap first
    screens.canvas?.prime?.();
    await saveSetup();
    socket.timeout(10000).emit('meeting:start', null, (err, r) => {
      if (err || !r?.ok) {
        screens.canvas?.stopMic?.();
        $('#connectErr').textContent = r?.error || 'Could not reach the laptop. Try again.';
        btn.disabled = !(meeting?.members || []).length;
        return;
      }
      meeting.started = true;
      show('canvas', { meeting, join, listen: true });
    });
  };

  $('#connectBack').onclick = () => {
    socket.emit('meeting:discard', null, () => {});
    leaveMeeting();
    show('start');
  };

  screens.connect = {
    open() {
      $('#titleIn').value = meeting?.topic || '';
      $('#contextIn').value = meeting?.guidance || '';
      $('#connectErr').textContent = '';
      renderConnect();
    },
  };

  // Connect screen or canvas
  function openMeeting(info, joinInfo, { listen = false } = {}) {
    meeting = info;
    join = joinInfo;
    store.set(MEETING, info.id);
    if (info.started) show('canvas', { meeting, join, listen });
    else show('connect');
  }

  function leaveMeeting() {
    meeting = null;
    join = null;
    store.set(MEETING, null);
  }

  /* ---------- connection ---------- */
  let firstConnect = true;
  socket.on('connect', () => {
    $('#conn').hidden = true;
    if (!key) return; // stays locked
    const id = meeting?.id || store.get(MEETING);
    if (id) {
      socket.emit('screen:resume', { meetingId: id }, (r) => {
        if (r?.ok) {
          if (meeting && meeting.id === r.meeting.id && current === 'canvas') screens.canvas?.resumed?.(r.meeting, r.join);
          else openMeeting(r.meeting, r.join);
        } else {
          leaveMeeting();
          if (firstConnect || current === 'connect' || current === 'canvas') show('start');
        }
        firstConnect = false;
      });
    } else if (firstConnect) {
      show('start');
      firstConnect = false;
    }
  });
  socket.on('disconnect', () => { $('#conn').hidden = false; });

  fillIcons();
  if (!key) show('locked');

  // Adds the screen key
  const api = (path, opts = {}) => fetch(`/api${path}`, {
    ...opts,
    headers: { 'content-type': 'application/json', 'x-screen-key': key || '', ...(opts.headers || {}) },
  }).then((r) => r.json().catch(() => ({ ok: false }))).catch(() => ({ ok: false, error: 'Could not reach the laptop.' }));

  return {
    $, socket, store, screens, show, fillIcons, plural, api,
    get meeting() { return meeting; },
    get join() { return join; },
    openMeeting, leaveMeeting, removeMember,
  };
})();
