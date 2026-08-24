/**
 * "Wrap in a call" (PLAN §9): auto-generates an `# input:` driver from the
 * first method signature found in a bare `class Solution` paste. LeetCode
 * solutions almost never include a call site — without one the trace is a
 * handful of boring class-definition frames and nothing else, exactly the
 * "paste, get nothing, get confused" failure prepareSource.ts's own doc
 * comment names.
 *
 * A lightweight indentation-aware line scanner, not a Python parser — same
 * pragmatic register as prepareSource.ts and directives.ts. Real LeetCode
 * signatures are consistently simple (single-line defs, no walrus operators),
 * so this doesn't need to be a general Python parser to cover the real cases.
 *
 * Every guess is transparent and editable: this only ever proposes a driver
 * block into the source text for the user to review, never runs anything
 * itself. Where it can't confidently guess a value, it emits a bare
 * `FILL_IN_<param>` name rather than a silent wrong guess — left unedited,
 * Python raises a crisp `NameError` pointing at the exact line, which is a
 * far more actionable failure than a wrong value or a deep crash three calls
 * later. Same "never silently wrong" discipline the directive-warning system
 * already follows.
 */

export interface WrapCallResult {
  /** Text to append to the source — starts with a blank line + `# input:`. */
  block: string;
  /** One entry per parameter whose value couldn't be confidently inferred. */
  warnings: string[];
  className: string;
  methodName: string;
}

interface Param {
  name: string;
  typeHint: string | null;
  hasDefault: boolean;
}

interface ParsedMethod {
  name: string;
  params: Param[];
}

interface ParsedClass {
  name: string;
  indent: number;
  methods: ParsedMethod[];
}

interface HelperShape {
  className: string;
  kind: 'list' | 'tree';
  /** Parameter names of the None-defaulting child slots, in declaration
   *  order — e.g. ['next'] for a list node, ['left', 'right'] for a tree. */
  childParams: string[];
}

const CLASS_RE = /^(\s*)class\s+([A-Za-z_]\w*)\s*(?:\([^)]*\))?\s*:\s*$/;
const DEF_RE = /^(\s*)def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?:->\s*[^:]+)?:\s*$/;
const INPUT_MARKER = /^#\s*input:\s*$/m;

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

/** Splits a parameter list on top-level commas — depth-aware so `List[int]`
 *  or a default like `f(x=(1, 2))` doesn't get split in the middle. */
function splitTopLevel(raw: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of raw) {
    if (ch === '[' || ch === '(' || ch === '{') depth++;
    if (ch === ']' || ch === ')' || ch === '}') depth--;
    if (ch === ',' && depth === 0) {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

function parseParam(raw: string): Param {
  const eqIdx = raw.indexOf('=');
  const hasDefault = eqIdx !== -1;
  const beforeEq = hasDefault ? raw.slice(0, eqIdx) : raw;
  const colonIdx = beforeEq.indexOf(':');
  const name = (colonIdx === -1 ? beforeEq : beforeEq.slice(0, colonIdx)).trim();
  const typeHint = colonIdx === -1 ? null : beforeEq.slice(colonIdx + 1).trim();
  return { name, typeHint, hasDefault };
}

function parseClasses(source: string): ParsedClass[] {
  const lines = source.split('\n');
  const classes: ParsedClass[] = [];

  for (let i = 0; i < lines.length; i++) {
    const cm = CLASS_RE.exec(lines[i]!);
    if (!cm) continue;
    const classIndent = cm[1]!.length;
    const cls: ParsedClass = { name: cm[2]!, indent: classIndent, methods: [] };

    // A method belongs directly to this class only if it sits at the SAME
    // indentation as the first `def` found in the body — a nested function
    // inside a method (like the palindrome example's own `expand`) sits one
    // level deeper and must not be mistaken for a class method.
    let methodIndent: number | null = null;
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j]!;
      if (line.trim() === '') continue;
      if (indentOf(line) <= classIndent) break; // class body ended

      const dm = DEF_RE.exec(line);
      if (!dm) continue;
      const defIndent = dm[1]!.length;
      if (methodIndent === null) methodIndent = defIndent;
      if (defIndent !== methodIndent) continue;

      const params = splitTopLevel(dm[3]!)
        .map(parseParam)
        .filter((p) => p.name !== 'self');
      cls.methods.push({ name: dm[2]!, params });
    }

    classes.push(cls);
  }

  return classes;
}

const isDunder = (name: string) => name.startsWith('__') && name.endsWith('__');

function findTarget(classes: ParsedClass[]): { cls: ParsedClass; method: ParsedMethod } | null {
  const solutionCls = classes.find((c) => c.name === 'Solution');
  const candidates = solutionCls ? [solutionCls] : classes;
  for (const cls of candidates) {
    const method = cls.methods.find((m) => !isDunder(m.name));
    if (method) return { cls, method };
  }
  return null;
}

/**
 * Classifies every OTHER class in the source as a linked-list node (one
 * None-defaulting trailing param — `__init__(self, val, next=None)`) or a
 * tree node (two or more — `left=None, right=None`). Name-agnostic by
 * design, same as the runtime heuristics in heuristics/linkedlist.ts and
 * heuristics/tree.ts — this is the static-analysis mirror of that same test,
 * run before anything has executed rather than over live heap values.
 */
function detectHelperClasses(classes: ParsedClass[]): HelperShape[] {
  const out: HelperShape[] = [];
  for (const cls of classes) {
    const init = cls.methods.find((m) => m.name === '__init__');
    if (!init || init.params.length === 0) continue;
    const [, ...rest] = init.params; // first param is the value slot
    const childParams = rest.filter((p) => p.hasDefault).map((p) => p.name);
    if (childParams.length === 1) {
      out.push({ className: cls.name, kind: 'list', childParams });
    } else if (childParams.length >= 2) {
      out.push({ className: cls.name, kind: 'tree', childParams: childParams.slice(0, 2) });
    }
  }
  return out;
}

function listBuilderCode(className: string): string {
  return [
    `def _build_${className}(vals):`,
    `    head = None`,
    `    for v in reversed(vals):`,
    `        head = ${className}(v, head)`,
    `    return head`,
  ].join('\n');
}

/** Standard LeetCode level-order builder (BFS, null-gaps skip a child slot),
 *  binary only — the two-child-slot case covers the overwhelming majority of
 *  tree problems; n-ary `children: List[...]` trees fall back to FILL_IN. */
function treeBuilderCode(className: string, childParams: string[]): string {
  const [left, right] = childParams;
  return [
    `def _build_${className}(vals):`,
    `    if not vals or vals[0] is None:`,
    `        return None`,
    `    root = ${className}(vals[0])`,
    `    queue = [root]`,
    `    i = 1`,
    `    while queue and i < len(vals):`,
    `        node = queue.pop(0)`,
    `        if i < len(vals) and vals[i] is not None:`,
    `            node.${left} = ${className}(vals[i])`,
    `            queue.append(node.${left})`,
    `        i += 1`,
    `        if i < len(vals) and vals[i] is not None:`,
    `            node.${right} = ${className}(vals[i])`,
    `            queue.append(node.${right})`,
    `        i += 1`,
    `    return root`,
  ].join('\n');
}

interface SynthResult {
  expr: string;
  builderCode?: string;
  builderName?: string;
  warning?: string;
}

const PRIMITIVE_EXAMPLES: Record<string, string> = {
  str: '"abcabcbb"',
  // 9, not some rounder number: pairs with the List[int] default below
  // (2+7=9) for the extremely common two-sum-shaped signature, and is just
  // as arbitrary a placeholder as any other single int for everything else.
  int: '9',
  float: '1.5',
  bool: 'True',
};

/** Strips `Optional[...]` and forward-reference quotes: `'TreeNode'` and
 *  `Optional['TreeNode']` both resolve to `TreeNode`. */
function unwrapHint(raw: string): string {
  let h = raw.trim().replace(/^['"]|['"]$/g, '');
  const opt = /^Optional\[(.+)\]$/.exec(h);
  if (opt) h = opt[1]!.trim().replace(/^['"]|['"]$/g, '');
  return h;
}

function synthesizeHelperArg(helper: HelperShape, paramName: string): SynthResult {
  const builderName = `_build_${helper.className}`;
  if (helper.kind === 'list') {
    return {
      expr: `${builderName}([1, 2, 3, 4, 5])`,
      builderCode: listBuilderCode(helper.className),
      builderName,
    };
  }
  if (helper.childParams.length >= 2) {
    return {
      expr: `${builderName}([3, 9, 20, None, None, 15, 7])`,
      builderCode: treeBuilderCode(helper.className, helper.childParams),
      builderName,
    };
  }
  return {
    expr: `FILL_IN_${paramName}`,
    warning: `'${paramName}': ${helper.className} isn't a binary shape (need exactly 2 child slots) — construct it by hand`,
  };
}

function synthesizeListArg(inner: string, paramName: string): SynthResult {
  const h = inner.trim();
  if (h === 'int') return { expr: '[2, 7, 11, 15]' };
  if (h === 'str') return { expr: '["a", "b", "c"]' };
  if (h === 'float') return { expr: '[1.0, 2.5, 3.0]' };
  if (h === 'bool') return { expr: '[True, False, True]' };
  if (/^List\[/.test(h)) return { expr: '[[1, 2], [3, 4]]' }; // nested list, any depth
  return {
    expr: `FILL_IN_${paramName}`,
    warning: `couldn't infer an element type for List[${h}] param '${paramName}'`,
  };
}

const NAME_LIST_INT = new Set(['nums', 'arr', 'array', 'numbers', 'values', 'a', 'b']);
const NAME_STRING = new Set(['s', 'str', 'word', 'text', 't', 'word1', 'word2']);
const NAME_INT = new Set(['target', 'k', 'n', 'count', 'x', 'y']);
const NAME_MATRIX = new Set(['matrix', 'grid', 'board']);
const NAME_ROOT_LIKE = new Set(['root', 'node']);
const NAME_HEAD_LIKE = new Set(['head', 'l1', 'l2', 'list1', 'list2']);

function synthesizeByName(name: string, helpers: HelperShape[]): SynthResult | null {
  const lower = name.toLowerCase();
  if (NAME_LIST_INT.has(lower)) return { expr: '[2, 7, 11, 15]' };
  if (NAME_STRING.has(lower)) return { expr: '"abcabcbb"' };
  if (NAME_INT.has(lower)) return { expr: '9' };
  if (NAME_MATRIX.has(lower)) return { expr: '[[1, 2], [3, 4]]' };
  if (NAME_ROOT_LIKE.has(lower)) {
    const tree = helpers.find((h) => h.kind === 'tree');
    if (tree) return synthesizeHelperArg(tree, name);
  }
  if (NAME_HEAD_LIKE.has(lower)) {
    const list = helpers.find((h) => h.kind === 'list');
    if (list) return synthesizeHelperArg(list, name);
  }
  return null;
}

function synthesizeArg(p: Param, helpers: HelperShape[]): SynthResult {
  if (p.typeHint) {
    const hint = unwrapHint(p.typeHint);
    if (hint in PRIMITIVE_EXAMPLES) return { expr: PRIMITIVE_EXAMPLES[hint]! };
    const listMatch = /^List\[(.+)\]$/.exec(hint);
    if (listMatch) return synthesizeListArg(listMatch[1]!, p.name);
    const helper = helpers.find((h) => h.className === hint);
    if (helper) return synthesizeHelperArg(helper, p.name);
  }
  const byName = synthesizeByName(p.name, helpers);
  if (byName) return byName;
  return {
    expr: `FILL_IN_${p.name}`,
    warning: `couldn't infer a value for '${p.name}' — check FILL_IN_${p.name}`,
  };
}

/** Comments a block of driver text the same way an `# input:` block is
 *  expected to look — inverse of prepareSource.ts's own decode step
 *  (`^(\s*)#\s?(.*)$`, which strips exactly one leading space after `#`,
 *  preserving whatever indentation follows it). */
function commentBlock(code: string): string {
  return code
    .split('\n')
    .map((line) => (line ? `# ${line}` : '#'))
    .join('\n');
}

export function detectNeedsWrap(source: string): boolean {
  if (INPUT_MARKER.test(source)) return false;
  return findTarget(parseClasses(source)) !== null;
}

/** Just the class/method names, no argument synthesis — cheap enough to run
 *  after every completed trace to check "was this method actually called,"
 *  reusing the same detection `generateWrapCall` uses so there's one source
 *  of truth for "what would get wrapped." */
export function findTargetMethod(source: string): { className: string; methodName: string } | null {
  const target = findTarget(parseClasses(source));
  return target ? { className: target.cls.name, methodName: target.method.name } : null;
}

export function generateWrapCall(source: string): WrapCallResult | null {
  const classes = parseClasses(source);
  const target = findTarget(classes);
  if (!target) return null;
  const { cls, method } = target;
  const helpers = detectHelperClasses(classes);

  const warnings: string[] = [];
  const argExprs: string[] = [];
  const builderBlocks: string[] = [];
  const seenBuilders = new Set<string>();

  for (const p of method.params) {
    const r = synthesizeArg(p, helpers);
    argExprs.push(r.expr);
    if (r.warning) warnings.push(r.warning);
    if (r.builderCode && r.builderName && !seenBuilders.has(r.builderName)) {
      seenBuilders.add(r.builderName);
      builderBlocks.push(r.builderCode);
    }
  }

  const callLine = `print(${cls.name}().${method.name}(${argExprs.join(', ')}))`;
  const driverCode = [...builderBlocks, callLine].join('\n');
  const block = `\n# input:\n${commentBlock(driverCode)}\n`;

  return { block, warnings, className: cls.name, methodName: method.name };
}
