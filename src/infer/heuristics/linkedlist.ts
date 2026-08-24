/**
 * linkedlist heuristic (PLAN §5): an object whose class has an attribute that
 * is either None or a Ref to an object of the same class. The attribute name
 * is detected rather than hardcoded (`nxt`, `next_node` appear in the wild
 * alongside `next`). Followed with a cycle guard and a node cap — a
 * cycle-detection problem hands you an actual infinite list, which is the
 * correct thing to render, not crash on.
 */

import type { Frame, HeapObj, Value } from '../../types';
import { isRef } from '../../types';
import type { FrameReader } from '../../engine/resolve';
import type { Sample } from './shared';

export type ObjHeapObj = Extract<HeapObj, { k: 'obj' }>;

export const MAX_CHAIN_NODES = 200;

export const NEXT_ATTR_NAMES = new Set(['next', 'nxt', 'next_node', 'succ', 'nxt_node']);

export interface LinkedListCandidate {
  fn: string;
  varName: string;
  nextAttr: string;
  confidence: number;
}

interface ChainNode {
  ref: number;
  obj: ObjHeapObj;
}

export interface ChainWalk {
  nodes: ChainNode[];
  /** True if the walk stopped because it revisited an earlier node — a real
   *  cycle, not a bug, and must be rendered as one rather than hung on. */
  cycle: boolean;
  /** True if the walk stopped only because it hit MAX_CHAIN_NODES. */
  truncated: boolean;
}

/** Follow `nextAttr` from `start`, cap and cycle-safe. Shared by the
 *  heuristic (to test chain viability) and LinkedListView (to render). */
export function walkChain(
  frame: Frame,
  reader: FrameReader,
  start: Value,
  nextAttr: string,
  cap: number = MAX_CHAIN_NODES,
): ChainWalk {
  const nodes: ChainNode[] = [];
  const visited = new Set<number>();
  let cur: Value = start;

  while (nodes.length < cap) {
    if (isRef(cur)) {
      if (visited.has(cur.r)) return { nodes, cycle: true, truncated: false };
      const obj = reader.deref(frame, cur);
      if (!obj || obj.k !== 'obj') break; // malformed — end the chain, don't crash
      visited.add(cur.r);
      nodes.push({ ref: cur.r, obj });
      const next = obj.attrs[nextAttr];
      if (next === undefined) break; // this object doesn't have the attr this frame
      cur = next;
    } else {
      break; // None (or any other primitive) cleanly ends the chain
    }
  }
  return { nodes, cycle: false, truncated: nodes.length >= cap };
}

/** True if `obj.attrs[attr]` is None or a Ref to another object of the same
 *  class — the structural test at the heart of the heuristic, reused by
 *  LinkedListView to find every pointer-like variable in scope, not just the
 *  one the heuristic happened to anchor on. */
export function isNextLike(frame: Frame, reader: FrameReader, obj: ObjHeapObj, attr: string): boolean {
  const v = obj.attrs[attr];
  if (v === undefined) return false;
  if (!isRef(v)) return v.k === 'none';
  const target = reader.deref(frame, v);
  return !!target && target.k === 'obj' && target.cls === obj.cls;
}

// -------------------------------------------------------------- rendering ----
// buildLinkedListGraph lives here rather than in LinkedListView.tsx so it's
// testable without React (same reasoning as detectGridHeaders in grid.ts).

export const MAX_TOTAL_NODES = 200;

export interface Component {
  order: number[]; // refs, in chain order
  cycleBack?: number; // if the tail's next points back into this component
}

export interface BuiltGraph {
  components: Component[];
  nodesByRef: Map<number, ObjHeapObj>;
  pointersAt: Map<number, string[]>; // ref -> variable names pointing directly at it
  danglingPointers: string[]; // variable names currently None
}

/**
 * Walk from EVERY pointer-like local (not just one anchor variable), union
 * the resulting forward edges, and split into connected components. See the
 * module doc in LinkedListView.tsx for why this — in short: once an in-place
 * algorithm starts rewiring `.next`, walking from a single named variable
 * stops showing the whole structure.
 *
 * Each component is necessarily a simple path or a simple cycle: every node
 * has out-degree <= 1 (one `nextAttr`) and, absent a bug that aliases two
 * different objects' `.next` to a common target, in-degree <= 1 too. So
 * "connected component" and "one drawable chain" are the same thing — no
 * general graph layout needed.
 */
export function buildLinkedListGraph(
  frame: Frame,
  reader: FrameReader,
  locals: Record<string, Value>,
  nextAttr: string,
): BuiltGraph {
  const nodesByRef = new Map<number, ObjHeapObj>();
  const next = new Map<number, number | null>(); // ref -> next ref, or null for None
  const pointersAt = new Map<number, string[]>();
  const danglingPointers: string[] = [];
  let budget = MAX_TOTAL_NODES;

  for (const [name, v] of Object.entries(locals)) {
    if (!isRef(v)) {
      if (v.k === 'none') danglingPointers.push(name);
      continue;
    }
    const obj = reader.deref(frame, v);
    if (!obj || obj.k !== 'obj' || !isNextLike(frame, reader, obj, nextAttr)) continue;

    const arr = pointersAt.get(v.r) ?? [];
    arr.push(name);
    pointersAt.set(v.r, arr);

    if (nodesByRef.has(v.r) || budget <= 0) continue; // already walked from another var
    const walk = walkChain(frame, reader, v, nextAttr, budget);
    budget -= walk.nodes.length;
    for (let i = 0; i < walk.nodes.length; i++) {
      const n = walk.nodes[i]!;
      nodesByRef.set(n.ref, n.obj);
      const succ = walk.nodes[i + 1];
      if (succ) {
        next.set(n.ref, succ.ref);
      } else if (walk.cycle) {
        // The walk stopped because it revisited a node already in `nodes`
        // (necessarily the first one reachable again) — record that edge.
        next.set(n.ref, walk.nodes[0]!.ref);
      } else {
        next.set(n.ref, null);
      }
    }
  }

  const hasIncoming = new Set<number>();
  for (const [, n] of next) if (n !== null) hasIncoming.add(n);

  const visited = new Set<number>();
  const components: Component[] = [];
  const refs = [...nodesByRef.keys()].sort((a, b) => a - b); // stable, id-order layout

  const walkFrom = (start: number): number[] => {
    const order: number[] = [];
    let cur: number | undefined = start;
    while (cur !== undefined && !visited.has(cur)) {
      visited.add(cur);
      order.push(cur);
      const n = next.get(cur);
      cur = n === null || n === undefined ? undefined : n;
    }
    return order;
  };

  for (const start of refs) {
    if (visited.has(start) || hasIncoming.has(start)) continue; // not a head
    const order = walkFrom(start);
    const tail = order[order.length - 1];
    const tailNext = tail !== undefined ? next.get(tail) : null;
    components.push({
      order,
      cycleBack: tailNext !== null && tailNext !== undefined ? tailNext : undefined,
    });
  }

  // Anything left unvisited is a pure cycle with no distinguishable head
  // (every node has an incoming edge) — start arbitrarily at the
  // lowest-id node so the render is at least deterministic.
  for (const start of refs) {
    if (visited.has(start)) continue;
    components.push({ order: walkFrom(start), cycleBack: start });
  }

  return { components, nodesByRef, pointersAt, danglingPointers };
}

const PRESENCE_MIN = 0.5;
const MIN_EVER_LENGTH = 2;

export function inferLinkedLists(samples: Sample[], reader: FrameReader): LinkedListCandidate[] {
  const byFn = new Map<string, number>();
  // key: fn\0varName\0attr -> observation stats
  const obs = new Map<string, { frames: Set<number>; maxLen: number }>();

  for (const s of samples) {
    byFn.set(s.fn, (byFn.get(s.fn) ?? 0) + 1);
    const frame = reader.at(s.frameIndex);

    for (const [name, v] of Object.entries(s.locals)) {
      if (!isRef(v)) continue;
      const obj = reader.deref(frame, v);
      if (!obj || obj.k !== 'obj') continue;

      for (const attr of Object.keys(obj.attrs)) {
        if (!isNextLike(frame, reader, obj, attr)) continue;
        const key = `${s.fn}\0${name}\0${attr}`;
        let o = obs.get(key);
        if (!o) {
          o = { frames: new Set(), maxLen: 0 };
          obs.set(key, o);
        }
        o.frames.add(s.frameIndex);
        const walk = walkChain(frame, reader, v, attr);
        o.maxLen = Math.max(o.maxLen, walk.nodes.length);
      }
    }
  }

  const out: LinkedListCandidate[] = [];
  for (const [key, o] of obs) {
    const [fn, varName, attr] = key.split('\0') as [string, string, string];
    const total = byFn.get(fn) ?? o.frames.size;
    const presence = o.frames.size / total;
    if (presence < PRESENCE_MIN) continue;
    if (o.maxLen < MIN_EVER_LENGTH) continue;

    const nameBoost = NEXT_ATTR_NAMES.has(attr) ? 0.25 : 0;
    const lengthBoost = Math.min(0.15, o.maxLen / 40);
    const confidence = Math.min(0.95, 0.45 + presence * 0.15 + nameBoost + lengthBoost);
    out.push({ fn, varName, nextAttr: attr, confidence });
  }
  return out;
}
