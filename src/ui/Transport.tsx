/**
 * Play/pause/step/scrub/speed, plus the density strip — one tick per frame,
 * colored by event type, click-to-jump. It's the one thing worth making
 * beautiful: merge sort's recursive descent and binary search's short stub
 * should look visibly different at a glance.
 *
 * Playback advances via requestAnimationFrame with an accumulator, not
 * setInterval, which drifts and stutters under load.
 */

import { useEffect, useRef } from 'react';
import { useTrace } from '../store/useTrace';
import type { Event } from '../types';

const EVENT_COLOR: Record<Event, string> = {
  line: '#3a4150',
  call: '#a78bfa',
  return: '#2dd4bf',
  exception: '#f59e0b',
};

function usePlaybackLoop() {
  const raf = useRef<number | null>(null);
  const acc = useRef(0);
  const last = useRef<number | null>(null);

  useEffect(() => {
    function tick(t: number) {
      const s = useTrace.getState();
      if (!s.playing) {
        last.current = null;
        raf.current = requestAnimationFrame(tick);
        return;
      }
      if (last.current === null) last.current = t;
      acc.current += t - last.current;
      last.current = t;

      const frameTime = 1000 / s.fps;
      while (acc.current >= frameTime) {
        acc.current -= frameTime;
        const n = s.trace?.frames.length ?? 0;
        if (s.index >= n - 1) {
          s.pause();
          acc.current = 0;
          break;
        }
        s.step(1);
      }
      raf.current = requestAnimationFrame(tick);
    }
    raf.current = requestAnimationFrame(tick);
    return () => {
      if (raf.current !== null) cancelAnimationFrame(raf.current);
    };
  }, []);
}

function DensityStrip() {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let raf: number;
    function draw() {
      const s = useTrace.getState();
      const c = canvas.current;
      const frames = s.trace?.frames;
      if (c && frames && frames.length > 0) {
        const w = c.clientWidth || 1;
        const h = c.clientHeight || 1;
        if (c.width !== w) c.width = w;
        if (c.height !== h) c.height = h;
        const ctx = c.getContext('2d')!;
        ctx.clearRect(0, 0, w, h);
        const n = frames.length;
        for (let x = 0; x < w; x++) {
          const i = Math.min(n - 1, Math.floor((x / w) * n));
          ctx.fillStyle = EVENT_COLOR[frames[i]!.ev];
          ctx.fillRect(x, 0, 1, h);
        }
        const cursorX = (s.index / Math.max(1, n - 1)) * w;
        ctx.fillStyle = '#f59e0b';
        ctx.fillRect(Math.max(0, cursorX - 1), 0, 2, h);
      }
      raf = requestAnimationFrame(draw);
    }
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);

  const jump = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const s = useTrace.getState();
    const n = s.trace?.frames.length ?? 0;
    if (n === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = (e.clientX - rect.left) / rect.width;
    s.setIndex(Math.round(frac * (n - 1)));
  };

  return (
    <canvas
      ref={canvas}
      onMouseDown={jump}
      onMouseMove={(e) => e.buttons === 1 && jump(e)}
      className="h-6 w-full cursor-pointer"
    />
  );
}

export function Transport() {
  usePlaybackLoop();
  const index = useTrace((s) => s.index);
  const playing = useTrace((s) => s.playing);
  const fps = useTrace((s) => s.fps);
  const n = useTrace((s) => s.trace?.frames.length ?? 0);
  const { setIndex, step, toggle, setFps } = useTrace.getState();

  return (
    <div className="border-t border-hairline">
      <DensityStrip />
      {/* flex-wrap: at narrow (mobile) widths the fixed-width controls
          (5 icon buttons + counter + fps stepper) don't fit alongside a
          shrunk scrub bar without it — confirmed via a real overflow
          measurement (scrollWidth > clientWidth) at a 390px viewport, not
          just eyeballed. Wrapping the fps group to its own line fixes it
          without hiding any control. */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2">
        <button onClick={() => setIndex(0)} title="First frame (Home)" className="transport-btn">
          ⏮
        </button>
        <button onClick={() => step(-1)} title="Step back (←)" className="transport-btn">
          ◀
        </button>
        <button onClick={toggle} title="Play / pause (Space)" className="transport-btn w-8">
          {playing ? '⏸' : '▶'}
        </button>
        <button onClick={() => step(1)} title="Step forward (→)" className="transport-btn">
          ▶
        </button>
        <button onClick={() => setIndex(n - 1)} title="Last frame (End)" className="transport-btn">
          ⏭
        </button>

        <input
          type="range"
          min={0}
          max={Math.max(0, n - 1)}
          value={index}
          onChange={(e) => setIndex(Number(e.target.value))}
          title="Scrub"
          className="mx-3 min-w-24 flex-1 accent-[color:var(--color-read)]"
        />

        <span className="tabular-nums text-muted">
          {n > 0 ? `${index + 1} / ${n}` : '0 / 0'}
        </span>

        <div className="ml-auto flex items-center gap-1 sm:ml-3">
          <button onClick={() => setFps(fps / 1.5)} title="Slower (,)" className="transport-btn">
            −
          </button>
          <span className="w-12 text-center tabular-nums text-muted">{fps.toFixed(1)}fps</span>
          <button onClick={() => setFps(fps * 1.5)} title="Faster (.)" className="transport-btn">
            +
          </button>
        </div>
      </div>
    </div>
  );
}
