/**
 * `# viz:` directive grammar. Directives are absolute: an explicit spec sets
 * confidence to 1.0 and suppresses any conflicting inferred spec for the same
 * variable (see infer/index.ts's merge step). A malformed directive is a
 * visible warning, never a silent no-op — silent failure here is the kind of
 * thing that costs someone an hour before they think to check their comment
 * syntax.
 *
 * Grammar:
 *   # viz: nums as array
 *   # viz: i as pointer(nums)
 *   # viz: left..right as window(nums)
 *   # viz: dp as grid(row=i, col=j)
 *   # viz: head as linkedlist
 *   # viz: root as tree
 *   # viz: ignore memo
 *   # viz: ignore-lines 1-14
 *   # viz: only nums, i, j
 */

const IDENT = '[A-Za-z_]\\w*';
const LINE_RE = /^(\s*)#\s*viz:\s*(.*)$/;

export type Directive =
  | { kind: 'array'; varName: string; line: number }
  | { kind: 'pointer'; varName: string; arrayVar: string; line: number }
  | { kind: 'window'; loVar: string; hiVar: string; arrayVar: string; line: number }
  | { kind: 'grid'; varName: string; rowVar?: string; colVar?: string; line: number }
  | { kind: 'linkedlist'; varName: string; line: number }
  | { kind: 'tree'; varName: string; line: number }
  | { kind: 'ignore'; varName: string; line: number }
  | { kind: 'ignore-lines'; from: number; to: number; line: number }
  | { kind: 'only'; varNames: string[]; line: number };

export interface DirectiveWarning {
  line: number;
  raw: string;
  message: string;
}

export interface DirectiveParseResult {
  directives: Directive[];
  warnings: DirectiveWarning[];
}

const PATTERNS: [RegExp, (m: RegExpMatchArray, line: number) => Directive][] = [
  [new RegExp(`^(${IDENT}) as array$`), (m, line) => ({ kind: 'array', varName: m[1]!, line })],
  [
    new RegExp(`^(${IDENT}) as pointer\\((${IDENT})\\)$`),
    (m, line) => ({ kind: 'pointer', varName: m[1]!, arrayVar: m[2]!, line }),
  ],
  [
    new RegExp(`^(${IDENT})\\.\\.(${IDENT}) as window\\((${IDENT})\\)$`),
    (m, line) => ({ kind: 'window', loVar: m[1]!, hiVar: m[2]!, arrayVar: m[3]!, line }),
  ],
  [
    new RegExp(`^(${IDENT}) as grid\\(row=(${IDENT}), col=(${IDENT})\\)$`),
    (m, line) => ({ kind: 'grid', varName: m[1]!, rowVar: m[2], colVar: m[3], line }),
  ],
  [new RegExp(`^(${IDENT}) as grid$`), (m, line) => ({ kind: 'grid', varName: m[1]!, line })],
  [
    new RegExp(`^(${IDENT}) as linkedlist$`),
    (m, line) => ({ kind: 'linkedlist', varName: m[1]!, line }),
  ],
  [new RegExp(`^(${IDENT}) as tree$`), (m, line) => ({ kind: 'tree', varName: m[1]!, line })],
  [new RegExp(`^ignore (${IDENT})$`), (m, line) => ({ kind: 'ignore', varName: m[1]!, line })],
  [
    /^ignore-lines (\d+)-(\d+)$/,
    (m, line) => ({ kind: 'ignore-lines', from: Number(m[1]), to: Number(m[2]), line }),
  ],
  [
    /^only (.+)$/,
    (m, line) => ({
      kind: 'only',
      varNames: m[1]!.split(/[,\s]+/).filter(Boolean),
      line,
    }),
  ],
];

export function parseDirectives(source: string): DirectiveParseResult {
  const directives: Directive[] = [];
  const warnings: DirectiveWarning[] = [];

  const lines = source.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const m = LINE_RE.exec(lines[i]!);
    if (!m) continue;
    const body = m[2]!.trim();
    if (!body) {
      warnings.push({ line: lineNo, raw: lines[i]!, message: 'empty # viz: directive' });
      continue;
    }

    let matched = false;
    for (const [re, build] of PATTERNS) {
      const bm = re.exec(body);
      if (bm) {
        directives.push(build(bm, lineNo));
        matched = true;
        break;
      }
    }
    if (!matched) {
      warnings.push({
        line: lineNo,
        raw: lines[i]!,
        message: `unrecognized # viz: directive: "${body}"`,
      });
    }
  }

  return { directives, warnings };
}
