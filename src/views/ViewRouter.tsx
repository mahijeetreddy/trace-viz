/**
 * ViewSpec -> component. The "visualization stage" middle column: renders
 * every spec above the confidence threshold for the currently active
 * function, sorted highest confidence first. VarsPanel is not routed here —
 * it's a separate, always-visible column (PLAN §6 layout).
 */

import type { Frame } from '../types';
import type { FrameReader } from '../engine/resolve';
import type { ViewSpec } from '../infer/types';
import { ArrayView } from './ArrayView';

export function ViewRouter({
  specs,
  fn,
  frame,
  prevFrame,
  reader,
}: {
  specs: ViewSpec[];
  fn: string;
  frame: Frame;
  prevFrame: Frame | null;
  reader: FrameReader;
}) {
  if (specs.length === 0) {
    return <div className="p-3 text-muted">no shaped variables detected in {fn}()</div>;
  }

  return (
    <div className="flex h-full flex-col overflow-auto">
      {specs.map((spec) => {
        switch (spec.kind) {
          case 'array':
            return (
              <ArrayView
                key={spec.varName}
                spec={spec}
                fn={fn}
                frame={frame}
                prevFrame={prevFrame}
                reader={reader}
              />
            );
          // grid/linkedlist/tree/calltree land in M4/M5. inferViews() never
          // emits them yet, so this is unreachable today — kept exhaustive so
          // adding a heuristic without a matching case is a type error, not a
          // silent no-render.
          case 'grid':
          case 'linkedlist':
          case 'tree':
          case 'calltree':
          case 'vars':
            return null;
        }
      })}
    </div>
  );
}
