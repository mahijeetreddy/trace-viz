/**
 * `ui/ExamplePicker.tsx` — named in PLAN §2's file layout, never built. The
 * single highest-impact UI gap: a first-time visitor otherwise lands on
 * three empty panes and a blank textarea with no way to see the tool do
 * anything without writing or finding Python themselves.
 *
 * Deliberately a hand-built dropdown rather than a native <select> — a
 * native select inherits OS chrome that can't be made to match the
 * near-monochrome/monospace instrument look the rest of the app commits to.
 */

import { useEffect, useRef, useState } from 'react';

const EXAMPLES: { file: string; label: string }[] = [
  { file: 'two_sum.py', label: 'Two Sum' },
  { file: 'binary_search.py', label: 'Binary Search' },
  { file: 'sliding_window.py', label: 'Longest Unique Substring' },
  { file: 'lc_1143_lcs.py', label: 'Longest Common Subsequence' },
  { file: 'merge_sort.py', label: 'Merge Sort' },
  { file: 'reverse_linked_list.py', label: 'Reverse Linked List' },
  { file: 'n_queens.py', label: 'N-Queens' },
  { file: 'tree_max_depth.py', label: 'Max Depth of Binary Tree' },
];

export function ExamplePicker({ onPick }: { onPick: (source: string) => void }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState<string | null>(null);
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

  async function pick(file: string) {
    setLoading(file);
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}examples/${file}`);
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      const text = await res.text();
      onPick(text);
      setOpen(false);
    } catch {
      // The picker is a convenience, not load-bearing — a failed fetch
      // (offline, deployed without the public/ dir) just leaves the menu
      // open rather than crashing anything.
    } finally {
      setLoading(null);
    }
  }

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        title="Load a bundled example"
        className="border border-hairline px-3 py-0.5 text-muted transition-colors hover:border-read hover:text-ink"
      >
        examples ▾
      </button>
      {open && (
        <div className="absolute left-0 top-full z-40 mt-1 w-64 border border-hairline bg-panel">
          {EXAMPLES.map((ex) => (
            <button
              key={ex.file}
              onClick={() => pick(ex.file)}
              disabled={loading !== null}
              className="block w-full border-b border-hairline/50 px-3 py-1.5 text-left text-ink last:border-0 hover:bg-write/10 disabled:cursor-wait"
            >
              {loading === ex.file ? '…' : ex.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
