/**
 * Loop-iteration counting, per PLAN §6/Part 4. No AST or static analysis
 * involved or needed — a line being revisited within the same call is,
 * definitionally, what a loop iterating looks like from the trace's point
 * of view. Reads `trace.frames` directly (the raw `StoredFrame[]`):
 * `line`/`ev`/`stack[].callId` are never delta-encoded, so this needs no
 * `materialize()`/`resolve()` call and isn't a `frame.heap` read — safe to
 * use anywhere, not just inside `src/engine/`.
 */

import type { Trace } from '../types';

export function currentLoopIteration(
  trace: Trace,
  index: number,
): { line: number; iteration: number } | null {
  const frames = trace.frames;
  const frame = frames[index];
  const top = frame?.stack[frame.stack.length - 1];
  if (!frame || !top) return null;

  const callId = top.callId;
  const line = top.line;
  let count = 0;

  for (let i = index; i >= 0; i--) {
    const f = frames[i]!;
    // Stop once the call we're counting for no longer appears ANYWHERE in
    // the stack (not just "isn't on top") — we've scanned past its start.
    // Checking "anywhere" (not just top) is what lets a loop body that
    // calls a helper function keep counting correctly: while the helper is
    // executing, this call's entry is still present, just not on top.
    const stillOpen = f.stack.some((e) => e.callId === callId);
    if (!stillOpen) break;

    // Only count a visit when this call's OWN entry is what's actually
    // executing (top of the whole stack) at the target line, on a 'line'
    // event — frames where a helper call is on top don't recount this
    // call's (unchanged, suspended) line.
    const stackTop = f.stack[f.stack.length - 1]!;
    if (f.ev === 'line' && stackTop.callId === callId && stackTop.line === line) {
      count++;
    }
  }

  // Below 2 visits: either not a loop, or this is the first pass through
  // it — nothing meaningful to show yet.
  return count >= 2 ? { line, iteration: count } : null;
}
