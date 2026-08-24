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
import { GridView } from './GridView';
import { LinkedListView } from './LinkedListView';
import { TreeView } from './TreeView';

export function ViewRouter({
  specs,
  frame,
  prevFrame,
  reader,
}: {
  specs: ViewSpec[];
  frame: Frame;
  prevFrame: Frame | null;
  reader: FrameReader;
}) {
  if (specs.length === 0) {
    return null;
  }

  return (
    <>
      {specs.map((spec) => {
        switch (spec.kind) {
          case 'array':
            return (
              <ArrayView
                key={spec.varName}
                spec={spec}
                frame={frame}
                prevFrame={prevFrame}
                reader={reader}
              />
            );
          case 'grid':
            return (
              <GridView
                key={spec.varName}
                spec={spec}
                frame={frame}
                prevFrame={prevFrame}
                reader={reader}
              />
            );
          case 'linkedlist':
            return (
              <LinkedListView
                key={spec.varName}
                spec={spec}
                frame={frame}
                prevFrame={prevFrame}
                reader={reader}
              />
            );
          case 'tree':
            return (
              <TreeView
                key={spec.varName}
                spec={spec}
                frame={frame}
                prevFrame={prevFrame}
                reader={reader}
              />
            );
          // calltree is whole-trace, not per-fn, and needs `index`/`onJump`
          // rather than a single Frame — App.tsx renders CallTreeView
          // directly rather than routing it through this per-fn switch.
          case 'calltree':
          case 'vars':
            return null;
        }
      })}
    </>
  );
}
