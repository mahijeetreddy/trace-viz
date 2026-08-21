import type { TraceError } from '../types';

export function ErrorPanel({ error, truncated }: { error?: TraceError; truncated: boolean }) {
  if (!error && !truncated) return null;
  return (
    <div className="border-t border-hairline px-3 py-2">
      {truncated && (
        <div className="text-mark">
          truncated — the frame or time cap was hit; the timeline is incomplete.
        </div>
      )}
      {error && (
        <div className="text-mark">
          {error.type}
          {error.line !== null ? ` at line ${error.line}` : ''}: {error.msg}
        </div>
      )}
    </div>
  );
}
