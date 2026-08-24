/**
 * Export the current array view as a WebM clip (PLAN §6/M6: "export current
 * view as GIF or WebM"). WebM, not GIF: `MediaRecorder` + `canvas
 * .captureStream()` are native browser APIs that do this with zero added
 * dependencies, where a GIF encoder would mean either a new library or
 * writing LZW-based GIF89a encoding from scratch — neither fits CLAUDE.md's
 * closed dependency list for what the plan itself frames as a nice-to-have.
 *
 * Drives arrayCanvas.ts's `drawArrayFrame` off-screen across the trace, the
 * same function the live canvas ArrayView uses — one rendering source of
 * truth, two callers.
 */

import type { Trace } from '../types';
import type { FrameReader } from '../engine/resolve';
import {
  drawArrayFrame,
  frameArrayData,
  readArrayCanvasColors,
  type ArraySpec,
} from '../views/arrayCanvas';

export interface ExportProgress {
  frame: number;
  total: number;
}

export interface ExportOptions {
  fps?: number;
  maxFrames?: number;
  width?: number;
  height?: number;
  onProgress?: (p: ExportProgress) => void;
}

const DEFAULT_FPS = 24;
// Exporting every frame of a 200k-frame trace at real-time pacing would take
// hours regardless of fps. Subsampling caps clip length (and export wall
// time) at a fixed bound no matter how large the trace is — same principle
// as heuristics/shared.ts's sampleFrames for inference, applied to render
// time instead of analysis time. 900 frames @ 24fps = a 37.5s clip.
const DEFAULT_MAX_FRAMES = 900;
const DEFAULT_W = 640;
const DEFAULT_H = 160;

type CaptureCanvas = HTMLCanvasElement & { captureStream(fps?: number): MediaStream };

export function canExportWebm(): boolean {
  return (
    typeof MediaRecorder !== 'undefined' &&
    typeof document !== 'undefined' &&
    typeof (document.createElement('canvas') as Partial<CaptureCanvas>).captureStream === 'function'
  );
}

function pickMimeType(): string {
  const candidates = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
  for (const c of candidates) {
    if (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(c)) {
      return c;
    }
  }
  return 'video/webm';
}

/** Frame indices spanning the whole trace, evenly subsampled down to at most
 *  `maxFrames` — the clip always covers start-to-end, never just a prefix. */
function frameIndices(total: number, maxFrames: number): number[] {
  if (total <= maxFrames) return Array.from({ length: total }, (_, i) => i);
  const stride = total / maxFrames;
  const out: number[] = [];
  for (let i = 0; i < maxFrames; i++) out.push(Math.min(total - 1, Math.round(i * stride)));
  return out;
}

export async function exportArrayAsWebm(
  trace: Trace,
  reader: FrameReader,
  spec: ArraySpec,
  opts: ExportOptions = {},
): Promise<Blob> {
  if (!canExportWebm()) {
    throw new Error('WebM export needs MediaRecorder + canvas.captureStream, not available here.');
  }
  const fps = opts.fps ?? DEFAULT_FPS;
  const maxFrames = opts.maxFrames ?? DEFAULT_MAX_FRAMES;
  const width = opts.width ?? DEFAULT_W;
  const height = opts.height ?? DEFAULT_H;

  const canvas = document.createElement('canvas') as CaptureCanvas;
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas context unavailable.');
  const colors = readArrayCanvasColors();

  const indices = frameIndices(trace.frames.length, maxFrames);
  const stream = canvas.captureStream(fps);
  const recorder = new MediaRecorder(stream, { mimeType: pickMimeType() });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };

  const stopped = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: 'video/webm' }));
    recorder.onerror = (e) => {
      const err = (e as unknown as { error?: unknown }).error;
      reject(err instanceof Error ? err : new Error('MediaRecorder error'));
    };
  });

  recorder.start();
  const frameMs = 1000 / fps;
  try {
    for (let i = 0; i < indices.length; i++) {
      const idx = indices[i]!;
      const frame = reader.at(idx);
      const prevFrame = idx > 0 ? reader.at(idx - 1) : null;
      const data = frameArrayData(spec, frame, prevFrame, reader);
      // A frame where the array isn't currently in scope (e.g. before the
      // function's first line, or after it returns) just repeats the last
      // drawn frame rather than flashing blank — draw only when we have data.
      if (data) drawArrayFrame(ctx, data, width, height, colors);
      opts.onProgress?.({ frame: i + 1, total: indices.length });
      // Paces the loop to real time so captureStream's periodic sampling
      // actually observes each draw — there's no "push this exact frame"
      // API, captureStream(fps) polls the canvas at that rate continuously.
      await new Promise((r) => setTimeout(r, frameMs));
    }
  } finally {
    recorder.stop();
  }
  return stopped;
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
