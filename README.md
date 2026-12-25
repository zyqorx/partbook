# Partbook

A catalog of electronics components and development boards for makers, built so that every number on a part page can be traced back to a datasheet, a vendor's own page, or a distributor listing. Where a spec could not be confirmed, the page says so instead of guessing.

It is a small full-stack Node application: Express, SQLite, server-rendered pages, an English/Arabic interface with a proper RTL layout, and an owner/admin area for adding and editing parts.

- 28 parts across dev boards, modules, sensors, displays and passives
- 174 spec rows, of which 155 carry a source and 19 are explicitly marked as missing with the reason
- 33 recorded sources (datasheets, vendor pages, distributor listings)
- Live search, filters by category, voltage and interface, and a side-by-side comparison of up to three parts
- Dark mode, keyboard-first search (`/`), and layouts checked at 1440 px and 390 px in both languages

## Running it

Requires Node.js 20 or newer (developed on 22).

```bash
npm install
cp .env.example .env          # then edit it, see below
npm start                     # http://localhost:3000
```

Environment variables:

| Variable | Meaning |
| --- | --- |
| `PORT` | HTTP port, default `3000` |
| `DATABASE_PATH` | SQLite file, default `data/partbook.db` |
| `OWNER_EMAIL` | Email for the owner account |
| `OWNER_PASSWORD` | Password for the owner account, 12 characters minimum |
| `NODE_ENV` | Set to `production` to mark session cookies `Secure` behind HTTPS |

### The owner account

There are no credentials in this repository and there is no default password. On first start the server reads `OWNER_EMAIL` and `OWNER_PASSWORD`, hashes the password with argon2id, and stores only the hash. If those variables are missing and no account exists yet, the site runs read-only and logs a warning telling you what to set.

To set the password yourself on the terminal instead of an environment variable:

```bash
OWNER_EMAIL=you@example.com npm run create-owner
# prompts for the password without echoing it to the shell history
```

Running it again with the same email resets that account's password and keeps the `owner` role. Additional admins can be inserted directly:

```sql
INSERT INTO users (email, password_hash, role) VALUES ('helper@example.com', '<argon2id hash>', 'admin');
```

There is no signup form on purpose.

## How the data is structured

The curated dataset lives in `data/parts/*.json`, one file per part. On an empty database the server loads them into SQLite (`data/partbook.db`, git-ignored). After that the database is the live copy and the admin area edits it.

Each part file looks like this:

```json
{
  "slug": "arduino-uno-r3",
  "category": "dev-boards",
  "manufacturer": "Arduino",
  "partNumber": "A000066",
  "name": { "en": "Arduino Uno Rev3", "ar": "أردوينو أونو Rev3" },
  "summary": { "en": "…", "ar": "…" },
  "notes": { "en": "…", "ar": "…" },
  "filters": { "voltages": [5], "interfaces": ["USB", "UART", "I2C", "SPI"] },
  "sources": [
    {
      "id": "arduino-uno-specs",
      "title": "UNO R3 tech specs",
      "publisher": "Arduino",
      "url": "https://…",
      "kind": "vendor",
      "accessed": "2026-12-24"
    }
  ],
  "specs": [
    {
      "key": "supply_voltage",
      "label_en": "Supply voltage",
      "label_ar": "جهد التغذية",
      "value": "5 V I/O; 7-12 V nominal on VIN",
      "source": "arduino-uno-specs"
    },
    {
      "key": "current_draw",
      "label_en": "Current draw",
      "label_ar": "التيار المسحوب",
      "value": null,
      "gap_en": "Arduino publishes no board-level figure.",
      "gap_ar": "لا تنشر Arduino رقمًا للوحة ككل."
    }
  ]
}
```

The rules the data has to follow:

1. **A value needs a source.** Every spec row with a `value` must name a `source` id that exists in the same file. `npm run validate` fails the build otherwise.
2. **A missing value needs a reason.** A row with no value carries `gap_en` and `gap_ar` explaining what was missing and where it was looked for. The UI shows these as "Not verified", never as a blank or a zero.
3. **Sources are typed.** `kind` is one of `datasheet`, `vendor` or `distributor`, and every source carries the date it was read, so a reader can tell how stale it might be.
4. **Two languages, both required.** Names, summaries, notes and every spec label exist in English and Arabic. Numbers, units and interface names stay in Latin script, which is how they are written in Arabic technical work.

`npm run validate` checks all of the above plus slug/filename agreement, duplicate ids, HTTPS-only URLs and category/interface values.

## Adding or editing a part

**Through the site.** Sign in, open `/en/admin`, then "New part" or "Edit". The form covers identity, both languages, the filter values, and a repeatable list of spec rows. A spec row with a value and no source is rejected by the server, not just by the form: the same rule that governs the JSON governs the database.

Sources are added from the edit page's sidebar and then attached to spec rows by id.

**Through the files.** Add or edit a JSON file in `data/parts/`, delete `data/partbook.db`, and restart. Seeding only runs on an empty database, so an existing DB is never silently overwritten.

## Interface languages

`/en/...` and `/ar/...` are the same routes with a different locale; `/` redirects using a cookie and the `Accept-Language` header. Arabic pages set `dir="rtl"` and use logical CSS properties (`margin-inline`, `inset-inline`), so the layout mirrors instead of being patched per side. UI strings live in `src/i18n.js`; content strings live in the database.

## Project layout

```
data/parts/*.json        curated dataset, one file per part
scripts/validate-data.mjs  dataset rules, run in CI
scripts/create-owner.mjs   owner account from the environment or a prompt
src/app.js               Express app: routes, form parsing, validation
src/db.js                schema and seeding
src/repo.js              queries
src/auth.js              argon2id hashing, sessions, CSRF, role checks
src/i18n.js              UI strings and category names
src/views/               EJS templates (catalog, part, compare, login, admin)
src/public/              CSS, client JS, self-hosted IBM Plex fonts
test/app.test.js         end-to-end tests against a temp database
```

## Tests

```bash
npm test          # node --test, uses a throwaway SQLite file
npm run validate  # dataset rules
```

The tests cover search and filters, the Arabic/RTL render, the login flow, role checks (a plain admin cannot open the owner-only user list), CSRF rejection, the "value without a source" rejection, and the comparison page.

## Security notes

- Passwords: argon2id (19 MiB, 2 passes, 1 lane), never logged, never stored in plain text.
- Sessions: random 32-byte tokens in an HttpOnly, SameSite=Lax cookie; the server stores only a SHA-256 of the token; 7-day expiry, refreshed on use, deleted on sign-out.
- Every state-changing route requires a CSRF token tied to the session (double-submit cookie for anonymous visitors, so the login form works too).
- Admin routes require a session and the `owner` or `admin` role; the user list is owner-only.
- Login attempts are limited to 8 per 15 minutes per IP+email pair (in memory).
- A strict Content-Security-Policy, `X-Content-Type-Options`, `X-Frame-Options: DENY` and a same-origin referrer policy are set on every response. There is no inline script or inline style anywhere.

## Deployment

This is a server application with a database, so GitHub Pages (static only) cannot host it. Run it anywhere Node runs: a VPS, Fly.io, Railway, Render, or a container. Set `NODE_ENV=production` behind HTTPS so the session cookie is marked `Secure`, keep `data/` on a persistent volume, and put a reverse proxy in front if you want TLS termination.

The original brief asked for a static site deployable to GitHub Pages; the sign-in and editing requirement replaced that. Nothing here is deployed or published.

## Limitations, stated plainly

- **Coverage.** 28 parts is a starting shelf, not a catalog of everything. Popular parts are missing: no ESP32-S3, no STM32 board, no stepper driver, no logic-level MOSFETs.
- **19 specs are missing**, each with the reason recorded on the page. Current draw is the most common gap: most board vendors simply do not publish it, and inventing a number would defeat the point.
- **Module-level specs are the weak spot.** A "buck converter module" from an unknown seller has no manufacturer datasheet. Where the exact board matters I used a documented module (Pololu, Adafruit, DFRobot) rather than a generic clone. The Songle relay record covers the relay itself, not the breakout board around it, because those boards vary by seller.
- **Search is `LIKE`-based**, a linear scan. That is fine at 28 rows and will not be at 5,000; SQLite FTS5 is the next step.
- **No password reset, no email verification, no 2FA.** Accounts are made from the command line by whoever runs the server.
- **Rate limiting is in memory**, so it resets on restart and is per-process.
- **No audit trail** beyond `updated_at` and a fixed `updated_by` marker; it does not record which admin changed what.
- **Single process, single SQLite file.** No read replicas, no horizontal scaling. Backups are a file copy.
- **Arabic copy is mine.** It is careful MSA written by an engineer, not by a professional translator; a native technical reviewer should read it before this goes public.
- **No part photos**, no footprints, no CAD files, no stock or pricing.
- **Sources were read on 2026-12-24.** Vendor pages move and datasheets get revisions; the `accessed` date is there so a reader knows what they are checking against.
- **The comparison view** lines up specs by key, so a spec that exists on one part and not another shows a dash. It does not try to normalise units.

## License

MIT, see `LICENSE`. Fonts are IBM Plex (SIL Open Font License 1.1), self-hosted from `src/public/fonts/`.
