/**
 * window heuristic (PLAN §5): two pointers into the same array where one is
 * consistently <= the other and the gap varies. Rendered as a translucent
 * band spanning the range rather than two independent markers — the band is
 * the whole point of a sliding window (and, just as usefully, of a shrinking
 * binary-search bracket).
 *
 * Consumes the two PointerCandidates it merges — callers should drop them
 * from the array's individual `pointers` list once a WindowCandidate claims
 * them, so a lo/hi pair renders as one band, not a band plus two markers.
 */

import { isRef } from '../../types';
import { WINDOW_NAME_PAIRS, type Sample } from './shared';
import type { PointerCandidate } from './pointer';

export interface WindowCandidate {
  fn: string;
  arrayVar: string;
  loVar: string;
  hiVar: string;
  confidence: number;
}

const ORDERED_MIN = 0.85;
const MIN_SAMPLES = 2;

export function inferWindows(
  samples: Sample[],
  pointers: PointerCandidate[],
): WindowCandidate[] {
  // Group pointer candidates by (fn, arrayVar) so we only pair pointers that
  // both target the same array.
  const byArray = new Map<string, PointerCandidate[]>();
  for (const p of pointers) {
    const key = `${p.fn}\0${p.arrayVar}`;
    if (!byArray.has(key)) byArray.set(key, []);
    byArray.get(key)!.push(p);
  }

  const out: WindowCandidate[] = [];

  for (const [key, group] of byArray) {
    const [fn, arrayVar] = key.split('\0') as [string, string];
    const names = new Set(group.map((p) => p.varName));

    for (const [loName, hiName] of WINDOW_NAME_PAIRS) {
      if (!names.has(loName) || !names.has(hiName)) continue;

      let ordered = 0;
      let total = 0;
      const gaps = new Set<number>();
      for (const s of samples) {
        if (s.fn !== fn) continue;
        const lo = s.locals[loName];
        const hi = s.locals[hiName];
        if (!lo || !hi || isRef(lo) || isRef(hi) || lo.k !== 'int' || hi.k !== 'int') continue;
        total++;
        if (lo.v <= hi.v) ordered++;
        gaps.add(hi.v - lo.v);
      }

      if (total < MIN_SAMPLES) continue;
      if (ordered / total < ORDERED_MIN) continue;
      if (gaps.size < 2) continue; // gap must vary — a constant offset isn't a window

      const confidence = Math.min(0.95, 0.6 + (ordered / total) * 0.35);
      out.push({ fn, arrayVar, loVar: loName, hiVar: hiName, confidence });
    }
  }

  return out;
}
