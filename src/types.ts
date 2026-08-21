/**
 * Single source of truth for every shared shape in Trace.
 *
 * Change this file deliberately, never casually — the tracer, the engine, the
 * inference layer and every view are all pinned to it.
 *
 * Key names are short on purpose: these structures are emitted tens of thousands
 * of times per run and serialized size is a real constraint (see PLAN §3).
 *
 * Language-agnostic by design. A future JS tracer (stretch goal) emits the same
 * `Frame` shape, which is what lets every view work unchanged.
 */

// ---------------------------------------------------------------- values ----

export type Prim =
  | { k: 'int'; v: number }
  | { k: 'float'; v: number }
  | { k: 'str'; v: string; trunc?: boolean }
  | { k: 'bool'; v: boolean }
  | { k: 'none' }
  | { k: 'fn'; name: string }
  | { k: 'unknown'; repr: string };

/** Points into the heap. `r` is a small sequential id assigned by the tracer,
 *  NOT a CPython `id()` — remapping happens Python-side so refs stay compact and
 *  golden fixtures stay byte-stable across runs. */
export type Ref = { r: number };

export type Value = Prim | Ref;

export type HeapObj =
  | { id: number; k: 'list'; items: Value[]; trunc?: number }
  | { id: number; k: 'tuple'; items: Value[]; trunc?: number }
  | { id: number; k: 'set'; items: Value[]; trunc?: number }
  | { id: number; k: 'dict'; entries: [Value, Value][]; trunc?: number }
  | { id: number; k: 'obj'; cls: string; attrs: Record<string, Value> };

export type Heap = Record<number, HeapObj>;

export const isRef = (v: Value): v is Ref => 'r' in v;
export const isPrim = (v: Value): v is Prim => 'k' in v;

// ---------------------------------------------------------------- frames ----

export type Event = 'line' | 'call' | 'return' | 'exception';

export interface StackEntry {
  /** Function name; '<module>' for top level. */
  fn: string;
  /** 1-based, into the user's source. */
  line: number;
  locals: Record<string, Value>;
  /** Unique per invocation — distinguishes recursive and sibling calls.
   *  Correctness depends on the tracer pinning live frame objects; CPython
   *  recycles `id(frame)` immediately on return. See CLAUDE.md. */
  callId: number;
  parentCallId: number | null;
}

/**
 * The view-facing frame. Fully materialized: `heap` contains every object
 * reachable at this point in time, and every `Ref.r` in `stack` resolves inside it.
 *
 * Views and inference receive THIS. They never see the stored representation.
 */
export interface Frame {
  /** Frame index, 0-based. Dense and contiguous: frames[i].i === i. */
  i: number;
  /** Line of the TOP stack entry. */
  line: number;
  ev: Event;
  /** [0] = outermost. */
  stack: StackEntry[];
  heap: Heap;
  /** Present when ev === 'return'. */
  ret?: Value;
  /** stdout produced BY THIS FRAME, as a string increment — not a cumulative
   *  offset. Python counts codepoints and JS counts UTF-16 units, so an offset
   *  desyncs on any astral character. StdoutPanel accumulates. */
  out?: string;
}

// -------------------------------------------------------- stored (engine) ----

/**
 * On-the-wire / in-memory representation. INTERNAL TO `src/engine/`.
 *
 * Nothing outside `engine/` may read `heap` off one of these — call
 * `materialize(trace, i)` or `resolve(trace, i, ref)` instead. An ESLint rule
 * enforces this. It is what lets delta encoding stay invisible to every view.
 */
export interface StoredStackEntry extends Omit<StackEntry, 'locals'> {
  locals?: Record<string, Value>;
  /** "locals unchanged" — carry forward the previous locals for this callId.
   *  Parent frames rarely change between consecutive lines, and with
   *  setrecursionlimit(200) that is up to a 200x multiplier on recursion. */
  lu?: true;
}

/** One element-level edit: `[index, value]` for list/tuple/set items,
 *  `[index, [key, value]]` for dict entries, `[attrName, value]` for object
 *  attributes. */
export type PatchPair = [number | string, Value | [Value, Value]];

export interface StoredFrame {
  i: number;
  line: number;
  ev: Event;
  stack: StoredStackEntry[];
  /** On a keyframe: the complete reachable heap. Otherwise: only objects whose
   *  serialization changed wholesale since the previous frame. */
  heap: Heap;
  /** Objects that changed in only a few places. Applied after `heap`.
   *  Without this, a 1000-element array written on every line re-emits in full
   *  every frame — measured 53MB for 10k frames, vs 5.3MB with patches. */
  patch?: Record<number, PatchPair[]>;
  /** True when `heap` is complete rather than a delta. Emitted every
   *  KEYFRAME_EVERY frames so an arbitrary scrub replays a bounded number. */
  key?: true;
  ret?: Value;
  out?: string;
}

/** Interval between full heap keyframes. Bounds worst-case scrub replay cost.
 *  Shared by the tracer (emitter) and resolve.ts (reader) — keep in sync with
 *  KEYFRAME_EVERY in tracer.py. */
export const KEYFRAME_EVERY = 100;

// ----------------------------------------------------------------- trace ----

export interface TraceError {
  type: string;
  msg: string;
  line: number | null;
  traceback: string;
}

export interface TraceMeta {
  frameCount: number;
  durationMs: number;
  /** e.g. '3.14.0'. Recorded because frame counts are version-sensitive —
   *  PEP 709 inlines comprehensions in 3.12+, so fixtures are only golden
   *  against a pinned interpreter. */
  pyVersion: string;
  pyodideVersion: string;
  /** Lines 1..userLineCount are the user's own source; anything beyond is the
   *  appended `# input:` driver block, which the code pane dims. */
  userLineCount: number;
}

export interface Trace {
  frames: StoredFrame[];
  source: string;
  /** Full accumulated output. Also reconstructible from per-frame `out`. */
  stdout: string;
  error?: TraceError;
  /** Hit the frame or wall-clock cap; the timeline is incomplete. */
  truncated: boolean;
  meta: TraceMeta;
}

// ------------------------------------------------------------ run options ----

export interface RunOptions {
  maxFrames: number;
  maxSeconds: number;
  /** Line ranges the tracer skips recording entirely (`# viz: ignore-lines`). */
  ignoreLines?: [number, number][];
  /** Lines 1..userLineCount are the user's own source; see prepareSource.ts. */
  userLineCount?: number;
}

export const DEFAULT_RUN_OPTIONS: RunOptions = {
  maxFrames: 50_000,
  maxSeconds: 10,
};

/** Pinned exactly. A silent CDN bump changes the Python version and invalidates
 *  every golden fixture at once. */
export const PYODIDE_VERSION = '314.0.5';
export const PYODIDE_INDEX_URL = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;
