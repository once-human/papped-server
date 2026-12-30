import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Bytes on disk, named by an id we made or checked. */
export class Files {
  constructor(dir) { this.dir = join(dir, 'files'); }
  async write(id, bytes) {
    const t = join(this.dir, `${id}.part`);
    await writeFile(t, bytes, { mode: 0o600 }); await rename(t, join(this.dir, id));
  }
  read(id) { return readFile(join(this.dir, id)); }
  erase(id) { return rm(join(this.dir, id), { force: true }); }
}
