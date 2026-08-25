/**
 * Theme selection. Mirrors useTrace.ts's shape (thin zustand store) even
 * though the actual color-swap mechanism lives entirely in CSS
 * ([data-theme] blocks in index.css) — this store's only job is to own
 * *which* theme is selected and keep `<html data-theme>` and localStorage in
 * sync with it. No component reads colors through this store; they all go
 * on reading `var(--color-*)` the same way they always have.
 */

import { create } from 'zustand';

export const THEMES = ['instrument', 'tokyo-night', 'nord', 'catppuccin'] as const;
export type ThemeName = (typeof THEMES)[number];

export const THEME_LABELS: Record<ThemeName, string> = {
  instrument: 'Instrument',
  'tokyo-night': 'Tokyo Night',
  nord: 'Nord',
  catppuccin: 'Catppuccin',
};

const STORAGE_KEY = 'trace.theme';

function isThemeName(v: string | null): v is ThemeName {
  return !!v && (THEMES as readonly string[]).includes(v);
}

export function readStoredTheme(): ThemeName {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (isThemeName(stored)) return stored;
  } catch {
    // localStorage can throw in locked-down contexts (private browsing
    // quirks, embedded iframes) — falling back to the default is fine.
  }
  return 'instrument';
}

/** Applied directly, outside React — called once from main.tsx before the
 *  first render so there's no flash of the wrong theme, and again whenever
 *  the store's theme changes. */
export function applyTheme(theme: ThemeName): void {
  document.documentElement.dataset.theme = theme;
}

interface ThemeState {
  theme: ThemeName;
  setTheme: (theme: ThemeName) => void;
}

export const useTheme = create<ThemeState>((set) => ({
  theme: readStoredTheme(),
  setTheme: (theme) => {
    applyTheme(theme);
    try {
      localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      // Best-effort persistence — a failed write just means the choice
      // doesn't survive a reload, not worth surfacing as an error.
    }
    set({ theme });
  },
}));
