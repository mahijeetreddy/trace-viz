/**
 * Main-thread wrapper around the Pyodide worker. Owns worker lifecycle and
 * exposes a promise API.
 *
 * The watchdog here is not belt-and-braces — it is the ONLY thing that can stop
 * a C-level hang. tracer.py's frame cap and wall-clock check both run inside the
 * trace callback, so they need line events to fire. `sorted(huge_list)`,
 * a catastrophic regex, and `time.sleep(1e9)` produce none, and neither cap ever
 * runs. Terminating the worker is the backstop. (PLAN defect 4.)
 */

import {
  DEFAULT_RUN_OPTIONS,
  PYODIDE_VERSION,
  type RunOptions,
  type Trace,
} from '../types';
import type { FromWorker, Phase, ToWorker } from '../worker/protocol';
import { validateTraceInDev } from './normalize';

export interface RunnerEvents {
  onProgress?: (phase: Phase, frames?: number) => void;
  onReady?: (pyVersion: string, pyodideVersion: string) => void;
}

export class TimeoutError extends Error {
  constructor(seconds: number) {
    super(`Run exceeded ${seconds}s of wall-clock time and was terminated.`);
    this.name = 'TimeoutError';
  }
}

export class CancelledError extends Error {
  constructor() {
    super('Run cancelled.');
    this.name = 'CancelledError';
  }
}

/** Multiplier on maxSeconds before the main thread gives up on the worker. The
 *  in-Python cap should normally fire first; this only catches the cases where
 *  it structurally cannot. */
const WATCHDOG_FACTOR = 2;

export class Runner {
  private worker: Worker | null = null;
  private nextRunId = 1;
  private pending: {
    runId: number;
    resolve: (t: Trace) => void;
    reject: (e: Error) => void;
    parts: Uint8Array[];
    watchdog: ReturnType<typeof setTimeout> | null;
  } | null = null;

  ready = false;
  pyVersion = '';
  pyodideVersion = '';

  constructor(private events: RunnerEvents = {}) {}

  /** Boot eagerly on app mount — Pyodide takes seconds and the user should not
   *  pay for it on first run. */
  start(): void {
    this.spawn().postMessage({ type: 'init' } satisfies ToWorker);
  }

  private spawn(): Worker {
    const w = new Worker(new URL('../worker/pyodide.worker.ts', import.meta.url), {
      type: 'module',
    });
    w.onmessage = (e: MessageEvent<FromWorker>) => this.handle(e.data);
    w.onerror = (e) => this.fail(new Error(e.message || 'Worker crashed'));
    this.worker = w;
    return w;
  }

  private ensure(): Worker {
    return this.worker ?? this.spawn();
  }

  /** Kill and respawn. The only way to stop a wedged run. */
  cancel(reason: Error = new CancelledError()): void {
    this.worker?.terminate();
    this.worker = null;
    this.ready = false;
    this.fail(reason);
    this.spawn().postMessage({ type: 'init' } satisfies ToWorker);
  }

  private fail(err: Error): void {
    const p = this.pending;
    this.pending = null;
    if (p?.watchdog) clearTimeout(p.watchdog);
    p?.reject(err);
  }

  run(source: string, opts: Partial<RunOptions> = {}): Promise<Trace> {
    const o = { ...DEFAULT_RUN_OPTIONS, ...opts };
    if (this.pending) return Promise.reject(new Error('A run is already in flight.'));

    const worker = this.ensure();
    const runId = this.nextRunId++;

    return new Promise<Trace>((resolve, reject) => {
      const watchdog = setTimeout(() => {
        this.cancel(new TimeoutError(o.maxSeconds * WATCHDOG_FACTOR));
      }, o.maxSeconds * WATCHDOG_FACTOR * 1000);

      this.pending = { runId, resolve, reject, parts: [], watchdog };
      worker.postMessage({
        type: 'run',
        runId,
        source,
        ...o,
      } satisfies ToWorker);
    });
  }

  private handle(msg: FromWorker): void {
    switch (msg.type) {
      case 'ready':
        this.ready = true;
        this.pyVersion = msg.pyVersion;
        this.pyodideVersion = msg.pyodideVersion;
        this.events.onReady?.(msg.pyVersion, msg.pyodideVersion);
        return;

      case 'progress':
        this.events.onProgress?.(msg.phase, msg.frames);
        return;

      case 'chunk': {
        const p = this.pending;
        if (!p || p.runId !== msg.runId) return; // stale run, ignore
        p.parts[msg.seq] = msg.bytes;
        return;
      }

      case 'done': {
        const p = this.pending;
        if (!p || p.runId !== msg.runId) return;
        this.pending = null;
        if (p.watchdog) clearTimeout(p.watchdog);

        if (p.parts.length !== msg.chunks || p.parts.some((c) => c === undefined)) {
          p.reject(new Error('Trace transfer incomplete — chunks were dropped.'));
          return;
        }

        try {
          const trace = decodeTrace(p.parts, msg.durationMs);
          validateTraceInDev(trace);
          p.resolve(trace);
        } catch (err) {
          p.reject(err instanceof Error ? err : new Error(String(err)));
        }
        return;
      }

      case 'error':
        this.fail(new Error(msg.message));
        return;
    }
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
  }
}

/** Reassemble chunks and parse. Concatenating bytes before decoding matters —
 *  decoding each chunk separately could split a multi-byte UTF-8 sequence
 *  across the boundary. */
function decodeTrace(parts: Uint8Array[], durationMs: number): Trace {
  const total = parts.reduce((n, c) => n + c.length, 0);
  const all = new Uint8Array(total);
  let off = 0;
  for (const c of parts) {
    all.set(c, off);
    off += c.length;
  }
  const raw = JSON.parse(new TextDecoder().decode(all)) as Partial<Trace>;
  return {
    frames: raw.frames ?? [],
    source: raw.source ?? '',
    stdout: raw.stdout ?? '',
    error: raw.error ?? undefined,
    truncated: raw.truncated ?? false,
    meta: {
      frameCount: raw.frames?.length ?? 0,
      durationMs,
      pyVersion: raw.meta?.pyVersion ?? '',
      pyodideVersion: PYODIDE_VERSION,
      userLineCount: raw.meta?.userLineCount ?? 0,
    },
  };
}
