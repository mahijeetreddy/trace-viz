/**
 * calltree heuristic (PLAN §5): max stack depth in the trace > 1. Unlike the
 * other heuristics, this isn't sampled or per-variable — it's a structural
 * fact about the whole trace, built once from `callId`/`parentCallId`, which
 * is why it lives outside the sampling pass in index.ts and isn't scoped to
 * one function.
 */

import type { Trace } from '../../types';

export interface CallNode {
  callId: number;
  parentCallId: number | null;
  fn: string;
  /** Frame index of the 'call' event — where clicking this node jumps to. */
  firstFrame: number;
  /** Frame index of the 'return' event, or null if the trace was truncated
   *  before this call returned. */
  returnFrame: number | null;
  children: number[]; // callIds, in call order
}

export interface CallTree {
  roots: number[];
  nodes: Map<number, CallNode>;
  maxDepth: number;
}

export function buildCallTree(trace: Trace): CallTree {
  const nodes = new Map<number, CallNode>();
  const roots: number[] = [];
  let maxDepth = 1;

  for (const frame of trace.frames) {
    maxDepth = Math.max(maxDepth, frame.stack.length);
    for (const entry of frame.stack) {
      let node = nodes.get(entry.callId);
      if (!node) {
        node = {
          callId: entry.callId,
          parentCallId: entry.parentCallId,
          fn: entry.fn,
          firstFrame: frame.i,
          returnFrame: null,
          children: [],
        };
        nodes.set(entry.callId, node);
        if (entry.parentCallId === null) {
          roots.push(entry.callId);
        } else {
          const parent = nodes.get(entry.parentCallId);
          // Parent is guaranteed already present: frames are processed in
          // order and a call's parent always appears in the stack at or
          // before the child's first frame.
          if (parent && !parent.children.includes(entry.callId)) {
            parent.children.push(entry.callId);
          }
        }
      }
      if (frame.ev === 'return' && entry.callId === frame.stack[frame.stack.length - 1]?.callId) {
        node.returnFrame = frame.i;
      }
    }
  }

  return { roots, nodes, maxDepth };
}

/** Confidence per PLAN §5: triggered by depth > 1, graded so a single
 *  one-level-deep call doesn't compete with array/grid views at equal
 *  strength, and deep recursion (n_queens: depth 8) reads as a strong,
 *  confident signal. */
export function calltreeConfidence(maxDepth: number): number {
  if (maxDepth <= 1) return 0;
  return Math.min(0.95, 0.4 + (maxDepth - 1) * 0.1);
}
