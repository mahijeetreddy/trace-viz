/**
 * Message protocol between the main thread and the Pyodide worker.
 *
 * The trace crosses the boundary as chunked UTF-8 bytes in a transferable
 * Uint8Array, not as a string. A string would be structured-cloned (a full copy
 * on top of the copy out of the wasm heap); a transferable is zero-copy.
 * Chunking lets the UI show progress and bounds peak memory instead of
 * materializing one terminal payload.
 */

import type { RunOptions } from '../types';

export type Phase = 'loading-pyodide' | 'running' | 'serializing';

export type ToWorker =
  | { type: 'init' }
  | ({ type: 'run'; runId: number; source: string } & RunOptions);

export type FromWorker =
  | { type: 'ready'; pyVersion: string; pyodideVersion: string }
  | { type: 'progress'; phase: Phase; frames?: number }
  /** One slice of the trace JSON, in order. Reassemble by `seq`, then decode. */
  | { type: 'chunk'; runId: number; seq: number; bytes: Uint8Array }
  | { type: 'done'; runId: number; chunks: number; durationMs: number }
  | { type: 'error'; runId?: number; message: string };

/** Bytes per chunk. Large enough that per-message overhead is noise, small
 *  enough that a 20MB trace still yields visible progress. */
export const CHUNK_BYTES = 1 << 20; // 1 MiB
