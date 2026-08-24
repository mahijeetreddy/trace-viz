/**
 * Every case here does two things: check the generated block's shape, and
 * actually run the combined (source + block) Python through a real
 * interpreter via prepareSource's own decode step — a string that merely
 * *looks* like valid Python isn't good enough; it has to run.
 */

import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { prepareSource } from '../src/lib/prepareSource';
import { detectNeedsWrap, generateWrapCall } from '../src/lib/wrapCall';

function runPython(code: string): { ok: boolean; stdout: string; stderr: string } {
  const res = spawnSync('python', ['-c', code], { encoding: 'utf-8' });
  return { ok: res.status === 0, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

/** Wraps and runs in one step — the shape every test case below wants. */
function wrapAndRun(source: string) {
  const result = generateWrapCall(source);
  if (!result) return { result: null, run: null };
  const runnable = prepareSource(source + result.block).runnable;
  return { result, run: runPython(runnable) };
}

const PALINDROME_SRC = `class Solution:
    def longestPalindrome(self, s: str) -> str:

        longest = ""
        def expand(l,r):
            while l>=0 and r< len(s) and s[l] == s[r]:
                l-=1
                r+=1
            return s[l+1:r]

        for i in range(len(s)):
            odd = expand(i,i)


            even = expand(i, i+1)

            if len(odd) > len(longest):
                longest = odd
            if len(even) > len(longest):
                longest = even

        return longest
`;

describe('detectNeedsWrap', () => {
  it('true for a bare class with no call site', () => {
    expect(detectNeedsWrap(PALINDROME_SRC)).toBe(true);
  });

  it('false once an # input: block already exists', () => {
    const src = `${PALINDROME_SRC}\n# input:\n# print(Solution().longestPalindrome("aba"))\n`;
    expect(detectNeedsWrap(src)).toBe(false);
  });

  it('false for source with no class at all', () => {
    expect(detectNeedsWrap('x = 1\nprint(x)\n')).toBe(false);
  });

  it('false for a class with only dunder methods', () => {
    expect(detectNeedsWrap('class C:\n    def __init__(self):\n        pass\n')).toBe(false);
  });
});

describe('generateWrapCall — the exact user-reported case', () => {
  it("doesn't mistake the nested expand() for a class method", () => {
    const result = generateWrapCall(PALINDROME_SRC);
    expect(result?.methodName).toBe('longestPalindrome');
    expect(result?.className).toBe('Solution');
  });

  it('generates a str example and no warnings', () => {
    const result = generateWrapCall(PALINDROME_SRC)!;
    expect(result.warnings).toEqual([]);
    expect(result.block).toContain('longestPalindrome("abcabcbb")');
  });

  it('the generated driver actually runs and calls longestPalindrome', () => {
    const { run } = wrapAndRun(PALINDROME_SRC);
    expect(run?.stderr).toBe('');
    expect(run?.ok).toBe(true);
    // Verified against a plain-Python run of the same algorithm: "abcabcbb"'s
    // longest palindromic substring is "bcb" (length 3), not the more
    // obvious-looking "bb".
    expect(run?.stdout.trim()).toBe('bcb');
  });
});

describe('generateWrapCall — List[int] + int (two-sum shaped)', () => {
  const src = `class Solution:
    def twoSum(self, nums: list[int], target: int) -> list[int]:
        seen = {}
        for i, n in enumerate(nums):
            if target - n in seen:
                return [seen[target - n], i]
            seen[n] = i
        return []
`;

  it('synthesizes a list and an int with no warnings', () => {
    const result = generateWrapCall(src)!;
    expect(result.warnings).toEqual([]);
    expect(result.block).toMatch(/twoSum\(\[2, 7, 11, 15\], 9\)/);
  });

  it('runs and returns a real answer', () => {
    const { run } = wrapAndRun(src);
    expect(run?.ok).toBe(true);
    expect(run?.stdout.trim()).toMatch(/^\[\d+, \d+\]$/);
  });
});

describe('generateWrapCall — List[List[int]] (matrix shaped)', () => {
  const src = `class Solution:
    def sumMatrix(self, matrix: list[list[int]]) -> int:
        return sum(sum(row) for row in matrix)
`;

  it('runs and sums the generated matrix', () => {
    const { result, run } = wrapAndRun(src);
    expect(result?.warnings).toEqual([]);
    expect(run?.ok).toBe(true);
    // [[1, 2], [3, 4]] sums to 10.
    expect(run?.stdout.trim()).toBe('10');
  });
});

describe('generateWrapCall — ListNode-shaped helper class', () => {
  const src = `class ListNode:
    def __init__(self, val, next=None):
        self.val = val
        self.next = next

class Solution:
    def sumList(self, head: ListNode) -> int:
        total = 0
        while head:
            total += head.val
            head = head.next
        return total
`;

  it('generates a builder matching reverse_linked_list.py\'s own build() shape', () => {
    const result = generateWrapCall(src)!;
    expect(result.warnings).toEqual([]);
    expect(result.block).toContain('_build_ListNode');
    expect(result.block).toContain('head = None');
    expect(result.block).toContain('reversed(vals)');
  });

  it('runs and sums the generated list (1+2+3+4+5=15)', () => {
    const { run } = wrapAndRun(src);
    expect(run?.stderr).toBe('');
    expect(run?.ok).toBe(true);
    expect(run?.stdout.trim()).toBe('15');
  });

  it('falls back correctly by NAME (head) when the param has no type hint', () => {
    const untyped = src.replace('def sumList(self, head: ListNode)', 'def sumList(self, head)');
    const { run } = wrapAndRun(untyped);
    expect(run?.ok).toBe(true);
    expect(run?.stdout.trim()).toBe('15');
  });
});

describe('generateWrapCall — TreeNode-shaped helper class', () => {
  const src = `class TreeNode:
    def __init__(self, val=0, left=None, right=None):
        self.val = val
        self.left = left
        self.right = right

class Solution:
    def maxDepth(self, root: TreeNode) -> int:
        if root is None:
            return 0
        return 1 + max(self.maxDepth(root.left), self.maxDepth(root.right))
`;

  it('generates a level-order builder', () => {
    const result = generateWrapCall(src)!;
    expect(result.warnings).toEqual([]);
    expect(result.block).toContain('_build_TreeNode');
    expect(result.block).toContain('queue');
  });

  it('runs and computes the correct depth for [3,9,20,null,null,15,7]', () => {
    const { run } = wrapAndRun(src);
    expect(run?.stderr).toBe('');
    expect(run?.ok).toBe(true);
    expect(run?.stdout.trim()).toBe('3');
  });

  it('falls back correctly by NAME (root) when untyped', () => {
    const untyped = src.replace('def maxDepth(self, root: TreeNode)', 'def maxDepth(self, root)');
    const { run } = wrapAndRun(untyped);
    expect(run?.ok).toBe(true);
    expect(run?.stdout.trim()).toBe('3');
  });
});

describe('generateWrapCall — genuinely unrecognized type', () => {
  const src = `class Graph:
    def __init__(self):
        self.edges = {}

class Solution:
    def solve(self, g: Graph) -> int:
        return len(g.edges)
`;

  it('emits a FILL_IN placeholder with a warning, not a silent guess', () => {
    const result = generateWrapCall(src)!;
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(result.block).toContain('FILL_IN_g');
  });

  it('left unedited, running it raises a clean NameError rather than crashing oddly', () => {
    const { run } = wrapAndRun(src);
    expect(run?.ok).toBe(false);
    expect(run?.stderr).toContain('NameError');
    expect(run?.stderr).toContain('FILL_IN_g');
  });
});

describe('generateWrapCall — no class present', () => {
  it('returns null', () => {
    expect(generateWrapCall('def f(x):\n    return x\n')).toBeNull();
  });
});
