/**
 * Read-only code display with a current-line highlight driven by `frame.line`.
 *
 * The highlight is dispatched as a CodeMirror StateEffect, not a React prop
 * flowing into re-rendered JSX — at 60fps during a scrub, rebuilding the
 * EditorState every frame would be the first thing to drop frames. React only
 * mounts this component once per source string; after that, playback talks to
 * CodeMirror directly.
 */

import { useEffect, useRef } from 'react';
import { python } from '@codemirror/lang-python';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { EditorState, StateEffect, StateField } from '@codemirror/state';
import { basicSetup } from 'codemirror';

const setLine = StateEffect.define<number>();

const lineField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setLine)) {
        deco = Decoration.none;
        if (e.value > 0 && e.value <= tr.state.doc.lines) {
          const ln = tr.state.doc.line(e.value);
          deco = Decoration.set([lineDeco.range(ln.from)]);
        }
      }
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const lineDeco = Decoration.line({ attributes: { class: 'cm-current-line' } });

/** Dims the appended `# input:` driver block once the user's own source ends. */
function dimBeyond(userLineCount: number) {
  return EditorView.decorations.of((view) => {
    const total = view.state.doc.lines;
    if (userLineCount >= total) return Decoration.none;
    const marks = [];
    for (let l = userLineCount + 1; l <= total; l++) {
      marks.push(Decoration.line({ attributes: { class: 'cm-driver-line' } }).range(
        view.state.doc.line(l).from,
      ));
    }
    return Decoration.set(marks);
  });
}

const theme = EditorView.theme(
  {
    '&': { height: '100%', backgroundColor: 'transparent', fontSize: '13px' },
    '.cm-scroller': { fontFamily: 'var(--font-mono)', overflow: 'auto' },
    '.cm-gutters': {
      backgroundColor: 'transparent',
      color: 'var(--color-muted)',
      border: 'none',
    },
    '.cm-activeLineGutter': { backgroundColor: 'transparent' },
    '.cm-content': { caretColor: 'transparent' },
    '.cm-current-line': {
      backgroundColor: 'color-mix(in srgb, var(--color-read) 16%, transparent)',
      borderLeft: '2px solid var(--color-read)',
      transition:
        'background-color var(--anim-step) var(--ease-standard), border-color var(--anim-step) var(--ease-standard)',
    },
    '.cm-driver-line': { opacity: '0.45' },
    '&.cm-focused': { outline: 'none' },
  },
  { dark: true },
);

export interface CodePaneHandle {
  setLine: (line: number) => void;
}

export function CodePane({
  source,
  userLineCount,
  onReady,
}: {
  source: string;
  userLineCount: number;
  onReady?: (handle: CodePaneHandle) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);

  useEffect(() => {
    if (!host.current) return;
    const state = EditorState.create({
      doc: source,
      extensions: [
        basicSetup,
        lineNumbers(),
        python(),
        EditorState.readOnly.of(true),
        lineField,
        dimBeyond(userLineCount),
        theme,
        keymap.of([]),
      ],
    });
    const v = new EditorView({ state, parent: host.current });
    view.current = v;
    onReady?.({
      setLine: (line) => v.dispatch({ effects: setLine.of(line) }),
    });
    return () => v.destroy();
    // Deliberately keyed on [source, userLineCount] only: `onReady` is a
    // mount-time callback, not a reactive dependency — including it would
    // rebuild the editor (and lose scroll position) on every parent render.
  }, [source, userLineCount]);

  return <div ref={host} className="h-full min-h-0" />;
}
