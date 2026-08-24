/**
 * One shared presentational component for every "this pane is empty, here's
 * why" message — before this each pane wrote its own ad hoc muted-text div
 * with inconsistent padding and no shared tone.
 */

import type { ReactNode } from 'react';

export function EmptyState({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center p-4 text-center text-muted">
      {children}
    </div>
  );
}
