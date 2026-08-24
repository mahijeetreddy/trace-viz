/**
 * Sampling and array-likeness shared by all three M3 heuristics.
 *
 * Inference runs over a sample of frames — every Nth plus first/last — not
 * every frame; analyzing all 50k is wasteful and doesn't change the answer
 * (PLAN §5). All heuristics key on the ACTIVE function's top-of-stack locals,
 * which is also what VarsPanel renders — a variable one frame down the call
 * stack isn't "in scope" for inference purposes until M5's call tree lets you
 * drill into it.
 */

import type { Frame, HeapObj, Value } from '../../types';
import { isRef } from '../../types';
import type { FrameReader } from '../../engine/resolve';

export const MAX_SAMPLES = 1500;

export interface Sample {
  frameIndex: number;
  fn: string;
  callId: number;
  locals: Record<string, Value>;
}

export function sampleFrames(reader: FrameReader): Sample[] {
  const n = reader.length;
  if (n === 0) return [];
  const stride = Math.max(1, Math.floor(n / MAX_SAMPLES));
  const out: Sample[] = [];
  const seen = new Set<number>();

  const push = (i: number) => {
    if (seen.has(i)) return;
    seen.add(i);
    const frame = reader.at(i);
    const top = frame.stack[frame.stack.length - 1];
    if (!top) return;
    out.push({ frameIndex: i, fn: top.fn, callId: top.callId, locals: top.locals });
  };

  for (let i = 0; i < n; i += stride) push(i);
  push(n - 1);
  out.sort((a, b) => a.frameIndex - b.frameIndex);
  return out;
}

const MAX_STR_ELEMENT = 40;

export type SeqObj = Extract<HeapObj, { k: 'list' | 'tuple' }>;

/**
 * A list/tuple whose elements are all primitives short enough to draw as a
 * bar. No length floor here — an accumulator being built with `out.append(x)`
 * is a list of length 0 or 1 for most of its life and must still count as
 * "present" for the array heuristic's presence test, or output-building
 * patterns (merge results, DP path reconstruction, BFS order — extremely
 * common in DSA code) would systematically fail to be detected. Callers that
 * only want to *render* an array apply their own length>=2 gate on top.
 *
 * Refs only — a bare `str` is deliberately NOT accepted here. Used by the
 * array/pointer/window heuristics; see `arrayOrStringLikeObj` below for why
 * strings need a separate entry point rather than falling through into this
 * one.
 */
export function arrayLikeObj(frame: Frame, reader: FrameReader, v: Value): SeqObj | null {
  if (!isRef(v)) return null;
  const obj = reader.deref(frame, v);
  if (!obj || (obj.k !== 'list' && obj.k !== 'tuple')) return null;
  for (const item of obj.items) {
    if (isRef(item)) return null;
    if (item.k === 'str' && item.v.length > MAX_STR_ELEMENT) return null;
    if (item.k === 'unknown' || item.k === 'fn' || item.k === 'none') return null;
  }
  return obj;
}

/**
 * `arrayLikeObj`, plus a plain `str` synthesized into a virtual sequence of
 * one-character elements. This matters because strings are inline primitives
 * in the heap model (PLAN §3 — never a `Ref`), so without this a bare
 * `# viz: s as array` directive on a string parameter would silently resolve
 * to nothing at render time despite parsing fine. Synthesized (`id: -1`)
 * since it has no real heap identity — every caller keys by (fn, varName),
 * never by heap id, so that id is never observed.
 *
 * RENDERING ONLY — ArrayView calls this, the heuristics do not. array.ts's
 * auto-heuristic must keep calling the ref-only `arrayLikeObj`: every string
 * local in scope (there are usually several) would otherwise become an
 * ArrayCandidate, and pointer.ts would then happily bound-check every small
 * int in scope against string length — this is exactly how `best` (a
 * max-so-far counter, not an index) got mislabeled as a pointer into `s` the
 * first time this landed, caught by inspecting a live run, not a unit test.
 * PLAN §5's array heuristic is about lists whose *elements* are short
 * strings, not a string variable being read as an array of its own
 * characters — that reading only exists on explicit directive.
 */
export function arrayOrStringLikeObj(frame: Frame, reader: FrameReader, v: Value): SeqObj | null {
  if (!isRef(v) && v.k === 'str') {
    return { id: -1, k: 'list', items: [...v.v].map((ch) => ({ k: 'str', v: ch }) as const) };
  }
  return arrayLikeObj(frame, reader, v);
}

/** Cheap signature for "did this array's contents change" — good enough for a
 *  confidence heuristic, not a correctness check. */
export function signature(obj: SeqObj): string {
  return obj.items
    .map((v) => (isRef(v) ? `r${v.r}` : 'v' in v ? String(v.v) : v.k))
    .join(',');
}

export function barValue(v: Value): number {
  if (isRef(v)) return 0;
  if (v.k === 'int' || v.k === 'float') return v.v;
  if (v.k === 'bool') return v.v ? 1 : 0;
  // A single character (the `s as array` case) has no magnitude worth
  // comparing — use its code point so distinct letters at least get visually
  // distinct bars instead of a flat line. Multi-char strings inside a real
  // list use length, which is at least a meaningful quantity.
  if (v.k === 'str') return v.v.length === 1 ? v.v.charCodeAt(0) : v.v.length;
  return 0;
}

export function barLabel(v: Value): string {
  if (isRef(v)) return '?';
  switch (v.k) {
    case 'int':
    case 'float':
      return String(v.v);
    case 'bool':
      return v.v ? 'True' : 'False';
    case 'str':
      return v.v;
    case 'none':
      return 'None';
    default:
      return '?';
  }
}

/** Canonical pointer/index names — a strong prior on top of the numeric test.
 *  Loop indices in unfamiliar code still qualify on the numeric test alone,
 *  just at lower confidence. */
export const POINTER_NAMES = new Set([
  'i', 'j', 'k', 'l', 'r', 'lo', 'hi', 'mid', 'left', 'right',
  'start', 'end', 'slow', 'fast', 'p', 'q', 'head', 'tail',
]);

export const WINDOW_NAME_PAIRS: [string, string][] = [
  ['left', 'right'],
  ['lo', 'hi'],
  ['start', 'end'],
  ['i', 'j'],
];

export interface GridObj {
  rows: SeqObj[];
  rowCount: number;
  /** Uniform inner length — the array-of-arrays only qualifies as a grid if
   *  every row agrees, so this is a single number, not per-row. */
  colCount: number;
}

/**
 * A list of lists with uniform inner length, both dimensions >= 1. Each row
 * is validated with `arrayLikeObj`, so the same purity/no-length-floor rules
 * apply — a DP table's rows are `list`s of primitives the same way a plain
 * array is. Refs only, no string special-case: unlike `s as array`, "a string
 * as a grid" isn't a pattern that comes up.
 */
export function gridLikeObj(frame: Frame, reader: FrameReader, v: Value): GridObj | null {
  if (!isRef(v)) return null;
  const outer = reader.deref(frame, v);
  if (!outer || (outer.k !== 'list' && outer.k !== 'tuple') || outer.items.length === 0) {
    return null;
  }

  const rows: SeqObj[] = [];
  let colCount = -1;
  for (const item of outer.items) {
    const row = arrayLikeObj(frame, reader, item);
    // A row of length 0 is structurally fine (an empty DP row is common at a
    // boundary) but can't anchor colCount — skip it for the uniformity check
    // rather than rejecting the whole grid over one boundary row.
    if (!row) return null;
    if (row.items.length > 0) {
      if (colCount === -1) colCount = row.items.length;
      else if (colCount !== row.items.length) return null;
    }
    rows.push(row);
  }
  if (colCount === -1) return null; // every row was empty

  return { rows, rowCount: rows.length, colCount };
}

/** Names that boost grid confidence when they appear as a substring of the
 *  variable name — dp/memo/table/grid/board/matrix are the DSA-idiom set from
 *  PLAN §5. Checked case-insensitively against the whole name, not tokenized,
 *  so `dp`, `dp_table`, and `memo2` all match. */
export const GRID_NAME_HINTS = ['dp', 'memo', 'table', 'grid', 'board', 'matrix'];

export const ROW_NAMES = new Set(['i', 'r', 'row']);
export const COL_NAMES = new Set(['j', 'c', 'col']);
