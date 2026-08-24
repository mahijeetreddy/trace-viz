/**
 * grid heuristic (PLAN §5): a list of lists with uniform inner length, >= 2
 * rows. If two pointer-ish ints are in scope and one ranges over `len(grid)`
 * while the other ranges over `len(grid[0])`, bind them as `rowVar`/`colVar`
 * so the current cell can be highlighted. Names containing dp/memo/table/
 * grid/board/matrix boost confidence.
 *
 * Structured the same way array.ts + pointer.ts are: a presence/shape pass
 * over sampled frames, then an axis-binding pass that re-derefs the candidate
 * per frame to check row/col bounds — same reasoning as pointer.ts's bound
 * check, just in two dimensions instead of one.
 */

import type { Frame, Value } from '../../types';
import type { FrameReader } from '../../engine/resolve';
import { isRef } from '../../types';
import {
  arrayOrStringLikeObj,
  COL_NAMES,
  GRID_NAME_HINTS,
  gridLikeObj,
  ROW_NAMES,
  type GridObj,
  type Sample,
} from './shared';

export interface GridCandidate {
  fn: string;
  varName: string;
  confidence: number;
  rowVar?: string;
  colVar?: string;
  frames: Set<number>;
}

const PRESENCE_MIN = 0.5;
const MIN_EVER_ROWS = 2;
const IN_BOUNDS_MIN = 0.9;
const MIN_INTERSECTION = 2;
const MIN_DISTINCT_VALUES = 2;

interface Obs {
  frames: Set<number>;
  rowCounts: number[];
  colCounts: number[];
}

export function inferGrids(samples: Sample[], reader: FrameReader): GridCandidate[] {
  const byFn = new Map<string, number>();
  const obs = new Map<string, Obs>();

  for (const s of samples) {
    byFn.set(s.fn, (byFn.get(s.fn) ?? 0) + 1);
    const frame = reader.at(s.frameIndex);
    for (const [name, v] of Object.entries(s.locals)) {
      const g = gridLikeObj(frame, reader, v);
      if (!g) continue;
      const key = `${s.fn}\0${name}`;
      let o = obs.get(key);
      if (!o) {
        o = { frames: new Set(), rowCounts: [], colCounts: [] };
        obs.set(key, o);
      }
      o.frames.add(s.frameIndex);
      o.rowCounts.push(g.rowCount);
      o.colCounts.push(g.colCount);
    }
  }

  const candidates: { fn: string; varName: string; confidence: number; frames: Set<number> }[] = [];
  for (const [key, o] of obs) {
    const [fn, varName] = key.split('\0') as [string, string];
    const total = byFn.get(fn) ?? o.frames.size;
    const presence = o.frames.size / total;
    if (presence < PRESENCE_MIN) continue;
    if (Math.max(0, ...o.rowCounts) < MIN_EVER_ROWS) continue;

    const nameHint = GRID_NAME_HINTS.some((h) => varName.toLowerCase().includes(h)) ? 0.2 : 0;
    const rowStability = stability(o.rowCounts);
    const colStability = stability(o.colCounts);
    const confidence = Math.min(
      0.95,
      0.45 + presence * 0.15 + nameHint + rowStability * 0.1 + colStability * 0.1,
    );
    candidates.push({ fn, varName, confidence, frames: o.frames });
  }

  return candidates.map((c) => ({ ...c, ...inferAxes(samples, reader, c.fn, c.varName, c.frames) }));
}

function stability(counts: number[]): number {
  const distinct = new Set(counts).size;
  return distinct === 1 ? 1 : Math.max(0, 1 - (distinct - 1) / counts.length);
}

interface AxisStat {
  inBounds: number;
  total: number;
  values: Set<number>;
}

function inferAxes(
  samples: Sample[],
  reader: FrameReader,
  fn: string,
  varName: string,
  frames: Set<number>,
): { rowVar?: string; colVar?: string } {
  const rowStats = new Map<string, AxisStat>();
  const colStats = new Map<string, AxisStat>();

  for (const s of samples) {
    if (s.fn !== fn || !frames.has(s.frameIndex)) continue;
    const frame = reader.at(s.frameIndex);
    const gridVal = s.locals[varName];
    if (gridVal === undefined) continue;
    const g = gridLikeObj(frame, reader, gridVal);
    if (!g) continue;

    for (const [name, v] of Object.entries(s.locals)) {
      if (name === varName || isRef(v) || v.k !== 'int') continue;
      bump(rowStats, name, v.v, g.rowCount);
      bump(colStats, name, v.v, g.colCount);
    }
  }

  const rowVar = bestAxisVar(rowStats, ROW_NAMES);
  const colVar = bestAxisVar(colStats, COL_NAMES, rowVar);
  return { rowVar, colVar };
}

function bump(stats: Map<string, AxisStat>, name: string, value: number, bound: number): void {
  let st = stats.get(name);
  if (!st) {
    st = { inBounds: 0, total: 0, values: new Set() };
    stats.set(name, st);
  }
  st.total++;
  st.values.add(value);
  if (value >= 0 && value <= bound) st.inBounds++;
}

/**
 * Best-effort row/col headers pulled from a sibling string parameter whose
 * length matches one dimension, or one dimension minus one — the classic
 * LCS/edit-distance indexing where `dp` has `len(a)+1` rows for the
 * empty-prefix base case. Returns undefined for either axis it can't
 * confidently label; GridView falls back to plain numeric indices.
 *
 * Rendering-layer concern (GridView calls this directly) but lives in the
 * heuristics module rather than a view file so it's testable the same way
 * as everything else here — a view file pulled into a Node/vitest run would
 * drag React and jsdom along for no reason.
 */
export function detectGridHeaders(
  grid: GridObj,
  locals: Record<string, Value>,
  frame: Frame,
  reader: FrameReader,
): { row?: string[]; col?: string[] } {
  const strings: string[] = [];
  for (const v of Object.values(locals)) {
    const seq = arrayOrStringLikeObj(frame, reader, v);
    if (seq && seq.items.every((it) => !isRef(it) && it.k === 'str' && it.v.length === 1)) {
      strings.push(seq.items.map((it) => (!isRef(it) && it.k === 'str' ? it.v : '?')).join(''));
    }
  }

  const forDim = (count: number): string[] | undefined => {
    const match = strings.find((s) => s.length === count - 1 || s.length === count);
    if (!match) return undefined;
    const offset = match.length === count - 1 ? 1 : 0;
    return Array.from({ length: count }, (_, i) => (i < offset ? '·' : match[i - offset]!));
  };

  return { row: forDim(grid.rowCount), col: forDim(grid.colCount) };
}

function bestAxisVar(
  stats: Map<string, AxisStat>,
  canonicalNames: Set<string>,
  exclude?: string,
): string | undefined {
  let best: string | undefined;
  let bestScore = -1;
  for (const [name, st] of stats) {
    if (name === exclude) continue;
    if (st.total < MIN_INTERSECTION) continue;
    if (st.values.size < MIN_DISTINCT_VALUES) continue;
    const ratio = st.inBounds / st.total;
    if (ratio < IN_BOUNDS_MIN) continue;
    const score = ratio + (canonicalNames.has(name) ? 0.5 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = name;
    }
  }
  return best;
}
