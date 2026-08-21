"""
Trace's Python tracer. The most important file in the project — bugs here look
like UI bugs and cost hours in the wrong file.

Records a serialized snapshot of the user's program at every line, call, return
and exception event, and emits one JSON string.

Every numbered FIX below is a defect reproduced against CPython before it was
written; see tests/tracer_selftest.py, which pins all of them. Five of the six
fail *silently* — the app renders something plausible and wrong.
"""

import io
import json
import platform
import sys
import time

FILENAME = "<user>"

MAX_SEQ = 1000            # sequence elements before truncation
MAX_STR = 200             # string chars before truncation
MAX_ATTRS = 100           # object attributes before truncation
MAX_HEAP_OBJECTS = 5000   # total objects per frame; replaces a depth guard
KEYFRAME_EVERY = 100      # full heap every N frames; bounds scrub replay cost

# CO_GENERATOR | CO_COROUTINE | CO_ITERABLE_COROUTINE
GEN_FLAGS = 0x20 | 0x80 | 0x100


class _TraceLimit(BaseException):
    """FIX 3: derives from BaseException, not Exception.

    User code containing a broad `except Exception` would otherwise swallow the
    limit signal — and because raising from a trace function *disables tracing*,
    execution would then continue untraced and unbounded. A hung tab with no
    frames and no error.
    """


class Serializer:
    """Object graph -> heap model.

    Primitives inline, compound objects into a heap keyed by a small sequential
    id, references as {"r": id}. Object identity is preserved, which is the whole
    point: "these two variables point at the same ListNode" is exactly the fact a
    linked-list visualization needs to show.

    Must never raise. A serializer crash kills the entire run.
    """

    def __init__(self):
        # FIX 5: a dict, not a list. `keepalive.append(obj)` runs once per
        # *serialization*, not once per object — 100 objects across 1000 frames
        # would be 100,000 list slots. The strong ref is what stops CPython from
        # recycling id() and silently aliasing two different objects.
        self.keep = {}
        self.ids = {}     # python id() -> small sequential id
        self.next_id = 1

        # Incremental re-serialization state, keyed by small id. Rebuilding a
        # 1000-element list into 1000 fresh dicts on every line is the single
        # largest CPU cost in the tracer; these let us reuse the element dicts
        # for slots that did not change. Reuse also makes the wire-format diff
        # cheap, because unchanged slots stay identical objects (`is`).
        self.prev_raw = {}    # sid -> shallow copy of the last raw sequence
        self.prev_items = {}  # sid -> the last built list of Values
        self.flat = {}        # sid -> True if every element was a primitive

    def sid(self, obj):
        pid = id(obj)
        s = self.ids.get(pid)
        if s is None:
            s = self.next_id
            self.next_id += 1
            self.ids[pid] = s
            self.keep[pid] = obj
        return s

    def _prim(self, o):
        """Returns a primitive Value, or None if `o` belongs in the heap."""
        if o is None:
            return {"k": "none"}
        # `isinstance(True, int)` is True — bool must be checked first.
        if o is True or o is False:
            return {"k": "bool", "v": o}
        if isinstance(o, int):
            # JSON/JS cannot carry ints beyond 2**53 exactly.
            if -(2**53) < o < 2**53:
                return {"k": "int", "v": o}
            return {"k": "unknown", "repr": repr(o)[:80]}
        if isinstance(o, float):
            if o != o or o in (float("inf"), float("-inf")):
                return {"k": "unknown", "repr": repr(o)}
            return {"k": "float", "v": o}
        if isinstance(o, str):
            if len(o) > MAX_STR:
                # Slicing by codepoint never splits a surrogate pair; Python
                # strings have no surrogate halves to split.
                return {"k": "str", "v": o[:MAX_STR], "trunc": True}
            return {"k": "str", "v": o}
        if isinstance(o, (bytes, bytearray)):
            return {"k": "str", "v": repr(o)[:MAX_STR]}
        return None

    def _kind(self, o):
        if isinstance(o, list):
            return "list"
        if isinstance(o, tuple):
            return "tuple"
        if isinstance(o, (set, frozenset)):
            return "set"
        if isinstance(o, dict):
            return "dict"
        return "obj"

    def _attrs_of(self, o):
        """__dict__, or __slots__ for classes that use them.

        Broad except: a hostile __getattribute__ raises whatever it likes, and
        `vars()`/`hasattr()` both route through it. hasattr only swallows
        AttributeError, so anything else would escape and kill the run.
        """
        try:
            d = vars(o)
            if isinstance(d, dict):
                return d
        except Exception:
            pass
        out = {}
        try:
            for cls in type(o).__mro__:
                for name in getattr(cls, "__slots__", ()) or ():
                    if isinstance(name, str):
                        try:
                            out[name] = getattr(o, name)
                        except Exception:
                            pass
        except Exception:
            return {}
        return out

    def ref(self, o, heap):
        """Value for `o`, inserting an empty shell into the heap if compound.

        The shell goes in *before* its contents are filled, which is what makes
        cycles terminate for free.
        """
        try:
            return self._ref(o, heap)
        except Exception:
            # Last line of defence. The serializer must never raise: a crash
            # here takes down the whole run, not just one variable.
            return {"k": "unknown", "repr": "<unserializable>"}

    def _ref(self, o, heap):
        p = self._prim(o)
        if p is not None:
            return p
        if isinstance(o, type):
            return {"k": "fn", "name": _safe_name(o)}
        if isinstance(o, (list, tuple, set, frozenset, dict)):
            pass
        elif callable(o) or type(o).__module__ in ("builtins", "types"):
            return {"k": "fn", "name": _safe_name(o)}
        elif not self._attrs_of(o):
            # No inspectable state — a numpy array, a pandas frame, a C
            # extension type. Degrade rather than guess; the UI shows a note
            # saying the type isn't visualizable.
            return {"k": "unknown", "repr": _safe_repr(o)}

        s = self.sid(o)
        if s not in heap:
            heap[s] = {"id": s, "k": self._kind(o)}
        return {"r": s}

    def serialize(self, root, heap):
        """FIX 2: iterative worklist, never recursive.

        A depth counter that increments on every heap hop truncates a 60-node
        linked list to 13 nodes — and `reverse_linked_list.py` is the single best
        argument for this project existing. Recursion would also blow the lowered
        setrecursionlimit(200) from *inside* the tracer, taking down the run.

        Depth is therefore not a concept here. Heap hops are bounded only by
        MAX_HEAP_OBJECTS.
        """
        out = self.ref(root, heap)
        if "r" not in out:
            return out

        work = [root]
        seen = {out["r"]}
        while work:
            if len(heap) > MAX_HEAP_OBJECTS:
                break
            obj = work.pop()
            shell = heap[self.sid(obj)]
            if "items" in shell or "entries" in shell or "attrs" in shell:
                continue  # already filled this frame
            for child in self._fill(obj, shell, heap):
                c = self.sid(child)
                if c not in seen:
                    seen.add(c)
                    work.append(child)
        return out

    def _fill(self, obj, shell, heap):
        """Populate a shell. Returns compound children to enqueue."""
        kids = []

        def val(v):
            r = self.ref(v, heap)
            if "r" in r:
                kids.append(v)
            return r

        try:
            k = shell["k"]
            if k in ("list", "tuple", "set"):
                seq = list(obj)
                head = seq[:MAX_SEQ]
                sid = shell["id"]
                prev, built = self.prev_raw.get(sid), self.prev_items.get(sid)

                if (self.flat.get(sid) and built is not None
                        and len(prev) == len(head)):
                    # Flat sequence of primitives, same length. `prev == head`
                    # is a C-level compare — cheap enough to run every frame —
                    # and when it fails we rebuild only the slots that moved.
                    if prev == head:
                        shell["items"] = built
                    else:
                        items = built[:]
                        for i, v in enumerate(head):
                            if prev[i] is not v and prev[i] != v:
                                items[i] = val(v)
                        shell["items"] = items
                        self.prev_raw[sid] = head
                        self.prev_items[sid] = items
                else:
                    items = [val(v) for v in head]
                    shell["items"] = items
                    self.prev_raw[sid] = head
                    self.prev_items[sid] = items
                    self.flat[sid] = not kids

                if len(seq) > MAX_SEQ:
                    shell["trunc"] = len(seq)
            elif k == "dict":
                items = list(obj.items())
                shell["entries"] = [[val(a), val(b)] for a, b in items[:MAX_SEQ]]
                if len(items) > MAX_SEQ:
                    shell["trunc"] = len(items)
            else:
                shell["cls"] = type(obj).__name__
                attrs = self._attrs_of(obj)
                names = [n for n in attrs if not n.startswith("__")][:MAX_ATTRS]
                shell["attrs"] = {n: val(attrs[n]) for n in names}
        except Exception:
            # Never raise. Degrade to an inert shell.
            shell.setdefault("k", "obj")
            shell.setdefault("cls", "?")
            shell["attrs"] = {}
            return []
        return kids


def _size_of(obj):
    """Element count of a serialized heap object — the yardstick a patch has to
    beat. Not bytes; the ratio is what matters."""
    for key in ("items", "entries", "attrs"):
        v = obj.get(key)
        if v is not None:
            return len(v)
    return 1


def _patch(old, new):
    """Element-level diff between two serializations of the same heap object.

    Returns a list of [index_or_name, Value] pairs, or None if the objects are
    not patch-compatible (different kind, different length, different key set)
    and the whole object must be re-emitted.

    This is what makes a mutating array affordable. Object-level deltas save
    nothing when a 1000-element list is written on every line — the whole list
    is re-emitted every frame, which measured 53MB for 10k frames. A patch for a
    single changed slot is ~30 bytes.

    The `is not` check short-circuits the common case: the serializer reuses
    element dicts for unchanged slots, so identity holds and no deep compare is
    needed.
    """
    if old.get("k") != new.get("k") or old.get("trunc") != new.get("trunc"):
        return None

    if "items" in new:
        a, b = old.get("items"), new["items"]
        if a is None or len(a) != len(b):
            return None
        return [[i, y] for i, (x, y) in enumerate(zip(a, b)) if x is not y and x != y]

    if "entries" in new:
        a, b = old.get("entries"), new["entries"]
        if a is None or len(a) != len(b):
            return None
        return [[i, y] for i, (x, y) in enumerate(zip(a, b)) if x is not y and x != y]

    if "attrs" in new:
        a, b = old.get("attrs"), new["attrs"]
        if a is None or a.keys() != b.keys() or old.get("cls") != new.get("cls"):
            return None
        return [[k, v] for k, v in b.items() if a[k] is not v and a[k] != v]

    return None


def _safe_repr(o):
    try:
        return repr(o)[:80]
    except Exception:
        return "<unrepresentable>"


def _safe_name(o):
    try:
        return str(getattr(o, "__name__", type(o).__name__))
    except Exception:
        return "?"


class _Capture(io.StringIO):
    """sys.stdout replacement. Only `write` matters."""


def _error_line(exc, tb):
    """Deepest line inside the user's own code, for the ErrorPanel."""
    if isinstance(exc, SyntaxError) and exc.filename in (FILENAME, None):
        return exc.lineno
    line = None
    while tb is not None:
        if tb.tb_frame.f_code.co_filename == FILENAME:
            line = tb.tb_lineno
        tb = tb.tb_next
    return line


def run_traced(src, max_frames=50000, max_seconds=10.0, ignore_lines=None,
               user_line_count=None, keyframe_every=KEYFRAME_EVERY):
    frames = []
    ser = Serializer()

    # FIX 1: id(frame) -> (frame_object, callId).
    #
    # CPython recycles frame objects off a freelist, so id() for a returned frame
    # is reused immediately by the next call — ten sequential calls can all
    # report the same id, collapsing an entire backtracking search into one node
    # in the call tree. Holding a strong ref to the frame makes its id
    # unforgeable for as long as it is live; we release on return.
    live = {}
    call_counter = [0]

    emitted = {}        # sid -> last emitted heap dict (delta baseline)
    last_locals = {}    # callId -> last emitted locals dict
    stopped = [False]
    started = time.time()
    buf = _Capture()
    out_len = [0]

    skip = []
    for rng in (ignore_lines or []):
        try:
            skip.append((int(rng[0]), int(rng[1])))
        except Exception:
            pass

    def ignored(line):
        for lo, hi in skip:
            if lo <= line <= hi:
                return True
        return False

    def snapshot(py_frame, event, arg):
        heap = {}
        chain, f = [], py_frame
        while f is not None and f.f_code.co_filename == FILENAME:
            chain.append(f)
            f = f.f_back

        is_key = (len(frames) % keyframe_every) == 0
        stack = []
        for depth, f in enumerate(reversed(chain)):
            ent = live.get(id(f))
            cid = ent[1] if ent else 0
            parent = live.get(id(f.f_back))
            loc = {}
            try:
                for k, v in f.f_locals.items():
                    if not k.startswith("__"):
                        loc[k] = ser.serialize(v, heap)
            except Exception:
                loc = {}

            entry = {
                "fn": f.f_code.co_name,
                "line": f.f_lineno,
                "callId": cid,
                "parentCallId": parent[1] if parent else None,
            }
            # Parent frames rarely change between consecutive lines. With
            # setrecursionlimit(200) this is up to a 200x multiplier on
            # recursive workloads, so carry unchanged locals forward.
            is_top = depth == len(chain) - 1
            if not is_key and not is_top and last_locals.get(cid) == loc:
                entry["lu"] = True
            else:
                entry["locals"] = loc
                last_locals[cid] = loc
            stack.append(entry)

        rec = {"i": len(frames), "line": py_frame.f_lineno, "ev": event,
               "stack": stack}

        if event == "return":
            rec["ret"] = ser.serialize(arg, heap)
        elif event == "exception" and isinstance(arg, tuple) and arg:
            rec["ret"] = {"k": "unknown", "repr": _safe_repr(arg[1])}

        # FIX 6: stdout as a per-frame string increment, never a cumulative
        # offset. Python counts codepoints and JS `slice` counts UTF-16 units,
        # so a single emoji desyncs the entire pane from then on.
        whole = buf.getvalue()
        if len(whole) > out_len[0]:
            rec["out"] = whole[out_len[0]:]
            out_len[0] = len(whole)

        # Delta encoding. Dict equality is a C-level deep compare — much cheaper
        # than hashing, and we already hold the previous dict.
        if is_key:
            rec["heap"] = heap
            rec["key"] = True
            emitted.clear()
            emitted.update(heap)
            last_locals.clear()
            for e in stack:
                if "locals" in e:
                    last_locals[e["callId"]] = e["locals"]
        else:
            delta, patches = {}, {}
            for s, obj in heap.items():
                old = emitted.get(s)
                if old is obj or old == obj:
                    continue
                p = _patch(old, obj) if old is not None else None
                # A patch has to actually pay for itself; past ~a third changed,
                # re-emitting the object is smaller than listing the indices.
                if p is not None and len(p) * 3 < _size_of(obj):
                    patches[s] = p
                else:
                    delta[s] = obj
                emitted[s] = obj
            rec["heap"] = delta
            if patches:
                rec["patch"] = patches

        frames.append(rec)

    def tracer(py_frame, event, arg):
        if stopped[0]:
            return None
        if py_frame.f_code.co_filename != FILENAME:
            return None

        if len(frames) >= max_frames or (
            len(frames) % 500 == 0 and time.time() - started > max_seconds
        ):
            stopped[0] = True   # latch: tracing can never restart
            raise _TraceLimit()

        fid = id(py_frame)
        if event == "call" and fid not in live:
            # Not in `live` => genuinely a new call. Already there => a generator
            # resuming, which must keep its original callId rather than appear
            # as N separate calls.
            call_counter[0] += 1
            live[fid] = (py_frame, call_counter[0])

        if event in ("line", "call", "return", "exception"):
            if not ignored(py_frame.f_lineno):
                snapshot(py_frame, event, arg)

        # Release only after the snapshot, and never for generators: `yield`
        # fires a 'return' event but the frame is still live.
        if event == "return" and not (py_frame.f_code.co_flags & GEN_FLAGS):
            live.pop(fid, None)

        return tracer

    error = None
    truncated = False
    old_stdout = sys.stdout
    old_limit = sys.getrecursionlimit()
    old_trace = sys.gettrace()

    try:
        code = compile(src, FILENAME, "exec")
    except SyntaxError as e:
        return json.dumps({
            "frames": [], "source": src, "stdout": "", "truncated": False,
            "error": {"type": type(e).__name__, "msg": str(e),
                      "line": e.lineno, "col": e.offset,
                      "traceback": "".join(_fmt(e))},
            "meta": _meta(0, src, user_line_count),
        })

    sys.setrecursionlimit(200)
    sys.stdout = buf
    try:
        sys.settrace(tracer)
        exec(code, {"__name__": "__main__"})
    except _TraceLimit:
        truncated = True
    except BaseException as e:      # noqa: BLE001 — a crashing program still
        tb = sys.exc_info()[2]      # produces a viewable trace up to the crash,
        error = {                   # which is often exactly when you want one.
            "type": type(e).__name__,
            "msg": str(e),
            "line": _error_line(e, tb),
            "traceback": "".join(_fmt(e)),
        }
    finally:
        sys.settrace(old_trace)
        sys.stdout = old_stdout
        sys.setrecursionlimit(old_limit)
        live.clear()

    return json.dumps({
        "frames": frames,
        "source": src,
        "stdout": buf.getvalue(),
        "error": error,
        "truncated": truncated,
        "meta": _meta(len(frames), src, user_line_count),
    })


def _fmt(e):
    import traceback
    return traceback.format_exception(type(e), e, e.__traceback__)


def _meta(n, src, user_line_count):
    return {
        "frameCount": n,
        "pyVersion": platform.python_version(),
        "userLineCount": user_line_count or len(src.splitlines()),
    }
