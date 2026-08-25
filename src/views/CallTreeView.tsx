/**
 * Recursion call tree, per PLAN §6/M5. Pure function of (callTree, index) —
 * the CallTree structure itself is built once for the whole trace (it's a
 * static fact about callId/parentCallId, not something that changes per
 * frame), but which nodes are visible/active/completed is entirely derived
 * from `index` on every render.
 *
 * "Growing and pruning": a node appears the frame its call starts
 * (`firstFrame <= index`) and never disappears again — pruning in the
 * backtracking sense is DIMMING once a call has returned
 * (`returnFrame < index`), not deletion. That's what makes scrubbing back
 * and forth through a backtracking search legible: the shape of the whole
 * search-so-far stays on screen.
 */

import { useMemo } from 'react';
import { hierarchy, tree as d3tree, type HierarchyPointNode } from 'd3-hierarchy';
import type { CallNode, CallTree } from '../infer/heuristics/calltree';

const MAX_NODES = 500;
const NODE_W = 40;
const NODE_H = 46;
const RADIUS = 12;

type LiveNode = Omit<CallNode, 'children'> & { children: LiveNode[] };

export function CallTreeView({
  tree,
  index,
  activeCallId,
  onJump,
}: {
  tree: CallTree;
  index: number;
  /** The callId at the top of the current frame's stack — distinguishes the
   *  one node that's *actually executing* right now from open ancestors
   *  that are merely waiting on a child call to return. See CallStackStrip
   *  for the companion widget this status split is shared with. */
  activeCallId: number | null;
  onJump: (frameIndex: number) => void;
}) {
  const built = useMemo(() => buildVisible(tree, index), [tree, index]);

  if (!built || built.count === 0) {
    return <div className="border-b border-hairline px-3 py-3 text-muted">no calls yet</div>;
  }
  if (built.count > MAX_NODES) {
    return (
      <div className="border-b border-hairline px-3 py-3 text-muted">
        {built.count} calls so far — above the {MAX_NODES}-node DOM limit
      </div>
    );
  }

  const h = hierarchy(built.root, (n) => (n.children.length > 0 ? n.children : null));
  const layout = d3tree<LiveNode>().nodeSize([NODE_W, NODE_H]);
  layout(h);

  const nodes = h.descendants() as HierarchyPointNode<LiveNode>[];
  const links = h.links() as { source: HierarchyPointNode<LiveNode>; target: HierarchyPointNode<LiveNode> }[];

  const minX = Math.min(...nodes.map((n) => n.x));
  const maxX = Math.max(...nodes.map((n) => n.x));
  const maxY = Math.max(...nodes.map((n) => n.y));
  const width = maxX - minX + NODE_W;
  const height = maxY + NODE_H;
  const ox = -minX + NODE_W / 2;
  const oy = NODE_H / 2;

  return (
    <div className="border-b border-hairline px-3 py-3">
      <div className="mb-2 text-muted">call tree</div>
      <svg
        width="100%"
        viewBox={`0 0 ${width} ${height}`}
        style={{ maxHeight: '280px' }}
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
          const status = statusOf(n.data, index, activeCallId);
          return (
            <g
              key={n.data.callId}
              transform={`translate(${n.x + ox}, ${n.y + oy})`}
              onClick={() => onJump(n.data.firstFrame)}
              className="cursor-pointer"
            >
              <circle
                r={RADIUS}
                fill={status === 'current' ? 'var(--color-read)' : 'var(--color-panel)'}
                stroke={strokeFor(status)}
                strokeWidth={status === 'current' ? 0 : status === 'waiting' ? 2 : 1.5}
                opacity={status === 'done' ? 0.45 : 1}
                style={{
                  transition:
                    'fill var(--anim-step) var(--ease-standard), stroke var(--anim-step) var(--ease-standard), opacity var(--anim-step) var(--ease-standard)',
                }}
              />
              <text
                textAnchor="middle"
                dominantBaseline="central"
                fill={status === 'current' ? 'var(--color-surface)' : 'var(--color-ink)'}
                fontSize={9}
                opacity={status === 'done' ? 0.6 : 1}
              >
                {n.data.fn.slice(0, 4)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

type Status = 'future' | 'current' | 'waiting' | 'done';

function statusOf(
  node: Pick<CallNode, 'callId' | 'firstFrame' | 'returnFrame'>,
  index: number,
  activeCallId: number | null,
): Status {
  if (node.firstFrame > index) return 'future'; // shouldn't render, filtered earlier
  if (node.returnFrame !== null && node.returnFrame < index) return 'done';
  return node.callId === activeCallId ? 'current' : 'waiting';
}

function strokeFor(status: Status): string {
  if (status === 'done') return 'var(--color-hairline)';
  if (status === 'waiting') return 'var(--color-ink)';
  return 'var(--color-mark)';
}

function buildVisible(tree: CallTree, index: number): { root: LiveNode; count: number } | null {
  const rootId = tree.roots[0];
  if (rootId === undefined) return null;
  let count = 0;

  function walk(callId: number): LiveNode | null {
    const node = tree.nodes.get(callId);
    if (!node || node.firstFrame > index) return null;
    count++;
    const children: LiveNode[] = [];
    for (const childId of node.children) {
      const c = walk(childId);
      if (c) children.push(c);
    }
    return { ...node, children };
  }

  const root = walk(rootId);
  return root ? { root, count } : null;
}
