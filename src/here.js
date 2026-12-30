import { Refusal } from './http.js';

/**
 * "I'm in our chat" and "I'm typing", passed straight along. Sealed, like everything else, and only ever in memory:
 * nothing is written down, and it's forgotten after a few seconds.
 */
export class Here {
  static fresh = 8_000;
  static most = 200; // Friends saying so at once, for one person.
  #said = new Map();
  #waiting = new Map();
  constructor({ now }) { this.now = now; }

  say(box, door, bytes) {
    if (!bytes.length) throw new Refusal(400, 'Empty');
    // Nobody's listening, so there's nothing to keep.
    if (!this.#waiting.has(box) && !this.#said.has(box)) return;
    const all = this.#said.get(box) ?? new Map(); this.#said.set(box, all);
    const who = door.toString('hex'); if (!all.has(who) && all.size >= Here.most) return;
    all.set(who, { bytes, at: this.now() });
    this.#waiting.get(box)?.();
  }
  #take(id) {
    const old = this.now() - Here.fresh, out = [...(this.#said.get(id)?.values() ?? [])].filter((s) => s.at > old).map((s) => s.bytes.toString('base64'));
    this.#said.delete(id); return out;
  }
  async look(me, seconds, gone) {
    const now = this.#take(me.id); if (now.length || !(seconds > 0) || gone.aborted) return now;
    this.#waiting.get(me.id)?.(); // One line for each person. The newest wins.
    await new Promise((done) => {
      const end = () => { clearTimeout(t); gone.removeEventListener('abort', end); if (this.#waiting.get(me.id) === end) this.#waiting.delete(me.id); done(); };
      const t = setTimeout(end, Math.min(seconds, 25) * 1000);
      this.#waiting.set(me.id, end); gone.addEventListener('abort', end);
    });
    return gone.aborted ? [] : this.#take(me.id);
  }
}
