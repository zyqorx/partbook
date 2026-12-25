import express from 'express';
import path from 'node:path';
import { openDb, seedFromFiles } from './db.js';
import { t, dirFor, CATEGORIES, INTERFACES, VOLTAGES, LOCALES, DEFAULT_LOCALE, categoryLabel } from './i18n.js';
import * as repo from './repo.js';
import {
  hashPassword, verifyPassword, createSession, loadSession, destroySession,
  sessionCookieOptions, SESSION_COOKIE, sessionMiddleware, requireRole, requireCsrf, safeEqual, passwordProblem, randomToken,
} from './auth.js';

const KINDS = ['datasheet', 'vendor', 'distributor'];
const loginAttempts = new Map(); // key -> {count, first}

function cookieParser() {
  return (req, res, next) => {
    const raw = req.headers.cookie || '';
    const out = {};
    for (const part of raw.split(';')) {
      const i = part.indexOf('=');
      if (i < 0) continue;
      out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    }
    req.cookies = out;
    next();
  };
}

function securityHeaders() {
  return (req, res, next) => {
    res.setHeader('Content-Security-Policy',
      "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; font-src 'self'; " +
      "base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    next();
  };
}

function parseNumberList(value) {
  return String(value || '')
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n));
}

function parseInterfaceList(value) {
  return String(value || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => INTERFACES.includes(s));
}

function asArray(v) {
  if (v === undefined || v === null) return [];
  return Array.isArray(v) ? v : [v];
}

/** Turns an admin form body into a part record plus a list of error strings. */
export function readPartForm(body, db) {
  const errors = [];
  const nameEn = String(body.name_en || '').trim();
  const slug = String(body.slug || '').trim() || repo.slugify(nameEn);
  if (!nameEn) errors.push('English name is required.');
  if (!/^[a-z0-9][a-z0-9-]{1,80}$/.test(slug)) errors.push('Slug must be lowercase letters, numbers and dashes.');
  const category = String(body.category || '');
  if (!CATEGORIES.some((c) => c.id === category)) errors.push('Pick a category.');

  const labels = asArray(body.spec_label_en);
  const labelsAr = asArray(body.spec_label_ar);
  const keys = asArray(body.spec_key);
  const values = asArray(body.spec_value);
  const sources = asArray(body.spec_source);
  const gapsEn = asArray(body.spec_gap_en);
  const gapsAr = asArray(body.spec_gap_ar);
  const specs = [];
  for (let i = 0; i < labels.length; i++) {
    const labelEn = String(labels[i] || '').trim();
    if (!labelEn) continue;
    const value = String(values[i] || '').trim();
    const gapEn = String(gapsEn[i] || '').trim();
    const gapAr = String(gapsAr[i] || '').trim();
    const sourceId = String(sources[i] || '').trim();
    if (!value && !gapEn) errors.push(`Spec "${labelEn}" needs a value or a reason it is missing.`);
    if (value && !sourceId) errors.push(`Spec "${labelEn}" has a value but no source.`);
    if (sourceId && !db.prepare('SELECT 1 FROM sources WHERE id = ?').get(sourceId)) {
      errors.push(`Spec "${labelEn}" points at unknown source "${sourceId}".`);
    }
    specs.push({
      key: String(keys[i] || '').trim(), label_en: labelEn,
      label_ar: String(labelsAr[i] || '').trim() || labelEn,
      value: value || null, source_id: sourceId || null,
      gap_en: gapEn || null, gap_ar: gapAr || null,
    });
  }
  if (specs.length === 0) errors.push('A part needs at least one spec row.');

  const sourceIds = [...new Set(specs.map((s) => s.source_id).filter(Boolean))];
  return {
    errors,
    part: {
      id: body.id ? Number(body.id) : undefined,
      slug, category,
      manufacturer: String(body.manufacturer || '').trim(),
      part_number: String(body.part_number || '').trim(),
      name_en: nameEn,
      name_ar: String(body.name_ar || '').trim(),
      summary_en: String(body.summary_en || '').trim(),
      summary_ar: String(body.summary_ar || '').trim(),
      notes_en: String(body.notes_en || '').trim(),
      notes_ar: String(body.notes_ar || '').trim(),
      voltages: parseNumberList(body.voltages),
      interfaces: parseInterfaceList(body.interfaces),
      specs, sourceIds,
    },
  };
}

function specRowsForCompare(parts) {
  const rows = new Map();
  for (const p of parts) {
    for (const s of p.specs) {
      const key = s.key || repo.slugify(s.label_en);
      if (!rows.has(key)) rows.set(key, { key, label_en: s.label_en, label_ar: s.label_ar, cells: {} });
      rows.get(key).cells[p.slug] = s;
    }
  }
  return [...rows.values()];
}

export function createApp(options = {}) {
  const db = options.db || openDb();
  if (options.seed !== false) seedFromFiles(db);

  const app = express();
  app.disable('x-powered-by');
  app.set('view engine', 'ejs');
  app.set('views', path.join(process.cwd(), 'src/views'));
  app.use(securityHeaders());
  app.use(cookieParser());
  app.use(express.urlencoded({ extended: false, limit: '512kb' }));
  app.use('/static', express.static(path.join(process.cwd(), 'src/public'), { maxAge: process.env.NODE_ENV === 'production' ? '30d' : 0 }));
  app.use(sessionMiddleware(db));

  // Visitors without a session still need a CSRF token for the login form:
  // double-submit cookie, HttpOnly, compared server-side on POST.
  app.use((req, res, next) => {
    if (!req.csrf) {
      let token = req.cookies?.pb_csrf;
      if (!token) {
        token = randomToken();
        res.cookie('pb_csrf', token, {
          httpOnly: true, sameSite: 'lax', path: '/', maxAge: 7 * 864e5,
          secure: process.env.NODE_ENV === 'production',
        });
      }
      req.csrf = token;
      res.locals.csrf = token;
    }
    next();
  });

  app.get('/healthz', (req, res) => res.json({ ok: true, parts: repo.stats(db).parts }));

  // Service worker at the root so its scope covers the whole app.
  app.get('/sw.js', (req, res) => {
    res.setHeader('Service-Worker-Allowed', '/');
    res.type('application/javascript');
    res.sendFile(path.join(process.cwd(), 'src/public/sw.js'));
  });

  app.get('/api/parts', (req, res) => {
    const locale = LOCALES.includes(String(req.query.locale)) ? String(req.query.locale) : DEFAULT_LOCALE;
    const rows = repo.listParts(db, {
      q: String(req.query.q || '').slice(0, 80),
      category: String(req.query.cat || ''),
      voltage: String(req.query.v || ''),
      iface: String(req.query.iface || ''),
      sort: String(req.query.sort || 'name'),
    });
    res.json({
      count: rows.length,
      parts: rows.map((p) => ({
        slug: p.slug,
        name: locale === 'ar' && p.name_ar ? p.name_ar : p.name_en,
        partNumber: p.part_number,
        manufacturer: p.manufacturer,
        category: p.category,
        categoryLabel: categoryLabel(p.category, locale),
        voltages: p.voltages ? p.voltages.split(',').map(Number) : [],
        interfaces: p.interfaces ? p.interfaces.split('|') : [],
        summary: locale === 'ar' && p.summary_ar ? p.summary_ar : p.summary_en,
        href: `/${locale}/parts/${p.slug}`,
      })),
    });
  });

  // Root: send the visitor to their remembered language.
  app.get('/', (req, res) => {
    const cookie = String(req.headers.cookie || '').match(/pb_locale=(en|ar)/);
    const acceptsArabic = String(req.headers['accept-language'] || '').startsWith('ar');
    const lang = cookie ? cookie[1] : acceptsArabic ? 'ar' : DEFAULT_LOCALE;
    res.redirect(302, `/${lang}/`);
  });

  const localeRouter = (locale) => {
    const r = express.Router();
    r.use((req, res, next) => {
      res.locals.locale = locale;
      res.locals.dir = dirFor(locale);
      res.locals.t = (k, v) => t(locale, k, v);
      res.locals.categories = CATEGORIES;
      res.locals.interfaces = INTERFACES;
      res.locals.voltages = VOLTAGES;
      res.locals.kinds = KINDS;
      res.locals.catLabel = (id) => categoryLabel(id, locale);
      res.locals.u = (p) => `/${locale}${p}`;
      res.locals.currentPath = req.path;
      res.locals.altLocale = locale === 'en' ? 'ar' : 'en';
      res.locals.queryWithout = (patch) => {
        const sp = new URLSearchParams(req.query);
        for (const [k, v] of Object.entries(patch)) {
          if (v === null || v === '') sp.delete(k); else sp.set(k, String(v));
        }
        return sp.toString();
      };
      res.locals.altHref = `/${res.locals.altLocale}${req.originalUrl.replace(/^\/(en|ar)/, '')}`;
      res.locals.stats = repo.stats(db);
      res.cookie?.('pb_locale', locale, { maxAge: 31536000000, sameSite: 'lax', path: '/' });
      next();
    });
    r.use(requireCsrf());

    r.get('/', (req, res) => {
      const q = {
        q: String(req.query.q || '').slice(0, 80),
        category: String(req.query.cat || ''),
        voltage: String(req.query.v || ''),
        iface: String(req.query.iface || ''),
        sort: String(req.query.sort || 'name'),
      };
      const parts = repo.listParts(db, q);
      res.render('index', { title: res.locals.t('catalog.title'), parts, q, counts: repo.categoryCounts(db), ifaceCounts: repo.interfaceCounts(db) });
    });

    r.get('/parts/:slug', (req, res, next) => {
      const part = repo.getPart(db, req.params.slug);
      if (!part) return next();
      res.render('part', { title: part[locale === 'ar' && part.name_ar ? 'name_ar' : 'name_en'], part });
    });

    r.get('/drivers', (req, res) => {
      const boards = repo.listParts(db, { sort: 'name' }).map((row) => repo.getPart(db, row.slug)).filter(Boolean);
      const pick = (part, key) => (part.specs.find((sp) => sp.key === key) || null);
      const rows = boards.map((part) => {
        const page = pick(part, 'driver_page');
        return {
          part,
          page,
          win11: pick(part, 'driver_win11'),
          win10: pick(part, 'driver_win10'),
          socket: pick(part, 'socket'),
        };
      });
      res.render('drivers', { title: res.locals.t('nav.drivers'), rows });
    });

    r.get('/cpus', (req, res) => {
      const boards = repo.listParts(db, { sort: 'name' }).map((row) => repo.getPart(db, row.slug)).filter(Boolean);
      const sockets = new Map();
      for (const part of boards) {
        const socket = part.specs.find((sp) => sp.key === 'socket');
        const cpus = part.specs.find((sp) => sp.key === 'cpu_support');
        if (!socket || !socket.value) continue;
        const entry = sockets.get(socket.value) || { socket, families: new Map(), boards: [] };
        if (cpus && cpus.value) entry.families.set(cpus.value, cpus);
        entry.boards.push(part);
        sockets.set(socket.value, entry);
      }
      res.render('cpus', { title: res.locals.t('nav.cpus'), sockets: [...sockets.entries()].map(([name, v]) => ({ name, ...v })) });
    });

    r.get('/compare', (req, res) => {
      const slugs = String(req.query.parts || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 3);
      const parts = slugs.map((s) => repo.getPart(db, s)).filter(Boolean);
      res.render('compare', { title: res.locals.t('compare.title'), parts, rows: specRowsForCompare(parts), slugs });
    });

    r.get('/login', (req, res) => {
      if (req.user) return res.redirect(`/${locale}/admin`);
      res.render('login', { title: res.locals.t('login.title'), error: null });
    });

    r.post('/login', async (req, res) => {
      const email = String(req.body.email || '').trim().toLowerCase();
      const password = String(req.body.password || '');
      const key = `${req.ip}|${email}`;
      const now = Date.now();
      const rec = loginAttempts.get(key) || { count: 0, first: now };
      if (now - rec.first > 15 * 60 * 1000) { rec.count = 0; rec.first = now; }
      if (rec.count >= 8) {
        return res.status(429).render('login', { title: res.locals.t('login.title'), error: res.locals.t('login.rate') });
      }
      const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
      const ok = user ? await verifyPassword(user.password_hash, password) : false;
      if (!ok) {
        rec.count += 1;
        loginAttempts.set(key, rec);
        return res.status(401).render('login', { title: res.locals.t('login.title'), error: res.locals.t('login.error') });
      }
      loginAttempts.delete(key);
      const s = createSession(db, user.id, req.headers['user-agent']);
      res.cookie(SESSION_COOKIE, s.token, sessionCookieOptions());
      const next = String(req.query.next || '');
      res.redirect(303, next.startsWith(`/${locale}/`) ? next : `/${locale}/admin`);
    });

    r.post('/logout', (req, res) => {
      destroySession(db, req.cookies?.[SESSION_COOKIE]);
      res.clearCookie(SESSION_COOKIE, { path: '/' });
      res.redirect(303, `/${locale}/`);
    });

    r.get('/admin', requireRole('owner', 'admin'), (req, res) => {
      const parts = repo.listParts(db, {});
      res.render('admin/list', { title: res.locals.t('admin.title'), parts, notice: String(req.query.notice || '') });
    });

    r.get('/admin/users', requireRole('owner'), (req, res) => {
      res.render('admin/users', { title: res.locals.t('admin.users'), users: repo.listUsers(db) });
    });

    const blankPart = () => ({
      slug: '', category: 'dev-boards', manufacturer: '', part_number: '',
      name_en: '', name_ar: '', summary_en: '', summary_ar: '', notes_en: '', notes_ar: '',
      voltages: [], interfaces: [], specs: [{ key: '', label_en: '', label_ar: '', value: '', source_id: '', gap_en: '', gap_ar: '' }],
    });

    r.get('/admin/parts/new', requireRole('owner', 'admin'), (req, res) => {
      res.render('admin/form', { title: res.locals.t('admin.new'), part: blankPart(), isNew: true, errors: [], sources: repo.listSources(db), pageScript: '/static/js/admin.js' });
    });

    r.get('/admin/parts/:slug/edit', requireRole('owner', 'admin'), (req, res, next) => {
      const part = repo.getPart(db, req.params.slug);
      if (!part) return next();
      part.voltages = part.voltages ? part.voltages.split(',').map(Number) : [];
      part.interfaces = part.interfaces ? part.interfaces.split('|') : [];
      res.render('admin/form', { title: `${res.locals.t('admin.edit')}: ${part.name_en}`, part, isNew: false, errors: [], sources: repo.listSources(db), pageScript: '/static/js/admin.js' });
    });

    r.post('/admin/parts', requireRole('owner', 'admin'), (req, res) => {
      const { part, errors } = readPartForm(req.body, db);
      if (db.prepare('SELECT 1 FROM parts WHERE slug = ?').get(part.slug)) errors.push('That slug is already used.');
      if (errors.length) {
        return res.status(400).render('admin/form', { title: res.locals.t('admin.new'), part: { ...part, specs: part.specs.length ? part.specs : blankPart().specs }, isNew: true, errors, sources: repo.listSources(db), pageScript: '/static/js/admin.js' });
      }
      repo.createPart(db, part);
      res.redirect(303, `/${locale}/admin?notice=created`);
    });

    r.post('/admin/parts/:slug', requireRole('owner', 'admin'), (req, res, next) => {
      const existing = repo.getPart(db, req.params.slug);
      if (!existing) return next();
      const { part, errors } = readPartForm({ ...req.body, id: String(existing.id) }, db);
      const clash = db.prepare('SELECT 1 FROM parts WHERE slug = ? AND id <> ?').get(part.slug, existing.id);
      if (clash) errors.push('That slug is already used.');
      if (errors.length) {
        return res.status(400).render('admin/form', { title: `${res.locals.t('admin.edit')}: ${existing.name_en}`, part: { ...part, id: existing.id, specs: part.specs.length ? part.specs : blankPart().specs }, isNew: false, errors, sources: repo.listSources(db), pageScript: '/static/js/admin.js' });
      }
      repo.updatePart(db, part);
      res.redirect(303, `/${locale}/admin/parts/${part.slug}/edit?notice=saved`);
    });

    r.post('/admin/parts/:slug/delete', requireRole('owner', 'admin'), (req, res, next) => {
      const existing = repo.getPart(db, req.params.slug);
      if (!existing) return next();
      repo.deletePart(db, existing.id);
      res.redirect(303, `/${locale}/admin?notice=deleted`);
    });

    r.post('/admin/parts/:slug/sources', requireRole('owner', 'admin'), (req, res, next) => {
      const existing = repo.getPart(db, req.params.slug);
      if (!existing) return next();
      const s = {
        id: repo.slugify(req.body.source_id || req.body.title || ''),
        title: String(req.body.title || '').trim(),
        publisher: String(req.body.publisher || '').trim(),
        url: String(req.body.url || '').trim(),
        kind: KINDS.includes(req.body.kind) ? req.body.kind : 'datasheet',
        accessed: String(req.body.accessed || new Date().toISOString().slice(0, 10)),
      };
      if (!s.id || !s.title || !/^https?:\/\//.test(s.url)) {
        return res.status(400).render('admin/form', {
          title: `${res.locals.t('admin.edit')}: ${existing.name_en}`,
          part: { ...existing, voltages: existing.voltages ? existing.voltages.split(',').map(Number) : [], interfaces: existing.interfaces ? existing.interfaces.split('|') : [] },
          isNew: false, errors: ['A source needs an id, a title and a full URL.'], sources: repo.listSources(db), pageScript: '/static/js/admin.js',
        });
      }
      repo.upsertSource(db, s);
      db.prepare('INSERT OR IGNORE INTO part_sources (part_id, source_id, position) VALUES (?,?,?)')
        .run(existing.id, s.id, existing.sources.length);
      res.redirect(303, `/${locale}/admin/parts/${existing.slug}/edit?notice=saved`);
    });

    return r;
  };

  function baseLocals(locale, req) {
    const altLocale = locale === 'en' ? 'ar' : 'en';
    return {
      locale,
      dir: dirFor(locale),
      t: (k, v) => t(locale, k, v),
      u: (p) => `/${locale}${p}`,
      categories: CATEGORIES,
      interfaces: INTERFACES,
      voltages: VOLTAGES,
      kinds: KINDS,
      catLabel: (id) => categoryLabel(id, locale),
      altLocale,
      altHref: `/${altLocale}${req.originalUrl.replace(/^\/(en|ar)/, '')}`,
      currentPath: req.path,
      stats: repo.stats(db),
      user: req.user,
      csrf: req.csrf,
    };
  }

  app.use('/en', localeRouter('en'));
  app.use('/ar', localeRouter('ar'));

  app.use((req, res) => {
    const locale = req.path.startsWith('/ar') ? 'ar' : 'en';
    res.status(404).render('error', { ...baseLocals(locale, req), status: 404, message: t(locale, 'error.404'), title: t(locale, 'error.404') });
  });

  app.use((err, req, res, next) => {
    console.error(err);
    const locale = res.locals.locale || 'en';
    res.status(500).render('error', { ...baseLocals(locale, req), status: 500, message: t(locale, 'error.500'), title: t(locale, 'error.500') });
  });

  app.locals.db = db;
  return app;
}
