import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','admin')),
  locale TEXT NOT NULL DEFAULT 'en' CHECK (locale IN ('en','ar')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,                -- sha256 of the cookie token
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  user_agent TEXT
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS parts (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL,
  manufacturer TEXT NOT NULL DEFAULT '',
  part_number TEXT NOT NULL DEFAULT '',
  name_en TEXT NOT NULL,
  name_ar TEXT NOT NULL DEFAULT '',
  summary_en TEXT NOT NULL DEFAULT '',
  summary_ar TEXT NOT NULL DEFAULT '',
  notes_en TEXT NOT NULL DEFAULT '',
  notes_ar TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by TEXT
);

CREATE TABLE IF NOT EXISTS part_voltages (
  part_id INTEGER NOT NULL REFERENCES parts(id) ON DELETE CASCADE,
  voltage REAL NOT NULL,
  PRIMARY KEY (part_id, voltage)
);

CREATE TABLE IF NOT EXISTS part_interfaces (
  part_id INTEGER NOT NULL REFERENCES parts(id) ON DELETE CASCADE,
  interface TEXT NOT NULL,
  PRIMARY KEY (part_id, interface)
);

CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  publisher TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('datasheet','vendor','distributor')),
  accessed TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS specs (
  id INTEGER PRIMARY KEY,
  part_id INTEGER NOT NULL REFERENCES parts(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  key TEXT NOT NULL DEFAULT '',
  label_en TEXT NOT NULL,
  label_ar TEXT NOT NULL,
  value TEXT,
  source_id TEXT REFERENCES sources(id) ON DELETE SET NULL,
  gap_en TEXT,
  gap_ar TEXT
);
CREATE INDEX IF NOT EXISTS specs_part ON specs(part_id, position);

CREATE TABLE IF NOT EXISTS part_sources (
  part_id INTEGER NOT NULL REFERENCES parts(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (part_id, source_id)
);

CREATE TABLE IF NOT EXISTS part_drivers (
  id INTEGER PRIMARY KEY,
  part_id INTEGER NOT NULL REFERENCES parts(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  component TEXT NOT NULL,
  os TEXT NOT NULL,
  name TEXT NOT NULL,
  version TEXT,
  released TEXT,
  url TEXT,
  source_id TEXT REFERENCES sources(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS part_drivers_part ON part_drivers(part_id, position);
`;

/**
 * Older databases were seeded before the drivers table existed. Fill only the
 * driver rows, leaving everything else untouched.
 */
export function seedMissingDrivers(db, dir = 'data/parts') {
  const have = db.prepare('SELECT count(*) AS n FROM part_drivers').get().n;
  if (have > 0) return 0;
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  const find = db.prepare('SELECT id FROM parts WHERE slug = ?');
  const insertDriver = db.prepare(`INSERT INTO part_drivers (part_id, position, component, os, name, version, released, url, source_id)
    VALUES (@part_id, @position, @component, @os, @name, @version, @released, @url, @source_id)`);
  let n = 0;
  const run = db.transaction(() => {
    for (const f of files) {
      const p = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      const row = find.get(p.slug);
      if (!row) continue;
      (p.drivers || []).forEach((d, i) => {
        insertDriver.run({
          part_id: row.id, position: i, component: d.component, os: d.os, name: d.name,
          version: d.version ?? null, released: d.released ?? null, url: d.url ?? null, source_id: d.source ?? null,
        });
        n++;
      });
    }
    return n;
  });
  return run();
}

export function openDb(file = process.env.DATABASE_PATH || 'data/partbook.db') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  return db;
}

export function countParts(db) {
  return db.prepare('SELECT count(*) AS n FROM parts').get().n;
}

/** Load the curated dataset from data/parts/*.json. Safe to call on an empty database only. */
export function seedFromFiles(db, dir = 'data/parts') {
  if (countParts(db) > 0) return seedMissingDrivers(db, dir);
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  const insertPart = db.prepare(`INSERT INTO parts
    (slug, category, manufacturer, part_number, name_en, name_ar, summary_en, summary_ar, notes_en, notes_ar, updated_by)
    VALUES (@slug, @category, @manufacturer, @part_number, @name_en, @name_ar, @summary_en, @summary_ar, @notes_en, @notes_ar, 'seed')`);
  const insertSource = db.prepare(`INSERT OR REPLACE INTO sources (id, title, publisher, url, kind, accessed)
    VALUES (@id, @title, @publisher, @url, @kind, @accessed)`);
  const insertSpec = db.prepare(`INSERT INTO specs (part_id, position, key, label_en, label_ar, value, source_id, gap_en, gap_ar)
    VALUES (@part_id, @position, @key, @label_en, @label_ar, @value, @source_id, @gap_en, @gap_ar)`);
  const insertVoltage = db.prepare('INSERT OR IGNORE INTO part_voltages (part_id, voltage) VALUES (?, ?)');
  const insertIface = db.prepare('INSERT OR IGNORE INTO part_interfaces (part_id, interface) VALUES (?, ?)');
  const insertDriver = db.prepare(`INSERT INTO part_drivers (part_id, position, component, os, name, version, released, url, source_id)
    VALUES (@part_id, @position, @component, @os, @name, @version, @released, @url, @source_id)`);
  const linkSource = db.prepare('INSERT OR IGNORE INTO part_sources (part_id, source_id, position) VALUES (?, ?, ?)');

  const run = db.transaction(() => {
    for (const f of files) {
      const p = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      const { lastInsertRowid: partId } = insertPart.run({
        slug: p.slug, category: p.category, manufacturer: p.manufacturer || '',
        part_number: p.partNumber || '', name_en: p.name.en, name_ar: p.name.ar || '',
        summary_en: p.summary?.en || '', summary_ar: p.summary?.ar || '',
        notes_en: p.notes?.en || '', notes_ar: p.notes?.ar || '',
      });
      (p.sources || []).forEach((s, i) => {
        insertSource.run({ id: s.id, title: s.title, publisher: s.publisher || '', url: s.url, kind: s.kind, accessed: s.accessed });
        linkSource.run(partId, s.id, i);
      });
      (p.specs || []).forEach((s, i) => {
        insertSpec.run({
          part_id: partId, position: i, key: s.key || '',
          label_en: s.label_en, label_ar: s.label_ar || s.label_en,
          value: s.value ?? null, source_id: s.source ?? null,
          gap_en: s.gap_en ?? null, gap_ar: s.gap_ar ?? null,
        });
      });
      for (const v of p.filters?.voltages || []) insertVoltage.run(partId, v);
      for (const it of p.filters?.interfaces || []) insertIface.run(partId, it);
      (p.drivers || []).forEach((d, i) => {
        insertDriver.run({
          part_id: partId, position: i, component: d.component, os: d.os, name: d.name,
          version: d.version ?? null, released: d.released ?? null, url: d.url ?? null, source_id: d.source ?? null,
        });
      });
    }
    return files.length;
  });
  return run();
}
