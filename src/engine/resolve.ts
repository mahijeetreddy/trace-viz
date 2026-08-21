/**
 * Turns the stored (delta-encoded) representation back into fully materialized
 * Frames. This is the ONLY place that understands keyframes, deltas and
 * patches — which is exactly why nothing outside `src/engine/` may read
 * `frame.heap`. Views receive a `Frame` and cannot tell the difference.
 *
 * Mirrored by `materialize()` in tests/tracer_selftest.py, so the two readers
 * can be diffed against each other.
 */

import type {
  Frame,
  Heap,
  HeapObj,
  PatchPair,
  StackEntry,
  Trace,
  Value,
} from '../types';
import { isRef } from '../types';

/** Materialized frames are held for scrubbing; this bounds the memory that
 *  costs. Sequential playback only ever touches the tail of it. */
const LRU_MAX = 240;

export class FrameReader {
  private cache = new Map<number, Frame>();

  constructor(private trace: Trace) {}

  get length(): number {
    return this.trace.frames.length;
  }

  /**
   * Materialize frame `i`.
   *
   * Stepping ±1 is O(delta) because frame i-1 is almost always cached. An
   * arbitrary scrub replays from the nearest keyframe, which is bounded at
   * KEYFRAME_EVERY frames — that bound is the entire reason keyframes exist.
   */
  at(i: number): Frame {
    const hit = this.cache.get(i);
    if (hit) {
      this.touch(i, hit);
      return hit;
    }

    // Walk back to the nearest cached frame, or the nearest keyframe if no
    // cached frame is closer.
    let start = i;
    while (start > 0 && !this.trace.frames[start]!.key && !this.cache.has(start - 1)) {
      start--;
    }

    let heap: Heap;
    let locals: Map<number, Record<string, Value>>;

    const seed = this.cache.get(start - 1);
    if (seed && !this.trace.frames[start]!.key) {
      heap = { ...seed.heap };
      locals = new Map(seed.stack.map((e) => [e.callId, e.locals]));
    } else {
      heap = {};
      locals = new Map();
    }

    let frame: Frame | null = null;
    for (let j = start; j <= i; j++) {
      const sf = this.trace.frames[j]!;
      if (sf.key) {
        heap = {};
        locals = new Map();
      }

      // Copy-on-write: the previous frame's heap object is shared with cached
      // frames, so a patch must never mutate it in place or scrubbing backwards
      // would corrupt already-materialized frames.
      heap = { ...heap, ...sf.heap };
      if (sf.patch) {
        for (const [id, pairs] of Object.entries(sf.patch)) {
          const base = heap[Number(id)];
          if (base) heap[Number(id)] = applyPatch(base, pairs);
        }
      }

      const stack: StackEntry[] = sf.stack.map((e) => {
        if (e.locals) {
          locals.set(e.callId, e.locals);
          return e as StackEntry;
        }
        return { ...e, locals: locals.get(e.callId) ?? {} };
      });

      frame = {
        i: sf.i,
        line: sf.line,
        ev: sf.ev,
        stack,
        heap,
        ...(sf.ret !== undefined ? { ret: sf.ret } : {}),
        ...(sf.out !== undefined ? { out: sf.out } : {}),
      };
      this.put(j, frame);
    }

    return frame!;
  }

  /** Follow a ref. Returns undefined rather than throwing — a dangling ref is a
   *  bug, but it should degrade to a blank cell, not a white screen. */
  deref(frame: Frame, v: Value): HeapObj | undefined {
    return isRef(v) ? frame.heap[v.r] : undefined;
  }

  /** stdout as it stood at frame `i`. */
  stdoutAt(i: number): string {
    let s = '';
    for (let j = 0; j <= i && j < this.trace.frames.length; j++) {
      const o = this.trace.frames[j]!.out;
      if (o) s += o;
    }
    return s;
  }

  private put(i: number, f: Frame): void {
    this.cache.set(i, f);
    if (this.cache.size > LRU_MAX) {
      // Map preserves insertion order, so the oldest key is the first.
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined && oldest !== i) this.cache.delete(oldest);
    }
  }

  private touch(i: number, f: Frame): void {
    this.cache.delete(i);
    this.cache.set(i, f);
  }
}

function applyPatch(obj: HeapObj, pairs: PatchPair[]): HeapObj {
  if ('items' in obj) {
    const items = obj.items.slice();
    for (const [idx, v] of pairs) items[idx as number] = v as Value;
    return { ...obj, items };
  }
  if ('entries' in obj) {
    const entries = obj.entries.slice();
    for (const [idx, v] of pairs) entries[idx as number] = v as [Value, Value];
    return { ...obj, entries };
  }
  if ('attrs' in obj) {
    const attrs = { ...obj.attrs };
    for (const [name, v] of pairs) attrs[name as string] = v as Value;
    return { ...obj, attrs };
  }
  return obj;
}
