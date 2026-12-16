// Readable Markdown file per meeting
const fs = require('fs');
const path = require('path');
const Geom = require('../public/shared/geom.js');

const DIR = require('./paths').MEETINGS_DIR;
const MARK = (id) => `<!-- meeting-id: ${id} -->`;

const pad = (n) => String(n).padStart(2, '0');
const day = (ms) => new Date(ms).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const time = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const hm = (ms) => time(ms).slice(0, 5);
const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
const RESULT = { passed: 'Passed', rejected: 'Not passed', dropped: 'Not voted on (meeting ended)', queued: 'Waiting for a vote', voting: 'Being voted on' };

function topicOf(doc) {
  if (doc.topic) return { text: doc.topic, how: 'set on the iPad' };
  if (doc.aiTopic) return { text: doc.aiTopic, how: 'worked out by the AI from the conversation' };
  return { text: '', how: 'not set' };
}

function fileName(doc) {
  const d = new Date(doc.createdAt);
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())}`;
  const topic = topicOf(doc).text.replace(/[<>:"/\\|?*\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60).replace(/[. ]+$/, '');
  return `${stamp} ${topic || 'Brainstorm'}.md`;
}

function toMarkdown(doc) {
  const out = [];
  const topic = topicOf(doc);
  const ideas = doc.ideas || [];
  const lines = doc.transcript || [];
  const log = doc.aiLog || [];
  const last = Math.max(doc.endedAt || 0, lines.length ? lines[lines.length - 1].at : 0, doc.createdAt);

  out.push(MARK(doc.id), '');
  out.push(`# ${topic.text || doc.title || 'Brainstorm'}`, '');
  out.push(`- **Date:** ${day(doc.createdAt)}, ${hm(doc.createdAt)}–${hm(last)}${doc.endedAt ? '' : ' (still running or not ended)'}`);
  out.push(`- **Topic:** ${topic.text ? `${topic.text} (${topic.how})` : 'not set'}`);
  if (doc.guidance) out.push(`- **Guidance for the AI:** ${doc.guidance}`);
  out.push(`- **Members:** ${(doc.members || []).map((m) => m.name).join(', ') || 'nobody joined'}`);
  const passed = ideas.filter((i) => i.status === 'passed').length;
  out.push(`- **Ideas:** ${ideas.length} found by the AI, ${passed} passed the vote`);
  out.push(`- **Transcript:** ${lines.length} lines`, '');

  if (doc.summary) {
    out.push('## Summary', '');
    if (doc.summary.overview) out.push(doc.summary.overview, '');
    for (const c of doc.summary.clusters || []) {
      out.push(`**${c.name}**${c.summary ? `: ${c.summary}` : ''}`, '');
      for (const i of c.ideas) out.push(`- ${i}`);
      out.push('');
    }
  }

  out.push('## Ideas the AI found', '');
  if (!ideas.length) out.push('None yet.', '');
  else {
    out.push('| Time | Idea | What was said | Vote | Cluster (chosen by the AI) |', '|---|---|---|---|---|');
    for (const i of ideas) {
      const vote = (RESULT[i.status] || i.status) + (i.closed ? ' (vote closed early)' : '');
      out.push(`| ${time(i.createdAt)} | ${cell(i.title)} | "${cell(i.quote)}" | ${vote} | ${cell(i.cluster || '')}${i.clusterFallback ? ' (AI failed: fallback)' : ''} |`);
    }
    out.push('');
  }

  const b = doc.board;
  if (b && Object.keys(b.notes || {}).length) {
    out.push('## Board (as it is now)', '');
    const src = (n) => (n.src === 'ai' ? '' : ' _(added by hand)_');
    for (const c of Object.values(b.clusters).sort((x, y) => x.y - y.y || x.x - y.x)) {
      const notes = Geom.notesIn(b, c.id).filter((n) => n.text.trim());
      if (!notes.length) continue;
      out.push(`**${c.name}**`, '');
      for (const n of notes) out.push(`- ${n.text}${src(n)}`);
      out.push('');
    }
    const loose = Object.values(b.notes).filter((n) => !n.cid && n.text.trim());
    if (loose.length) {
      out.push('**Not in a cluster**', '');
      for (const n of loose) out.push(`- ${n.text}${src(n)}`);
      out.push('');
    }
  }

  out.push('## Transcript', '');
  if (!lines.length) out.push('Nothing was said yet.', '');
  // Show each idea after its line
  const byLine = new Map();
  for (const i of ideas) {
    let k = -1;
    for (let j = 0; j < lines.length && lines[j].at <= i.createdAt; j++) k = j;
    if (!byLine.has(k)) byLine.set(k, []);
    byLine.get(k).push(i);
  }
  const ideaNote = (i) => `> **Idea found:** ${i.title} → ${RESULT[i.status] || i.status}${i.cluster && i.status === 'passed' ? `, put in "${i.cluster}"` : ''}`;
  for (const i of byLine.get(-1) || []) out.push(ideaNote(i), '');
  lines.forEach((l, k) => {
    out.push(`**${time(l.at)}** ${l.text}`, '');
    for (const i of byLine.get(k) || []) out.push(ideaNote(i), '');
  });

  out.push('## AI log', '');
  out.push('Every time the AI looked at the conversation, and what it decided. "Read" is the AI\'s own one-line reading of the new lines.', '');
  if (!log.length) out.push('Nothing yet.', '');
  else {
    out.push('| Time | What | Details |', '|---|---|---|');
    for (const e of log) {
      let what = e.kind, det = '';
      if (e.kind === 'detect') {
        what = e.ideas?.length ? `Ideas: ${e.ideas.map(cell).join('; ')}` : 'No idea';
        det = `Read: ${cell(e.check)} — Looked at: "${cell(e.text)}"${e.partial ? ' (still being spoken)' : ''}`;
      } else if (e.kind === 'place') {
        what = 'Clustered';
        det = `${cell(e.idea)} → ${cell(e.cluster)}${e.isNew ? ' (new cluster)' : ''}${e.fallback ? ' (AI failed: fallback)' : ''}`;
      } else if (e.kind === 'vote') {
        what = 'Vote';
        det = `${cell(e.idea)}: ${RESULT[e.result] || e.result}${e.closed ? ' (closed early)' : ''}`;
      } else if (e.kind === 'topic') {
        what = 'Topic';
        det = `The AI thinks the topic is "${cell(e.topic)}"`;
      } else if (e.kind === 'sort') {
        what = 'Sort with AI';
        det = e.ok ? `${e.groups} clusters` : 'failed';
      } else if (e.kind === 'summary') {
        what = 'Summary';
        det = e.ok ? 'written by the AI' : 'AI failed: ideas listed as on the board';
      } else if (e.kind === 'error') {
        what = 'Error';
        det = cell(e.message);
      }
      out.push(`| ${time(e.at)} | ${what} | ${det} |`);
    }
    out.push('');
  }
  return out.join('\n');
}

// id -> last file name
const known = new Map();

function findById(id) {
  if (known.has(id)) return known.get(id);
  try {
    for (const f of fs.readdirSync(DIR)) {
      if (!f.endsWith('.md')) continue;
      const fd = fs.openSync(path.join(DIR, f), 'r');
      const buf = Buffer.alloc(80);
      fs.readSync(fd, buf, 0, 80, 0);
      fs.closeSync(fd);
      if (buf.toString('utf8').startsWith(MARK(id))) { known.set(id, f); return f; }
    }
  } catch {}
  return null;
}

// Returns the full path
function writeMeetingFile(doc) {
  fs.mkdirSync(DIR, { recursive: true });
  let name = fileName(doc);
  const old = findById(doc.id);
  // Name taken: add part of the id
  if (name !== old && fs.existsSync(path.join(DIR, name))) name = name.replace(/\.md$/, ` ${doc.id.slice(0, 4)}.md`);
  if (old && old !== name) {
    try { fs.renameSync(path.join(DIR, old), path.join(DIR, name)); } catch {}
  }
  fs.writeFileSync(path.join(DIR, name), toMarkdown(doc));
  known.set(doc.id, name);
  return path.join(DIR, name);
}

// Delete the file
function removeMeetingFile(id) {
  const name = findById(id);
  if (name) fs.rmSync(path.join(DIR, name), { force: true });
  known.delete(id);
}

module.exports = { writeMeetingFile, removeMeetingFile, MEETINGS_DIR: DIR };
