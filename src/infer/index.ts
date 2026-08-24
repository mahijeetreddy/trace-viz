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
import { inferGrids } from './heuristics/grid';
import { inferLinkedLists } from './heuristics/linkedlist';
import { inferTrees } from './heuristics/tree';
import { buildCallTree, calltreeConfidence, type CallTree } from './heuristics/calltree';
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
  /** Whole-trace, not per-fn — see calltree.ts. Null below the confidence
   *  threshold (PLAN §5: "max stack depth in the trace > 1"). Carries the
   *  built CallTree alongside the spec so CallTreeView doesn't rebuild it. */
  calltree: { spec: Extract<ViewSpec, { kind: 'calltree' }>; tree: CallTree } | null;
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
  const grids = inferGrids(samples, reader).filter((g) => allowed(g.varName));
  const linkedLists = inferLinkedLists(samples, reader).filter((l) => allowed(l.varName));
  const trees = inferTrees(samples, reader).filter((t) => allowed(t.varName));

  const views = buildViews(
    trace,
    arrays,
    pointers,
    windows,
    grids,
    linkedLists,
    trees,
    parsed.directives,
    allowed,
  );

  const tree = buildCallTree(trace);
  const ctConfidence = calltreeConfidence(tree.maxDepth);
  const calltree: InferResult['calltree'] =
    ctConfidence >= CONFIDENCE_THRESHOLD
      ? { spec: { kind: 'calltree', confidence: ctConfidence }, tree }
      : null;

  return { views, warnings: parsed.warnings, only, ignored, ignoreLines, calltree };
}

function buildViews(
  trace: Trace,
  arrays: ReturnType<typeof inferArrays>,
  pointers: ReturnType<typeof inferPointers>,
  windows: ReturnType<typeof inferWindows>,
  grids: ReturnType<typeof inferGrids>,
  linkedLists: ReturnType<typeof inferLinkedLists>,
  trees: ReturnType<typeof inferTrees>,
  directives: Directive[],
  allowed: (name: string) => boolean,
): ViewsByFn {
  const views: ViewsByFn = new Map();

  // Which fn each variable resolves to, for directives that only name a
  // variable and not its function — first heuristic-observed fn wins, which
  // is stable because `only`/`ignore` already ran and directive var names are
  // typically unique per program. Shared across every candidate kind: a
  // directive doesn't say which kind of thing it's naming, only the lookup
  // does.
  const fnOfVar = new Map<string, string>();
  for (const a of arrays) if (!fnOfVar.has(a.varName)) fnOfVar.set(a.varName, a.fn);
  for (const g of grids) if (!fnOfVar.has(g.varName)) fnOfVar.set(g.varName, g.fn);
  for (const l of linkedLists) if (!fnOfVar.has(l.varName)) fnOfVar.set(l.varName, l.fn);
  for (const t of trees) if (!fnOfVar.has(t.varName)) fnOfVar.set(t.varName, t.fn);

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

  const gridSpec = (fn: string, varName: string): Extract<ViewSpec, { kind: 'grid' }> => {
    let list = views.get(fn);
    if (!list) {
      list = [];
      views.set(fn, list);
    }
    let spec = list.find(
      (v): v is Extract<ViewSpec, { kind: 'grid' }> => v.kind === 'grid' && v.varName === varName,
    );
    if (!spec) {
      spec = { kind: 'grid', varName, confidence: 0 };
      list.push(spec);
    }
    return spec;
  };

  // Keyed by (fn, nextAttr), NOT varName — `head`, `cur`, `prev`, `nxt` all
  // independently qualify as valid anchors into the SAME structure (that's
  // the whole point of scanning every pointer-like local — see
  // linkedlist.ts's module doc), and LinkedListView already unions every
  // pointer var into one render. One spec per varName would put four
  // near-identical panels on screen for one linked list; this way there's
  // exactly one, and `spec.varName` is just its label — whichever candidate
  // currently scores highest, with directives always winning that pick.
  const linkedListSpec = (fn: string, nextAttr: string): Extract<ViewSpec, { kind: 'linkedlist' }> => {
    let list = views.get(fn);
    if (!list) {
      list = [];
      views.set(fn, list);
    }
    let spec = list.find(
      (v): v is Extract<ViewSpec, { kind: 'linkedlist' }> =>
        v.kind === 'linkedlist' && v.nextAttr === nextAttr,
    );
    if (!spec) {
      spec = { kind: 'linkedlist', varName: '', nextAttr, confidence: 0 };
      list.push(spec);
    }
    return spec;
  };

  const treeSpec = (fn: string, varName: string): Extract<ViewSpec, { kind: 'tree' }> => {
    let list = views.get(fn);
    if (!list) {
      list = [];
      views.set(fn, list);
    }
    let spec = list.find(
      (v): v is Extract<ViewSpec, { kind: 'tree' }> => v.kind === 'tree' && v.varName === varName,
    );
    if (!spec) {
      spec = { kind: 'tree', varName, childAttrs: [], confidence: 0 };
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

  for (const g of grids) {
    const spec = gridSpec(g.fn, g.varName);
    spec.confidence = Math.max(spec.confidence, g.confidence);
    if (g.rowVar && allowed(g.rowVar)) spec.rowVar = g.rowVar;
    if (g.colVar && allowed(g.colVar)) spec.colVar = g.colVar;
  }

  for (const l of linkedLists) {
    const spec = linkedListSpec(l.fn, l.nextAttr);
    if (l.confidence > spec.confidence || !spec.varName) spec.varName = l.varName;
    spec.confidence = Math.max(spec.confidence, l.confidence);
  }

  for (const t of trees) {
    const spec = treeSpec(t.fn, t.varName);
    if (t.confidence > spec.confidence) spec.childAttrs = t.childAttrs;
    spec.confidence = Math.max(spec.confidence, t.confidence);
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
    } else if (d.kind === 'grid') {
      if (!allowed(d.varName)) continue;
      const fn = fnOfVar.get(d.varName) ?? guessFn(trace, d.varName);
      if (!fn) continue;
      const spec = gridSpec(fn, d.varName);
      spec.confidence = 1;
      // A bare `# viz: dp as grid` (no row=/col=) confirms the shape but
      // doesn't name axes — leave whatever the heuristic already bound rather
      // than clearing it. `grid(row=i, col=j)` is explicit and wins outright.
      if (d.rowVar && allowed(d.rowVar)) spec.rowVar = d.rowVar;
      if (d.colVar && allowed(d.colVar)) spec.colVar = d.colVar;
    } else if (d.kind === 'linkedlist') {
      if (!allowed(d.varName)) continue;
      const fn = fnOfVar.get(d.varName) ?? guessFn(trace, d.varName);
      if (!fn) continue;
      // The directive names one variable, but the spec is keyed on nextAttr
      // — look up which nextAttr the heuristic found FOR THIS VARIABLE
      // specifically (from the original candidate list, not the already-
      // merged spec, since dedup may have picked a different var as the
      // spec's current label). No attribute name in the grammar to go on
      // otherwise, so default to 'next', the overwhelmingly common case.
      const nextAttr = linkedLists.find((l) => l.fn === fn && l.varName === d.varName)?.nextAttr ?? 'next';
      const spec = linkedListSpec(fn, nextAttr);
      spec.confidence = 1;
      spec.varName = d.varName; // directive's chosen name always wins the label
    } else if (d.kind === 'tree') {
      if (!allowed(d.varName)) continue;
      const fn = fnOfVar.get(d.varName) ?? guessFn(trace, d.varName);
      if (!fn) continue;
      const spec = treeSpec(fn, d.varName);
      spec.confidence = 1;
      if (spec.childAttrs.length === 0) spec.childAttrs = ['left', 'right'];
    }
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
