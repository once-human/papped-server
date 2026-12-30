import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { papped } from './app.js';

const dir = process.env.PAPPED_DATA ?? fileURLToPath(new URL('../data', import.meta.url));
mkdirSync(dir, { recursive: true });
const port = Number(process.env.PORT ?? 4870), room = Number(process.env.PAPPED_ROOM_GB ?? 5) * 1e9;
const app = papped({ dir, room, proxied: process.env.PAPPED_PROXIED === '1' });
app.server.listen(port, process.env.HOST ?? '127.0.0.1', () => console.log(`Papped is up on port ${port}`));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => app.close().then(() => process.exit(0)));
