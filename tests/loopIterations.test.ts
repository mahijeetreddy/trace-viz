/**
 * currentLoopIteration reads only `trace.frames` shape — `line`/`ev`/
 * `stack[].callId`, never delta-encoded — so hand-built StoredFrame[]
 * fixtures exercise it directly, no Python fixture needed. See PLAN §6/Part
 * 4 and src/lib/loopIterations.ts's own doc comment for the counting rule.
 */

import { describe, expect, it } from 'vitest';
import type { StoredFrame, Trace } from '../src/types';
import { currentLoopIteration } from '../src/lib/loopIterations';

function mkTrace(frames: StoredFrame[]): Trace {
  return {
    frames,
    source: '',
    stdout: '',
    truncated: false,
    meta: { frameCount: frames.length, durationMs: 0, pyVersion: 'test', pyodideVersion: 'test', userLineCount: 0 },
  };
}

describe('currentLoopIteration', () => {
  it('counts revisits of the same line within one call as loop iterations', () => {
    // main(): line 1 (def), then line 5/6 alternate — a `for` header (5)
    // and its body (6) — three times.
    const trace = mkTrace([
      { i: 0, line: 1, ev: 'line', stack: [{ fn: 'main', line: 1, callId: 1, parentCallId: null }], heap: {} },
      { i: 1, line: 5, ev: 'line', stack: [{ fn: 'main', line: 5, callId: 1, parentCallId: null }], heap: {} },
      { i: 2, line: 6, ev: 'line', stack: [{ fn: 'main', line: 6, callId: 1, parentCallId: null }], heap: {} },
      { i: 3, line: 5, ev: 'line', stack: [{ fn: 'main', line: 5, callId: 1, parentCallId: null }], heap: {} },
      { i: 4, line: 6, ev: 'line', stack: [{ fn: 'main', line: 6, callId: 1, parentCallId: null }], heap: {} },
      { i: 5, line: 5, ev: 'line', stack: [{ fn: 'main', line: 5, callId: 1, parentCallId: null }], heap: {} },
      { i: 6, line: 6, ev: 'line', stack: [{ fn: 'main', line: 6, callId: 1, parentCallId: null }], heap: {} },
    ]);

    expect(currentLoopIteration(trace, 1)).toBeNull(); // first visit — nothing to show yet
    expect(currentLoopIteration(trace, 3)).toEqual({ line: 5, iteration: 2 });
    expect(currentLoopIteration(trace, 5)).toEqual({ line: 5, iteration: 3 });
  });

  it('keeps counting across a helper call inside the loop body', () => {
    // main()'s loop header is line 5; its body (line 6) calls helper(),
    // which runs its own unrelated line events before returning. The
    // helper frames must not reset or double-count main's iteration.
    const trace = mkTrace([
      { i: 0, line: 1, ev: 'line', stack: [{ fn: 'main', line: 1, callId: 1, parentCallId: null }], heap: {} },
      { i: 1, line: 5, ev: 'line', stack: [{ fn: 'main', line: 5, callId: 1, parentCallId: null }], heap: {} },
      {
        i: 2,
        line: 1,
        ev: 'call',
        stack: [
          { fn: 'main', line: 6, callId: 1, parentCallId: null },
          { fn: 'helper', line: 1, callId: 2, parentCallId: 1 },
        ],
        heap: {},
      },
      {
        i: 3,
        line: 2,
        ev: 'line',
        stack: [
          { fn: 'main', line: 6, callId: 1, parentCallId: null },
          { fn: 'helper', line: 2, callId: 2, parentCallId: 1 },
        ],
        heap: {},
      },
      {
        i: 4,
        line: 3,
        ev: 'return',
        stack: [
          { fn: 'main', line: 6, callId: 1, parentCallId: null },
          { fn: 'helper', line: 3, callId: 2, parentCallId: 1 },
        ],
        heap: {},
      },
      { i: 5, line: 5, ev: 'line', stack: [{ fn: 'main', line: 5, callId: 1, parentCallId: null }], heap: {} },
    ]);

    expect(currentLoopIteration(trace, 5)).toEqual({ line: 5, iteration: 2 });
  });

  it('returns null for a line visited only once (straight-line code, no loop)', () => {
    const trace = mkTrace([
      { i: 0, line: 1, ev: 'line', stack: [{ fn: 'main', line: 1, callId: 1, parentCallId: null }], heap: {} },
      { i: 1, line: 2, ev: 'line', stack: [{ fn: 'main', line: 2, callId: 1, parentCallId: null }], heap: {} },
      { i: 2, line: 3, ev: 'line', stack: [{ fn: 'main', line: 3, callId: 1, parentCallId: null }], heap: {} },
    ]);

    expect(currentLoopIteration(trace, 2)).toBeNull();
  });

  it("resets per recursive call — a call's own iteration count never inherits its parent's", () => {
    // fact(): parent (callId 1) revisits line 3 twice, then recurses into a
    // child (callId 2) which visits line 3 for the first time. A naive
    // "count revisits of this line anywhere in the trace" would wrongly
    // report the child's first visit as iteration 3; per-callId scoping
    // must report it as the child's own first (unreportable, <2) visit.
    const trace = mkTrace([
      { i: 0, line: 1, ev: 'line', stack: [{ fn: 'fact', line: 1, callId: 1, parentCallId: null }], heap: {} },
      { i: 1, line: 3, ev: 'line', stack: [{ fn: 'fact', line: 3, callId: 1, parentCallId: null }], heap: {} },
      { i: 2, line: 3, ev: 'line', stack: [{ fn: 'fact', line: 3, callId: 1, parentCallId: null }], heap: {} },
      {
        i: 3,
        line: 1,
        ev: 'call',
        stack: [
          { fn: 'fact', line: 3, callId: 1, parentCallId: null },
          { fn: 'fact', line: 1, callId: 2, parentCallId: 1 },
        ],
        heap: {},
      },
      {
        i: 4,
        line: 3,
        ev: 'line',
        stack: [
          { fn: 'fact', line: 3, callId: 1, parentCallId: null },
          { fn: 'fact', line: 3, callId: 2, parentCallId: 1 },
        ],
        heap: {},
      },
    ]);

    expect(currentLoopIteration(trace, 2)).toEqual({ line: 3, iteration: 2 }); // parent's own count
    expect(currentLoopIteration(trace, 4)).toBeNull(); // child's own first visit — not inherited
  });
});
