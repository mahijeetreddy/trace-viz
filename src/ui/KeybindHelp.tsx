/**
 * The `?` overlay named in PLAN §6 ("Show them in a `?` overlay") — never
 * built until now. A flat scrim + one hairline-bordered panel, no shadows or
 * rounded corners, matching the instrument aesthetic everywhere else.
 */

import { useEffect } from 'react';
import { KEYBIND_TABLE } from '../lib/keybinds';

export function KeybindHelp({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape' || e.key === '?') onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-surface/80"
      onClick={onClose}
    >
      <div
        className="w-80 border border-hairline bg-panel"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-hairline px-3 py-1.5">
          <span className="text-muted">keybinds</span>
          <button onClick={onClose} className="text-muted hover:text-ink" title="Esc">
            ✕
          </button>
        </div>
        <table className="w-full">
          <tbody>
            {KEYBIND_TABLE.map(([key, action]) => (
              <tr key={key} className="border-b border-hairline/50 last:border-0">
                <td className="whitespace-nowrap px-3 py-1.5 text-mark">{key}</td>
                <td className="px-3 py-1.5 text-ink">{action}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
