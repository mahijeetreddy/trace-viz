/**
 * Array as bars, per PLAN §6. Pure function of (spec, frame, prevFrame) — no
 * animation state of its own; CSS transitions on `key={index}` bars do the
 * interpolation between frames for free.
 *
 * DOM path below DOM_LIMIT elements, canvas path above it (PLAN §6/M6) — the
 * frame math (`computeArrayFrame`) is shared between both in arrayCanvas.ts,
 * so "what does this frame look like" has one implementation and "how do I
 * paint that" has two. The canvas path is also what lib/exportVideo.ts drives
 * off-screen to render a WebM.
 *
 * Color roles (the only saturated pixels on screen):
 *   gray    inactive/default
 *   violet  pointer sits here and the value didn't just change (being read)
 *   teal    value changed since the previous frame (just written)
 *   amber   pointer marker + its label
 *   violet translucent band  window range
 */

import { useEffect, useMemo, useRef } from 'react';
import type { Frame } from '../types';
import { isRef } from '../types';
import type { FrameReader } from '../engine/resolve';
import { useTheme } from '../store/useTheme';
import { arrayOrStringLikeObj, barLabel } from '../infer/heuristics/shared';
import {
  computeArrayFrame,
  drawArrayFrame,
  readArrayCanvasColors,
  type ArrayFrameData,
  type ArraySpec,
} from './arrayCanvas';

export const DOM_LIMIT = 300;
const CANVAS_H = 96;

export function ArrayView({
  spec,
  frame,
  prevFrame,
  reader,
}: {
  spec: ArraySpec;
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

  const obj = useMemo(
    () => (value !== undefined ? arrayOrStringLikeObj(frame, reader, value) : null),
    [frame, reader, value],
  );

  const prevObj = useMemo(() => {
    if (!prevFrame || !value) return null;
    const prevTop = prevFrame.stack.find((e) => e.callId === top?.callId);
    const prevValue = prevTop?.locals[spec.varName];
    if (!prevValue) return null;
    // Heap-backed arrays (list/tuple) diff by identity — the same live ref
    // across frames, matching PLAN §9's aliasing requirement generalized to
    // "don't diff against a value the name was reassigned away from and back
    // to". Strings have no heap identity (they're inline primitives), so a
    // string-typed spec diffs structurally frame-to-frame instead.
    if (isRef(value) || isRef(prevValue)) {
      if (!isRef(value) || !isRef(prevValue) || prevValue.r !== value.r) return null;
    }
    return arrayOrStringLikeObj(prevFrame, reader, prevValue);
  }, [prevFrame, reader, spec.varName, top?.callId, value]);

  const data = useMemo(
    () => (obj ? computeArrayFrame(spec, top, obj, prevObj) : null),
    [spec, top, obj, prevObj],
  );

  if (!obj || !data) {
    return (
      <div className="border-b border-hairline px-3 py-3 text-muted">
        {spec.varName} — not currently an array in scope
      </div>
    );
  }

  return (
    <div className="border-b border-hairline px-3 py-3">
      <div className="mb-2 flex items-baseline gap-2 text-muted">
        <span>{spec.varName}</span>
        <span className="tabular-nums">[{data.n}]</span>
        {data.trunc && <span className="text-mark">showing {data.n} of {data.trunc}</span>}
        {data.n > DOM_LIMIT && <span className="text-muted">canvas</span>}
      </div>

      {data.n > DOM_LIMIT ? (
        <CanvasBars data={data} />
      ) : (
        <DomBars spec={spec} obj={obj} data={data} />
      )}
    </div>
  );
}

function DomBars({
  spec,
  obj,
  data,
}: {
  spec: ArraySpec;
  obj: NonNullable<ReturnType<typeof arrayOrStringLikeObj>>;
  data: ArrayFrameData;
}) {
  const { n, values, min, range, pointerAt, windowRange, changedAt } = data;
  return (
    <div className="relative" style={{ height: `${CANVAS_H}px` }}>
      {windowRange && windowRange.hi > windowRange.lo && (
        <div
          className="absolute top-0 bottom-[22px] border-x-2 border-read bg-band"
          style={{
            left: `${(windowRange.lo / n) * 100}%`,
            width: `${((windowRange.hi - windowRange.lo) / n) * 100}%`,
            transition:
              'left var(--anim-step) var(--ease-standard), width var(--anim-step) var(--ease-standard)',
          }}
        />
      )}

      <div className="absolute inset-x-0 top-0 bottom-[22px] flex items-end gap-px">
        {obj.items.map((item, i) => {
          const v = values[i]!;
          const heightPct = ((v - min) / range) * 100;
          const role = changedAt.has(i) ? 'write' : pointerAt.has(i) ? 'read' : 'idle';
          return (
            <div
              key={i}
              title={`${spec.varName}[${i}] = ${barLabel(item)}`}
              className={`min-w-0 flex-1 transition-[height,background-color] duration-[var(--anim-step)] ease-[var(--ease-standard)] ${barClass(role)}`}
              style={{ height: `${Math.max(2, heightPct)}%` }}
            />
          );
        })}
      </div>

      <div className="absolute inset-x-0 bottom-0 h-[22px]">
        {[...pointerAt.entries()].map(([i, names]) => (
          <div
            key={i}
            className="absolute -translate-x-1/2 text-center text-mark"
            style={{ left: `${(i / n) * 100}%` }}
          >
            <div className="mx-auto h-2 w-px bg-mark" />
            <div className="whitespace-nowrap leading-none">{names.join(',')}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

function CanvasBars({ data }: { data: ArrayFrameData }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // Canvas fillStyle can't see a `var(--color-*)` swap on its own the way a
  // styled DOM element does — re-reading the live computed style and
  // including the current theme name in the deps below is what makes
  // switching themes repaint an already-drawn canvas immediately.
  const theme = useTheme((s) => s.theme);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const width = canvas.clientWidth || 1;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = width * dpr;
    canvas.height = CANVAS_H * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawArrayFrame(ctx, data, width, CANVAS_H, readArrayCanvasColors());
  }, [data, theme]);

  return (
    <canvas
      ref={canvasRef}
      style={{ width: '100%', height: `${CANVAS_H}px`, display: 'block' }}
    />
  );
}

function barClass(role: 'write' | 'read' | 'idle'): string {
  switch (role) {
    case 'write':
      return 'bg-write';
    case 'read':
      return 'bg-read';
    default:
      return 'bg-[color:var(--color-hairline)]';
  }
}

