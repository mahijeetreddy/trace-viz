/**
 * Pure array-frame math + canvas drawing, shared by two consumers:
 *   - ArrayView's canvas path (>DOM_LIMIT elements, PLAN §6/M6)
 *   - lib/exportVideo.ts, which drives the same drawing function across every
 *     frame of a trace, off-screen, to produce a WebM.
 *
 * Kept dependency-free of React entirely so the exporter (which runs with no
 * mounted component at all) can call it directly. The DOM path in
 * ArrayView.tsx computes the same `ArrayFrameData` and renders it as divs
 * instead of canvas calls — one source of truth for "what does this frame
 * look like," two renderers.
 */

import type { Frame, StackEntry, Value } from '../types';
import { isRef } from '../types';
import type { FrameReader } from '../engine/resolve';
import { arrayOrStringLikeObj, barValue, type SeqObj } from '../infer/heuristics/shared';
import type { ViewSpec } from '../infer/types';

export type ArraySpec = Extract<ViewSpec, { kind: 'array' }>;

export interface ArrayFrameData {
  varName: string;
  n: number;
  values: number[];
  min: number;
  max: number;
  range: number;
  pointerAt: Map<number, string[]>;
  windowRange: { lo: number; hi: number } | null;
  changedAt: Set<number>;
  trunc?: number;
}

export function computeArrayFrame(
  spec: ArraySpec,
  top: StackEntry | undefined,
  obj: SeqObj,
  prevObj: SeqObj | null,
): ArrayFrameData {
  const n = obj.items.length;
  const values = obj.items.map(barValue);
  const min = Math.min(0, ...values);
  const max = Math.max(1, ...values);
  const range = max - min || 1;

  const pointerAt = new Map<number, string[]>();
  for (const p of spec.pointers) {
    const v = top?.locals[p.varName];
    if (v && !isRef(v) && v.k === 'int' && v.v >= 0 && v.v <= n) {
      const arr = pointerAt.get(v.v) ?? [];
      arr.push(p.varName);
      pointerAt.set(v.v, arr);
    }
  }

  let windowRange: { lo: number; hi: number } | null = null;
  if (spec.window) {
    const lo = top?.locals[spec.window.loVar];
    const hi = top?.locals[spec.window.hiVar];
    if (lo && hi && !isRef(lo) && !isRef(hi) && lo.k === 'int' && hi.k === 'int') {
      windowRange = { lo: Math.max(0, Math.min(n, lo.v)), hi: Math.max(0, Math.min(n, hi.v)) };
    }
  }

  const changedAt = new Set<number>();
  if (prevObj) {
    for (let i = 0; i < n; i++) {
      const item = obj.items[i]!;
      const prev = prevObj.items[i];
      if (!prev || !valueEq(prev, item)) changedAt.add(i);
    }
  }

  return { varName: spec.varName, n, values, min, max, range, pointerAt, windowRange, changedAt, trunc: obj.trunc };
}

function valueEq(a: Value, b: Value): boolean {
  if (isRef(a) || isRef(b)) return isRef(a) && isRef(b) && a.r === b.r;
  if (a.k !== b.k) return false;
  return 'v' in a && 'v' in b ? a.v === b.v : true;
}

export interface ArrayCanvasColors {
  idle: string;
  read: string;
  write: string;
  mark: string;
  band: string;
  bandBorder: string;
}

const MARKER_H = 22; // px reserved at the bottom for pointer ticks + labels

/** Draws one frame onto `ctx`, sized `width`x`height` CSS pixels — caller
 *  handles devicePixelRatio scaling (ArrayView) or fixes physical pixels
 *  directly (exportVideo, which never touches the DOM). */
export function drawArrayFrame(
  ctx: CanvasRenderingContext2D,
  data: ArrayFrameData,
  width: number,
  height: number,
  colors: ArrayCanvasColors,
): void {
  ctx.clearRect(0, 0, width, height);
  const { n, values, min, range, pointerAt, windowRange, changedAt } = data;
  if (n === 0) return;

  const barAreaH = height - MARKER_H;
  const colW = width / n;

  if (windowRange && windowRange.hi > windowRange.lo) {
    const x = (windowRange.lo / n) * width;
    const w = ((windowRange.hi - windowRange.lo) / n) * width;
    ctx.fillStyle = colors.band;
    ctx.fillRect(x, 0, w, barAreaH);
    ctx.fillStyle = colors.bandBorder;
    ctx.fillRect(x, 0, 2, barAreaH);
    ctx.fillRect(x + w - 2, 0, 2, barAreaH);
  }

  for (let i = 0; i < n; i++) {
    const v = values[i]!;
    const heightPct = (v - min) / range;
    const h = Math.max(2, heightPct * barAreaH);
    const role = changedAt.has(i) ? colors.write : pointerAt.has(i) ? colors.read : colors.idle;
    ctx.fillStyle = role;
    // -0.5px gap between bars, matching the DOM path's `gap-px`.
    ctx.fillRect(i * colW, barAreaH - h, Math.max(1, colW - 1), h);
  }

  ctx.fillStyle = colors.mark;
  ctx.font = '10px ui-monospace, monospace';
  ctx.textAlign = 'center';
  for (const [i, names] of pointerAt) {
    const x = (i / n) * width;
    ctx.fillRect(x - 0.5, barAreaH, 1, 6);
    ctx.fillText(names.join(','), x, height - 4, colW * 4);
  }
}

/** Resolves the four semantic colors (+ window band/border) once from the
 *  live DOM — canvas fillStyle can't resolve `var(--color-*)` itself the way
 *  a styled element can. */
export function readArrayCanvasColors(el: Element = document.documentElement): ArrayCanvasColors {
  const style = getComputedStyle(el);
  const v = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  return {
    idle: v('--color-hairline', '#232830'),
    read: v('--color-read', '#a78bfa'),
    write: v('--color-write', '#2dd4bf'),
    mark: v('--color-mark', '#f59e0b'),
    band: 'color-mix(in srgb, ' + v('--color-read', '#a78bfa') + ' 15%, transparent)',
    bandBorder: v('--color-read', '#a78bfa'),
  };
}

/** Resolve the array's Value data for one frame, given the same lookup rules
 *  ArrayView uses (top-of-stack locals, string-or-list). Returns null when
 *  the variable isn't currently a drawable array — callers skip that frame
 *  rather than drawing a blank one. */
export function frameArrayData(
  spec: ArraySpec,
  frame: Frame,
  prevFrame: Frame | null,
  reader: FrameReader,
): ArrayFrameData | null {
  const top = frame.stack[frame.stack.length - 1];
  const value = top?.locals[spec.varName];
  if (value === undefined) return null;
  const obj = arrayOrStringLikeObj(frame, reader, value);
  if (!obj) return null;

  let prevObj: SeqObj | null = null;
  if (prevFrame) {
    const prevTop = prevFrame.stack.find((e) => e.callId === top?.callId);
    const prevValue = prevTop?.locals[spec.varName];
    if (prevValue !== undefined) {
      const identityOk =
        !isRef(value) && !isRef(prevValue)
          ? true
          : isRef(value) && isRef(prevValue) && value.r === prevValue.r;
      if (identityOk) prevObj = arrayOrStringLikeObj(prevFrame, reader, prevValue);
    }
  }

  return computeArrayFrame(spec, top, obj, prevObj);
}
