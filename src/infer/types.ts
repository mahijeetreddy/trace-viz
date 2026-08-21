/**
 * The inference layer's output contract. `infer/index.ts` takes a whole Trace
 * and produces these; `views/ViewRouter.tsx` takes one and picks a component.
 * Heuristics get ~80%; the other 20% is `# viz:` directives (directives.ts),
 * which set confidence to 1.0 and are never second-guessed.
 */

export interface PointerSpec {
  varName: string;
  /** Reserved for future per-pointer distinction; all pointers currently
   *  render in the single amber "marker" role per the four-color rule in
   *  PLAN §6 — a fifth accent color would devalue the other four. */
  color: 'mark';
}

export interface WindowSpec {
  loVar: string;
  hiVar: string;
}

export type ViewSpec =
  | {
      kind: 'array';
      varName: string;
      pointers: PointerSpec[];
      window?: WindowSpec;
      confidence: number;
    }
  | { kind: 'grid'; varName: string; rowVar?: string; colVar?: string; confidence: number }
  | { kind: 'linkedlist'; varName: string; nextAttr: string; confidence: number }
  | { kind: 'tree'; varName: string; childAttrs: string[]; confidence: number }
  | { kind: 'calltree'; confidence: number }
  | { kind: 'vars' };

/** Everything the inference layer knows about one function's scope, ready for
 *  ViewRouter. `fn` matches StackEntry.fn — the active call's function name. */
export type ViewsByFn = Map<string, ViewSpec[]>;

export const CONFIDENCE_THRESHOLD = 0.5;
