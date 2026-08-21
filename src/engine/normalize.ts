/**
 * Validates the invariants PLAN §3 calls out as the single most likely bug
 * class here — a dangling ref is what a broken delta or a broken patch looks
 * like. Runs only in dev (`import.meta.env.DEV`); the cost of re-materializing
 * every frame just to assert on it is not something production users should pay.
 */

import type { Trace } from '../types';
import { isRef } from '../types';
import { FrameReader } from './resolve';

export class TraceInvariantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TraceInvariantError';
  }
}

function assertInvariant(cond: boolean, message: string): void {
  if (!cond) throw new TraceInvariantError(message);
}

/** Walk every Value reachable from a frame's stack + heap and confirm every
 *  ref resolves inside that same frame. */
function checkFrameRefs(reader: FrameReader, i: number): void {
  const frame = reader.at(i);
  const seen = new Set<number>();
  const stack: unknown[] = [];
  for (const entry of frame.stack) stack.push(...Object.values(entry.locals));
  for (const obj of Object.values(frame.heap)) {
    if ('items' in obj) stack.push(...obj.items);
    else if ('entries' in obj) for (const [k, v] of obj.entries) stack.push(k, v);
    else if ('attrs' in obj) stack.push(...Object.values(obj.attrs));
  }
  while (stack.length) {
    const v = stack.pop();
    if (v && typeof v === 'object' && isRef(v as never)) {
      const r = (v as { r: number }).r;
      assertInvariant(
        r in frame.heap,
        `frame ${i}: dangling ref {r:${r}} — not present in this frame's heap`,
      );
      if (!seen.has(r)) {
        seen.add(r);
        const obj = frame.heap[r]!;
        if ('items' in obj) stack.push(...obj.items);
        else if ('entries' in obj) for (const [k, val] of obj.entries) stack.push(k, val);
        else if ('attrs' in obj) stack.push(...Object.values(obj.attrs));
      }
    }
  }
}

/**
 * Assert all four §3 invariants. Call once after a trace is decoded, before
 * handing it to the store. Throws `TraceInvariantError` on the first violation
 * — a normalization bug should fail loud, not render a blank cell somewhere.
 */
export function validateTrace(trace: Trace): void {
  const n = trace.frames.length;
  for (let i = 0; i < n; i++) {
    assertInvariant(
      trace.frames[i]!.i === i,
      `frame index mismatch: frames[${i}].i === ${trace.frames[i]!.i}`,
    );
  }

  const reader = new FrameReader(trace);
  // Every Nth frame plus first/last — checking all of them on a 10k-frame
  // trace would defeat the point of only running this in dev.
  const stride = Math.max(1, Math.floor(n / 200));
  for (let i = 0; i < n; i += stride) checkFrameRefs(reader, i);
  if (n > 0) checkFrameRefs(reader, n - 1);
}

/** Call from runner.ts after decode; no-ops outside dev. */
export function validateTraceInDev(trace: Trace): void {
  if (import.meta.env.DEV) validateTrace(trace);
}
