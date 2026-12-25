import { hashPassword, passwordProblem } from './auth.js';

/**
 * Creates the first owner account from OWNER_EMAIL / OWNER_PASSWORD.
 * No password ever lives in the repository: if the variables are absent and no
 * user exists yet, the server starts read-only and says so.
 */
export async function ensureOwnerFromEnv(db) {
  const email = String(process.env.OWNER_EMAIL || '').trim().toLowerCase();
  const password = process.env.OWNER_PASSWORD || '';
  const users = db.prepare('SELECT count(*) AS n FROM users').get().n;

  if (!email || !password) {
    if (users === 0) {
      console.warn('No accounts yet. Set OWNER_EMAIL and OWNER_PASSWORD (or run `npm run create-owner`) to create the owner.');
    }
    return null;
  }
  const problem = passwordProblem(password);
  if (problem) throw new Error(`OWNER_PASSWORD rejected: ${problem}`);

  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  const hash = await hashPassword(password);
  if (existing) {
    db.prepare("UPDATE users SET password_hash = ?, role = 'owner', updated_at = datetime('now') WHERE id = ?").run(hash, existing.id);
    return email;
  }
  db.prepare("INSERT INTO users (email, password_hash, role) VALUES (?,?,'owner')").run(email, hash);
  return email;
}
