"""
Regenerates tests/fixtures/*.json from public/examples/*.py.

Run whenever tracer.py changes in a way that affects frame shape, or a new
example is added. Mirrors src/lib/prepareSource.ts's `# input:` convention so
fixtures match exactly what the browser actually runs.

Run: python tests/gen_fixtures.py
"""

import json
import os
import re
import sys

HERE = os.path.dirname(__file__)
ROOT = os.path.join(HERE, "..")
sys.path.insert(0, os.path.join(ROOT, "src", "worker"))
from tracer import run_traced  # noqa: E402

EXAMPLES_DIR = os.path.join(ROOT, "public", "examples")
FIXTURES_DIR = os.path.join(HERE, "fixtures")

INPUT_MARKER = re.compile(r"^#\s*input:\s*$", re.M)


def prepare(source: str):
    """Mirror of src/lib/prepareSource.ts."""
    m = INPUT_MARKER.search(source)
    if not m:
        return source, len(source.split("\n"))
    before = source[: m.start()]
    after = source[m.end():]
    user_line_count = len(before.split("\n"))
    driver_lines = []
    for line in after.split("\n"):
        dm = re.match(r"^(\s*)#\s?(.*)$", line)
        driver_lines.append(f"{dm.group(1)}{dm.group(2)}" if dm else line)
    return before + "\n" + "\n".join(driver_lines), user_line_count


def main():
    os.makedirs(FIXTURES_DIR, exist_ok=True)
    for name in sorted(os.listdir(EXAMPLES_DIR)):
        if not name.endswith(".py"):
            continue
        path = os.path.join(EXAMPLES_DIR, name)
        with open(path, "r", encoding="utf-8") as f:
            source = f.read()

        runnable, user_line_count = prepare(source)
        raw = run_traced(runnable, max_frames=20000, max_seconds=10,
                          user_line_count=user_line_count)
        trace = json.loads(raw)
        # source in the fixture is the ORIGINAL (with directives/comments),
        # matching what normalize.ts's dev-invariant checks and the app both
        # see — the tracer only ever executes the prepared/runnable version.
        trace["source"] = source

        out_path = os.path.join(FIXTURES_DIR, name.replace(".py", ".json"))
        with open(out_path, "w", encoding="utf-8") as f:
            json.dump(trace, f, separators=(",", ":"))

        status = "OK"
        if trace.get("error"):
            status = f"ERROR: {trace['error']['type']}"
        elif trace.get("truncated"):
            status = "TRUNCATED"
        print(f"  {name:28s} -> {len(trace['frames']):5d} frames  [{status}]")


if __name__ == "__main__":
    main()
