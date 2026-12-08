"""Check explicit arithmetic and ownership models; these models do not verify the Rust backend."""

import argparse
import hashlib
import json
from pathlib import Path

import z3


SOURCES = {
    "tests/go-reference/internal/coral/pagination.go": "1ca41edce96bebed73d7fb3439b18ce4f285ee37d56aee4d17a8d4a11b35cfae",
    "tests/go-reference/internal/coral/languages.go": "b8bb8a7f4643fae8f827de7c0de9ae49c3125cf0e49eb8d472ed5fcd0927c045",
    "src/drafts.ts": "12bb62aff179174ac16c8f24cfb162d906e467c52bb2a1e740bd21ec9de433da",
}


def minimum(a, b):
    return z3.If(a < b, a, b)


def arithmetic_models(bits):
    total, cursor, limit = z3.BitVecs("total cursor limit", bits)
    valid = [total >= 0, cursor >= 0, limit > 0]
    start = minimum(cursor, total)
    end = start + minimum(limit, total - start)
    bad = z3.Or(start < 0, end < start, end > total, end - start > limit,
                z3.And(end < total, end <= start),
                z3.And(cursor >= total, z3.Or(start != total, end != total)))
    solver = z3.Solver()
    solver.add(*valid, bad)
    yield f"page_bounds_{bits}", solver, z3.unsat

    solver = z3.Solver()
    solver.add(total == 1, cursor == (1 << (bits - 1)) - 1, limit == 100,
               minimum(cursor + limit, total) < 0)
    yield f"old_cursor_overflow_{bits}", solver, z3.sat

    begin, stop, offset, count = z3.BitVecs("begin stop offset count", bits)
    valid_read = [begin >= 0, stop >= begin, offset >= 0,
                  offset <= stop - begin, count >= 1, count <= 64000]
    first = begin + offset
    last = first + minimum(count, stop - first)
    crossing_pair = z3.Bool("crossing_pair")
    adjusted = z3.If(crossing_pair, z3.If(last - first == 1, last + 1, last - 1), last)
    solver = z3.Solver()
    solver.add(*valid_read, z3.Implies(crossing_pair, z3.And(last > first, last < stop)),
               z3.Or(first < begin, first > stop, last < first, last > stop,
                     adjusted < first, adjusted > stop,
                     z3.And(first < stop, adjusted <= first)))
    yield f"read_bounds_and_progress_{bits}", solver, z3.unsat

    solver = z3.Solver()
    solver.add(begin == 1, stop == 10, offset == (1 << (bits - 1)) - 1,
               begin + offset <= stop, begin + offset < 0)
    yield f"old_heading_offset_overflow_{bits}", solver, z3.sat


def ownership_models():
    payload = z3.Array("payload", z3.IntSort(), z3.IntSort())
    owner = z3.Array("owner", z3.IntSort(), z3.IntSort())
    actor, entry, victim, previous, fresh, value = z3.Ints("actor entry victim previous fresh value")
    foreign = [owner[victim] != actor, payload[victim] != 0]
    removed = z3.If(owner[entry] == actor, z3.Store(payload, entry, 0), payload)
    solver = z3.Solver()
    solver.add(*foreign, removed[victim] != payload[victim])
    yield "draft_remove_preserves_foreign_model", solver, z3.unsat

    written = z3.Store(z3.Store(payload, fresh, value), previous, 0)
    solver = z3.Solver()
    solver.add(*foreign, owner[previous] == actor, payload[fresh] == 0,
               written[victim] != payload[victim])
    yield "draft_replace_preserves_foreign_model", solver, z3.unsat

    # Fresh IDs and owned previous entries are necessary model assumptions.
    solver = z3.Solver()
    solver.add(*foreign, fresh == victim, value != payload[victim],
               z3.Store(payload, fresh, value)[victim] != payload[victim])
    yield "draft_id_collision_counterexample", solver, z3.sat


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, help="Save queries and results to this directory")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    for relative, expected in SOURCES.items():
        text = (root / relative).read_text(encoding="utf-8")
        actual = hashlib.sha256(text.encode("utf-8")).hexdigest()
        if actual != expected:
            raise SystemExit(f"Source changed: {relative}. Review model correspondence before updating its digest.")
    if args.output:
        args.output.mkdir(parents=True, exist_ok=True)
    results = []
    models = [*arithmetic_models(32), *arithmetic_models(64), *ownership_models()]
    for name, solver, expected in models:
        solver.set(timeout=60000)
        if args.output:
            (args.output / f"{name}.smt2").write_text(solver.to_smt2(), encoding="utf-8")
        actual = solver.check()
        result = {"name": name, "expected": str(expected), "actual": str(actual)}
        if actual == z3.sat:
            result["counterexample"] = {str(key): str(solver.model()[key]) for key in solver.model()}
        results.append(result)
        if actual != expected:
            raise SystemExit(f"Unexpected proof result: {result}")
    report = {
        "solver": z3.get_version_string(), "sources": SOURCES, "checks": results,
        "scope": "Arithmetic and ownership models only. Source correspondence is reviewed and property-tested, not mechanically translated or verified.",
    }
    if args.output:
        (args.output / "results.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
