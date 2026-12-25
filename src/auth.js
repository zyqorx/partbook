import argon2 from 'argon2';
import crypto from 'node:crypto';

export const SESSION_COOKIE = 'pb_session';
const SESSION_DAYS = 7;
// OWASP's argon2id baseline: 19 MiB, 2 passes, 1 lane.
const ARGON = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 };

export function hashPassword(password) {
  return argon2.hash(password, ARGON);
}

export async function verifyPassword(hash, password) {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

export function passwordProblem(password) {
  if (typeof password !== 'string' || password.length < 12) return 'Password must be at least 12 characters.';
  if (password.length > 200) return 'Password is too long.';
  return null;
}

export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const randomToken = () => crypto.randomBytes(32).toString('base64url');

export function createSession(db, userId, userAgent = '') {
  const token = randomToken();
  const csrf = randomToken();
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  db.prepare('INSERT INTO sessions (id, user_id, csrf_token, expires_at, user_agent) VALUES (?,?,?,?,?)')
    .run(sha256(token), userId, csrf, expires, String(userAgent).slice(0, 200));
  return { token, csrf, expires };
}

/** Returns {user, csrf} for a live session, refreshing expiry, or null. */
export function loadSession(db, token) {
  if (!token) return null;
  const row = db.prepare(`SELECT s.id AS sid, s.csrf_token, s.expires_at, u.id, u.email, u.role, u.locale
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`).get(sha256(token));
  if (!row) return null;
  if (new Date(row.expires_at) < new Date()) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(row.sid);
    return null;
  }
  const left = (new Date(row.expires_at) - Date.now()) / 864e5;
  if (left < 3) {
    db.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?')
      .run(new Date(Date.now() + SESSION_DAYS * 864e5).toISOString(), row.sid);
  }
  return { user: { id: row.id, email: row.email, role: row.role, locale: row.locale }, csrf: row.csrf_token, sid: row.sid };
}

export function destroySession(db, token) {
  if (token) db.prepare('DELETE FROM sessions WHERE id = ?').run(sha256(token));
}

export function sessionCookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: SESSION_DAYS * 864e5,
  };
}

export function safeEqual(a, b) {
  const ba = Buffer.from(String(a ?? ''), 'utf8');
  const bb = Buffer.from(String(b ?? ''), 'utf8');
  if (ba.length !== bb.length || ba.length === 0) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/** Attaches req.user / res.locals.user from the session cookie. */
export function sessionMiddleware(db) {
  return (req, res, next) => {
    const token = req.cookies?.[SESSION_COOKIE];
    const s = loadSession(db, token);
    req.user = s?.user ?? null;
    req.csrf = s?.csrf ?? null;
    res.locals.user = req.user;
    res.locals.csrf = req.csrf;
    next();
  };
}

export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.redirect(`/${res.locals.locale}/login`);
    if (!roles.includes(req.user.role)) {
      const msg = res.locals.t('error.forbidden');
      return res.status(403).render('error', { status: 403, title: msg, message: msg });
    }
    next();
  };
}

export function requireCsrf() {
  return (req, res, next) => {
    if (req.method !== 'POST') return next();
    if (!safeEqual(req.body?._csrf, req.csrf)) {
      const msg = res.locals.t('error.csrf');
      return res.status(400).render('error', { status: 400, title: msg, message: msg });
    }
    next();
  };
}
