/**
 * Tree as nodes + edges via d3-hierarchy's layout, per PLAN §6/M5. Pure
 * function of (spec, frame, reader).
 *
 * "Currently being visited" isn't tracked as a special concept — it falls out
 * of the same pattern GridView/LinkedListView use: whichever tree node a
 * local variable (typically the recursive parameter, e.g. `node`) currently
 * points to gets the violet outline. During a recursive traversal that's
 * exactly the node the active call is examining, with zero extra bookkeeping.
 */

import { useMemo } from 'react';
import { hierarchy, tree as d3tree, type HierarchyPointNode } from 'd3-hierarchy';
import type { Frame } from '../types';
import type { FrameReader } from '../engine/resolve';
import type { ViewSpec } from '../infer/types';
import { barLabel } from '../infer/heuristics/shared';
import { buildTree, pointersIntoTree, type ObjHeapObj, type TNode } from '../infer/heuristics/tree';

const MAX_NODES = 300;
const NODE_W = 44;
const NODE_H = 56;
const RADIUS = 14;

type TreeSpec = Extract<ViewSpec, { kind: 'tree' }>;

export function TreeView({
  spec,
  frame,
  reader,
}: {
  spec: TreeSpec;
  frame: Frame;
  prevFrame: Frame | null;
  reader: FrameReader;
}) {
  // Always the LAST stack entry, never frame.stack.find(e => e.fn === ...):
  // a recursive function appears multiple times in the stack, and .find()
  // would return the OUTERMOST match (stack[0] is documented as outermost)
  // — the wrong one, every time recursion is actually happening.
  const top = frame.stack[frame.stack.length - 1];
  const rootValue = top?.locals[spec.varName];

  const built = useMemo(() => {
    if (rootValue === undefined || !top) return null;
    const root = buildTree(frame, reader, rootValue, spec.childAttrs, MAX_NODES);
    if (!root) return null;
    const pointers = pointersIntoTree(frame, reader, top.locals, spec.childAttrs);
    return { root, pointers };
  }, [frame, reader, rootValue, top, spec.childAttrs]);

  if (!built) {
    return (
      <div className="border-b border-hairline px-3 py-3 text-muted">
        {spec.varName} — empty or not currently a tree in scope
      </div>
    );
  }

  const h = hierarchy(built.root, (n) => (n.children.length > 0 ? n.children : null));
  const nodeCount = h.descendants().length;
  if (nodeCount > MAX_NODES) {
    return (
      <div className="border-b border-hairline px-3 py-3 text-muted">
        {spec.varName} — {nodeCount} nodes, above the {MAX_NODES}-node DOM limit
      </div>
    );
  }

  const layout = d3tree<TNode>().nodeSize([NODE_W, NODE_H]);
  layout(h);

  const nodes = h.descendants() as HierarchyPointNode<TNode>[];
  const links = h.links() as { source: HierarchyPointNode<TNode>; target: HierarchyPointNode<TNode> }[];

  const minX = Math.min(...nodes.map((n) => n.x));
  const maxX = Math.max(...nodes.map((n) => n.x));
  const maxY = Math.max(...nodes.map((n) => n.y));
  const width = maxX - minX + NODE_W;
  const height = maxY + NODE_H;
  const ox = -minX + NODE_W / 2;
  const oy = NODE_H / 2;

  return (
    <div className="border-b border-hairline px-3 py-3">
      <div className="mb-2 flex items-baseline gap-2 text-muted">
        <span>{spec.varName}</span>
        <span className="tabular-nums">[{nodeCount}]</span>
      </div>
      <svg
        width="100%"
        viewBox={`0 0 ${width} ${height}`}
        style={{ maxHeight: '260px' }}
        className="overflow-visible"
      >
        {links.map((l, i) => (
          <line
            key={i}
            x1={l.source.x + ox}
            y1={l.source.y + oy}
            x2={l.target.x + ox}
            y2={l.target.y + oy}
            stroke="var(--color-hairline)"
            strokeWidth={1.5}
          />
        ))}
        {nodes.map((n) => {
          const names = built.pointers.get(n.data.ref) ?? [];
          const active = names.length > 0;
          return (
            <g key={n.data.ref} transform={`translate(${n.x + ox}, ${n.y + oy})`}>
              <circle
                r={RADIUS}
                fill="var(--color-panel)"
                stroke={active ? 'var(--color-read)' : 'var(--color-hairline)'}
                strokeWidth={active ? 2 : 1}
              />
              <text
                textAnchor="middle"
                dominantBaseline="central"
                fill="var(--color-ink)"
                fontSize={11}
              >
                {nodeLabel(n.data.obj)}
              </text>
              {active && (
                <text
                  y={-RADIUS - 4}
                  textAnchor="middle"
                  fill="var(--color-mark)"
                  fontSize={10}
                >
                  {names.join(',')}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function nodeLabel(obj: ObjHeapObj): string {
  const v = obj.attrs.val ?? obj.attrs.value ?? Object.values(obj.attrs)[0];
  return v ? barLabel(v).slice(0, 4) : '•';
}
