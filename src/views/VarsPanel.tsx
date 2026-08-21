/**
 * Flat variable list. Always rendered — `infer/` (M3+) adds shaped views
 * alongside this, never instead of it.
 *
 * Pure function of the current Frame; formats via resolve.ts's deref so it
 * never touches `frame.heap` directly (see CLAUDE.md — enforced by ESLint).
 */

import { useMemo } from 'react';
import type { Frame, HeapObj, Value } from '../types';
import { isRef } from '../types';
import { FrameReader } from '../engine/resolve';

const MAX_INLINE = 12;

function formatValue(frame: Frame, reader: FrameReader, v: Value, depth = 0): string {
  if (!isRef(v)) {
    switch (v.k) {
      case 'int':
      case 'float':
        return String(v.v);
      case 'str':
        return `"${v.v}"${v.trunc ? '…' : ''}`;
      case 'bool':
        return v.v ? 'True' : 'False';
      case 'none':
        return 'None';
      case 'fn':
        return `<${v.name}>`;
      case 'unknown':
        return v.repr;
    }
  }
  const obj = reader.deref(frame, v);
  if (!obj) return '<?>';
  if (depth > 2) return heapKindLabel(obj);
  return formatHeapObj(frame, reader, obj, depth);
}

function heapKindLabel(obj: HeapObj): string {
  switch (obj.k) {
    case 'list':
      return `[…${obj.items.length}]`;
    case 'tuple':
      return `(…${obj.items.length})`;
    case 'set':
      return `{…${obj.items.length}}`;
    case 'dict':
      return `{…${obj.entries.length}}`;
    case 'obj':
      return `${obj.cls}(…)`;
  }
}

function formatHeapObj(frame: Frame, reader: FrameReader, obj: HeapObj, depth: number): string {
  const fmt = (v: Value) => formatValue(frame, reader, v, depth + 1);
  switch (obj.k) {
    case 'list':
    case 'tuple':
    case 'set': {
      const open = obj.k === 'list' ? '[' : obj.k === 'tuple' ? '(' : '{';
      const close = obj.k === 'list' ? ']' : obj.k === 'tuple' ? ')' : '}';
      const shown = obj.items.slice(0, MAX_INLINE).map(fmt);
      const more = obj.trunc ? `, …(${obj.trunc} total)` : obj.items.length > MAX_INLINE ? ', …' : '';
      return `${open}${shown.join(', ')}${more}${close}`;
    }
    case 'dict': {
      const shown = obj.entries
        .slice(0, MAX_INLINE)
        .map(([k, v]) => `${fmt(k)}: ${fmt(v)}`);
      const more = obj.trunc ? `, …(${obj.trunc} total)` : obj.entries.length > MAX_INLINE ? ', …' : '';
      return `{${shown.join(', ')}${more}}`;
    }
    case 'obj': {
      const names = Object.keys(obj.attrs);
      const shown = names.slice(0, MAX_INLINE).map((n) => `${n}=${fmt(obj.attrs[n]!)}`);
      return `${obj.cls}(${shown.join(', ')}${names.length > MAX_INLINE ? ', …' : ''})`;
    }
  }
}

export function VarsPanel({
  frame,
  prevFrame,
  reader,
  only,
}: {
  frame: Frame;
  prevFrame: Frame | null;
  reader: FrameReader;
  /** From a `# viz: only ...` directive — restricts displayed locals to this
   *  list. Empty/undefined means no restriction. */
  only?: string[];
}) {
  const top = frame.stack[frame.stack.length - 1];
  const allow = only && only.length > 0 ? new Set(only) : null;

  const rows = useMemo(() => {
    if (!top) return [];
    const prevLocals = prevFrame?.stack.find((e) => e.callId === top.callId)?.locals;
    return Object.entries(top.locals)
      .filter(([name]) => !allow || allow.has(name))
      .map(([name, v]) => {
      const text = formatValue(frame, reader, v);
      const prevText = prevLocals?.[name]
        ? formatValue(prevFrame!, reader, prevLocals[name])
        : undefined;
      return { name, text, changed: prevText !== undefined && prevText !== text };
    });
  }, [frame, prevFrame, reader, top]);

  if (!top) {
    return <div className="p-3 text-muted">no active frame</div>;
  }

  return (
    <div className="flex h-full flex-col overflow-auto">
      <div className="border-b border-hairline px-3 py-1.5 text-muted">
        {top.fn}()
        <span className="ml-2 text-muted">#{top.callId}</span>
      </div>
      <table className="w-full text-left">
        <tbody>
          {rows.map((r) => (
            <tr
              key={r.name}
              className={`border-b border-hairline/50 align-top transition-colors duration-[var(--anim-step)] ${
                r.changed ? 'bg-write/10' : ''
              }`}
            >
              <td className="px-3 py-1 whitespace-nowrap text-muted">{r.name}</td>
              <td
                className={`px-3 py-1 break-all ${r.changed ? 'text-write' : 'text-ink'}`}
              >
                {r.text}
              </td>
            </tr>
          ))}
          {rows.length === 0 && (
            <tr>
              <td className="px-3 py-2 text-muted" colSpan={2}>
                no locals yet
              </td>
            </tr>
          )}
        </tbody>
      </table>

      {frame.stack.length > 1 && (
        <div className="mt-auto border-t border-hairline px-3 py-1.5 text-muted">
          call stack: {frame.stack.map((e) => e.fn).join(' → ')}
        </div>
      )}
    </div>
  );
}
