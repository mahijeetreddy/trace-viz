/** stdout as it stood at the current frame, via reader.stdoutAt — never a raw
 *  cumulative offset (see tracer.py FIX 6: that desyncs on astral characters). */

import { FrameReader } from '../engine/resolve';

export function StdoutPanel({ reader, index }: { reader: FrameReader; index: number }) {
  const text = reader.stdoutAt(index);
  return (
    <pre className="h-full min-h-0 overflow-auto px-3 py-2 whitespace-pre-wrap text-ink">
      {text || <span className="text-muted">—</span>}
    </pre>
  );
}
