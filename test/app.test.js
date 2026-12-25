import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { hashPassword } from '../src/auth.js';

const OWNER = { email: 'owner@example.test', password: 'a-long-enough-test-password' };
const ADMIN = { email: 'admin@example.test', password: 'another-long-test-password' };

function makeJar() {
  const cookies = new Map();
  return {
    header: () => [...cookies].map(([k, v]) => `${k}=${v}`).join('; '),
    absorb(res) {
      for (const raw of res.headers.getSetCookie?.() ?? []) {
        const pair = raw.split(';')[0];
        const i = pair.indexOf('=');
        if (i > 0) cookies.set(pair.slice(0, i), pair.slice(i + 1));
      }
    },
  };
}

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'partbook-test-'));
  const db = openDb(path.join(dir, 'test.db'));
  db.prepare("INSERT INTO users (email, password_hash, role) VALUES (?,?,'owner')").run(OWNER.email, await hashPassword(OWNER.password));
  db.prepare("INSERT INTO users (email, password_hash, role) VALUES (?,?,'admin')").run(ADMIN.email, await hashPassword(ADMIN.password));
  const app = createApp({ db });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { db, server, base, close: () => new Promise((r) => server.close(r)) };
}

async function get(base, jar, p) {
  const res = await fetch(base + p, { headers: { cookie: jar.header() }, redirect: 'manual' });
  jar.absorb(res);
  return res;
}

const csrfCache = new WeakMap();
function csrfFrom(jar) {
  return csrfCache.get(jar) ?? '';
}

async function post(base, jar, p, body, { withCsrf = true } = {}) {
  const params = new URLSearchParams(body);
  if (withCsrf) params.set('_csrf', csrfFrom(jar));
  const res = await fetch(base + p, {
    method: 'POST',
    headers: { cookie: jar.header(), 'content-type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
    redirect: 'manual',
  });
  jar.absorb(res);
  return res;
}

async function primeCsrf(base, jar, p = '/en/login') {
  const res = await get(base, jar, p);
  const html = await res.text();
  const m = html.match(/name="_csrf" value="([^"]+)"/);
  csrfCache.set(jar, m ? m[1] : '');
  return html;
}

test('catalogue, search and filters', async (t) => {
  const app = await boot();
  t.after(app.close);

  const jar = makeJar();
  const home = await get(app.base, jar, '/en/');
  assert.equal(home.status, 200);
  const html = await home.text();
  assert.match(html, /Arduino Uno Rev3/);
  assert.match(html, /dir="ltr"/);

  const api = await get(app.base, jar, '/api/parts?q=esp32&locale=en');
  const data = await api.json();
  assert.equal(data.count, 2);

  const sensors = await (await get(app.base, jar, '/api/parts?cat=sensors&locale=en')).json();
  assert.equal(sensors.count, 7);
  assert.ok(sensors.parts.every((p) => p.category === 'sensors'));

  const five = await (await get(app.base, jar, '/api/parts?v=5&locale=en')).json();
  assert.ok(five.count > 0);
  assert.ok(five.parts.every((p) => p.voltages.includes(5)));
});

test('arabic pages are RTL and translated', async (t) => {
  const app = await boot();
  t.after(app.close);
  const jar = makeJar();
  const res = await get(app.base, jar, '/ar/parts/dht22-am2302');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /dir="rtl"/);
  assert.match(html, /حساس الحرارة والرطوبة/);
});

test('admin pages require a session, and the login flow works', async (t) => {
  const app = await boot();
  t.after(app.close);
  const jar = makeJar();

  const anon = await get(app.base, jar, '/en/admin');
  assert.equal(anon.status, 302);
  assert.match(anon.headers.get('location'), /\/en\/login$/);

  await primeCsrf(app.base, jar);
  const bad = await post(app.base, jar, '/en/login', { email: OWNER.email, password: 'wrong-password-here' });
  assert.equal(bad.status, 401);

  await primeCsrf(app.base, jar);
  const good = await post(app.base, jar, '/en/login', { email: OWNER.email, password: OWNER.password });
  assert.equal(good.status, 303);
  assert.match(good.headers.get('location'), /\/en\/admin$/);

  const admin = await get(app.base, jar, '/en/admin');
  assert.equal(admin.status, 200);
  assert.match(await admin.text(), /A000066/);
});

test('a plain admin can edit parts but not open the owner-only user list', async (t) => {
  const app = await boot();
  t.after(app.close);
  const jar = makeJar();
  await primeCsrf(app.base, jar);
  await post(app.base, jar, '/en/login', { email: ADMIN.email, password: ADMIN.password });

  const edit = await get(app.base, jar, '/en/admin/parts/arduino-uno-r3/edit');
  assert.equal(edit.status, 200);

  const users = await get(app.base, jar, '/en/admin/users');
  assert.equal(users.status, 403);
});

test('csrf is required on writes', async (t) => {
  const app = await boot();
  t.after(app.close);
  const jar = makeJar();
  await primeCsrf(app.base, jar);
  await post(app.base, jar, '/en/login', { email: OWNER.email, password: OWNER.password });
  const res = await post(app.base, jar, '/en/admin/parts/arduino-uno-r3/delete', {}, { withCsrf: false });
  assert.equal(res.status, 400);
});

test('a spec with a value but no source is rejected; a valid edit is saved', async (t) => {
  const app = await boot();
  t.after(app.close);
  const jar = makeJar();
  await primeCsrf(app.base, jar);
  await post(app.base, jar, '/en/login', { email: OWNER.email, password: OWNER.password });
  await primeCsrf(app.base, jar, '/en/admin/parts/arduino-uno-r3/edit');

  const body = {
    name_en: 'Arduino Uno Rev3',
    name_ar: 'أردوينو أونو Rev3',
    slug: 'arduino-uno-r3',
    category: 'dev-boards',
    manufacturer: 'Arduino',
    part_number: 'A000066',
    summary_en: 'The reference ATmega328P board.',
    summary_ar: 'اللوحة المرجعية.',
    notes_en: 'Keep pins 0 and 1 free while uploading.',
    notes_ar: 'اترك الطرفين ٠ و١ فارغين.',
    voltages: '5',
    interfaces: 'USB,UART,I2C,SPI',
    spec_label_en: 'Supply voltage',
    spec_label_ar: 'جهد التغذية',
    spec_value: '5 V I/O; 7-12 V nominal on VIN',
    spec_source: '',
    spec_gap_en: '',
    spec_gap_ar: '',
    spec_key: 'supply_voltage',
  };

  const unsourced = await post(app.base, jar, '/en/admin/parts/arduino-uno-r3', body);
  assert.equal(unsourced.status, 400);
  assert.match(await unsourced.text(), /has a value but no source/);

  const sourced = await post(app.base, jar, '/en/admin/parts/arduino-uno-r3', { ...body, spec_source: 'arduino-uno-specs' });
  assert.equal(sourced.status, 303);

  const page = await (await get(app.base, jar, '/en/parts/arduino-uno-r3')).text();
  assert.match(page, /Keep pins 0 and 1 free while uploading/);
});

test('comparison page renders two parts side by side', async (t) => {
  const app = await boot();
  t.after(app.close);
  const jar = makeJar();
  const res = await get(app.base, jar, '/en/compare?parts=arduino-uno-r3,raspberry-pi-pico');
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /cmp-table/);
  assert.match(html, /Arduino Uno Rev3/);
  assert.match(html, /Raspberry Pi Pico/);
});
