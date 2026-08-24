/**
 * tree heuristic (PLAN §5): an object whose class has >= 2 attributes
 * referencing the same class (`left`/`right`), or a `children` list of the
 * same class. Reuses `isNextLike` from linkedlist.ts — a tree's child slots
 * are structurally identical to a linked-list's `next` slot (None or a Ref to
 * the same class), just plural.
 */

import type { Frame, Value } from '../../types';
import { isRef } from '../../types';
import type { FrameReader } from '../../engine/resolve';
import type { Sample } from './shared';
import { isNextLike, type ObjHeapObj } from './linkedlist';

export type { ObjHeapObj };

export interface TreeCandidate {
  fn: string;
  varName: string;
  childAttrs: string[];
  confidence: number;
}

const PRESENCE_MIN = 0.5;

/** Attribute names that scan a whole list of same-class children rather than
 *  a single child slot — the "or a children list" half of the heuristic. */
const CHILDREN_LIST_NAMES = new Set(['children', 'kids', 'nodes']);

function listChildAttrs(frame: Frame, reader: FrameReader, obj: ObjHeapObj): string[] {
  const out: string[] = [];
  for (const [attr, v] of Object.entries(obj.attrs)) {
    if (!isRef(v)) continue;
    const list = reader.deref(frame, v);
    if (!list || (list.k !== 'list' && list.k !== 'tuple') || list.items.length === 0) continue;
    const allSameClass = list.items.every((item) => {
      if (!isRef(item)) return false;
      const child = reader.deref(frame, item);
      return !!child && child.k === 'obj' && child.cls === obj.cls;
    });
    if (allSameClass) out.push(attr);
  }
  return out;
}

export function inferTrees(samples: Sample[], reader: FrameReader): TreeCandidate[] {
  const byFn = new Map<string, number>();
  // key: fn\0varName -> attr -> frame set (for confidence) + best childAttrs seen
  const obs = new Map<string, { frames: Set<number>; attrSets: Map<string, number> }>();
  // A recursive traversal parameter is legitimately None on every base-case
  // call — that's not noise, it's the expected shape of recursion. Presence
  // below counts these alongside real object frames, exactly like
  // MIN_EVER_LENGTH in array.ts treats a short-lived accumulator as present
  // rather than absent. Tracked for every variable, cheaply; only consulted
  // for keys that also appear in `obs` (i.e. were seen as a real tree object
  // at least once — a variable that's ALWAYS None never becomes a candidate).
  const noneCounts = new Map<string, number>();

  for (const s of samples) {
    byFn.set(s.fn, (byFn.get(s.fn) ?? 0) + 1);
    const frame = reader.at(s.frameIndex);

    for (const [name, v] of Object.entries(s.locals)) {
      if (!isRef(v)) {
        if (v.k === 'none') {
          const key = `${s.fn}\0${name}`;
          noneCounts.set(key, (noneCounts.get(key) ?? 0) + 1);
        }
        continue;
      }
      const obj = reader.deref(frame, v);
      if (!obj || obj.k !== 'obj') continue;

      const singleSlotAttrs = Object.keys(obj.attrs).filter((a) => isNextLike(frame, reader, obj, a));
      const listAttrs = listChildAttrs(frame, reader, obj);
      const childAttrs = singleSlotAttrs.length >= 2 ? singleSlotAttrs : listAttrs.length > 0 ? listAttrs : [];
      if (childAttrs.length === 0) continue;

      const key = `${s.fn}\0${name}`;
      let o = obs.get(key);
      if (!o) {
        o = { frames: new Set(), attrSets: new Map() };
        obs.set(key, o);
      }
      o.frames.add(s.frameIndex);
      // Track how often each concrete attr-combo was observed so the most
      // common shape wins if it varies (e.g. left/right vs a stray extra attr).
      const comboKey = childAttrs.slice().sort().join(',');
      o.attrSets.set(comboKey, (o.attrSets.get(comboKey) ?? 0) + 1);
    }
  }

  const out: TreeCandidate[] = [];
  for (const [key, o] of obs) {
    const [fn, varName] = key.split('\0') as [string, string];
    const total = byFn.get(fn) ?? o.frames.size;
    const presence = (o.frames.size + (noneCounts.get(key) ?? 0)) / total;
    if (presence < PRESENCE_MIN) continue;

    let bestCombo = '';
    let bestCount = -1;
    for (const [combo, count] of o.attrSets) {
      if (count > bestCount) {
        bestCombo = combo;
        bestCount = count;
      }
    }
    const childAttrs = bestCombo.split(',').filter(Boolean);
    if (childAttrs.length === 0) continue;

    const nameBoost = childAttrs.length >= 2 ? 0.15 : 0;
    const canonicalBoost =
      (childAttrs.includes('left') || childAttrs.includes('right')) ? 0.15 :
      childAttrs.some((a) => CHILDREN_LIST_NAMES.has(a)) ? 0.1 : 0;
    const confidence = Math.min(0.95, 0.45 + presence * 0.15 + nameBoost + canonicalBoost);
    out.push({ fn, varName, childAttrs, confidence });
  }
  return out;
}

// -------------------------------------------------------------- rendering ----
// buildTree/pointersIntoTree live here rather than in TreeView.tsx so they're
// testable without React (same reasoning as detectGridHeaders in grid.ts and
// buildLinkedListGraph in linkedlist.ts).

export interface TNode {
  ref: number;
  obj: ObjHeapObj;
  children: TNode[];
}

/**
 * Walk `childAttrs` from `root`, cycle-safe (a visited set — a buggy program
 * can create a cyclic "tree", which must not hang the renderer) and capped at
 * `maxNodes`. Handles both shapes childAttrs can name: a single child slot
 * (left/right-style — None or a Ref to the same class) and a list of
 * same-class children (the `children` pattern).
 */
export function buildTree(
  frame: Frame,
  reader: FrameReader,
  root: Value,
  childAttrs: string[],
  maxNodes: number,
): TNode | null {
  if (!isRef(root)) return null;
  const rootObj = reader.deref(frame, root);
  if (!rootObj || rootObj.k !== 'obj') return null;

  const visited = new Set<number>();
  let budget = maxNodes + 1; // +1 so "over the limit" still detects correctly

  function walk(ref: number, obj: ObjHeapObj): TNode {
    visited.add(ref);
    budget--;
    const children: TNode[] = [];
    if (budget > 0) {
      for (const attr of childAttrs) {
        const v = obj.attrs[attr];
        // Single-slot child. None or a missing attr means no child there; a
        // list-valued attr is handled in the pass below.
        if (v === undefined || !isRef(v)) continue;
        const child = reader.deref(frame, v);
        if (child && child.k === 'obj' && !visited.has(v.r)) {
          children.push(walk(v.r, child));
        }
      }
      for (const attr of childAttrs) {
        const v = obj.attrs[attr];
        if (v === undefined || !isRef(v)) continue;
        const maybeList = reader.deref(frame, v);
        if (maybeList && (maybeList.k === 'list' || maybeList.k === 'tuple')) {
          for (const item of maybeList.items) {
            if (isRef(item) && !visited.has(item.r) && budget > 0) {
              const child = reader.deref(frame, item);
              if (child && child.k === 'obj') children.push(walk(item.r, child));
            }
          }
        }
      }
    }
    return { ref, obj, children };
  }

  return walk(root.r, rootObj);
}

/** Which local variables currently point directly at a tree node, keyed by
 *  ref — drives TreeView's "currently being visited" highlight. */
export function pointersIntoTree(
  frame: Frame,
  reader: FrameReader,
  locals: Record<string, Value>,
  childAttrs: string[],
): Map<number, string[]> {
  const out = new Map<number, string[]>();
  for (const [name, v] of Object.entries(locals)) {
    if (!isRef(v)) continue;
    const obj = reader.deref(frame, v);
    // Only count it as "pointing into the tree" if it's plausibly the same
    // node class — cheap check: does it have at least one of the same child
    // attribute names as the tree's own nodes?
    if (!obj || obj.k !== 'obj' || !childAttrs.some((a) => a in obj.attrs)) continue;
    const arr = out.get(v.r) ?? [];
    arr.push(name);
    out.set(v.r, arr);
  }
  return out;
}
