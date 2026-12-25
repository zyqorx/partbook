#!/usr/bin/env node
/**
 * Creates or updates the owner account from OWNER_EMAIL and OWNER_PASSWORD.
 * The password is hashed with argon2id and never written anywhere else.
 *
 *   OWNER_EMAIL=you@example.com OWNER_PASSWORD='a long passphrase' npm run create-owner
 *
 * With no OWNER_PASSWORD in the environment, it prompts on the terminal.
 */
import readline from 'node:readline/promises';
import { openDb } from '../src/db.js';
import { hashPassword, passwordProblem } from '../src/auth.js';

async function main() {
  const db = openDb();

  let email = String(process.env.OWNER_EMAIL || '').trim().toLowerCase();
  let password = process.env.OWNER_PASSWORD || '';

  if (!email || !password) {
    if (!process.stdin.isTTY) {
      console.error('Set OWNER_EMAIL and OWNER_PASSWORD, or run this on a terminal so it can prompt.');
      process.exit(1);
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    if (!email) email = (await rl.question('Owner email: ')).trim().toLowerCase();
    if (!password) password = await rl.question('Owner password (12+ characters): ');
    rl.close();
  }

  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    console.error('That does not look like an email address.');
    process.exit(1);
  }
  const problem = passwordProblem(password);
  if (problem) {
    console.error(problem);
    process.exit(1);
  }

  const hash = await hashPassword(password);
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) {
    db.prepare("UPDATE users SET password_hash = ?, role = 'owner', updated_at = datetime('now') WHERE id = ?").run(hash, existing.id);
    console.log(`Updated the owner account: ${email}`);
  } else {
    db.prepare("INSERT INTO users (email, password_hash, role) VALUES (?,?,'owner')").run(email, hash);
    console.log(`Created the owner account: ${email}`);
  }
  db.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
