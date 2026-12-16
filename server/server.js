// Idea Canvas server
const P = require('./paths'); // also loads .env

const path = require('path');
const os = require('os');
const crypto = require('crypto');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const { detectIdeas, inferTopic, placeIdea, sortBoard, summarize, FALLBACK_CLUSTER } = require('./ai');
const { writeMeetingFile, removeMeetingFile, MEETINGS_DIR } = require('./meeting-file');
const { warmUp, unload, OLLAMA_MODEL } = require('./ai/llm');
const { createStt } = require('./stt');
const Geom = require('../public/shared/geom.js');
const DB = require('./db');

const PORT = Number(process.env.PORT) || 3000;

// VERBOSE=1 shows everything
const QUIET = process.env.IDEA_QUIET === '1' && !process.env.VERBOSE;
const info = (...a) => { if (!QUIET) console.log(...a); };

// Screen key: only the iPad has it
const SCREEN_KEY = process.env.SCREEN_KEY || (() => {
  const f = P.runFile('screen-key');
  try { const k = require('fs').readFileSync(f, 'utf8').trim(); if (k) return k; } catch {}
  const k = crypto.randomBytes(12).toString('base64url');
  require('fs').writeFileSync(f, k);
  return k;
})();
const keyOk = (k) => typeof k === 'string' && k.length === SCREEN_KEY.length
  && crypto.timingSafeEqual(Buffer.from(k), Buffer.from(SCREEN_KEY));

const MEMBER_COLORS = ['#ffd45e', '#ffab6b', '#ff8fb1', '#c4a3ff', '#85c1ff', '#8fe0a6', '#6fd6cf', '#ff7b7b'];

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const pub = P.PUBLIC_DIR;
// Always check for newer files
const noCache = (res, file) => res.set('Cache-Control', /\.woff2$/.test(file) ? 'public, max-age=604800' : 'no-cache');
app.use(express.static(pub, { redirect: false, index: false, setHeaders: noCache }));
app.get('/', (req, res) => res.redirect('/screen'));
// Version on every script and style link
const fsx = require('fs');
function sendPage(res, file) {
  const html = fsx.readFileSync(path.join(pub, file), 'utf8').replace(/(src|href)="(\/[^"?#]+\.(?:js|css))"/g, (all, attr, url) => {
    try { return `${attr}="${url}?v=${Math.round(fsx.statSync(path.join(pub, url)).mtimeMs).toString(36)}"`; } catch { return all; }
  });
  res.set('Cache-Control', 'no-cache').type('html').send(html);
}
// The iPad app
app.get('/screen', (req, res) => sendPage(res, 'screen/app.html'));
app.get('/join', (req, res) => sendPage(res, 'join/index.html'));
/* ---------- saved meetings ---------- */
const api = express.Router();
api.use(express.json({ limit: '10kb' }));
api.use((req, res, next) => (keyOk(req.get('x-screen-key')) ? next() : res.status(403).json({ ok: false, error: 'Open Idea Canvas from the laptop link.' })));
// Newest first
api.get('/meetings', (req, res) => {
  const seen = new Set();
  const rows = [];
  for (const m of meetings.values()) { const d = toDoc(m); seen.add(d.id); if (!isEmptyMeeting(d)) rows.push(rowOf(d, null)); }
  for (const { doc, summaryLine } of DB.all()) if (!seen.has(doc.id) && !isEmptyMeeting(doc)) rows.push(rowOf(doc, summaryLine));
  rows.sort((a, b) => b.createdAt - a.createdAt);
  res.json({ ok: true, meetings: rows });
});
// Rename. An empty name keeps the old one.
api.patch('/meetings/:id', (req, res) => {
  const title = clean(req.body?.title, 120);
  const m = meetings.get(req.params.id);
  const doc = m ? null : DB.load(req.params.id);
  if (!m && !doc) return res.status(404).json({ ok: false, error: 'That meeting was not found.' });
  if (title) {
    if (m) { m.title = title; save(m); }
    else { doc.title = title; DB.save(doc); try { writeMeetingFile(doc); } catch {} }
  }
  res.json({ ok: true, title: m ? m.title : doc.title });
});
// Delete the meeting and everything in it.
api.delete('/meetings/:id', (req, res) => {
  const id = req.params.id;
  const m = meetings.get(id);
  if (m) {
    clearTimeout(m.detect.timer); clearTimeout(m.nextTimer);
    stt.close(id);
    codes.delete(m.code);
    meetings.delete(id);
    dirty.delete(m);
  }
  const existed = !!m || !!DB.load(id);
  removeMeeting(id);
  res.status(existed ? 200 : 404).json({ ok: existed });
});
app.use('/api', api);

// The newest open meeting
function openMeeting() {
  let newest = null;
  for (const m of meetings.values()) if (!m.ending && m.code && (!newest || m.createdAt > newest.createdAt)) newest = m;
  return newest;
}

// The address on the NFC tags
app.get('/tap', (req, res) => {
  const m = openMeeting();
  res.set('Cache-Control', 'no-store');
  res.redirect(m ? `/join?c=${m.code}` : '/join?wait=1');
});

/* ---------- laptop-only pages ---------- */
// Not reachable through the tunnel

const ADMIN_PORT = Number(process.env.ADMIN_PORT) || PORT + 1;
const admin = express();
async function ipadLink() {
  let u = null;
  try { u = require('fs').readFileSync(P.runFile('tunnel-url'), 'utf8').trim(); } catch {}
  if (!u) return { url: null };
  const link = `${u}/screen#k=${SCREEN_KEY}`; // the iPad link carries the screen key
  return { url: link, qr: await QRCode.toDataURL(link, { width: 560, margin: 2 }) };
}
// Used by npm run stop
admin.post('/admin/stop', (req, res) => {
  flush();
  res.json({ ok: true });
});
admin.get('/ipad.json', async (req, res) => res.json(await ipadLink()));
admin.get(['/', '/ipad'], (req, res) => {
  res.type('html').send(`<!doctype html><meta charset="utf-8"><title>iPad link · Idea Canvas</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#1f2023;color:#ececee;font:16px system-ui,sans-serif;text-align:center}
img{width:min(70vmin,560px);border-radius:16px;background:#fff}#u{margin-top:18px;font-size:18px;word-break:break-all}p{color:#a3a4ab}</style>
<div><h2>Scan with the iPad camera</h2><img id="q" alt="" hidden><div id="u">Starting the tunnel…</div>
<p>This page updates by itself when the address changes.</p></div>
<script>let last;async function tick(){try{const d=await (await fetch('/ipad.json')).json();if(d.url!==last){last=d.url;q.hidden=!d.url;if(d.url)q.src=d.qr;u.textContent=d.url||'Getting a new address…'}}catch{u.textContent='Server is restarting…'}}tick();setInterval(tick,3000)</script>`);
});

/* ---------- meetings ---------- */

// id -> meeting
const meetings = new Map();
// join code -> meeting id
const codes = new Map();

function newCode(prefer) {
  if (prefer && !codes.has(prefer)) return prefer;
  for (let i = 0; i < 1000; i++) {
    const c = String(crypto.randomInt(1000, 10000));
    if (!codes.has(c)) return c;
  }
  throw new Error('No free meeting codes');
}

function register(m) {
  meetings.set(m.id, m);
  codes.set(m.code, m.id);
}

function createMeeting() {
  const title = 'Brainstorm ' + new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const m = blankMeeting(crypto.randomUUID(), title, Date.now());
  m.code = newCode();
  register(m);
  touch(m);
  return m;
}

function blankMeeting(id, title, createdAt) {
  return {
    id,
    code: null,
    title,
    defaultTitle: title,
    createdAt,
    endedAt: null,
    startedAt: null, // set by "Start meeting"
    userPaused: false, // paused by hand
    summary: null,
    topic: '', // set on the iPad
    aiTopic: '', // the AI's guess, for the file name
    guidance: '', // instructions for the AI
    aiLog: [], // { at, kind, ... }
    members: new Map(), // id -> { id, name, color, joinedAt, sockets:Set }
    transcript: [], // { id, text, at }
    ideas: [], // { id, title, quote, status: queued|voting|passed|rejected, votes:Map, eligible:Set }
    board: Geom.emptyBoard(), // { clusters, notes, strokes }, by id
    placing: Promise.resolve(), // AI placements run one at a time
    queue: [], // idea ids waiting for a vote
    vote: null, // the idea being voted on
    between: false, // showing a result
    detect: { busy: false, checked: 0, timer: null }, // lines already checked
    partialSent: { turn: null, words: 0, at: 0 }, // last unfinished sentence
  };
}

/* ---------- saving ---------- */

const dirty = new Set();
const touch = (m) => dirty.add(m);

// Log an AI decision
function aiLog(m, entry) {
  m.aiLog.push({ at: Date.now(), ...entry });
  if (m.aiLog.length > 5000) m.aiLog.splice(0, m.aiLog.length - 5000);
  touch(m);
}

// What gets saved
function toDoc(m) {
  return {
    v: 1, id: m.id, code: m.code, title: m.title, defaultTitle: m.defaultTitle, createdAt: m.createdAt, endedAt: m.endedAt,
    startedAt: m.startedAt, userPaused: m.userPaused,
    topic: m.topic, aiTopic: m.aiTopic, guidance: m.guidance,
    members: [...m.members.values()].map(({ id, name, color, joinedAt }) => ({ id, name, color, joinedAt })),
    transcript: m.transcript,
    // counts only
    ideas: m.ideas.map(({ id, title, quote, status, createdAt, decidedAt, closed, cluster, clusterFallback, lineId, yes, total }) =>
      ({ id, title, quote, status, createdAt, decidedAt, closed, cluster, clusterFallback, lineId, yes, total })),
    board: m.board,
    summary: m.summary,
    aiLog: m.aiLog,
  };
}

/* ---------- summaries and the meetings list ---------- */

const firstSentence = (s) => (String(s || '').trim().match(/^.*?[.!?](\s|$)/) || [String(s || '').trim()])[0].trim().slice(0, 200);
// One-line summary
const summaryLineOf = (doc, stored) => stored || doc.summary?.line || '';

// For the summary screen
function viewOf(doc, storedLine) {
  const b = Geom.normalize(doc.board);
  const ideaById = new Map((doc.ideas || []).map((i) => [i.id, i]));
  const passedNote = (n) => n.src === 'ai' && n.text.trim();
  const noteView = (n) => {
    const i = ideaById.get(n.ideaId);
    return { text: n.text, color: n.color, yes: i?.yes ?? null, total: i?.total ?? null };
  };
  const groups = Object.values(b.clusters)
    .sort((a, c) => a.y - c.y || a.x - c.x)
    .map((c) => ({ name: c.name, color: c.color, notes: Geom.notesIn(b, c.id).filter(passedNote).map(noteView) }))
    .filter((g) => g.notes.length);
  const loose = Object.values(b.notes).filter((n) => !n.cid && passedNote(n));
  if (loose.length) groups.push({ name: 'Not in a cluster', color: null, notes: loose.map(noteView) });
  const ideas = doc.ideas || [];
  const lastAt = Math.max(doc.endedAt || 0, ...(doc.transcript || []).map((l) => l.at || 0), doc.createdAt);
  return {
    id: doc.id, title: doc.title, createdAt: doc.createdAt, startedAt: doc.startedAt || doc.createdAt, endedAt: doc.endedAt || null, lastAt,
    line: summaryLineOf(doc, storedLine),
    members: (doc.members || []).map((x) => ({ name: x.name, color: x.color })),
    passed: ideas.filter((i) => i.status === 'passed').length,
    voted: ideas.filter((i) => i.status === 'passed' || i.status === 'rejected').length,
    groups,
  };
}

// One row of the meetings list
function rowOf(doc, storedLine) {
  const b = Geom.normalize(doc.board);
  return {
    id: doc.id, title: doc.title, createdAt: doc.createdAt, endedAt: doc.endedAt || null,
    line: summaryLineOf(doc, storedLine),
    members: (doc.members || []).map((x) => ({ name: x.name, color: x.color })),
    passed: (doc.ideas || []).filter((i) => i.status === 'passed').length,
    shape: {
      clusters: Object.values(b.clusters).sort((a, c) => a.y - c.y || a.x - c.x).map((c) => ({ color: c.color, n: Geom.notesIn(b, c.id).length })),
      loose: Object.values(b.notes).filter((n) => !n.cid).map((n) => n.color),
    },
  };
}
// Nothing in it: not listed
const isEmptyMeeting = (doc) => !doc.startedAt && !(doc.transcript || []).length && !Object.keys(doc.board?.notes || {}).length && !(doc.ideas || []).length;

// Delete the row and the file
function removeMeeting(id) {
  try { DB.remove(id); } catch (e) { console.error('Could not delete meeting:', e.message); }
  try { removeMeetingFile(id); } catch (e) { console.error('Could not delete the meeting file:', e.message); }
}

// Save to the database and file
function save(m) {
  const doc = toDoc(m);
  try { DB.save(doc); } catch (e) { console.error('Could not save meeting:', e.message); }
  try { writeMeetingFile(doc); } catch (e) { console.error('Could not write the meeting file:', e.message); }
}

function fromDoc(d) {
  const m = blankMeeting(d.id, d.title, d.createdAt);
  Object.assign(m, {
    defaultTitle: d.defaultTitle || d.title, endedAt: d.endedAt || null, summary: d.summary || null,
    startedAt: d.startedAt || null,
    userPaused: !!d.userPaused,
    topic: d.topic || '', aiTopic: d.aiTopic || '', guidance: d.guidance || '', transcript: d.transcript || [],
    board: Geom.normalize(d.board), aiLog: d.aiLog || [],
  });
  m.members = new Map((d.members || []).map((x) => [x.id, { ...x, sockets: new Set() }]));
  // Interrupted votes start again
  m.ideas = (d.ideas || []).map((i) => ({
    ...i, votes: new Map(), eligible: new Set(),
    status: i.status === 'voting' || i.status === 'queued' ? 'queued' : i.status,
  }));
  m.queue = m.ideas.filter((i) => i.status === 'queued').map((i) => i.id);
  m.detect.checked = m.transcript.length;
  m.code = d.code;
  return m;
}

function flush() {
  for (const m of dirty) save(m);
  dirty.clear();
}
setInterval(flush, 2000).unref();
// Ctrl+C: save and unload the model
const PID_FILE = P.runFile('server.pid');
try { require('fs').writeFileSync(PID_FILE, String(process.pid)); } catch {}
process.on('exit', () => {
  try { if (require('fs').readFileSync(PID_FILE, 'utf8') === String(process.pid)) require('fs').unlinkSync(PID_FILE); } catch {}
});
process.on('SIGINT', async () => {
  flush();
  if (await unload()) info('\nLanguage model unloaded from the GPU.');
  process.exit(0);
});
process.on('SIGTERM', () => { flush(); process.exit(0); });

// { m } when live, { doc } when ended, or null
function findMeeting(id) {
  const live = meetings.get(id);
  if (live) return { m: live };
  const doc = DB.load(id);
  if (!doc) return null;
  if (doc.endedAt) return { doc };
  const m = fromDoc(doc);
  m.code = newCode(doc.code); // same code if still free
  register(m);
  touch(m);
  info(`Restored meeting "${m.title}" (code ${m.code})`);
  return { m };
}

/* ---------- ending a meeting ---------- */

async function endMeeting(m) {
  if (m.ending) return;
  m.ending = true;
  clearTimeout(m.detect.timer);
  stt.close(m.id);
  codes.delete(m.code); // nobody new can join
  io.to(room(m, 'phones')).emit('meeting:ending');
  io.to(room(m, 'screen')).emit('meeting:ending');

  // Drop waiting ideas, close an open vote
  for (const id of m.queue) { const i = m.ideas.find((x) => x.id === id); if (i) i.status = 'dropped'; }
  m.queue = [];
  if (m.vote) finishVote(m, true);
  clearTimeout(m.nextTimer);
  m.between = false;
  await m.placing.catch(() => {}); // let a passed idea land first

  // Passed ideas, grouped as on the board
  const b = m.board;
  const voted = (n) => n.src === 'ai' && n.text.trim();
  const groups = Object.values(b.clusters)
    .sort((a, c) => a.y - c.y || a.x - c.x)
    .map((c) => ({ name: c.name, ideas: Geom.notesIn(b, c.id).filter(voted).map((n) => ({ id: n.id, text: n.text })) }))
    .filter((g) => g.ideas.length);
  const loose = Object.values(b.notes).filter((n) => !n.cid && voted(n));
  if (loose.length) groups.push({ name: 'Not in a cluster', ideas: loose.map((n) => ({ id: n.id, text: n.text })) });

  // Last try to name the topic
  if (!m.topic && !m.aiTopic && m.transcript.length) await guessTopic(m);

  let summary = null;
  if (groups.length) {
    try {
      summary = (await summarize({ topic: topicOf(m), groups })).summary;
    } catch (e) {
      console.error(`[${m.code}] summary failed:`, e.message);
    }
    aiLog(m, { kind: 'summary', ok: !!summary });
    // No AI: use the board as it is
    const n = groups.reduce((a, g) => a + g.ideas.length, 0);
    summary ||= { overview: '', clusters: groups.map((g) => ({ name: g.name, summary: '', ideas: g.ideas.map((i) => i.text) })) };
    summary.line ||= firstSentence(summary.overview) || `${n} idea${n === 1 ? ' was' : 's were'} voted onto the board.`;
  } else {
    summary = { line: 'No ideas were voted onto the board.', overview: 'No ideas were voted onto the board in this meeting.', clusters: [] };
  }

  m.endedAt = Date.now();
  m.summary = { ...summary, title: m.title, topic: m.topic, createdAt: m.createdAt, endedAt: m.endedAt,
    count: summary.clusters.reduce((a, c) => a + c.ideas.length, 0) };
  dirty.delete(m);
  save(m);
  io.to(room(m, 'phones')).emit('meeting:summary', m.summary);
  io.to(room(m, 'screen')).emit('meeting:summary', m.summary);
  meetings.delete(m.id);
}

const room = (m, who) => `m:${m.id}:${who}`;

const publicMember = (mem) => ({ id: mem.id, name: mem.name, color: mem.color, online: mem.sockets.size > 0 });
const memberList = (m) => [...m.members.values()].sort((a, b) => a.joinedAt - b.joinedAt).map(publicMember);
const publicIdea = (i) => ({ id: i.id, title: i.title, quote: i.quote, status: i.status, lineId: i.lineId || null });
const meetingInfo = (m) => ({
  id: m.id, code: m.code, title: m.title, createdAt: m.createdAt, topic: m.topic, guidance: m.guidance,
  started: !!m.startedAt, userPaused: !!m.userPaused,
  members: memberList(m), transcript: m.transcript,
  ideas: m.ideas.map(publicIdea),
  board: m.board,
  vote: voteState(m),
});

function broadcastMembers(m) {
  io.to(room(m, 'screen')).emit('members', memberList(m));
}

/* ---------- idea detection ---------- */

// Two quick turns in one check
function scheduleDetect(m) {
  clearTimeout(m.detect.timer);
  m.detect.timer = setTimeout(() => runDetect(m), 400);
}

const hasWork = (m) => m.transcript.length > m.detect.checked || (m.partial && m.partial !== m.partialChecked);

async function runDetect(m) {
  if (m.detect.busy || !meetings.has(m.id) || !hasWork(m)) return;
  const from = m.detect.checked;
  const to = m.transcript.length;
  // The sentence still being said
  const partial = m.partial && m.partial !== m.partialChecked ? m.partial : null;
  m.detect.busy = true;
  try {
    const fresh = m.transcript.slice(from, to).map((l) => l.text);
    const { ideas, check } = await detectIdeas({
      context: m.transcript.slice(Math.max(0, from - 8), from).map((l) => l.text),
      fresh,
      speaking: partial,
      topic: m.topic,
      guidance: m.guidance,
      // skip known ideas
      known: [...m.ideas.map((i) => i.title), ...Object.values(m.board.notes).filter((n) => n.src === 'user').map((n) => n.text)],
    });
    for (const d of ideas) info(`[${m.code}] idea: "${d.title}"  (from: "${d.quote}")`);
    aiLog(m, {
      kind: 'detect', check, ideas: ideas.map((d) => d.title),
      text: [...fresh, partial].filter(Boolean).join(' / ').slice(0, 600), partial: !!partial && !fresh.length,
    });
    if (meetings.has(m.id) && !m.ending) {
      const lines = m.transcript.slice(from, to);
      for (const d of ideas) addIdea(m, d, lineFor(lines, d.quote, !partial));
    }
  } catch (e) {
    console.error(`[${m.code}] idea detection failed:`, e.message);
    aiLog(m, { kind: 'error', message: `Idea detection failed: ${e.message}` });
    io.to(room(m, 'screen')).emit('ai:error', 'Idea detection is not working right now (is Ollama running on the laptop?). The transcript keeps running.');
  } finally {
    m.detect.checked = to; // never retry the same lines
    if (partial) m.partialChecked = partial;
    m.detect.busy = false;
    if (hasWork(m)) scheduleDetect(m);
  }
}

/* ---------- topic for the file name ---------- */

const TOPIC_AT = [6, 15, 30]; // after this many lines

function maybeGuessTopic(m) {
  if (!m.topic && !m.aiTopic && TOPIC_AT.includes(m.transcript.length)) guessTopic(m);
}

async function guessTopic(m) {
  if (m.topicBusy) return;
  m.topicBusy = true;
  try {
    const topic = await inferTopic({ lines: m.transcript.slice(0, 30).map((l) => l.text), guidance: m.guidance });
    if (topic && !m.topic) {
      m.aiTopic = topic;
      aiLog(m, { kind: 'topic', topic });
      info(`[${m.code}] topic (worked out by the AI): "${topic}"`);
    }
  } catch (e) {
    console.error(`[${m.code}] topic guess failed:`, e.message);
  } finally {
    m.topicBusy = false;
  }
}

/* ---------- ideas and transcript lines ---------- */

const plain = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
// The line an idea was said in
function lineFor(lines, quote, fallbackToLast) {
  const q = plain(quote).slice(0, 40);
  const hit = q && [...lines].reverse().find((l) => plain(l.text).includes(q));
  return hit ? hit.id : fallbackToLast && lines.length ? lines[lines.length - 1].id : null;
}
// Link ideas once the line is finished
function linkPendingIdeas(m, line) {
  for (const i of m.ideas) {
    if (i.lineId || (i.status !== 'queued' && i.status !== 'voting')) continue;
    if (lineFor([line], i.quote, false)) {
      i.lineId = line.id;
      io.to(room(m, 'screen')).emit('idea:update', publicIdea(i));
    }
  }
}

/* ---------- voting ---------- */

function voteState(m) {
  const v = m.vote;
  if (!v) return null;
  // Only how many have voted, never how.
  const received = v.votes.size, total = v.eligible.size;
  return { idea: publicIdea(v), received, total, queued: m.queue.length };
}

const sendVoteState = (m) => io.to(room(m, 'screen')).emit('vote:progress', voteState(m));

function addIdea(m, d, lineId = null) {
  const idea = {
    id: crypto.randomUUID(), title: d.title, quote: d.quote, lineId,
    status: 'queued', votes: new Map(), eligible: new Set(), createdAt: Date.now(),
  };
  m.ideas.push(idea);
  m.queue.push(idea.id);
  touch(m);
  io.to(room(m, 'screen')).emit('idea:update', publicIdea(idea));
  if (!m.vote && !m.between) nextVote(m);
  else if (m.vote) sendVoteState(m); // update "1 more idea waiting"
}

function nextVote(m) {
  m.between = false;
  if (m.ending) return;
  const id = m.queue.shift();
  const idea = id && m.ideas.find((i) => i.id === id);
  if (!idea) {
    m.vote = null;
    io.to(room(m, 'screen')).emit('vote:none'); // iPad resumes recording
    return;
  }
  idea.status = 'voting';
  idea.eligible = new Set(m.members.keys()); // everyone, also if offline
  m.vote = idea;
  io.to(room(m, 'screen')).emit('vote:start', voteState(m));
  io.to(room(m, 'phones')).emit('vote:card', { idea: publicIdea(idea), mine: null });
  if (idea.eligible.size && idea.votes.size >= idea.eligible.size) finishVote(m, false);
}

// closed = Close vote was pressed
function finishVote(m, closed) {
  const v = m.vote;
  if (!v) return;
  let yes = 0;
  for (const val of v.votes.values()) if (val) yes++;
  const base = closed ? v.votes.size : v.eligible.size;
  const passed = base > 0 && yes > base / 2; // more than half
  v.status = passed ? 'passed' : 'rejected';
  v.decidedAt = Date.now();
  v.closed = closed;
  v.yes = yes; // counts only, for "4/4" on the summary
  v.total = base;
  m.vote = null;
  m.between = true;
  aiLog(m, { kind: 'vote', idea: v.title, result: v.status, closed }); // the result only, never who voted what
  io.to(room(m, 'phones')).emit('vote:end', { ideaId: v.id });
  io.to(room(m, 'screen')).emit('vote:result', { idea: publicIdea(v), passed, queued: m.queue.length });
  if (passed) placeOnBoard(m, v);
  // Short pause, then the next idea
  clearTimeout(m.nextTimer);
  m.nextTimer = setTimeout(() => { if (meetings.has(m.id)) nextVote(m); }, 1200);
}

/* ---------- board ---------- */

const uid = (p) => p + crypto.randomBytes(6).toString('hex');
// Meeting info for the AI
const topicOf = (m) => [
  m.topic && `Topic: ${m.topic}`,
  m.guidance && `Facilitator guidance: ${m.guidance}`,
  m.transcript.length && `Start of the conversation:\n${m.transcript.slice(0, 6).map((l) => l.text).join('\n')}`,
].filter(Boolean).join('\n\n');
const sendOps = (m, ops) => io.to(room(m, 'screen')).emit('board:ops', ops);

function newCluster(m, name) {
  const spot = Geom.freeSpot(m.board);
  const c = { id: uid('c'), name, color: Geom.freeColor(m.board), x: spot.x, y: spot.y };
  m.board.clusters[c.id] = c;
  return c;
}

// A passed idea becomes a note
function placeOnBoard(m, idea) {
  m.placing = m.placing.then(async () => {
    if (!meetings.has(m.id)) return;
    const b = m.board;
    let clusterId = null, newName = FALLBACK_CLUSTER, fallback = true;
    try {
      const clusters = Object.values(b.clusters).map((c) => ({ id: c.id, name: c.name, notes: Geom.notesIn(b, c.id).map((n) => n.text) }));
      const r = await placeIdea({ topic: topicOf(m), clusters, idea });
      clusterId = r.clusterId;
      newName = r.newName;
      fallback = !!r.fallback;
    } catch (e) {
      console.error(`[${m.code}] clustering failed:`, e.message);
    }
    if (!meetings.has(m.id)) return;
    const ops = [];
    // The cluster may be gone by now
    let c = clusterId && b.clusters[clusterId];
    if (!c && newName) c = Object.values(b.clusters).find((x) => x.name.toLowerCase() === newName.toLowerCase());
    const isNew = !c;
    if (!c) { c = newCluster(m, newName || FALLBACK_CLUSTER); ops.push({ t: 'cluster', cluster: c }); }
    idea.cluster = c.name; // the AI's choice
    idea.clusterFallback = fallback || undefined;
    aiLog(m, { kind: 'place', idea: idea.title, cluster: c.name, isNew, fallback });
    const inC = Geom.notesIn(b, c.id);
    const note = {
      id: uid('n'), text: idea.title, color: c.color, cid: c.id,
      ord: inC.length ? inC[inC.length - 1].ord + 1 : 0, x: c.x, y: c.y,
      src: 'ai', ideaId: idea.id, quote: idea.quote || '',
    };
    b.notes[note.id] = note;
    ops.push({ t: 'note', note, fresh: true });
    sendOps(m, ops);
    touch(m);
  });
}

// Check every edit from the iPad
const num = (v, d = 0) => (Number.isFinite(+v) ? Math.round(+v * 10) / 10 : d);
const colorOk = (c) => Geom.COLOR_NAMES.includes(c);

function cleanNote(n, b) {
  if (!n || typeof n.id !== 'string' || n.id.length > 40) return null;
  const old = b.notes[n.id] || {};
  return {
    id: n.id,
    text: String(n.text ?? '').slice(0, 300),
    color: colorOk(n.color) ? n.color : 'yellow',
    cid: n.cid && b.clusters[n.cid] ? n.cid : null,
    ord: num(n.ord),
    x: num(n.x), y: num(n.y),
    src: old.src || (n.src === 'ai' ? 'ai' : 'user'),
    ideaId: old.ideaId || null,
    quote: old.quote || '',
  };
}

function cleanCluster(c) {
  if (!c || typeof c.id !== 'string' || c.id.length > 40) return null;
  return { id: c.id, name: clean(c.name, 40) || 'Untitled cluster', color: colorOk(c.color) ? c.color : 'yellow', x: num(c.x), y: num(c.y) };
}

function cleanStroke(s) {
  if (!s || typeof s.id !== 'string' || s.id.length > 40 || !Array.isArray(s.points)) return null;
  const points = s.points.slice(0, 3000).filter((p) => Array.isArray(p) && p.length >= 2).map((p) => [num(p[0]), num(p[1])]);
  if (points.length < 1) return null;
  return {
    id: s.id,
    color: /^#[0-9a-f]{6}$/i.test(s.color) ? s.color : '#ececee',
    width: Math.min(40, Math.max(1, num(s.width, 3))),
    alpha: Math.min(1, Math.max(0.1, num(s.alpha, 1))),
    points,
  };
}

function applyOps(m, ops) {
  const b = m.board;
  for (const op of ops.slice(0, 500)) {
    if (op.t === 'cluster') { const c = cleanCluster(op.cluster); if (c) b.clusters[c.id] = c; }
    else if (op.t === 'delCluster') {
      if (!b.clusters[op.id]) continue;
      delete b.clusters[op.id];
      for (const n of Object.values(b.notes)) if (n.cid === op.id) n.cid = null; // its notes stay on the board
    }
    else if (op.t === 'note') { const n = cleanNote(op.note, b); if (n) b.notes[n.id] = n; }
    else if (op.t === 'delNote') delete b.notes[op.id];
    else if (op.t === 'stroke') { const s = cleanStroke(op.stroke); if (s) b.strokes[s.id] = s; }
    else if (op.t === 'delStroke') delete b.strokes[op.id];
  }
  touch(m);
}

function cleanBoard(raw) {
  const b = Geom.emptyBoard();
  for (const c of Object.values(raw?.clusters || {}).slice(0, 300)) { const x = cleanCluster(c); if (x) b.clusters[x.id] = x; }
  for (const n of Object.values(raw?.notes || {}).slice(0, 2000)) {
    const x = cleanNote(n, b);
    if (x) { x.src = n.src === 'ai' ? 'ai' : 'user'; x.ideaId = typeof n.ideaId === 'string' ? n.ideaId.slice(0, 40) : null; x.quote = String(n.quote || '').slice(0, 300); b.notes[x.id] = x; }
  }
  for (const s of Object.values(raw?.strokes || {}).slice(0, 2000)) { const x = cleanStroke(s); if (x) b.strokes[x.id] = x; }
  return b;
}

// Sort with AI
async function sortWholeBoard(m) {
  const b = m.board;
  const notes = Object.values(b.notes).filter((n) => n.text.trim());
  if (notes.length < 2) return { ok: false, error: 'Add a few more notes first.' };
  const { groups } = await sortBoard({
    topic: topicOf(m),
    notes: notes.map((n) => ({ id: n.id, text: n.text })),
    names: Object.values(b.clusters).map((c) => c.name),
  });
  aiLog(m, { kind: 'sort', ok: !!groups, groups: groups?.length || 0 });
  if (!groups) return { ok: false, error: 'The AI could not sort the board. Try again.' };
  const next = Geom.emptyBoard();
  next.strokes = b.strokes || {};
  for (const n of Object.values(b.notes)) if (!n.text.trim()) next.notes[n.id] = { ...n, cid: null }; // empty notes stay loose
  for (const g of groups) {
    const keep = Object.values(b.clusters).find((c) => c.name.toLowerCase() === g.name.toLowerCase());
    const spot = Geom.freeSpot(next);
    const c = { id: keep?.id || uid('c'), name: keep?.name || g.name, color: keep?.color || Geom.freeColor(next), x: spot.x, y: spot.y };
    next.clusters[c.id] = c;
    g.noteIds.forEach((id, i) => { next.notes[id] = { ...b.notes[id], cid: c.id, ord: i, color: c.color }; });
  }
  m.board = next;
  touch(m);
  return { ok: true };
}

function checkVoteDone(m) {
  const v = m.vote;
  if (v && v.eligible.size && v.votes.size >= v.eligible.size) finishVote(m, false);
  else if (v) sendVoteState(m);
}

/* ---------- join address for the QR code ---------- */

function lanAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal) return a.address;
    }
  }
  return null;
}

// The address phones should open
function baseUrl(headers) {
  const proto = String(headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  let host = String(headers['x-forwarded-host'] || headers.host || `localhost:${PORT}`).split(',')[0].trim();
  // Phones can't open "localhost"
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(host)) {
    const lan = lanAddress();
    if (lan) host = host.replace(/^(localhost|127\.0\.0\.1|\[::1\])/, lan);
  }
  return `${proto}://${host}`;
}

async function joinDetails(m, headers) {
  const url = `${baseUrl(headers)}/join?c=${m.code}`;
  const qr = await QRCode.toString(url, {
    type: 'svg',
    margin: 1,
    errorCorrectionLevel: 'M',
    color: { dark: '#1c1c1f', light: '#ffffff' },
  });
  return { url, qr };
}

/* ---------- speech-to-text ---------- */

// Audio is never stored
const stt = createStt({
  onResult: onSpeech,
  onFail: (key, err) => console.error(`[stt] stream failed: ${err}`),
});

function onSpeech({ type, key, turn, text }) {
  const m = meetings.get(key);
  if (!m || m.ending) return;
  if (type === 'final') {
    text = clean(text, 2000);
    if (!text) return;
    const line = { id: crypto.randomUUID(), text, at: Date.now(), source: 'spoken' };
    m.transcript.push(line);
    m.partial = null; // replaced by the finished line
    m.partialSent = { turn: null, words: 0, at: 0 };
    touch(m);
    io.to(room(m, 'screen')).emit('stt:final', { id: turn, line });
    linkPendingIdeas(m, line);
    scheduleDetect(m);
    maybeGuessTopic(m);
    return;
  }
  io.to(room(m, 'screen')).emit('stt:partial', { id: turn, text });
  // Check long sentences early
  if (!text) return;
  const words = text.split(/\s+/).length;
  const now = Date.now();
  let ps = m.partialSent;
  if (ps.turn !== turn) ps = m.partialSent = { turn, words: 0, at: 0 };
  if (words >= 10 && words - ps.words >= 8 && now - ps.at >= 2500) {
    m.partialSent = { turn, words, at: now };
    m.partial = clean(text, 2000);
    scheduleDetect(m);
  }
}

/* ---------- realtime ---------- */

const clean = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

io.on('connection', (socket) => {
  const headers = socket.handshake.headers;
  const isScreen = keyOk(socket.handshake.auth?.key); // the iPad, with its screen key
  let screenOf = null; // meeting this socket is the iPad for
  let memberOf = null; // { m, mem } when this socket is a phone

  /* ---------- iPad events ---------- */

  socket.on('screen:new', async (_, ack) => {
    if (!isScreen) return ack?.({ ok: false, error: 'Open Idea Canvas from the laptop link.' });
    try {
      const m = createMeeting();
      screenOf = m;
      socket.join(room(m, 'screen'));
      ack?.({ ok: true, meeting: meetingInfo(m), join: await joinDetails(m, headers) });
    } catch (e) {
      console.error(e);
      ack?.({ ok: false, error: 'Could not start a meeting.' });
    }
  });

  // iPad reconnected
  socket.on('screen:resume', async ({ meetingId } = {}, ack) => {
    if (!isScreen) return ack?.({ ok: false });
    const found = findMeeting(meetingId);
    if (!found?.m || found.m.ending) return ack?.({ ok: false, ended: !!found?.doc });
    const m = found.m;
    screenOf = m;
    socket.join(room(m, 'screen'));
    ack?.({ ok: true, meeting: meetingInfo(m), join: await joinDetails(m, headers) });
    // Start votes that were waiting
    if (!m.vote && !m.between && m.queue.length) nextVote(m);
  });

  // The meeting this iPad runs
  const live = () => { const m = screenOf && meetings.get(screenOf.id); return m && !m.ending ? m : null; };

  // Read-only summary
  socket.on('meeting:view', ({ id } = {}, ack) => {
    if (!isScreen) return ack?.({ ok: false, error: 'Open Idea Canvas from the laptop link.' });
    const m = meetings.get(id);
    const doc = m ? toDoc(m) : DB.load(id);
    if (!doc) return ack?.({ ok: false, error: 'That meeting was not found.' });
    ack?.({ ok: true, view: viewOf(doc, null), live: !!m });
  });

  // Continue on board
  socket.on('meeting:continue', async ({ id } = {}, ack) => {
    if (!isScreen) return ack?.({ ok: false, error: 'Open Idea Canvas from the laptop link.' });
    let m = meetings.get(id);
    if (!m) {
      const doc = DB.load(id);
      if (!doc) return ack?.({ ok: false, error: 'That meeting was not found.' });
      m = fromDoc({ ...doc, endedAt: null }); // until it ends again
      m.code = newCode(doc.code);
      m.startedAt ||= Date.now();
      register(m);
      touch(m);
    }
    if (m.ending) return ack?.({ ok: false, error: 'That meeting is being wrapped up. Try again in a moment.' });
    screenOf = m;
    socket.join(room(m, 'screen'));
    ack?.({ ok: true, meeting: meetingInfo(m), join: await joinDetails(m, headers) });
    if (!m.vote && !m.between && m.queue.length) nextVote(m);
  });

  // Needs at least one member
  socket.on('meeting:start', (_, ack) => {
    const m = live();
    if (!m) return ack?.({ ok: false, error: 'No active meeting.' });
    if (!m.members.size) return ack?.({ ok: false, error: 'Wait until at least one person has joined.' });
    if (!m.startedAt) { m.startedAt = Date.now(); touch(m); }
    ack?.({ ok: true });
  });

  // Throw away an unused meeting
  socket.on('meeting:discard', (_, ack) => {
    const m = live();
    if (!m) return ack?.({ ok: true });
    if (m.startedAt || m.members.size || m.transcript.length) return ack?.({ ok: true, kept: true });
    clearTimeout(m.detect.timer);
    codes.delete(m.code);
    meetings.delete(m.id);
    dirty.delete(m);
    removeMeeting(m.id);
    screenOf = null;
    ack?.({ ok: true, kept: false });
  });

  // Is speech-to-text ready?
  socket.on('audio:start', async (_, ack) => {
    if (!live()) return ack?.({ ok: false, error: 'No active meeting.' });
    await stt.ready;
    if (!stt.ok) return ack?.({ ok: false, error: `Speech recognition is not available on the laptop: ${stt.error || 'not loaded'}` });
    ack?.({ ok: true });
  });

  // ~50 ms of 16 kHz PCM16
  socket.on('audio:chunk', (buf) => {
    const m = live();
    if (!m || m.userPaused) return; // paused: ignore audio
    if (buf instanceof ArrayBuffer) buf = new Uint8Array(buf);
    if (buf instanceof Uint8Array && buf.byteLength <= 64000) stt.feed(m.id, buf);
  });

  // Finish the sentence
  socket.on('audio:stop', () => { const m = live(); if (m) stt.close(m.id); });

  // Paused or resumed by hand
  socket.on('listen:pause', (_, ack) => {
    const m = live();
    if (!m) return ack?.({ ok: false });
    m.userPaused = true;
    stt.close(m.id); // finish the sentence that was being said
    touch(m);
    ack?.({ ok: true, userPaused: true });
  });
  socket.on('listen:resume', (_, ack) => {
    const m = live();
    if (!m) return ack?.({ ok: false });
    m.userPaused = false;
    touch(m);
    ack?.({ ok: true, userPaused: false });
  });

  // Typed line
  socket.on('transcript:typed', ({ text } = {}, ack) => {
    const m = live();
    if (!m) return ack?.({ ok: false, error: 'No active meeting.' });
    text = clean(text, 2000);
    if (!text) return ack?.({ ok: false, error: 'Type something first.' });
    const line = { id: crypto.randomUUID(), text, at: Date.now(), source: 'typed' };
    m.transcript.push(line);
    touch(m);
    io.to(room(m, 'screen')).emit('transcript:line', { line });
    linkPendingIdeas(m, line);
    scheduleDetect(m);
    maybeGuessTopic(m);
    ack?.({ ok: true, line });
  });

  // Topic and guidance for the AI
  socket.on('meeting:setup', ({ topic, guidance } = {}, ack) => {
    const m = live();
    if (!m) return ack?.({ ok: false });
    m.topic = clean(topic, 120);
    m.guidance = String(guidance ?? '').replace(/[ \t]+/g, ' ').trim().slice(0, 600);
    m.title = m.topic || m.defaultTitle || m.title;
    touch(m);
    ack?.({ ok: true, title: m.title, topic: m.topic, guidance: m.guidance });
  });

  // Board edits made on the iPad.
  socket.on('board:ops', (ops) => {
    const m = live();
    if (m && Array.isArray(ops)) applyOps(m, ops);
  });

  // Undo Sort with AI
  socket.on('board:replace', (board, ack) => {
    const m = live();
    if (!m) return ack?.({ ok: false });
    m.board = cleanBoard(board);
    touch(m);
    ack?.({ ok: true, board: m.board });
  });

  socket.on('board:sort', (_, ack) => {
    const m = live();
    if (!m) return ack?.({ ok: false, error: 'No active meeting.' });
    // Wait for ideas being placed
    m.placing = m.placing.then(async () => {
      try {
        const r = await sortWholeBoard(m);
        ack?.(r.ok ? { ok: true, board: m.board } : r);
      } catch (e) {
        console.error(`[${m.code}] sort failed:`, e.message);
        ack?.({ ok: false, error: 'The AI could not sort the board. Try again.' });
      }
    });
  });

  // Count only the votes cast
  socket.on('vote:close', ({ ideaId } = {}, ack) => {
    const m = live();
    if (!m?.vote || m.vote.id !== ideaId) return ack?.({ ok: false });
    finishVote(m, true);
    ack?.({ ok: true });
  });

  // The summary follows later
  socket.on('screen:end', (_, ack) => {
    const m = live();
    if (!m) return ack?.({ ok: false });
    ack?.({ ok: true });
    endMeeting(m).catch((e) => console.error(`[${m.code}] ending failed:`, e));
  });

  /* ---------- phone events ---------- */

  function attach(m, mem) {
    if (memberOf) {
      memberOf.mem.sockets.delete(socket.id);
      socket.leave(room(memberOf.m, 'phones'));
      if (meetings.has(memberOf.m.id)) broadcastMembers(memberOf.m);
    }
    memberOf = { m, mem };
    mem.sockets.add(socket.id);
    socket.join(room(m, 'phones'));
    broadcastMembers(m);
  }

  // Asked by the waiting screen
  socket.on('member:open', (_, ack) => {
    const m = openMeeting();
    ack?.(m ? { ok: true, code: m.code } : { ok: false });
  });

  socket.on('member:check', ({ code } = {}, ack) => {
    const id = codes.get(clean(code, 8));
    ack?.(id ? { ok: true } : { ok: false, error: 'No meeting with that code.' });
  });

  socket.on('member:join', ({ code, name, color } = {}, ack) => {
    const id = codes.get(clean(code, 8));
    const m = id && meetings.get(id);
    if (!m) return ack?.({ ok: false, error: 'No meeting with that code.' });
    name = clean(name, 24);
    if (!name) return ack?.({ ok: false, error: 'Please enter your name.' });
    if (!MEMBER_COLORS.includes(color)) color = MEMBER_COLORS[m.members.size % MEMBER_COLORS.length];
    const mem = { id: crypto.randomUUID(), name, color, joinedAt: Date.now(), sockets: new Set() };
    m.members.set(mem.id, mem);
    touch(m);
    attach(m, mem);
    ack?.({ ok: true, meetingId: m.id, member: publicMember(mem), title: m.title });
    // Joined during a vote: can vote too
    if (m.vote) {
      m.vote.eligible.add(mem.id);
      socket.emit('vote:card', { idea: publicIdea(m.vote), mine: null });
      sendVoteState(m);
    }
  });

  // Phone reconnected
  socket.on('member:rejoin', ({ meetingId, memberId } = {}, ack) => {
    const found = findMeeting(meetingId);
    if (found?.doc) {
      const known = (found.doc.members || []).some((x) => x.id === memberId);
      return ack?.(known ? { ok: true, ended: true, summary: found.doc.summary } : { ok: false });
    }
    const m = found?.m;
    const mem = m?.members.get(memberId);
    if (!mem) return ack?.({ ok: false });
    if (m.ending) { attach(m, mem); return ack?.({ ok: true, ending: true, member: publicMember(mem), title: m.title }); }
    attach(m, mem);
    ack?.({ ok: true, member: publicMember(mem), title: m.title });
    if (m.vote) {
      if (!m.vote.eligible.has(mem.id)) { m.vote.eligible.add(mem.id); sendVoteState(m); }
      const mine = m.vote.votes.has(mem.id) ? m.vote.votes.get(mem.id) : null;
      socket.emit('vote:card', { idea: publicIdea(m.vote), mine });
    }
  });

  // yes: true = swipe up
  socket.on('member:vote', ({ ideaId, yes } = {}, ack) => {
    if (!memberOf) return ack?.({ ok: false, error: 'Not in a meeting.' });
    const { m, mem } = memberOf;
    if (m.members.get(mem.id) !== mem) return ack?.({ ok: false, error: 'You are no longer in this meeting.' });
    const v = m.vote;
    if (!v || v.id !== ideaId) return ack?.({ ok: false, error: 'This vote has ended.' });
    v.eligible.add(mem.id);
    v.votes.set(mem.id, !!yes);
    ack?.({ ok: true });
    checkVoteDone(m);
  });

  // Removed by the iPad
  socket.on('member:remove', ({ memberId } = {}, ack) => {
    if (!isScreen || !screenOf) return ack?.({ ok: false, error: 'Open Idea Canvas from the laptop link.' });
    const m = screenOf;
    const mem = m.members.get(memberId);
    if (!mem) return ack?.({ ok: false, error: 'That person is not in the meeting any more.' });
    m.members.delete(mem.id);
    touch(m);
    for (const sid of mem.sockets) {
      io.to(sid).emit('member:removed');
      io.in(sid).socketsLeave(room(m, 'phones'));
    }
    mem.sockets.clear();
    if (m.vote) {
      m.vote.eligible.delete(mem.id);
      m.vote.votes.delete(mem.id);
      sendVoteState(m);
      checkVoteDone(m);
    }
    broadcastMembers(m);
    ack?.({ ok: true });
  });

  socket.on('member:leave', (_, ack) => {
    if (memberOf) {
      const { m, mem } = memberOf;
      m.members.delete(mem.id);
      touch(m);
      socket.leave(room(m, 'phones'));
      broadcastMembers(m);
      if (m.vote) {
        m.vote.eligible.delete(mem.id);
        m.vote.votes.delete(mem.id);
        checkVoteDone(m);
      }
      memberOf = null;
    }
    ack?.({ ok: true });
  });

  socket.on('disconnect', () => {
    // iPad gone: finish the sentence
    if (screenOf && meetings.has(screenOf.id) && !screenOf.ending) stt.close(screenOf.id);
    if (memberOf) {
      memberOf.mem.sockets.delete(socket.id);
      if (meetings.has(memberOf.m.id)) broadcastMembers(memberOf.m);
    }
  });
});

// Delete old unused meetings
for (const { doc } of DB.all()) {
  if (isEmptyMeeting(doc) && Date.now() - doc.createdAt > 24 * 3600e3) removeMeeting(doc.id);
}

http.createServer(admin).listen(ADMIN_PORT, '127.0.0.1').on('error', (e) => {
  console.error(`Laptop-only page could not start on port ${ADMIN_PORT}: ${e.message}`);
});

server.listen(PORT, () => {
  const lan = lanAddress();
  info(`Idea Canvas running`);
  info(`  iPad screen:  http://localhost:${PORT}/screen#k=${SCREEN_KEY}`);
  if (lan) info(`  on your network: http://${lan}:${PORT}/screen#k=${SCREEN_KEY}`);
  info(`  iPad QR code: http://localhost:${ADMIN_PORT}/ipad (this laptop only)`);
  info(`  meeting files: ${MEETINGS_DIR}`);
  checkLocalAI();
});

// Load both models at start
async function checkLocalAI() {
  const [llm, sttOk] = await Promise.all([warmUp(), stt.ready]);
  if (llm.ok) info(`  language model: ${OLLAMA_MODEL} (Ollama) ready${llm.ms ? ` in ${(llm.ms / 1000).toFixed(1)} s` : ''}. Ctrl+C stops it and frees the GPU.`);
  else console.error(`\n  ✖ Local language model not ready: ${llm.error}\n    Idea detection, clustering and summaries won't work until it is. Check with: npm run check\n`);
  if (sttOk) info(`  speech-to-text: Nemotron streaming (CPU, ${stt.threads} threads) ready`);
  else console.error(`\n  ✖ Speech-to-text not ready: ${stt.error}\n    Check with: npm run check\n`);
}
