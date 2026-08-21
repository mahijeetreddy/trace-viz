/**
 * array heuristic (PLAN §5): a variable that is a list of numbers or short
 * strings, length >= 2, present in most sampled frames. Confidence rises with
 * length stability and with how often it's mutated — a list that never
 * changes is probably just input, still shown, just at lower confidence.
 */

import type { FrameReader } from '../../engine/resolve';
import { arrayLikeObj, signature, type Sample } from './shared';

export interface ArrayCandidate {
  fn: string;
  varName: string;
  confidence: number;
  /** Sampled frame indices where this array was present — pointer.ts
   *  intersects against this to find which frames it can check bounds on. */
  frames: Set<number>;
}

const PRESENCE_MIN = 0.5;
/** A candidate must reach this length at least once to be worth a bars view —
 *  distinct from presence, which now counts length-0/1 frames too so a
 *  growing accumulator isn't penalized for starting empty. */
const MIN_EVER_LENGTH = 2;

export function inferArrays(samples: Sample[], reader: FrameReader): ArrayCandidate[] {
  const byFn = new Map<string, number>(); // fn -> total samples seen for that fn
  const obs = new Map<string, { frames: Set<number>; lengths: number[]; changes: number; lastSig: string | null }>();

  for (const s of samples) {
    byFn.set(s.fn, (byFn.get(s.fn) ?? 0) + 1);
    const frame = reader.at(s.frameIndex);
    for (const [name, v] of Object.entries(s.locals)) {
      const obj = arrayLikeObj(frame, reader, v);
      if (!obj) continue;
      const key = `${s.fn}\0${name}`;
      let o = obs.get(key);
      if (!o) {
        o = { frames: new Set(), lengths: [], changes: 0, lastSig: null };
        obs.set(key, o);
      }
      o.frames.add(s.frameIndex);
      o.lengths.push(obj.items.length);
      const sig = signature(obj);
      if (o.lastSig !== null && o.lastSig !== sig) o.changes++;
      o.lastSig = sig;
    }
  }

  const out: ArrayCandidate[] = [];
  for (const [key, o] of obs) {
    const [fn, varName] = key.split('\0') as [string, string];
    const total = byFn.get(fn) ?? o.frames.size;
    const presence = o.frames.size / total;
    if (presence < PRESENCE_MIN) continue;
    if (Math.max(0, ...o.lengths) < MIN_EVER_LENGTH) continue;

    const distinctLengths = new Set(o.lengths).size;
    const stability = distinctLengths === 1 ? 1 : Math.max(0, 1 - (distinctLengths - 1) / o.lengths.length);
    const mutation = Math.min(1, (o.changes / o.lengths.length) * 2);

    const confidence = Math.min(0.95, 0.5 + presence * 0.15 + stability * 0.15 + mutation * 0.15);
    out.push({ fn, varName, confidence, frames: o.frames });
  }
  return out;
}
