import { CATEGORIES } from './i18n.js';

export function slugify(s) {
  return String(s).toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 80);
}

const PART_SELECT = `
  SELECT p.*,
    (SELECT group_concat(v.voltage) FROM part_voltages v WHERE v.part_id = p.id) AS voltages,
    (SELECT group_concat(i.interface, '|') FROM part_interfaces i WHERE i.part_id = p.id) AS interfaces
  FROM parts p`;

export function listParts(db, { q = '', category = '', voltage = '', iface = '', sort = 'name' } = {}) {
  const where = [];
  const args = [];
  if (q) {
    where.push('(p.name_en LIKE ? OR p.name_ar LIKE ? OR p.part_number LIKE ? OR p.manufacturer LIKE ? OR p.summary_en LIKE ? OR p.summary_ar LIKE ?)');
    const like = `%${q}%`;
    args.push(like, like, like, like, like, like);
  }
  if (category && CATEGORIES.some((c) => c.id === category)) {
    where.push('p.category = ?');
    args.push(category);
  }
  if (voltage && Number.isFinite(Number(voltage))) {
    where.push('EXISTS (SELECT 1 FROM part_voltages v WHERE v.part_id = p.id AND v.voltage = ?)');
    args.push(Number(voltage));
  }
  if (iface) {
    where.push('EXISTS (SELECT 1 FROM part_interfaces i WHERE i.part_id = p.id AND i.interface = ?)');
    args.push(iface);
  }
  const order = sort === 'category' ? 'p.category, p.name_en' : 'p.name_en';
  const sql = `${PART_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${order}`;
  return db.prepare(sql).all(...args);
}

export function getPart(db, slug) {
  const part = db.prepare(`${PART_SELECT} WHERE p.slug = ?`).get(slug);
  if (!part) return null;
  part.specs = db.prepare(`SELECT s.*, src.title AS source_title, src.url AS source_url, src.publisher AS source_publisher
    FROM specs s LEFT JOIN sources src ON src.id = s.source_id
    WHERE s.part_id = ? ORDER BY s.position, s.id`).all(part.id);
  part.sources = db.prepare(`SELECT src.* FROM sources src JOIN part_sources ps ON ps.source_id = src.id
    WHERE ps.part_id = ? ORDER BY ps.position`).all(part.id);
  part.drivers = db.prepare(`SELECT d.*, src.publisher AS source_publisher, src.url AS source_page
    FROM part_drivers d LEFT JOIN sources src ON src.id = d.source_id
    WHERE d.part_id = ? ORDER BY d.position, d.id`).all(part.id);
  return part;
}

export function categoryCounts(db) {
  const rows = db.prepare('SELECT category, count(*) AS n FROM parts GROUP BY category').all();
  const map = Object.fromEntries(rows.map((r) => [r.category, r.n]));
  return CATEGORIES.map((c) => ({ ...c, count: map[c.id] || 0 }));
}

export function interfaceCounts(db) {
  return db.prepare('SELECT interface, count(*) AS n FROM part_interfaces GROUP BY interface ORDER BY interface').all();
}

export function listSources(db) {
  return db.prepare('SELECT * FROM sources ORDER BY publisher, title').all();
}

export function listUsers(db) {
  return db.prepare('SELECT id, email, role, locale, created_at FROM users ORDER BY created_at').all();
}

function writeParts(db, part, { slug, isNew }) {
  const now = new Date().toISOString();
  let partId;
  if (isNew) {
    const r = db.prepare(`INSERT INTO parts (slug, category, manufacturer, part_number, name_en, name_ar, summary_en, summary_ar, notes_en, notes_ar, updated_by)
      VALUES (@slug,@category,@manufacturer,@part_number,@name_en,@name_ar,@summary_en,@summary_ar,@notes_en,@notes_ar,@updated_by)`).run({ ...part, slug, updated_by: 'admin' });
    partId = Number(r.lastInsertRowid);
  } else {
    partId = part.id;
    db.prepare(`UPDATE parts SET slug=@slug, category=@category, manufacturer=@manufacturer, part_number=@part_number,
      name_en=@name_en, name_ar=@name_ar, summary_en=@summary_en, summary_ar=@summary_ar, notes_en=@notes_en, notes_ar=@notes_ar,
      updated_at=@now, updated_by='admin' WHERE id=@id`).run({ ...part, slug, now });
    db.prepare('DELETE FROM specs WHERE part_id = ?').run(partId);
    db.prepare('DELETE FROM part_voltages WHERE part_id = ?').run(partId);
    db.prepare('DELETE FROM part_interfaces WHERE part_id = ?').run(partId);
    db.prepare('DELETE FROM part_sources WHERE part_id = ?').run(partId);
  }
  const insSpec = db.prepare(`INSERT INTO specs (part_id, position, key, label_en, label_ar, value, source_id, gap_en, gap_ar)
    VALUES (?,?,?,?,?,?,?,?,?)`);
  part.specs.forEach((s, i) => {
    insSpec.run(partId, i, s.key || '', s.label_en, s.label_ar || s.label_en, s.value ?? null, s.source_id || null, s.gap_en ?? null, s.gap_ar ?? null);
  });
  const insV = db.prepare('INSERT OR IGNORE INTO part_voltages (part_id, voltage) VALUES (?,?)');
  for (const v of part.voltages) insV.run(partId, v);
  const insI = db.prepare('INSERT OR IGNORE INTO part_interfaces (part_id, interface) VALUES (?,?)');
  for (const i of part.interfaces) insI.run(partId, i);
  if (Array.isArray(part.drivers)) {
    db.prepare('DELETE FROM part_drivers WHERE part_id = ?').run(partId);
    const insD = db.prepare(`INSERT INTO part_drivers (part_id, position, component, os, name, version, released, url, source_id)
      VALUES (?,?,?,?,?,?,?,?,?)`);
    part.drivers.forEach((d, i) => insD.run(partId, i, d.component, d.os, d.name, d.version ?? null, d.released ?? null, d.url ?? null, d.source_id || null));
  }
  const link = db.prepare('INSERT OR IGNORE INTO part_sources (part_id, source_id, position) VALUES (?,?,?)');
  part.sourceIds.forEach((id, i) => link.run(partId, id, i));
  return partId;
}

export function createPart(db, part) {
  return db.transaction(() => writeParts(db, part, { slug: part.slug, isNew: true }))();
}

export function updatePart(db, part) {
  return db.transaction(() => writeParts(db, part, { slug: part.slug, isNew: false }))();
}

export function deletePart(db, id) {
  db.prepare('DELETE FROM parts WHERE id = ?').run(id);
}

export function upsertSource(db, s) {
  db.prepare(`INSERT INTO sources (id, title, publisher, url, kind, accessed) VALUES (@id,@title,@publisher,@url,@kind,@accessed)
    ON CONFLICT(id) DO UPDATE SET title=@title, publisher=@publisher, url=@url, kind=@kind, accessed=@accessed`).run(s);
}

export function stats(db) {
  const parts = db.prepare('SELECT count(*) n FROM parts').get().n;
  const specs = db.prepare('SELECT count(*) n FROM specs').get().n;
  const gaps = db.prepare("SELECT count(*) n FROM specs WHERE value IS NULL OR value = ''").get().n;
  const sources = db.prepare('SELECT count(*) n FROM sources').get().n;
  return { parts, specs, gaps, sources, verified: specs - gaps };
}
