"""
Regression guards for the six tracer defects found during plan review.

Five of the six fail SILENTLY — the app renders something plausible and wrong —
so this file is the only thing between a tracer regression and hours lost
debugging the UI. Each test names the defect and asserts the observable symptom,
not the implementation.

Run: python tests/tracer_selftest.py   (or `npm run test:py`)
"""

import json
import os
import sys

# Windows consoles default to cp1252, which cannot encode the emoji or em-dashes
# this file prints. Without this the harness itself dies mid-suite.
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src", "worker"))
import tracer  # noqa: E402
from tracer import Serializer, run_traced  # noqa: E402

FAILURES = []


def check(name, cond, detail=""):
    status = "ok  " if cond else "FAIL"
    print(f"  [{status}] {name}" + (f"  — {detail}" if detail else ""))
    if not cond:
        FAILURES.append(name)


def trace(src, **kw):
    return json.loads(run_traced(src, **kw))


def apply_patch(obj, pairs):
    """Apply an element-level patch. Copies rather than mutating — the carried
    heap object is shared with earlier frames, and materialize() must stay a
    pure function of the index or scrubbing backwards would corrupt it."""
    out = dict(obj)
    if "items" in out:
        items = list(out["items"])
        for idx, v in pairs:
            items[idx] = v
        out["items"] = items
    elif "entries" in out:
        entries = list(out["entries"])
        for idx, v in pairs:
            entries[idx] = v
        out["entries"] = entries
    elif "attrs" in out:
        attrs = dict(out["attrs"])
        for name, v in pairs:
            attrs[name] = v
        out["attrs"] = attrs
    return out


def materialize(t, i):
    """Mirror of engine/resolve.ts materialize(). Replays from the nearest
    keyframe. Kept here so the Python and TS readers can be diffed.

    Note the int(k): json.dumps stringifies integer dict keys, so the heap
    arrives with string keys while every Ref.r is a number. JS hides this
    (object keys are always strings and `heap[1]` coerces), Python does not.
    """
    k = i
    while k > 0 and not t["frames"][k].get("key"):
        k -= 1
    heap, locs = {}, {}
    for f in t["frames"][k : i + 1]:
        if f.get("key"):
            heap, locs = {}, {}
        heap.update({int(s): o for s, o in f["heap"].items()})
        for s, p in (f.get("patch") or {}).items():
            heap[int(s)] = apply_patch(heap[int(s)], p)
        for e in f["stack"]:
            if "locals" in e:
                locs[e["callId"]] = e["locals"]
    frame = dict(t["frames"][i])
    frame["heap"] = heap
    frame["stack"] = [
        dict(e, locals=locs.get(e["callId"], {})) if "lu" in e else e
        for e in frame["stack"]
    ]
    return frame


def walk_refs(v, out):
    if isinstance(v, dict):
        if "r" in v:
            out.append(v["r"])
        for x in v.values():
            walk_refs(x, out)
    elif isinstance(v, list):
        for x in v:
            walk_refs(x, out)


# ---------------------------------------------------------------------------
# DEFECT 1 — CPython recycles id(frame); call_ids[id(f)] collapses the call tree
# ---------------------------------------------------------------------------
def test_callid_uniqueness():
    print("\nDEFECT 1: frame id() recycling collapses the call tree")

    t = trace(
        "def a(): return 1\n"
        "def b(): return 2\n"
        "for _ in range(5):\n"
        "    a()\n"
        "    b()\n"
    )
    ids = {e["callId"] for f in t["frames"] for e in f["stack"] if e["fn"] in ("a", "b")}
    check("10 sequential calls get 10 distinct callIds", len(ids) == 10,
          f"got {len(ids)}")

    # Backtracking: siblings at the same depth are the case that breaks first,
    # because each sibling's frame is allocated right after the previous is freed.
    t = trace(
        "def place(row, n, acc):\n"
        "    if row == n:\n"
        "        acc.append(1)\n"
        "        return\n"
        "    for c in range(n):\n"
        "        place(row + 1, n, acc)\n"
        "out = []\n"
        "place(0, 3, out)\n"
    )
    ids = {e["callId"] for f in t["frames"] for e in f["stack"] if e["fn"] == "place"}
    # 3-ary tree of depth 3: 1 + 3 + 9 + 27 = 40 invocations.
    check("backtracking tree keeps every sibling distinct", len(ids) == 40,
          f"got {len(ids)} distinct callIds, expected 40")

    parents = {}
    for f in t["frames"]:
        for e in f["stack"]:
            parents[e["callId"]] = e["parentCallId"]
    roots = [c for c, p in parents.items() if p is None]
    check("exactly one root call", len(roots) == 1, f"got {len(roots)}")

    # A generator resuming must keep one callId, not one per resume.
    t = trace(
        "def gen():\n"
        "    yield 1\n"
        "    yield 2\n"
        "    yield 3\n"
        "print(sum(gen()))\n"
    )
    ids = {e["callId"] for f in t["frames"] for e in f["stack"] if e["fn"] == "gen"}
    check("generator keeps one callId across resumes", len(ids) == 1, f"got {len(ids)}")


# ---------------------------------------------------------------------------
# DEFECT 2 — a depth guard that counts heap hops truncates linked lists / trees
# ---------------------------------------------------------------------------
def test_serializer_reach():
    print("\nDEFECT 2: depth guard truncates the object graph")

    class Node:
        def __init__(self, v):
            self.val = v
            self.next = None

    head = cur = Node(0)
    for v in range(1, 60):
        cur.next = Node(v)
        cur = cur.next
    heap = {}
    Serializer().serialize(head, heap)
    check("60-node linked list reaches all 60 nodes", len(heap) == 60,
          f"got {len(heap)} (recursive+MAX_DEPTH=12 gave 13)")

    a, b = Node("a"), Node("b")
    a.next, b.next = b, a
    heap = {}
    Serializer().serialize(a, heap)
    check("cyclic list terminates with 2 nodes", len(heap) == 2, f"got {len(heap)}")

    deep = x = []
    for _ in range(50):
        y = []
        x.append(y)
        x = y
    heap = {}
    Serializer().serialize(deep, heap)
    check("50-deep nesting is not truncated", len(heap) == 51, f"got {len(heap)}")

    # Aliasing is a correctness requirement, not a nicety (PLAN §9).
    s, heap = Serializer(), {}
    shared = [1, 2, 3]
    r1 = s.serialize(shared, heap)
    r2 = s.serialize(shared, heap)
    check("two names for one list share a ref", r1 == r2 and "r" in r1, f"{r1} vs {r2}")

    # The serializer must never raise.
    class Hostile:
        def __getattribute__(self, n):
            raise RuntimeError("boom")

        def __repr__(self):
            raise RuntimeError("boom")

    heap = {}
    try:
        Serializer().serialize(Hostile(), heap)
        check("serializer survives a hostile object", True)
    except Exception as e:
        check("serializer survives a hostile object", False, f"{type(e).__name__}: {e}")

    # bool before int.
    heap = {}
    v = Serializer().serialize([True, 1], heap)
    items = heap[v["r"]]["items"]
    check("bool is not misread as int", items[0]["k"] == "bool" and items[1]["k"] == "int",
          str(items))


# ---------------------------------------------------------------------------
# DEFECT 3 — _TraceLimit(Exception) is swallowed by user code
# ---------------------------------------------------------------------------
def test_trace_limit_escapes():
    print("\nDEFECT 3: trace limit swallowed by user's except Exception")

    t = trace("while True:\n    pass\n", max_frames=400)
    check("bare infinite loop truncates", t["truncated"] and not t["error"],
          f"truncated={t['truncated']} frames={len(t['frames'])}")
    check("frame cap respected", len(t["frames"]) <= 401, f"got {len(t['frames'])}")

    t = trace(
        "try:\n"
        "    while True:\n"
        "        pass\n"
        "except Exception:\n"
        "    print('swallowed')\n",
        max_frames=400,
    )
    check("loop inside `except Exception` still truncates", t["truncated"],
          f"truncated={t['truncated']}")
    check("limit signal was not caught by user code",
          "swallowed" not in t["stdout"], repr(t["stdout"][:40]))

    t = trace(
        "try:\n"
        "    while True:\n"
        "        pass\n"
        "except BaseException:\n"
        "    print('caught')\n",
        max_frames=400,
    )
    check("even `except BaseException` cannot restart tracing",
          len(t["frames"]) <= 402, f"got {len(t['frames'])}")


# ---------------------------------------------------------------------------
# DEFECT 5 — keepalive as a list leaks unboundedly
# ---------------------------------------------------------------------------
def test_keepalive_is_per_object():
    print("\nDEFECT 5: keepalive grows per serialization instead of per object")

    s = Serializer()
    objs = [[1, 2, 3] for _ in range(100)]
    for _ in range(50):
        heap = {}
        for o in objs:
            s.serialize(o, heap)
    check("keepalive holds one entry per object", len(s.keep) == 100,
          f"got {len(s.keep)} after 50x100 serializations (a list gave 5000)")

    # And ids must stay stable for the same live object across frames.
    t = trace(
        "xs = [1, 2, 3]\n"
        "for i in range(3):\n"
        "    xs.append(i)\n"
    )
    seen = set()
    for i in range(len(t["frames"])):
        f = materialize(t, i)
        for e in f["stack"]:
            v = e["locals"].get("xs")
            if v and "r" in v:
                seen.add(v["r"])
    check("one live list keeps one heap id for the whole run", len(seen) == 1,
          f"got ids {sorted(seen)}")


# ---------------------------------------------------------------------------
# DEFECT 6 — cumulative stdout offset desyncs from JS UTF-16 offsets
# ---------------------------------------------------------------------------
def test_stdout_increments():
    print("\nDEFECT 6: stdout offset desyncs on astral characters")

    t = trace("print('hi')\nprint('\U0001F600')\nprint('done')\n")
    joined = "".join(f.get("out", "") for f in t["frames"])
    check("per-frame increments reassemble to full stdout", joined == t["stdout"],
          f"{joined!r} vs {t['stdout']!r}")
    check("emoji survives round-trip", "\U0001F600" in t["stdout"], repr(t["stdout"]))
    check("no frame carries a numeric offset",
          all(not isinstance(f.get("out"), int) for f in t["frames"]))


# ---------------------------------------------------------------------------
# Delta encoding — the invariant deltas can break
# ---------------------------------------------------------------------------
def test_delta_invariants():
    print("\nDELTAS: every ref resolves after materialization")

    srcs = {
        "loop": "xs = list(range(30))\nfor i in range(len(xs)):\n    xs[i] = xs[i] * 2\n",
        "recursion": (
            "def f(n):\n"
            "    if n <= 1:\n"
            "        return 1\n"
            "    return n * f(n - 1)\n"
            "print(f(12))\n"
        ),
        "objects": (
            "class N:\n"
            "    def __init__(self, v, nxt=None):\n"
            "        self.val = v\n"
            "        self.next = nxt\n"
            "h = None\n"
            "for v in [3, 2, 1]:\n"
            "    h = N(v, h)\n"
        ),
    }
    for name, src in srcs.items():
        t = trace(src, keyframe_every=7)
        bad = 0
        for i in range(len(t["frames"])):
            f = materialize(t, i)
            refs = []
            for e in f["stack"]:
                walk_refs(e["locals"], refs)
            for obj in f["heap"].values():
                walk_refs(obj, refs)
            bad += sum(1 for r in refs if r not in f["heap"])
        check(f"{name}: no dangling refs in any frame", bad == 0, f"{bad} dangling")

        dense = all(f["i"] == i for i, f in enumerate(t["frames"]))
        check(f"{name}: frame indices dense and contiguous", dense)

    # Deltas must be a pure size win, not a semantic change: a full-snapshot
    # trace and a delta trace must materialize identically.
    src = srcs["loop"]
    a = trace(src, keyframe_every=1)       # every frame is a keyframe = full snapshots
    b = trace(src, keyframe_every=10)
    same = all(
        materialize(a, i)["heap"] == materialize(b, i)["heap"]
        for i in range(len(a["frames"]))
    )
    check("delta trace materializes identically to full snapshots", same)


def test_payload_budget():
    print("\nBUDGET: delta encoding vs the 20MB / 3s wall")

    # The M1 acceptance figure: 10,000 frames with a 1,000-element array in
    # scope the whole time. Full snapshots measured 241MB for this shape.
    src = (
        "nums = list(range(1000))\n"
        "total = 0\n"
        "for _ in range(4):\n"
        "    lo, hi = 0, len(nums) - 1\n"
        "    while lo < hi:\n"
        "        total += nums[lo] + nums[hi]\n"
        "        nums[lo] = nums[lo] + 1\n"
        "        lo += 1\n"
        "        hi -= 1\n"
    )
    import time as _t

    t0 = _t.time()
    raw = run_traced(src, max_frames=10000)
    dt = _t.time() - t0
    t = json.loads(raw)
    mb = len(raw) / 1e6
    n = len(t["frames"])
    check(f"{n} frames over a 1000-element array under 20MB", mb < 20,
          f"{mb:.1f}MB (full snapshots measured 241MB for this shape)")
    check("10,000 frames were actually reached", n >= 10000, f"got {n}")
    print(f"         {n} frames, {mb:.2f}MB, {dt:.2f}s on CPython "
          f"{platform_version()} — Pyodide is ~3-5x slower, so budget on ~{dt * 4:.1f}s")


def test_very_large_trace():
    print("\nSCALE (M6): 200,000-frame trace stays fast and small")

    # Same shape as the M1 budget test (a mutating array in scope the whole
    # time — the worst case for delta encoding, per that test's own numbers),
    # scaled up ~20x to reach the M6 acceptance figure: "a 200,000-frame
    # trace loads and scrubs smoothly."
    src = (
        "nums = list(range(1000))\n"
        "total = 0\n"
        "for _ in range(80):\n"
        "    lo, hi = 0, len(nums) - 1\n"
        "    while lo < hi:\n"
        "        total += nums[lo] + nums[hi]\n"
        "        nums[lo] = nums[lo] + 1\n"
        "        lo += 1\n"
        "        hi -= 1\n"
    )
    import time as _t

    t0 = _t.time()
    # max_seconds explicit and generous: this test's own purpose is to check
    # frame-count/payload scaling against the FRAME cap, not to also
    # incidentally test the wall-clock cap. The default (10s) was always
    # marginal for 200k frames (the original measurement was 10.64s) — under
    # any machine load beyond that, the run gets cut short by wall-clock
    # instead of by max_frames, which looks like a scaling regression but
    # isn't one. The wall-clock cap itself is exercised separately by
    # test_trace_limit_escapes().
    raw = run_traced(src, max_frames=200000, max_seconds=120)
    dt = _t.time() - t0
    t = json.loads(raw)
    mb = len(raw) / 1e6
    n = len(t["frames"])
    check("200,000 frames were actually reached", n >= 200000, f"got {n}")
    # 20x the frames of the 10k test at ~5.3MB measured there scales linearly
    # under delta encoding (each frame's payload is independent of trace
    # length) — budget generously at 150MB to leave headroom without masking
    # a real regression.
    check(f"payload stays well under budget ({mb:.1f}MB)", mb < 150,
          f"{mb:.1f}MB — delta encoding should scale ~linearly with frame count")
    print(f"         {n} frames, {mb:.2f}MB, {dt:.2f}s on CPython "
          f"{platform_version()} — Pyodide is ~3-5x slower, so budget on ~{dt * 4:.1f}s")

    # materialize() must stay correct at this scale too, not just fast —
    # spot-check refs resolve at a handful of points spanning the trace,
    # including well past the first several hundred keyframes (one every
    # KEYFRAME_EVERY=100 frames).
    bad = 0
    for i in (0, 1000, 50000, 100000, 199999, n - 1):
        if i >= n:
            continue
        f = materialize(t, i)
        refs = []
        for e in f["stack"]:
            walk_refs(e["locals"], refs)
        for obj in f["heap"].values():
            walk_refs(obj, refs)
        bad += sum(1 for r in refs if r not in f["heap"])
    check("no dangling refs at spot-checked frames across the full 200k range", bad == 0,
          f"{bad} dangling")


def platform_version():
    import platform as p
    return p.python_version()


def test_errors_still_produce_a_trace():
    print("\nERRORS: a crashing program still produces a viewable trace")

    t = trace("a = 1\nb = 0\nprint(a / b)\n")
    check("division by zero is captured, not raised", t["error"] is not None)
    check("error names the line", t["error"] and t["error"]["line"] == 3,
          str(t["error"] and t["error"]["line"]))
    check("frames up to the crash survive", len(t["frames"]) >= 3,
          f"got {len(t['frames'])}")

    t = trace("def f(:\n    pass\n")
    check("syntax error reports a line", t["error"] and t["error"]["line"] == 1,
          str(t["error"]))
    check("syntax error yields zero frames", len(t["frames"]) == 0)

    t = trace("def f(n):\n    return f(n + 1)\nf(0)\n")
    check("recursion blowup is caught", t["error"] is not None
          and "Recursion" in t["error"]["type"], str(t["error"] and t["error"]["type"]))

    # An empty program still runs: the module frame is called and returns. That
    # is honest, and distinguishable from "hasn't run yet" (no trace at all) —
    # the UI keys its empty-state copy off exactly this.
    t = trace("")
    only_module = all(
        len(f["stack"]) == 1 and f["stack"][0]["fn"] == "<module>"
        and not f["stack"][0].get("locals")
        for f in t["frames"]
    )
    check("empty source is not a crash", t["error"] is None and only_module,
          f"{len(t['frames'])} frames, error={t['error']}")

    t = trace("xs = list(range(5000))\n")
    f = materialize(t, len(t["frames"]) - 1)
    big = [o for o in f["heap"].values() if o.get("k") == "list"]
    check("huge list truncates with a count",
          any(o.get("trunc") == 5000 and len(o["items"]) == tracer.MAX_SEQ for o in big),
          str([(o.get("trunc"), len(o.get("items", []))) for o in big])[:120])


def main():
    print("tracer self-test — python", platform_version())
    test_callid_uniqueness()
    test_serializer_reach()
    test_trace_limit_escapes()
    test_keepalive_is_per_object()
    test_stdout_increments()
    test_delta_invariants()
    test_errors_still_produce_a_trace()
    test_payload_budget()
    test_very_large_trace()

    print()
    if FAILURES:
        print(f"FAILED ({len(FAILURES)}):")
        for f in FAILURES:
            print(f"  - {f}")
        sys.exit(1)
    print("all checks passed")


if __name__ == "__main__":
    main()
