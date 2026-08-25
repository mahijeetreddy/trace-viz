/**
 * Call stack, distinct from CallTreeView's call tree, per PLAN §6/Part 3b.
 * The tree shows the SHAPE of the whole recursion so far; this shows what's
 * active RIGHT NOW — root call on the left, currently-executing call on the
 * right, one chip per open frame. Pure function of (frame, trace, index),
 * same discipline as every other view.
 *
 * A recursive function appears more than once in the stack; each occurrence
 * gets its callId appended so siblings are visually distinguishable (the
 * exact case M5's id()-recycling fix made possible to render correctly at
 * all). The current (rightmost) chip gets the same bright treatment as
 * CallTreeView's `current` node, and is also where the loop-iteration badge
 * (Part 4) surfaces — the one place both features share, rather than two
 * unrelated widgets competing for attention.
 */

import type { Frame, Trace } from '../types';
import { currentLoopIteration } from '../lib/loopIterations';

export function CallStackStrip({
  frame,
  trace,
  index,
}: {
  frame: Frame;
  trace: Trace;
  index: number;
}) {
  const stack = frame.stack;
  if (stack.length === 0) return null;

  const fnCounts = new Map<string, number>();
  for (const e of stack) fnCounts.set(e.fn, (fnCounts.get(e.fn) ?? 0) + 1);

  const iter = currentLoopIteration(trace, index);

  return (
    <div className="flex flex-wrap items-center gap-1 border-t border-hairline px-3 py-1.5">
      <span className="text-muted">stack</span>
      {stack.map((e, i) => {
        const isCurrent = i === stack.length - 1;
        const recursive = (fnCounts.get(e.fn) ?? 0) > 1;
        return (
          <span key={e.callId} className="flex items-center gap-1">
            {i > 0 && <span className="text-muted">&rarr;</span>}
            <span
              className={`border px-1.5 py-0.5 leading-none whitespace-nowrap transition-colors duration-[var(--anim-step)] ease-[var(--ease-standard)] ${
                isCurrent ? 'border-transparent bg-read text-surface' : 'border-hairline text-muted'
              }`}
            >
              {e.fn}
              {recursive && <span className="opacity-70">#{e.callId}</span>}
              {isCurrent && iter && <span className="opacity-80"> · iter {iter.iteration}</span>}
            </span>
          </span>
        );
      })}
    </div>
  );
}
