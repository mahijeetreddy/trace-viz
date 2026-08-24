/**
 * Linked list as nodes + arrows, per PLAN §6/M5. Pure function of (spec,
 * frame, reader) — no view-local state.
 *
 * The interesting design problem: a spec only anchors on ONE variable (e.g.
 * `head`), but by the time an in-place algorithm like reverse() is halfway
 * done, walking from `head` alone is nearly useless — `head.next` has
 * already been rewired to None, so a naive single-chain walk shows one node.
 * The rest of the structure is still there, just reachable from `cur`/`prev`
 * instead.
 *
 * So this walks from EVERY pointer-like local (not just spec.varName),
 * unions the resulting forward edges into a graph, and splits it into
 * connected components. Each component is necessarily a simple path (every
 * node has out-degree <= 1 via `nextAttr`, and in an acyclic structure
 * in-degree <= 1 too), so "connected component" and "one drawable chain" are
 * the same thing here — no real layout engine needed. Reversal in progress
 * then naturally renders as two adjacent chains: the reversed-so-far
 * segment (ending at `prev`) and the untouched remainder (starting at
 * `cur`) — which is exactly the picture you want.
 */

import { useMemo } from 'react';
import type { Frame } from '../types';
import type { FrameReader } from '../engine/resolve';
import type { ViewSpec } from '../infer/types';
import { barLabel } from '../infer/heuristics/shared';
import { buildLinkedListGraph, type ObjHeapObj } from '../infer/heuristics/linkedlist';

type LinkedListSpec = Extract<ViewSpec, { kind: 'linkedlist' }>;

export function LinkedListView({
  spec,
  frame,
  reader,
}: {
  spec: LinkedListSpec;
  frame: Frame;
  prevFrame: Frame | null;
  reader: FrameReader;
}) {
  // Always the LAST stack entry, never frame.stack.find(e => e.fn === ...):
  // a recursive function appears multiple times in the stack, and .find()
  // would return the OUTERMOST match (stack[0] is documented as outermost)
  // — the wrong one, every time recursion is actually happening.
  const top = frame.stack[frame.stack.length - 1];

  const built = useMemo(() => {
    if (!top) return null;
    return buildLinkedListGraph(frame, reader, top.locals, spec.nextAttr);
  }, [frame, reader, top, spec.nextAttr]);

  if (!top || !built || built.components.length === 0) {
    return (
      <div className="border-b border-hairline px-3 py-3 text-muted">
        {spec.varName} — no reachable nodes in scope
      </div>
    );
  }

  const { components, nodesByRef, pointersAt, danglingPointers } = built;

  return (
    <div className="border-b border-hairline px-3 py-3">
      <div className="mb-2 flex items-baseline gap-2 text-muted">
        <span>{spec.varName}</span>
        <span>({spec.nextAttr})</span>
      </div>

      <div className="flex flex-wrap gap-x-8 gap-y-4">
        {components.map((c, ci) => (
          <div key={ci} className="flex items-center">
            {c.order.map((ref, i) => (
              <div key={ref} className="flex items-center">
                <NodeBox
                  obj={nodesByRef.get(ref)!}
                  nextAttr={spec.nextAttr}
                  pointerNames={pointersAt.get(ref) ?? []}
                />
                {i < c.order.length - 1 && <Arrow />}
                {i === c.order.length - 1 && c.cycleBack !== undefined && <CycleArrow />}
              </div>
            ))}
            {c.order.length > 0 && c.cycleBack === undefined && (
              <span className="ml-1 text-muted">→ None</span>
            )}
          </div>
        ))}
      </div>

      {danglingPointers.length > 0 && (
        <div className="mt-3 flex gap-3 text-muted">
          {danglingPointers.map((name) => (
            <span key={name}>
              <span className="text-mark">{name}</span> = None
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function NodeBox({
  obj,
  nextAttr,
  pointerNames,
}: {
  obj: ObjHeapObj;
  nextAttr: string;
  pointerNames: string[];
}) {
  const displayAttrs = Object.entries(obj.attrs).filter(([k]) => k !== nextAttr);
  return (
    <div className="flex flex-col items-center">
      {pointerNames.length > 0 && (
        <div className="mb-1 text-center text-mark leading-none">{pointerNames.join(',')}</div>
      )}
      <div className="border border-hairline px-2 py-1 text-center">
        {displayAttrs.length > 0
          ? displayAttrs.map(([k, v]) => (
              <div key={k} className="whitespace-nowrap">
                {displayAttrs.length > 1 && <span className="text-muted">{k}=</span>}
                {barLabel(v)}
              </div>
            ))
          : '•'}
      </div>
    </div>
  );
}

function Arrow() {
  return <span className="mx-1 text-muted">→</span>;
}

function CycleArrow() {
  return <span className="mx-1 text-mark" title="cycles back into this chain">↺</span>;
}

