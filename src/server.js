import { createApp } from './app.js';
import { openDb } from './db.js';
import { ensureOwnerFromEnv } from './owner.js';

const port = Number(process.env.PORT || 3000);
const db = openDb();
const app = createApp({ db });

ensureOwnerFromEnv(db)
  .then((created) => {
    if (created) console.log(`owner account ready: ${created}`);
    app.listen(port, () => {
      console.log(`partbook listening on http://localhost:${port}`);
    });
  })
  .catch((err) => {
    console.error('failed to prepare the owner account:', err.message);
    process.exit(1);
  });
