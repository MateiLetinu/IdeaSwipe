// Saved meetings (SQLite)
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const { DB_FILE } = require('./paths');

require('fs').mkdirSync(path.dirname(DB_FILE), { recursive: true });
const db = new DatabaseSync(DB_FILE);
db.exec(`
  create table if not exists meetings (
    id          text primary key,
    title       text not null,
    created_at  integer not null,
    updated_at  integer not null,
    ended_at    integer,
    data        text not null
  );
  create index if not exists meetings_updated on meetings(updated_at desc);
`);

/* ---------- migrations ---------- */
// Each step runs once
const MIGRATIONS = [
  // 1: one-line summary
  () => {
    const cols = db.prepare('pragma table_info(meetings)').all().map((c) => c.name);
    if (!cols.includes('summary_line')) db.exec('alter table meetings add column summary_line text');
  },
];
const version = Number(db.prepare('pragma user_version').get().user_version) || 0;
for (let v = version; v < MIGRATIONS.length; v++) {
  MIGRATIONS[v]();
  db.exec(`pragma user_version = ${v + 1}`);
}

const upsert = db.prepare(`
  insert into meetings (id, title, created_at, updated_at, ended_at, data, summary_line)
  values (?, ?, ?, ?, ?, ?, ?)
  on conflict(id) do update set title = excluded.title, updated_at = excluded.updated_at,
    ended_at = excluded.ended_at, data = excluded.data, summary_line = excluded.summary_line
`);
const byId = db.prepare('select data from meetings where id = ?');
const recent = db.prepare('select id, title, created_at, updated_at, ended_at, summary_line, data from meetings order by created_at desc limit ?');
const del = db.prepare('delete from meetings where id = ?');

function save(doc) {
  upsert.run(doc.id, doc.title, doc.createdAt, Date.now(), doc.endedAt || null, JSON.stringify(doc), doc.summary?.line || null);
}

function load(id) {
  const row = byId.get(String(id || ''));
  return row ? JSON.parse(row.data) : null;
}

// Delete a meeting
function remove(id) {
  return del.run(String(id || '')).changes > 0;
}

// All meetings, newest first
function all(limit = 500) {
  return recent.all(limit).map((r) => ({ doc: JSON.parse(r.data), summaryLine: r.summary_line || null }));
}

module.exports = { save, load, remove, all };
