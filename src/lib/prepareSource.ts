/**
 * The `# input:` convention (PLAN §9). LeetCode solutions are usually a bare
 * `class Solution` with no call site; a trailing comment block gets stripped
 * of its leading `# ` and appended as executable code. Getting this right is
 * the difference between "paste and it works" and "paste, get nothing, get
 * confused."
 */

export interface PreparedSource {
  /** Source actually executed — user code plus the appended, uncommented driver. */
  runnable: string;
  /** Line count of the user's own code, before the driver was appended. The
   *  code pane dims anything beyond this. */
  userLineCount: number;
  hasDriver: boolean;
}

const INPUT_MARKER = /^#\s*input:\s*$/m;

export function prepareSource(source: string): PreparedSource {
  const match = INPUT_MARKER.exec(source);
  if (!match) {
    return { runnable: source, userLineCount: source.split('\n').length, hasDriver: false };
  }

  const before = source.slice(0, match.index);
  const after = source.slice(match.index + match[0].length);
  const userLineCount = before.split('\n').length;

  const driver = after
    .split('\n')
    .map((line) => {
      const trimmed = line.replace(/^\s*/, (ws) => ws);
      const m = /^(\s*)#\s?(.*)$/.exec(trimmed);
      return m ? `${m[1]}${m[2]}` : line;
    })
    .join('\n');

  return {
    runnable: `${before}\n${driver}`,
    userLineCount,
    hasDriver: true,
  };
}
