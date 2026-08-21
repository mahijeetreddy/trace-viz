/**
 * Global playback keybinds. Attached once at the app root; components read
 * from useTrace directly rather than passing callbacks down, since the store
 * is already the single source of truth for playback state.
 */

import { useEffect } from 'react';
import { useTrace } from '../store/useTrace';

export function useKeybinds(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;

    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) {
        return;
      }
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
        case 'Escape':
          s.pause();
          break;
      }
    }

    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled]);
}
