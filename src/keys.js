import { createDecipheriv, createHash, createPublicKey, verify } from 'node:crypto';
import { Refusal } from './http.js';

const PREFIX = Buffer.from('302a300506032b6570032100', 'hex'); // What Node wants in front of a bare Ed25519 key.
export const sha = (b) => createHash('sha256').update(b).digest();

export function base64(v, length, what) {
  const b = Buffer.from(typeof v === 'string' ? v : '', 'base64');
  if (b.length !== length) throw new Refusal(400, `Bad ${what}`);
  return b;
}

/** Whether the owner of this card signed these words. */
export function wrote(card, words, sig) {
  try { return verify(null, Buffer.from(words), createPublicKey({ key: Buffer.concat([PREFIX, Buffer.from(card).subarray(0, 32)]), format: 'der', type: 'spki' }), sig); } catch { return false; }
}

/** Opens a locked photo with the key somebody showed us, or gives back nothing. Laid out as nonce, photo, tag, and tied to its id. */
export function unlock(id, key, sealed) {
  try {
    const d = createDecipheriv('chacha20-poly1305', key, sealed.subarray(0, 12), { authTagLength: 16 });
    d.setAAD(Buffer.from(id)); d.setAuthTag(sealed.subarray(-16)); return Buffer.concat([d.update(sealed.subarray(12, -16)), d.final()]);
  } catch { return null; }
}

/**
 * Who is asking. There are no accounts: a phone signs each request, and its id is made from the same key, so an id can't be borrowed.
 * Returns the id and the time the phone signed at.
 */
export function signer(req, body, now) {
  const card = base64(req.headers['x-card'], 64, 'card'), sig = base64(req.headers['x-sig'], 64, 'signature');
  const time = Number(req.headers['x-time']);
  if (!Number.isSafeInteger(time)) throw new Refusal(400, 'Bad time');
  if (!wrote(card, `papped-req-1|${req.method}|${req.url}|${time}|${sha(body).toString('hex')}`, sig)) throw new Refusal(401, 'Not signed');
  if (Math.abs(now - time) > 300_000) throw new Refusal(425, 'Your clock is wrong');
  return { id: sha(card).subarray(0, 16).toString('hex'), card, time };
}
