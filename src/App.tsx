import { useEffect, useMemo, useRef, useState } from 'react';
import { Runner, TimeoutError } from './engine/runner';
import type { Phase } from './worker/protocol';
import { prepareSource } from './lib/prepareSource';
import { useKeybinds } from './lib/keybinds';
import { useTrace } from './store/useTrace';
import { CodePane, type CodePaneHandle } from './ui/CodePane';
import { Transport } from './ui/Transport';
import { ErrorPanel } from './ui/ErrorPanel';
import { VarsPanel } from './views/VarsPanel';
import { StdoutPanel } from './views/StdoutPanel';
import { ViewRouter } from './views/ViewRouter';
import { inferViews, parseDirectives, viewsForFrame, type InferResult } from './infer';

const DEFAULT_SOURCE = `def two_sum(nums, target):
    seen = {}
    for i, n in enumerate(nums):
        need = target - n
        if need in seen:
            return [seen[need], i]
        seen[n] = i
    return []

# input:
# print(two_sum([2, 7, 11, 15], 9))
`;

export default function App() {
  const runner = useRef<Runner | null>(null);
  const [ready, setReady] = useState(false);
  const [versions, setVersions] = useState({ py: '', pyodide: '' });
  const [phase, setPhase] = useState<Phase | null>(null);
  const [source, setSource] = useState(DEFAULT_SOURCE);
  const [editing, setEditing] = useState(true);
  const [inferred, setInferred] = useState<InferResult | null>(null);
  const codePane = useRef<CodePaneHandle | null>(null);

  const trace = useTrace((s) => s.trace);
  const reader = useTrace((s) => s.reader);
  const index = useTrace((s) => s.index);
  const runState = useTrace((s) => s.runState);
  const runError = useTrace((s) => s.runError);
  const { load, setRunState } = useTrace.getState();

  useKeybinds(!editing);

  useEffect(() => {
    if (runner.current) return; // StrictMode double-invoke guard
    const r = new Runner({
      onProgress: setPhase,
      onReady: (py, pyodide) => {
        setReady(true);
        setPhase(null);
        setVersions({ py, pyodide });
      },
    });
    runner.current = r;
    r.start();
    // No cleanup: StrictMode invokes mount -> cleanup -> mount synchronously
    // in dev, and disposing here would terminate the worker mid-boot between
    // those two mounts while `runner.current` (still set from the first
    // mount) blocks a replacement from spawning — a dead worker with nothing
    // to restart it. The app is a single long-lived page; the worker dies
    // with the tab.
  }, []);

  const frame = useMemo(() => reader?.at(index) ?? null, [reader, index]);
  const prevFrame = useMemo(
    () => (reader && index > 0 ? reader.at(index - 1) : null),
    [reader, index],
  );

  // Line highlight follows the store directly — bypasses React so a 60fps
  // scrub never re-renders CodePane.
  useEffect(() => {
    return useTrace.subscribe((s) => {
      const r = s.reader;
      if (!r) return;
      codePane.current?.setLine(r.at(s.index).line);
    });
  }, []);

  async function handleRun() {
    if (!runner.current || runState === 'running') return;
    setRunState('running');
    setEditing(false);
    setInferred(null);
    const prepared = prepareSource(source);
    // ignore-lines directives are a tracer-side lever: they must be known
    // before this run starts, not after — reading them off the trace we're
    // about to produce would be a chicken-and-egg problem.
    const ignoreLines = parseDirectives(source)
      .directives.filter((d): d is Extract<typeof d, { kind: 'ignore-lines' }> => d.kind === 'ignore-lines')
      .map((d): [number, number] => [d.from, d.to]);
    try {
      const t = await runner.current.run(prepared.runnable, {
        userLineCount: prepared.userLineCount,
        ignoreLines,
      });
      load(t);
      codePane.current?.setLine(t.frames[0]?.line ?? 0);
      const r = useTrace.getState().reader;
      if (r) setInferred(inferViews(t, r));
    } catch (e) {
      const msg =
        e instanceof TimeoutError
          ? e.message
          : e instanceof Error
            ? e.message
            : String(e);
      setRunState('error', msg);
    }
  }

  function handleEdit() {
    setEditing(true);
    setInferred(null);
    useTrace.getState().clear();
  }

  const activeFn = frame?.stack[frame.stack.length - 1]?.fn ?? null;
  const stageSpecs = useMemo(
    () => (inferred && activeFn ? viewsForFrame(inferred.views, activeFn) : []),
    [inferred, activeFn],
  );

  const displaySource = trace?.source ?? source;
  const userLineCount = trace?.meta.userLineCount ?? displaySource.split('\n').length;

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-3 border-b border-hairline px-4 py-2">
        <span className="tracking-widest text-ink">TRACE</span>
        <div className="ml-auto flex items-center gap-3">
          <StatusDot ready={ready} phase={phase} runState={runState} />
          <span className="text-muted">
            {ready
              ? `python ${versions.py} · pyodide ${versions.pyodide}`
              : (phase ?? 'starting')}
          </span>
        </div>
      </header>

      <main className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[1fr_0.9fr_0.7fr]">
        <section className="flex min-h-0 flex-col border-hairline md:border-r">
          <div className="flex items-center gap-2 border-b border-hairline px-3 py-1.5">
            <span className="text-muted">source</span>
            <div className="ml-auto flex gap-2">
              {editing ? (
                <button
                  onClick={handleRun}
                  disabled={!ready || runState === 'running'}
                  className="border border-hairline px-3 py-0.5 text-ink transition-colors hover:border-read disabled:cursor-not-allowed disabled:text-muted disabled:hover:border-hairline"
                >
                  {runState === 'running' ? (phase ?? 'running…') : 'run'}
                </button>
              ) : (
                <button
                  onClick={handleEdit}
                  className="border border-hairline px-3 py-0.5 text-muted transition-colors hover:border-mark hover:text-ink"
                >
                  edit
                </button>
              )}
            </div>
          </div>

          <div className="min-h-0 flex-1">
            {editing ? (
              <textarea
                value={source}
                onChange={(e) => setSource(e.target.value)}
                spellCheck={false}
                className="h-full w-full resize-none bg-transparent px-4 py-3 font-mono text-ink outline-none"
              />
            ) : (
              <CodePane
                source={displaySource}
                userLineCount={userLineCount}
                onReady={(h) => (codePane.current = h)}
              />
            )}
          </div>

          {trace && (
            <>
              <ErrorPanel error={trace.error} truncated={trace.truncated} />
              {reader && (
                <div className="h-32 min-h-0 border-t border-hairline">
                  <div className="border-b border-hairline px-3 py-1 text-muted">
                    stdout
                  </div>
                  <StdoutPanel reader={reader} index={index} />
                </div>
              )}
              <Transport />
            </>
          )}
          {runState === 'error' && (
            <div className="border-t border-hairline px-4 py-2 text-mark">{runError}</div>
          )}
        </section>

        <section className="flex min-h-0 flex-col border-hairline md:border-r">
          <div className="border-b border-hairline px-3 py-1.5 text-muted">stage</div>
          {inferred?.warnings.length ? (
            <div className="border-b border-hairline px-3 py-2 text-mark">
              {inferred.warnings.map((w) => (
                <div key={w.line}>
                  line {w.line}: {w.message}
                </div>
              ))}
            </div>
          ) : null}
          {frame && reader && activeFn ? (
            <ViewRouter
              specs={stageSpecs}
              fn={activeFn}
              frame={frame}
              prevFrame={prevFrame}
              reader={reader}
            />
          ) : (
            <div className="flex h-full items-center justify-center text-muted">
              {editing ? 'run to see shaped views here' : 'no frame'}
            </div>
          )}
        </section>

        <section className="flex min-h-0 flex-col">
          {frame && reader ? (
            <VarsPanel frame={frame} prevFrame={prevFrame} reader={reader} only={inferred?.only} />
          ) : (
            <div className="flex h-full items-center justify-center text-muted">
              {editing ? 'paste a solution and hit run' : 'no frame'}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

function StatusDot({
  ready,
  phase,
  runState,
}: {
  ready: boolean;
  phase: Phase | null;
  runState: string;
}) {
  const color =
    runState === 'error'
      ? 'bg-mark'
      : ready
        ? 'bg-write'
        : phase
          ? 'bg-mark'
          : 'bg-muted';
  return <span className={`inline-block size-2 rounded-full ${color}`} />;
}
