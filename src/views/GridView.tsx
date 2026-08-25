/**
 * DP table as a grid, per PLAN §6/M4. Pure function of (spec, frame,
 * prevFrame) — same discipline as ArrayView, no view-local state.
 *
 * Heatmap fill is a LIGHTNESS ramp within the neutral palette, not a hue
 * gradient — PLAN §6 reserves saturated color for the four semantic roles;
 * a rainbow heatmap on top of that would be a fifth, competing signal.
 * Role colors on top of the ramp:
 *   violet outline  the (rowVar, colVar) cell — currently being computed
 *   teal fill        cell value changed since the previous frame
 *   amber tick       on the row/col header matching the active index
 */

import { useMemo } from 'react';
import type { Frame, Value } from '../types';
import { isRef } from '../types';
import type { FrameReader } from '../engine/resolve';
import type { ViewSpec } from '../infer/types';
import { barLabel, gridLikeObj, type GridObj } from '../infer/heuristics/shared';
import { detectGridHeaders } from '../infer/heuristics/grid';

const CELL_LIMIT = 400; // 20x20-ish before this needs a canvas path (M6)

type GridSpec = Extract<ViewSpec, { kind: 'grid' }>;

export function GridView({
  spec,
  frame,
  prevFrame,
  reader,
}: {
  spec: GridSpec;
  frame: Frame;
  prevFrame: Frame | null;
  reader: FrameReader;
}) {
  // Always the LAST stack entry, never frame.stack.find(e => e.fn === ...):
  // a recursive function appears multiple times in the stack, and .find()
  // would return the OUTERMOST match (stack[0] is documented as outermost)
  // — the wrong one, every time recursion is actually happening.
  const top = frame.stack[frame.stack.length - 1];
  const value = top?.locals[spec.varName];

  const grid = useMemo(
    () => (value !== undefined ? gridLikeObj(frame, reader, value) : null),
    [frame, reader, value],
  );

  const prevGrid = useMemo(() => {
    if (!prevFrame || !value || !isRef(value)) return null;
    const prevTop = prevFrame.stack.find((e) => e.callId === top?.callId);
    const prevValue = prevTop?.locals[spec.varName];
    if (!prevValue || !isRef(prevValue) || prevValue.r !== value.r) return null;
    return gridLikeObj(prevFrame, reader, prevValue);
  }, [prevFrame, reader, spec.varName, top?.callId, value]);

  const headers = useMemo(
    () => (grid && top ? detectGridHeaders(grid, top.locals, frame, reader) : null),
    [grid, top, frame, reader],
  );

  if (!grid) {
    return (
      <div className="border-b border-hairline px-3 py-3 text-muted">
        {spec.varName} — not currently a grid in scope
      </div>
    );
  }
  if (grid.rowCount * grid.colCount > CELL_LIMIT) {
    return (
      <div className="border-b border-hairline px-3 py-3 text-muted">
        {spec.varName} — {grid.rowCount}×{grid.colCount}, above the canvas-free
        limit (M6)
      </div>
    );
  }

  const activeRow = intLocal(top, spec.rowVar);
  const activeCol = intLocal(top, spec.colVar);

  let min = 0;
  let max = 1;
  for (const row of grid.rows) {
    for (const item of row.items) {
      if (!isRef(item) && (item.k === 'int' || item.k === 'float')) {
        min = Math.min(min, item.v);
        max = Math.max(max, item.v);
      }
    }
  }
  const range = max - min || 1;

  return (
    <div className="border-b border-hairline px-3 py-3">
      <div className="mb-2 flex items-baseline gap-2 text-muted">
        <span>{spec.varName}</span>
        <span className="tabular-nums">
          [{grid.rowCount}×{grid.colCount}]
        </span>
      </div>

      <div className="inline-grid gap-px" style={{ gridTemplateColumns: `auto repeat(${grid.colCount}, 1.8em)` }}>
        <div />
        {Array.from({ length: grid.colCount }, (_, c) => (
          <div
            key={c}
            className={`text-center leading-none ${c === activeCol ? 'text-mark' : 'text-muted'}`}
          >
            {headers?.col?.[c] ?? c}
          </div>
        ))}

        {grid.rows.map((row, r) => (
          <RowCells
            key={r}
            r={r}
            row={row}
            prevRow={prevGrid?.rows[r] ?? null}
            rowHeader={headers?.row?.[r] ?? String(r)}
            isActiveRow={r === activeRow}
            activeCol={activeCol}
            min={min}
            range={range}
          />
        ))}
      </div>
    </div>
  );
}

function RowCells({
  r,
  row,
  prevRow,
  rowHeader,
  isActiveRow,
  activeCol,
  min,
  range,
}: {
  r: number;
  row: GridObj['rows'][number];
  prevRow: GridObj['rows'][number] | null;
  rowHeader: string;
  isActiveRow: boolean;
  activeCol: number | null;
  min: number;
  range: number;
}) {
  return (
    <>
      <div className={`pr-1 text-right leading-[1.8em] ${isActiveRow ? 'text-mark' : 'text-muted'}`}>
        {rowHeader}
      </div>
      {row.items.map((item, c) => {
        const changed = !!prevRow && (!prevRow.items[c] || !valueEq(prevRow.items[c]!, item));
        const isActive = isActiveRow && c === activeCol;
        const num = !isRef(item) && (item.k === 'int' || item.k === 'float') ? item.v : null;
        const lightness = num === null ? 0 : (num - min) / range;
        return (
          <div
            key={c}
            title={`[${r}][${c}] = ${barLabel(item)}`}
            className={`flex h-[1.8em] items-center justify-center text-center leading-none transition-colors duration-[var(--anim-step)] ease-[var(--ease-standard)] ${
              changed ? 'bg-write text-surface' : ''
            } ${isActive ? 'outline outline-2 outline-read' : ''}`}
            style={!changed ? { backgroundColor: heatColor(lightness) } : undefined}
          >
            {barLabel(item)}
          </div>
        );
      })}
    </>
  );
}

function heatColor(t: number): string {
  // Lightness ramp from panel-dark to a mid-gray ink tone — see the module
  // doc: no hue, so this never competes with the four semantic colors.
  const clamped = Math.max(0, Math.min(1, t));
  const l = 16 + clamped * 26; // 16%..42% lightness
  return `hsl(220 8% ${l}%)`;
}

function intLocal(top: Frame['stack'][number] | undefined, name?: string): number | null {
  if (!name || !top) return null;
  const v = top.locals[name];
  return v && !isRef(v) && v.k === 'int' ? v.v : null;
}

function valueEq(a: Value, b: Value): boolean {
  if (isRef(a) || isRef(b)) return isRef(a) && isRef(b) && a.r === b.r;
  if (a.k !== b.k) return false;
  return 'v' in a && 'v' in b ? a.v === b.v : true;
}

