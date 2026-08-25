import { useEffect, useMemo, useRef, useState } from 'react';
import { CancelledError, Runner, TimeoutError } from './engine/runner';
import type { Phase } from './worker/protocol';
import { prepareSource } from './lib/prepareSource';
import { useKeybinds } from './lib/keybinds';
import { detectNeedsWrap, findTargetMethod, generateWrapCall } from './lib/wrapCall';
import { useTrace } from './store/useTrace';
import { CodePane, type CodePaneHandle } from './ui/CodePane';
import { Transport } from './ui/Transport';
import { ErrorPanel } from './ui/ErrorPanel';
import { EmptyState } from './ui/EmptyState';
import { ExamplePicker } from './ui/ExamplePicker';
import { KeybindHelp } from './ui/KeybindHelp';
import { ThemePicker } from './ui/ThemePicker';
import { VarsPanel } from './views/VarsPanel';
import { StdoutPanel } from './views/StdoutPanel';
import { ViewRouter } from './views/ViewRouter';
import { CallTreeView } from './views/CallTreeView';
import { CallStackStrip } from './views/CallStackStrip';
import { inferViews, parseDirectives, viewsForFrame, type InferResult, type ViewSpec } from './infer';
import { buildShareUrl, currentHash, decodeSource } from './lib/shareUrl';
import { canExportWebm, downloadBlob, exportArrayAsWebm, type ExportProgress } from './lib/exportVideo';

type ArraySpec = Extract<ViewSpec, { kind: 'array' }>;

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
  const [pendingAutoRun, setPendingAutoRun] = useState(false);
  const [shareStatus, setShareStatus] = useState<'idle' | 'copied' | 'error'>('idle');
  const [exportProgress, setExportProgress] = useState<ExportProgress | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [wrapWarnings, setWrapWarnings] = useState<string[]>([]);
  const [uncalledMethod, setUncalledMethod] = useState<string | null>(null);
  const [showHelp, setShowHelp] = useState(false);
  const codePane = useRef<CodePaneHandle | null>(null);

  const trace = useTrace((s) => s.trace);
  const reader = useTrace((s) => s.reader);
  const index = useTrace((s) => s.index);
  const runState = useTrace((s) => s.runState);
  const runError = useTrace((s) => s.runError);
  const { load, setRunState } = useTrace.getState();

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

  // Share links: decode the hash on load, pre-fill the editor, and run
  // automatically once Pyodide is ready — a recipient opening a share link
  // should see the working result, not an empty editor waiting for a click.
  useEffect(() => {
    const hash = currentHash();
    if (!hash) return;
    let cancelled = false;
    void decodeSource(hash).then((decoded) => {
      if (cancelled || decoded === null) return;
      setSource(decoded);
      setPendingAutoRun(true);
    });
    return () => {
      cancelled = true;
    };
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
    setUncalledMethod(null);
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

      // Safety net for anyone who ran without wrapping: a bare `class
      // Solution` with no call site produces a "successful" trace — no
      // Python error — that's just a handful of class-definition frames.
      // Reuses wrapCall's own detection so there's one source of truth for
      // "what would get wrapped," not a second copy of the same heuristic.
      if (!t.error && !t.stdout) {
        const target = findTargetMethod(source);
        if (target) {
          const everCalled = t.frames.some((f) => f.stack.some((e) => e.fn === target.methodName));
          if (!everCalled) setUncalledMethod(target.methodName);
        }
      }
    } catch (e) {
      // A deliberate Esc-cancel isn't a failure — revert quietly to idle
      // rather than surfacing an error banner for something the user asked
      // for. (engine/runner.ts's cancel() rejects the in-flight run() with
      // exactly this error, on purpose.)
      if (e instanceof CancelledError) {
        setRunState('idle');
        return;
      }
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
    setUncalledMethod(null);
    setWrapWarnings([]);
    useTrace.getState().clear();
  }

  function handleWrap() {
    const result = generateWrapCall(source);
    if (!result) return;
    setSource((s) => s + result.block);
    setWrapWarnings(result.warnings);
  }

  function handleCancel() {
    // Just fires the cancellation — handleRun's own catch block (above)
    // handles the resulting state transition once the rejected run()
    // promise actually lands, avoiding a race between this setting state
    // synchronously and that overwriting it moments later.
    if (runState === 'running') {
      runner.current?.cancel();
      // cancel() tears down and respawns the worker — Pyodide has to boot
      // again from scratch in the new one. Without this the button reads
      // "ready" against a worker that hasn't actually booted yet.
      setReady(false);
    } else {
      useTrace.getState().pause();
    }
  }

  // Fires once Pyodide finishes booting, if a share link pre-filled the
  // source before that happened (the common case: the worker is still
  // loading Pyodide when the page first paints).
  useEffect(() => {
    if (ready && pendingAutoRun) {
      setPendingAutoRun(false);
      void handleRun();
    }
    // Deliberately keyed on [ready, pendingAutoRun] only: handleRun closes
    // over `source`, which is exactly the value set by the hash-decode effect
    // just before this fires; re-running on every `source` edit would defeat
    // the point of "only auto-run the shared one".
  }, [ready, pendingAutoRun]);

  async function handleShare() {
    try {
      const url = await buildShareUrl(source);
      await navigator.clipboard.writeText(url);
      window.history.replaceState(null, '', url);
      setShareStatus('copied');
    } catch {
      setShareStatus('error');
    } finally {
      setTimeout(() => setShareStatus('idle'), 2500);
    }
  }

  async function handleExport(spec: ArraySpec) {
    if (!trace || !reader) return;
    setExportError(null);
    setExportProgress({ frame: 0, total: 0 });
    try {
      const blob = await exportArrayAsWebm(trace, reader, spec, { onProgress: setExportProgress });
      downloadBlob(blob, `${spec.varName}.webm`);
    } catch (e) {
      setExportError(e instanceof Error ? e.message : String(e));
    } finally {
      setExportProgress(null);
    }
  }

  useKeybinds({ onRun: handleRun, onCancel: handleCancel, onHelp: () => setShowHelp((h) => !h) });

  const activeFn = frame?.stack[frame.stack.length - 1]?.fn ?? null;
  const activeCallId = frame?.stack[frame.stack.length - 1]?.callId ?? null;
  const stageSpecs = useMemo(
    () => (inferred && activeFn ? viewsForFrame(inferred.views, activeFn) : []),
    [inferred, activeFn],
  );
  const firstArraySpec = stageSpecs.find((s): s is ArraySpec => s.kind === 'array');
  const needsWrap = editing && detectNeedsWrap(source);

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
          <ThemePicker />
          <button
            onClick={() => setShowHelp(true)}
            title="Keybinds (?)"
            className="text-muted hover:text-ink"
          >
            ?
          </button>
        </div>
      </header>

      <main className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[1fr_0.9fr_0.7fr]">
        <section className="flex min-h-0 flex-col border-hairline md:border-r">
          <div className="flex items-center gap-2 border-b border-hairline px-3 py-1.5">
            <ExamplePicker
              onPick={(text) => {
                setSource(text);
                handleEdit();
              }}
            />
            <span className="text-muted">source</span>
            <div className="ml-auto flex items-center gap-2">
              <button
                onClick={handleShare}
                title="Copy a link that reopens this exact source"
                className="border border-hairline px-3 py-0.5 text-muted transition-colors hover:border-read hover:text-ink"
              >
                {shareStatus === 'copied' ? 'copied!' : shareStatus === 'error' ? 'copy failed' : 'share'}
              </button>
              {editing && needsWrap && (
                <button
                  onClick={handleWrap}
                  title="Generate a call from the first method found (# input: convention)"
                  className="border border-hairline px-3 py-0.5 text-muted transition-colors hover:border-mark hover:text-ink"
                >
                  wrap in a call
                </button>
              )}
              {editing ? (
                <button
                  onClick={handleRun}
                  disabled={!ready || runState === 'running'}
                  title="R"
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

          {wrapWarnings.length > 0 && (
            <div className="border-b border-hairline px-3 py-2 text-mark">
              {wrapWarnings.map((w) => (
                <div key={w}>{w}</div>
              ))}
            </div>
          )}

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
              {uncalledMethod && (
                <div className="border-t border-hairline px-3 py-2 text-mark">
                  `{uncalledMethod}` was defined but never called — try "wrap in a call" above, or
                  add your own `# input:` block.
                </div>
              )}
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
          <div className="flex items-center gap-2 border-b border-hairline px-3 py-1.5">
            <span className="text-muted">stage</span>
            {firstArraySpec && canExportWebm() && (
              <button
                onClick={() => handleExport(firstArraySpec)}
                disabled={exportProgress !== null}
                title={`Export ${firstArraySpec.varName} as a WebM clip`}
                className="ml-auto border border-hairline px-2 py-0.5 text-muted transition-colors hover:border-read hover:text-ink disabled:cursor-not-allowed"
              >
                {exportProgress
                  ? `exporting ${exportProgress.frame}/${exportProgress.total || '?'}…`
                  : 'export webm'}
              </button>
            )}
          </div>
          {exportError && (
            <div className="border-b border-hairline px-3 py-2 text-mark">{exportError}</div>
          )}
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
            <div className="flex h-full min-h-0 flex-col overflow-auto">
              {inferred?.calltree && (
                <CallTreeView
                  tree={inferred.calltree.tree}
                  index={index}
                  activeCallId={activeCallId}
                  onJump={(i) => useTrace.getState().setIndex(i)}
                />
              )}
              <ViewRouter
                specs={stageSpecs}
                frame={frame}
                prevFrame={prevFrame}
                reader={reader}
              />
              {stageSpecs.length === 0 && !inferred?.calltree && (
                <EmptyState>no shaped variables detected in {activeFn}()</EmptyState>
              )}
            </div>
          ) : (
            <EmptyState>
              {editing
                ? 'arrays, grids, linked lists, trees, and recursion get shaped views here once you run'
                : 'no frame'}
            </EmptyState>
          )}
        </section>

        <section className="flex min-h-0 flex-col">
          {frame && reader ? (
            <>
              <VarsPanel frame={frame} prevFrame={prevFrame} reader={reader} only={inferred?.only} />
              {trace && <CallStackStrip frame={frame} trace={trace} index={index} />}
            </>
          ) : (
            <EmptyState>
              {editing ? 'paste a solution (or pick an example above) and hit run' : 'no frame'}
            </EmptyState>
          )}
        </section>
      </main>

      {showHelp && <KeybindHelp onClose={() => setShowHelp(false)} />}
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
