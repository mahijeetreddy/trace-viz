/**
 * Global playback keybinds. Attached once at the app root; the playback
 * bindings (space/arrows/home/end/,/.) read from useTrace directly since the
 * store is already the single source of truth for that state. `run`/`cancel`
 * /`help` live outside the store (tied to the Runner instance and `editing`
 * state in App.tsx), so those three are passed in as callbacks instead.
 *
 * Always attached, not gated on `editing`: the existing focus guard below
 * (skip when typing in the textarea) already does the real work of not
 * interfering while the user is writing code, so there's no need for a
 * second layer of gating on top of it.
 */

import { useEffect, useRef } from 'react';
import { useTrace } from '../store/useTrace';

export interface KeybindHandlers {
  /** `R` — run (or re-run) the current source. */
  onRun?: () => void;
  /** `Esc` — cancel an in-flight run. Falls back to pausing playback when
   *  nothing is running, so Esc always does *something* sensible. */
  onCancel?: () => void;
  /** `?` — toggle the keybind help overlay. */
  onHelp?: () => void;
}

export function useKeybinds(handlers: KeybindHandlers): void {
  // Ref, not a dependency array entry: `handlers` is a fresh object literal
  // every render (App.tsx re-renders on every keystroke while editing), and
  // depending on it directly would tear down and reattach the window
  // listener on every one of those — wasteful, though not incorrect, since
  // this is the exact kind of churn a ref sidesteps for free.
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    // Non-text inputs (the scrub slider is `<input type="range">`) still
    // have tagName === 'INPUT', so guarding on the tag alone swallows every
    // keybind the moment the user drags the scrubber and it keeps focus —
    // '?', Space, arrows, all of it, silently. Only actual text-entry
    // widgets should suppress the global bindings.
    const TEXT_INPUT_TYPES = new Set(['text', 'search', 'email', 'password', 'number', 'tel', 'url']);
    function isTextEntry(t: HTMLElement): boolean {
      if (t.tagName === 'TEXTAREA' || t.isContentEditable) return true;
      if (t.tagName === 'INPUT') return TEXT_INPUT_TYPES.has((t as HTMLInputElement).type);
      return false;
    }

    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null;
      if (t && isTextEntry(t)) return;
      const h = handlersRef.current;
      const s = useTrace.getState();
      switch (e.key) {
        case ' ':
          e.preventDefault();
          s.toggle();
          break;
        case 'ArrowRight':
          e.preventDefault();
          s.step(e.shiftKey ? 10 : 1);
          break;
        case 'ArrowLeft':
          e.preventDefault();
          s.step(e.shiftKey ? -10 : -1);
          break;
        case 'Home':
          e.preventDefault();
          s.setIndex(0);
          break;
        case 'End':
          e.preventDefault();
          s.setIndex((s.trace?.frames.length ?? 1) - 1);
          break;
        case ',':
          s.setFps(s.fps / 1.5);
          break;
        case '.':
          s.setFps(s.fps * 1.5);
          break;
        case 'r':
        case 'R':
          e.preventDefault();
          h.onRun?.();
          break;
        case 'Escape':
          e.preventDefault();
          if (h.onCancel) h.onCancel();
          else s.pause();
          break;
        case '?':
          e.preventDefault();
          h.onHelp?.();
          break;
      }
    }

    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/** Single source of truth for the `?` overlay's contents — also referenced
 *  by KeybindHelp.tsx so the two never drift apart. */
export const KEYBIND_TABLE: [string, string][] = [
  ['Space', 'play / pause'],
  ['←  /  →', 'step back / forward'],
  ['Shift + ←/→', 'jump 10 frames'],
  ['Home / End', 'jump to first / last frame'],
  [', / .', 'speed down / up'],
  ['R', 'run'],
  ['Esc', 'cancel run (or pause)'],
  ['?', 'toggle this help'],
];
