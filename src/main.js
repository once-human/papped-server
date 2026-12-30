import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { papped } from './app.js';

const env = process.env, dir = env.PAPPED_DATA ?? fileURLToPath(new URL('../data', import.meta.url));
mkdirSync(dir, { recursive: true });
/** Made once and kept beside the database. Without it nobody's number can be matched again, so back it up. */
const key = join(dir, 'secret.key');
if (!existsSync(key)) writeFileSync(key, randomBytes(32).toString('base64url'), { mode: 0o600 });
const app = papped({
  dir, secret: readFileSync(key, 'utf8').trim(), room: Number(env.PAPPED_ROOM_GB ?? 5) * 1e9, proxied: env.PAPPED_PROXIED === '1',
  number: env.PAPPED_NUMBER, hook: env.PAPPED_HOOK_KEY, open: env.PAPPED_OPEN === '1',
});
app.server.listen(Number(env.PORT ?? 4870), env.HOST ?? '127.0.0.1', () => console.log('Papped is up'));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => app.close().then(() => process.exit(0)));
