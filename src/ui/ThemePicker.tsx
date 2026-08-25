/**
 * Theme switcher — same hand-built dropdown pattern as ExamplePicker.tsx.
 * Each option shows a small swatch of that theme's own three accent colors
 * so the choice is visible before you commit to it, not just a name.
 */

import { useEffect, useRef, useState } from 'react';
import { THEME_LABELS, THEMES, useTheme, type ThemeName } from '../store/useTheme';

// Read directly from index.css's [data-theme] blocks rather than duplicating
// the hex values here — one source of truth for what each theme looks like.
const SWATCH_VARS: [string, string, string] = ['--t-read', '--t-write', '--t-mark'];

function Swatch({ theme }: { theme: ThemeName }) {
  const style = { colorScheme: 'dark' } as const;
  return (
    <span className="flex gap-0.5" style={style} data-theme={theme}>
      {SWATCH_VARS.map((v) => (
        <span
          key={v}
          className="size-2.5 rounded-full"
          style={{ backgroundColor: `var(${v})` }}
        />
      ))}
    </span>
  );
}

export function ThemePicker() {
  const theme = useTheme((s) => s.theme);
  const setTheme = useTheme((s) => s.setTheme);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDocClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        title="Theme"
        className="flex items-center gap-1.5 text-muted transition-colors hover:text-ink"
      >
        <Swatch theme={theme} />
        <span className="hidden sm:inline">{THEME_LABELS[theme]}</span>
      </button>
      {open && (
        <div className="absolute right-0 top-full z-40 mt-1 w-44 border border-hairline bg-panel">
          {THEMES.map((t) => (
            <button
              key={t}
              onClick={() => {
                setTheme(t);
                setOpen(false);
              }}
              className={`flex w-full items-center gap-2 border-b border-hairline/50 px-3 py-1.5 text-left last:border-0 hover:bg-write/10 ${
                t === theme ? 'text-ink' : 'text-muted'
              }`}
            >
              <Swatch theme={t} />
              {THEME_LABELS[t]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
