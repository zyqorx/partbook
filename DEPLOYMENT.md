# Deploying on Vercel

The app runs as a single Node function, `server.vercel.js`, routed by `vercel.json`.

Required environment variable:

- `DATABASE_PATH=/tmp/partbook.db`

Vercel's filesystem is read-only apart from `/tmp`, so the SQLite database is created there on each cold start and seeded from `data/parts/*.json`. Browsing the catalogue works; edits made in the admin area do not survive an instance recycling.

No owner account is created unless `OWNER_EMAIL` and `OWNER_PASSWORD` are set, so the deployed site runs read-only.

## Node version

Set the project's Node.js version to 22.x in Vercel's Build and Deployment settings. `better-sqlite3` 11.x has no prebuilt binary for Node 24 or newer, so the build falls back to compiling from source and fails.
