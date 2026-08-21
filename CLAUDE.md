# Trace — working agreement

## What this is

Browser-only Python execution visualizer. Pyodide in a worker, `sys.settrace`,
heap-model snapshots, heuristic shape inference, frame-pure rendering. No backend,
no accounts, no database. Deployable as static files.

## Rules

- `src/types.ts` is the single source of truth. Change it deliberately, never casually.
- Views are pure functions of a single `Frame`. No view holds animation or playback state.
  If a milestone starts sprawling, check this first — it is almost always the cause.
- **Nothing outside `src/engine/` may read `frame.heap`.** Call `materialize(trace, i)` or
  `resolve(trace, i, ref)`. Enforced by an ESLint rule. This is what keeps delta encoding
  invisible to every view.
- The serializer must never raise. Unknown types degrade to `{k:'unknown'}`.
- Never run user code on the main thread.
- No new dependencies without asking. Current set: react, zustand, codemirror,
  d3-hierarchy, tailwind. That's it. (`pyodide` is a devDependency for types only —
  it is loaded from the CDN at runtime and must never enter the bundle.)
- TypeScript strict. No `any` — use `unknown` and narrow.
- Every heuristic change requires a matching case in `tests/infer.test.ts`.
- When a heuristic misfires, add the failing case to the fixtures **before** fixing it.
- Commit per milestone, working tree at every commit.

## Commands

`npm run dev` · `npm run build` · `npm test` · `npm run test:py` · `npm run test:e2e` · `npm run lint`

## Gotchas

These are all reproduced in `tests/tracer_selftest.py`. Five of the six fail *silently* —
the app renders something plausible and wrong — so the self-test is the only thing standing
between a tracer regression and hours lost debugging the UI.

- **`isinstance(True, int)` is True** — check `bool` before `int` in the serializer.
- **CPython recycles `id(frame)` immediately on return.** Ten sequential calls can all report
  the same frame id, which collapses the entire call tree into one node. The tracer holds a
  strong ref to every *live* frame in `live = {id: (frame, callId)}` and releases it on
  `return` — but not for generators, where `yield` also fires a `return` event.
- **Python `id()` is reused after GC** — the serializer keeps a keepalive **dict** (never a
  list; a list appends once per *serialization*, not once per object, and leaks unboundedly).
- **The serializer is iterative and must never recurse.** A depth counter that increments on
  every heap hop truncates a 60-node linked list to 13 nodes. Depth guards inline nesting
  only; heap hops are bounded by `MAX_HEAP_OBJECTS`. Recursion would also blow the lowered
  `setrecursionlimit(200)` from inside the tracer.
- **`_TraceLimit` derives from `BaseException`**, not `Exception` — user code with a broad
  `except Exception` would otherwise swallow it, and since raising from a trace function
  disables tracing, execution then continues untraced and unbounded.
- **stdout is a per-frame string increment, never a codepoint offset.** Python counts
  codepoints, JS `slice` counts UTF-16 units; one emoji desyncs the whole pane.
- **The Python-side caps cannot stop a C-level hang** (`sorted(huge)`, catastrophic regex,
  `time.sleep`) because those emit no line events. `runner.ts`'s watchdog terminating the
  worker is the only backstop.
- **Pyodide auto-proxies nested dicts slowly** — pass one JSON string across the boundary,
  chunked as transferable `Uint8Array`s (a string would be structured-cloned, an extra copy).
- **The Pyodide version is pinned exactly** in `src/types.ts`. Frame counts are
  version-sensitive (PEP 709 inlines comprehensions in 3.12+), so a silent CDN bump would
  invalidate every golden fixture at once.
- **`setInterval` drifts** — use rAF with an accumulator for playback.
- **React StrictMode double-mounts effects in dev** — guard the Runner boot or you download
  Pyodide twice.
