import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { papped } from './app.js';

const dir = process.env.PAPPED_DATA ?? new URL('../data', import.meta.url).pathname.replaceAll('%20', ' ');
mkdirSync(dir, { recursive: true });

/** Made once, kept beside the database, never printed and never in git. */
function key(name) {
  const f = join(dir, `${name}.key`);
  if (!existsSync(f)) writeFileSync(f, randomBytes(32).toString('base64url'), { mode: 0o600 });
  return readFileSync(f, 'utf8').trim();
}

const dev = process.env.PAPPED_DEV === '1', port = Number(process.env.PORT ?? 4870);
const app = papped({ dir, secret: key('secret'), admin: key('desk'), dev });
app.server.listen(port, () => {
  console.log(`Papped is up at http://${hostname()}:${port}`);
  if (dev) console.log('Test mode: sign-in codes are shown in the app instead of texted. Never run it like this in public.');
});
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => app.close().then(() => process.exit(0)));
