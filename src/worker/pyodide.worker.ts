/// <reference lib="webworker" />
/**
 * Pyodide worker. User code NEVER runs on the main thread — an infinite loop
 * here is killable with worker.terminate(), on the main thread it would hang
 * the tab permanently. That property is load-bearing, not incidental: the
 * Python-side frame and wall-clock caps cannot stop a C-level hang
 * (sorted(huge), catastrophic regex, time.sleep), so runner.ts's watchdog
 * terminating this worker is the only backstop. See PLAN §1 and defect 4.
 */

import { PYODIDE_INDEX_URL, PYODIDE_VERSION } from '../types';
import { CHUNK_BYTES, type FromWorker, type ToWorker } from './protocol';
// ?raw: the tracer ships as source text, executed inside the Pyodide
// interpreter — it is never itself compiled by Vite/tsc.
import TRACER_PY from './tracer.py?raw';

// Minimal structural type — we load Pyodide from the CDN at runtime rather than
// bundling it, so we can't import its types here without pulling it into the graph.
interface PyodideApi {
  runPythonAsync(code: string): Promise<unknown>;
  runPython(code: string): unknown;
  globals: { get(name: string): unknown; set(name: string, value: unknown): void };
}

let pyodide: PyodideApi | null = null;
let booting: Promise<PyodideApi> | null = null;

const post = (msg: FromWorker, transfer?: Transferable[]) =>
  transfer ? self.postMessage(msg, transfer) : self.postMessage(msg);

async function boot(): Promise<PyodideApi> {
  if (pyodide) return pyodide;
  if (booting) return booting;

  booting = (async () => {
    post({ type: 'progress', phase: 'loading-pyodide' });
    // @vite-ignore keeps Vite from trying to resolve/bundle the CDN module.
    const mod = (await import(
      /* @vite-ignore */ `${PYODIDE_INDEX_URL}pyodide.mjs`
    )) as { loadPyodide(opts: { indexURL: string }): Promise<PyodideApi> };

    const py = await mod.loadPyodide({ indexURL: PYODIDE_INDEX_URL });
    py.globals.set('__tracer_src__', TRACER_PY);
    // exec rather than a module import: Pyodide has no filesystem entry for
    // this file, and run_traced only needs to land in globals.
    py.runPython('exec(__tracer_src__, globals())');
    pyodide = py;
    return py;
  })();

  return booting;
}

function pyVersionOf(py: PyodideApi): string {
  return String(py.runPython('__import__("platform").python_version()'));
}

/** Split a UTF-8 buffer into transferable chunks. Each chunk is copied into its
 *  own ArrayBuffer so it can be transferred (detached) rather than cloned. */
function* chunks(bytes: Uint8Array): Generator<Uint8Array> {
  for (let off = 0; off < bytes.length; off += CHUNK_BYTES) {
    yield bytes.slice(off, Math.min(off + CHUNK_BYTES, bytes.length));
  }
}

/** Reused across runs — clearing avoids leaking Python globals between them. */
async function run(msg: Extract<ToWorker, { type: 'run' }>): Promise<void> {
  const py = await boot();
  const t0 = performance.now();

  post({ type: 'progress', phase: 'running' });

  // Passed as globals rather than interpolated into a Python literal — user
  // code containing quotes or backslashes must not be able to break out of a
  // harness string.
  py.globals.set('__src__', msg.source);
  py.globals.set('__max_frames__', msg.maxFrames);
  py.globals.set('__max_seconds__', msg.maxSeconds);
  py.globals.set(
    '__ignore_lines__',
    msg.ignoreLines ? msg.ignoreLines.map((r) => Array.from(r)) : null,
  );
  py.globals.set('__user_line_count__', msg.userLineCount ?? null);

  const json = String(
    await py.runPythonAsync(
      'run_traced(__src__, max_frames=__max_frames__, max_seconds=__max_seconds__, ' +
        'ignore_lines=__ignore_lines__.to_py() if __ignore_lines__ else None, ' +
        'user_line_count=__user_line_count__)',
    ),
  );

  post({ type: 'progress', phase: 'serializing' });

  const bytes = new TextEncoder().encode(json);
  let seq = 0;
  for (const c of chunks(bytes)) {
    post({ type: 'chunk', runId: msg.runId, seq: seq++, bytes: c }, [c.buffer]);
  }
  post({
    type: 'done',
    runId: msg.runId,
    chunks: seq,
    durationMs: performance.now() - t0,
  });
}

self.onmessage = async (e: MessageEvent<ToWorker>) => {
  const msg = e.data;
  try {
    if (msg.type === 'init') {
      const py = await boot();
      post({
        type: 'ready',
        pyVersion: pyVersionOf(py),
        pyodideVersion: PYODIDE_VERSION,
      });
    } else if (msg.type === 'run') {
      await run(msg);
    }
  } catch (err) {
    post({
      type: 'error',
      runId: msg.type === 'run' ? msg.runId : undefined,
      message: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
    });
  }
};
