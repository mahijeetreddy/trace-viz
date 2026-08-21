/**
 * Array as bars, per PLAN §6. Pure function of (spec, frame, prevFrame) — no
 * animation state of its own; CSS transitions on `key={index}` bars do the
 * interpolation between frames for free.
 *
 * DOM path only. Canvas path (>~300 elements) is M6.
 *
 * Color roles (the only saturated pixels on screen):
 *   gray    inactive/default
 *   violet  pointer sits here and the value didn't just change (being read)
 *   teal    value changed since the previous frame (just written)
 *   amber   pointer marker + its label
 *   violet translucent band  window range
 */

import { useMemo } from 'react';
import type { Frame, Value } from '../types';
import { isRef } from '../types';
import type { FrameReader } from '../engine/resolve';
import type { ViewSpec } from '../infer/types';
import { arrayOrStringLikeObj, barLabel, barValue } from '../infer/heuristics/shared';

const DOM_LIMIT = 300;

type ArraySpec = Extract<ViewSpec, { kind: 'array' }>;

export function ArrayView({
  spec,
  fn,
  frame,
  prevFrame,
  reader,
}: {
  spec: ArraySpec;
  fn: string;
  frame: Frame;
  prevFrame: Frame | null;
  reader: FrameReader;
}) {
  const top = frame.stack.find((e) => e.fn === fn) ?? frame.stack[frame.stack.length - 1];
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

  if (!obj) {
    return (
      <div className="border-b border-hairline px-3 py-3 text-muted">
        {spec.varName} — not currently an array in scope
      </div>
    );
  }

  const n = obj.items.length;
  const values = obj.items.map(barValue);
  const min = Math.min(0, ...values);
  const max = Math.max(1, ...values);
  const range = max - min || 1;

  const pointerAt = new Map<number, string[]>(); // index -> [varNames]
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
      windowRange = {
        lo: Math.max(0, Math.min(n, lo.v)),
        hi: Math.max(0, Math.min(n, hi.v)),
      };
    }
  }

  if (n > DOM_LIMIT) {
    return (
      <div className="border-b border-hairline px-3 py-3 text-muted">
        {spec.varName} — {n} elements, above the {DOM_LIMIT}-element DOM limit
        (canvas view lands in M6)
      </div>
    );
  }

  return (
    <div className="border-b border-hairline px-3 py-3">
      <div className="mb-2 flex items-baseline gap-2 text-muted">
        <span>{spec.varName}</span>
        <span className="tabular-nums">[{n}]</span>
        {obj.trunc && <span className="text-mark">showing {n} of {obj.trunc}</span>}
      </div>

      <div className="relative" style={{ height: '96px' }}>
        {windowRange && windowRange.hi > windowRange.lo && (
          <div
            className="absolute top-0 bottom-[22px] border-x-2 border-read bg-band"
            style={{
              left: `${(windowRange.lo / n) * 100}%`,
              width: `${((windowRange.hi - windowRange.lo) / n) * 100}%`,
              transition: 'left var(--anim-step), width var(--anim-step)',
            }}
          />
        )}

        <div className="absolute inset-x-0 top-0 bottom-[22px] flex items-end gap-px">
          {obj.items.map((item, i) => {
            const v = values[i]!;
            const heightPct = ((v - min) / range) * 100;
            const changed =
              !!prevObj && (!prevObj.items[i] || !valueEq(prevObj.items[i]!, item));
            const atPointer = pointerAt.has(i);
            const role = changed ? 'write' : atPointer ? 'read' : 'idle';
            return (
              <div
                key={i}
                title={`${spec.varName}[${i}] = ${barLabel(item)}`}
                className={`min-w-0 flex-1 transition-[height,background-color] duration-[var(--anim-step)] ${barClass(role)}`}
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
    </div>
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

function valueEq(a: Value, b: Value): boolean {
  if (isRef(a) || isRef(b)) return isRef(a) && isRef(b) && a.r === b.r;
  if (a.k !== b.k) return false;
  return 'v' in a && 'v' in b ? a.v === b.v : true;
}
