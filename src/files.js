import { readFile, readdir, rename, rm, stat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { Refusal } from './http.js';

/** How much of the disk is spoken for. Claimed before anything slow happens, so many uploads at once can't all squeeze in. */
export class Disk {
  constructor(room, used) { this.room = room; this.used = used; }
  claim(n) { if (this.used + n > this.room) throw new Refusal(507, 'No room left'); this.used += n; }
  free(n) { this.used -= n; }
}

/** Bytes on disk, named by an id we made. */
export class Files {
  constructor(dir) { this.dir = join(dir, 'files'); }
  async write(id, bytes) {
    const t = join(this.dir, `${id}.part`), f = await open(t, 'w', 0o600);
    try { await f.writeFile(bytes); await f.sync(); } finally { await f.close(); }
    await rename(t, join(this.dir, id));
  }
  read(id) { return readFile(join(this.dir, id)); }
  erase(id) { return rm(join(this.dir, id), { force: true }); }
  /** Removes files nothing points to. An hour's grace, so an upload in progress is left alone. */
  async strays(known) {
    for (const f of await readdir(this.dir)) {
      if (known.has(f)) continue;
      const s = await stat(join(this.dir, f)).catch(() => null);
      if (s && Date.now() - s.mtimeMs > 3_600_000) await this.erase(f);
    }
  }
}
