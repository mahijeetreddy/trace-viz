/**
 * Playback state. Deliberately thin: `trace`, `index`, `playing`, `speed`.
 *
 * The discipline that matters is upstream of this file — every view renders
 * from `render(frame)`, a pure function of the current frame, and holds no
 * animation state of its own. That's what makes reverse-stepping free and is
 * why this store doesn't need to know anything about views.
 *
 * Selectors are exported alongside the store so components can subscribe
 * narrowly (e.g. just `index`) instead of the whole store — a scrub at 60fps
 * must not re-render the code pane's line-highlight extension via React, only
 * via the CodeMirror effect that reads `index` directly.
 */

import { create } from 'zustand';
import type { Trace } from '../types';
import { FrameReader } from '../engine/resolve';

export type RunState = 'idle' | 'booting' | 'running' | 'ready' | 'error';

interface TraceState {
  trace: Trace | null;
  reader: FrameReader | null;
  index: number;
  playing: boolean;
  /** Frames advanced per second while playing. */
  fps: number;
  runState: RunState;
  runError: string | null;

  load: (trace: Trace) => void;
  clear: () => void;
  setIndex: (i: number) => void;
  step: (delta: number) => void;
  play: () => void;
  pause: () => void;
  toggle: () => void;
  setFps: (fps: number) => void;
  setRunState: (s: RunState, error?: string | null) => void;
}

const DEFAULT_FPS = 6;

export const useTrace = create<TraceState>((set, get) => ({
  trace: null,
  reader: null,
  index: 0,
  playing: false,
  fps: DEFAULT_FPS,
  runState: 'idle',
  runError: null,

  load: (trace) =>
    set({
      trace,
      reader: new FrameReader(trace),
      index: 0,
      playing: false,
      runState: 'ready',
      runError: null,
    }),

  clear: () =>
    set({ trace: null, reader: null, index: 0, playing: false, runState: 'idle' }),

  setIndex: (i) => {
    const n = get().trace?.frames.length ?? 0;
    if (n === 0) return;
    const clamped = Math.max(0, Math.min(n - 1, i));
    set({ index: clamped, playing: clamped >= n - 1 ? false : get().playing });
  },

  step: (delta) => get().setIndex(get().index + delta),

  play: () => {
    const { trace, index } = get();
    if (!trace || trace.frames.length === 0) return;
    // Restart from the top if already at the end, rather than a no-op play.
    set({ playing: true, index: index >= trace.frames.length - 1 ? 0 : index });
  },

  pause: () => set({ playing: false }),

  toggle: () => (get().playing ? get().pause() : get().play()),

  setFps: (fps) => set({ fps: Math.max(0.5, Math.min(120, fps)) }),

  setRunState: (s, error = null) => set({ runState: s, runError: error }),
}));

// Narrow selectors — import these instead of destructuring the whole store.
export const selectIndex = (s: TraceState) => s.index;
export const selectPlaying = (s: TraceState) => s.playing;
export const selectFrameCount = (s: TraceState) => s.trace?.frames.length ?? 0;
