/**
 * pointer heuristic (PLAN §5): an int variable where, across frames where both
 * it and a candidate array are in scope, `0 <= v <= len(arr)` holds for >=90%
 * of them, AND the value changes at least twice. Confidence is boosted hard
 * for conventional names (i, j, lo, hi, mid, left, right, ...).
 *
 * The bound is `<= len(arr)`, not `< len(arr)`: exclusive right bounds
 * (a common `right` convention) are extremely common and must not be rejected
 * for landing exactly on the length.
 */

import type { FrameReader } from '../../engine/resolve';
import { isRef } from '../../types';
import { arrayLikeObj, POINTER_NAMES, type Sample } from './shared';
import type { ArrayCandidate } from './array';

export interface PointerCandidate {
  fn: string;
  varName: string;
  arrayVar: string;
  confidence: number;
}

const IN_BOUNDS_MIN = 0.9;
const MIN_INTERSECTION = 2;
const MIN_DISTINCT_VALUES = 2;

interface Stat {
  inBounds: number;
  total: number;
  values: Set<number>;
}

export function inferPointers(
  samples: Sample[],
  arrays: ArrayCandidate[],
  reader: FrameReader,
): PointerCandidate[] {
  const arraysByFn = new Map<string, ArrayCandidate[]>();
  for (const a of arrays) {
    if (!arraysByFn.has(a.fn)) arraysByFn.set(a.fn, []);
    arraysByFn.get(a.fn)!.push(a);
  }

  const stats = new Map<string, Stat>(); // "fn\0varName\0arrayVar" -> Stat

  for (const s of samples) {
    const candidates = arraysByFn.get(s.fn);
    if (!candidates || candidates.length === 0) continue;
    const frame = reader.at(s.frameIndex);

    for (const arr of candidates) {
      if (!arr.frames.has(s.frameIndex)) continue;
      const arrVal = s.locals[arr.varName];
      if (arrVal === undefined) continue;
      const obj = arrayLikeObj(frame, reader, arrVal);
      if (!obj) continue;
      const len = obj.items.length;

      for (const [name, v] of Object.entries(s.locals)) {
        if (name === arr.varName || isRef(v) || v.k !== 'int') continue;

        const key = `${s.fn}\0${name}\0${arr.varName}`;
        let st = stats.get(key);
        if (!st) {
          st = { inBounds: 0, total: 0, values: new Set() };
          stats.set(key, st);
        }
        st.total++;
        st.values.add(v.v);
        if (v.v >= 0 && v.v <= len) st.inBounds++;
      }
    }
  }

  const out: PointerCandidate[] = [];
  for (const [key, st] of stats) {
    const [fn, varName, arrayVar] = key.split('\0') as [string, string, string];
    if (st.total < MIN_INTERSECTION) continue;
    if (st.values.size < MIN_DISTINCT_VALUES) continue;
    const ratio = st.inBounds / st.total;
    if (ratio < IN_BOUNDS_MIN) continue;

    const nameBoost = POINTER_NAMES.has(varName) ? 0.3 : 0;
    const confidence = Math.min(0.95, 0.45 + ratio * 0.25 + nameBoost);
    out.push({ fn, varName, arrayVar, confidence });
  }
  return out;
}
