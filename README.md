# Trace

A debugger shows you *state*. Trace shows you *state over time*, and it
draws each variable as the shape it actually is — an array as bars, a
two-pointer scan as amber markers sliding under them, a DP table as a
heatmapped grid, a linked list as boxes and arrows that rewire themselves
one node at a time, a backtracking search as a tree that grows and prunes
in front of you.

Paste a Python solution — the kind you'd write for a coding-interview
problem — press run, and scrub through its entire execution like a video.
Step forward, step back, drag the timeline anywhere. Every view is a pure
function of *right now*, so going backward is exactly as fast and exactly
as correct as going forward.

Everything happens in your browser. Your code never leaves the tab.

---

## How it works

**Your Python runs in a WebAssembly interpreter, inside a Web Worker.**
[Pyodide](https://pyodide.org) is CPython compiled to WebAssembly; the
worker means an infinite loop can be killed by terminating the worker
instead of hanging the tab. Nothing you paste ever touches a server.

**A tracer built on `sys.settrace` records a snapshot at every line.**
Rather than a naive `deepcopy` of your variables — which breaks on
anything cyclic and throws away object identity — the tracer walks the
object graph and builds a *heap model*: primitives are recorded inline,
compound objects (lists, dicts, your own classes) go into a heap keyed by
identity, and everything else is a reference into that heap. This is the
same model classic tools like Python Tutor use, and it's what lets two
variables that alias the same list render as *the same object on screen*
rather than two coincidentally-identical copies.

Recording every object on every line would make the trace enormous, so
after the first frame, each snapshot stores only what actually changed
since the last one — full keyframes land periodically so scrubbing to an
arbitrary point never has to replay more than a bounded stretch of
history. A ten-thousand-line trace over a thousand-element array runs
about 45× smaller this way than storing everything raw, without changing
what any view ever sees.

**A heuristics layer looks at the recorded values and guesses their
shape.** An integer that stays within `0..len(array)` and changes more
than once is probably a pointer. Two such pointers where one trails the
other, moving together, are probably a sliding window. A list of lists
with uniform row length is probably a DP table. An object with an
attribute that's either `None` or another instance of the same class is
probably a linked-list node; two or more such attributes make it a tree.
Recursion deeper than one level anywhere in the trace earns a call tree.
None of this requires annotation — it's read off how the values actually
behave while your code runs.

**Every view is a pure function of one frame.** No component holds
animation state, a running total, or a "previous value" of its own — it
receives the current snapshot and renders it. That single discipline is
what makes stepping backward free: there's no state to unwind, only a
different frame to read.

---

## When the heuristics guess wrong

They won't always. A loop variable that happens to walk values inside
the bounds of an unrelated array can look like a pointer into it purely
by coincidence — heuristics get you most of the way, not all of it.
`# viz:` comments override the guess for one variable at a time:

```python
# viz: nums as array
# viz: lo..hi as window(nums)
# viz: i as pointer(nums)
# viz: dp as grid(row=i, col=j)
# viz: head as linkedlist
# viz: root as tree
# viz: ignore memo
# viz: ignore-lines 1-14
# viz: only nums, i, j
```

A directive always wins over the heuristic for that variable. A
directive with a typo shows up as a visible warning rather than silently
doing nothing.

## Pasting a bare solution

Interview-style solutions are usually just a `class Solution` with a
method and no call site — nothing to actually run. A trailing
`# input:` block gets its `#` stripped and appended as real code:

```python
class Solution:
    def twoSum(self, nums, target):
        ...

# input:
# print(Solution().twoSum([2, 7, 11, 15], 9))
```

If that block isn't there yet, **wrap in a call** builds one for you —
it reads the method's own signature (type hints when present, parameter
names like `nums`/`s`/`target`/`root`/`head` when not) and generates a
plausible call, including constructing an example tree or linked list
when your solution defines a `TreeNode`- or `ListNode`-shaped helper
class. Anything it genuinely can't guess becomes an unmistakable
`FILL_IN_x` placeholder rather than a silent wrong value — run it
unedited and Python tells you exactly which argument needs a real one.

## Sharing and exporting

A share link compresses your source into the URL itself — there's no
server, so the code lives entirely in the link you copy. Opening one
drops straight into the same source, already run. Any array view can
also be exported as a WebM clip of its own execution.

## The look

Monospace throughout, tabular figures on every number that updates
during playback, near-total grayscale with exactly four meaningful
colors: violet for a value being read, teal for a value just written,
amber for a pointer or marker, and a translucent violet band for an
active range. Once you know the four, your eye goes straight to what
changed — nothing else on screen is fighting for attention.
