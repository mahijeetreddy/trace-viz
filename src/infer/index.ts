/**
 * Orchestrates inference: run the heuristics, parse directives, let
 * directives win every conflict. Runs once after the trace is built.
 */

import type { Trace } from '../types';
import type { FrameReader } from '../engine/resolve';
import { parseDirectives, type Directive, type DirectiveParseResult } from './directives';
import { sampleFrames } from './heuristics/shared';
import { inferArrays } from './heuristics/array';
import { inferPointers } from './heuristics/pointer';
import { inferWindows } from './heuristics/window';
import { CONFIDENCE_THRESHOLD, type ViewSpec, type ViewsByFn } from './types';

export type { ViewSpec, ViewsByFn, PointerSpec, WindowSpec } from './types';
export { CONFIDENCE_THRESHOLD } from './types';
export { parseDirectives, type Directive, type DirectiveWarning } from './directives';

export interface InferResult {
  views: ViewsByFn;
  warnings: DirectiveParseResult['warnings'];
  /** From `only` directives, if any were given — restricts which locals
   *  VarsPanel and array views should show. Empty means "no restriction". */
  only: string[];
  /** From `ignore` directives — variable names to drop everywhere. */
  ignored: Set<string>;
  /** From `ignore-lines` directives — passed to the tracer on the *next* run;
   *  has no effect on a trace already recorded. */
  ignoreLines: [number, number][];
}

export function inferViews(trace: Trace, reader: FrameReader): InferResult {
  const parsed = parseDirectives(trace.source);
  const ignored = new Set(
    parsed.directives.filter((d): d is Extract<Directive, { kind: 'ignore' }> => d.kind === 'ignore').map((d) => d.varName),
  );
  const only = parsed.directives.find((d): d is Extract<Directive, { kind: 'only' }> => d.kind === 'only')?.varNames ?? [];
  const ignoreLines: [number, number][] = parsed.directives
    .filter((d): d is Extract<Directive, { kind: 'ignore-lines' }> => d.kind === 'ignore-lines')
    .map((d) => [d.from, d.to]);

  const allowed = (name: string) =>
    !ignored.has(name) && (only.length === 0 || only.includes(name));

  const samples = sampleFrames(reader).map((s) => ({
    ...s,
    locals: Object.fromEntries(Object.entries(s.locals).filter(([k]) => allowed(k))),
  }));

  const arrays = inferArrays(samples, reader).filter((a) => allowed(a.varName));
  const pointers = inferPointers(samples, arrays, reader).filter((p) => allowed(p.varName));
  const windows = inferWindows(samples, pointers);

  const views = buildViews(trace, arrays, pointers, windows, parsed.directives, allowed);

  return { views, warnings: parsed.warnings, only, ignored, ignoreLines };
}

function buildViews(
  trace: Trace,
  arrays: ReturnType<typeof inferArrays>,
  pointers: ReturnType<typeof inferPointers>,
  windows: ReturnType<typeof inferWindows>,
  directives: Directive[],
  allowed: (name: string) => boolean,
): ViewsByFn {
  const views: ViewsByFn = new Map();

  // Which array each fn's variable resolves to, for directives that only name
  // a variable and not its function — first heuristic-observed fn wins, which
  // is stable because `only`/`ignore` already ran and directive var names are
  // typically unique per program.
  const fnOfVar = new Map<string, string>();
  for (const a of arrays) if (!fnOfVar.has(a.varName)) fnOfVar.set(a.varName, a.fn);

  const consumedByWindow = new Set<string>(); // "fn\0varName"
  for (const w of windows) {
    consumedByWindow.add(`${w.fn}\0${w.loVar}`);
    consumedByWindow.add(`${w.fn}\0${w.hiVar}`);
  }

  const arraySpec = (fn: string, varName: string): Extract<ViewSpec, { kind: 'array' }> => {
    let list = views.get(fn);
    if (!list) {
      list = [];
      views.set(fn, list);
    }
    let spec = list.find(
      (v): v is Extract<ViewSpec, { kind: 'array' }> => v.kind === 'array' && v.varName === varName,
    );
    if (!spec) {
      spec = { kind: 'array', varName, pointers: [], confidence: 0 };
      list.push(spec);
    }
    return spec;
  };

  for (const a of arrays) {
    const spec = arraySpec(a.fn, a.varName);
    spec.confidence = Math.max(spec.confidence, a.confidence);
  }

  for (const p of pointers) {
    if (consumedByWindow.has(`${p.fn}\0${p.varName}`)) continue;
    const spec = arraySpec(p.fn, p.arrayVar);
    if (!spec.pointers.some((ptr) => ptr.varName === p.varName)) {
      spec.pointers.push({ varName: p.varName, color: 'mark' });
    }
  }

  for (const w of windows) {
    const spec = arraySpec(w.fn, w.arrayVar);
    spec.window = { loVar: w.loVar, hiVar: w.hiVar };
  }

  // --- directives override everything above, per-variable ---
  for (const d of directives) {
    if (d.kind === 'array') {
      if (!allowed(d.varName)) continue;
      const fn = fnOfVar.get(d.varName) ?? guessFn(trace, d.varName);
      if (!fn) continue;
      const spec = arraySpec(fn, d.varName);
      spec.confidence = 1;
    } else if (d.kind === 'pointer') {
      if (!allowed(d.varName) || !allowed(d.arrayVar)) continue;
      const fn = fnOfVar.get(d.arrayVar) ?? guessFn(trace, d.arrayVar);
      if (!fn) continue;
      const spec = arraySpec(fn, d.arrayVar);
      spec.confidence = Math.max(spec.confidence, 1);
      // A directive pointer is authoritative: drop any heuristic marker with
      // the same name first so it isn't duplicated.
      spec.pointers = spec.pointers.filter((p) => p.varName !== d.varName);
      spec.pointers.push({ varName: d.varName, color: 'mark' });
    } else if (d.kind === 'window') {
      if (!allowed(d.loVar) || !allowed(d.hiVar) || !allowed(d.arrayVar)) continue;
      const fn = fnOfVar.get(d.arrayVar) ?? guessFn(trace, d.arrayVar);
      if (!fn) continue;
      const spec = arraySpec(fn, d.arrayVar);
      spec.confidence = Math.max(spec.confidence, 1);
      spec.window = { loVar: d.loVar, hiVar: d.hiVar };
      // The window supersedes any individual markers for the same two vars.
      spec.pointers = spec.pointers.filter((p) => p.varName !== d.loVar && p.varName !== d.hiVar);
    }
    // grid/linkedlist/tree directives are parsed and validated (so `# viz:`
    // typos never go silent) but have no heuristic to attach to until M4/M5.
  }

  for (const [, list] of views) {
    list.sort((a, b) => {
      const ca = 'confidence' in a ? a.confidence : -1;
      const cb = 'confidence' in b ? b.confidence : -1;
      return cb - ca;
    });
  }

  return views;
}

/** Directive fell-back path: the variable was never observed by a heuristic
 *  (e.g. it never resolved to a real array in any sampled frame, or sampling
 *  stride skipped every frame it appeared in). Fall back to scanning the raw
 *  trace for the first frame whose top-of-stack locals contain the name. */
function guessFn(trace: Trace, varName: string): string | null {
  for (const f of trace.frames) {
    const top = f.stack[f.stack.length - 1];
    if (top && varName in (top.locals ?? {})) return top.fn;
  }
  return null;
}

export function viewsForFrame(views: ViewsByFn, fn: string): ViewSpec[] {
  const specs = views.get(fn) ?? [];
  return [...specs.filter((s) => s.kind !== 'vars' && s.confidence >= CONFIDENCE_THRESHOLD)];
}
