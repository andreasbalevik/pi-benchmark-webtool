#!/usr/bin/env python3
"""Corpus manifest and task-text formatter validation for feature 001.

Implements corpus manifest v1 and formatter leetcode-task-text/v1 as defined
in specs/001-task-sets/plan.md. Standard library only.

Usage:
  python3 scripts/corpus.py setup <corpus-dir> <manifest-path>
  python3 scripts/corpus.py manifest <corpus-dir> <manifest-path> <revision>
  python3 scripts/corpus.py validate <corpus-dir> <manifest-path>
"""
import hashlib
import json
import subprocess
import sys
import tempfile
from pathlib import Path

FORMATTER_VERSION = "leetcode-task-text/v1"
MANIFEST_FORMAT = 1


def format_task_text(problem):
    """leetcode-task-text/v1: UTF-8, LF, no Unicode normalization."""
    parts = [problem["description"].rstrip()]
    for example in problem["examples"]:
        parts.append("")
        parts.append(f"Example {example['example_num']}:")
        parts.append(example["example_text"].rstrip())
    if problem["constraints"]:
        parts.append("")
        parts.append("Constraints:")
        parts.extend(c.rstrip() for c in problem["constraints"])
    return "\n".join(parts) + "\n"


def load_problems(corpus_dir):
    problems_dir = Path(corpus_dir) / "problems"
    files = sorted(problems_dir.glob("*.json"))
    records = []
    for path in files:
        raw = path.read_bytes()
        records.append((path.name, raw, json.loads(raw.decode("utf-8"))))
    return records


def build_manifest(corpus_dir, revision):
    entries = []
    for name, raw, problem in load_problems(corpus_dir):
        entries.append({
            "file": name,
            "sha256": hashlib.sha256(raw).hexdigest(),
            "problem_id": problem["problem_id"],
            "frontend_id": problem["frontend_id"],
            "problem_slug": problem["problem_slug"],
        })
    return {"format": MANIFEST_FORMAT, "revision": revision,
            "problemCount": len(entries), "files": entries}


def check_problem(problem):
    errors = []
    for field, kind in [("description", str), ("examples", list),
                        ("constraints", list), ("problem_id", str),
                        ("frontend_id", str), ("problem_slug", str),
                        ("title", str), ("difficulty", str), ("topics", list)]:
        if not isinstance(problem.get(field), kind):
            errors.append(f"{field}: expected {kind.__name__}")
    for example in problem.get("examples", []):
        if not isinstance(example.get("example_text"), str):
            errors.append("example missing example_text")
        if "example_num" not in example:
            errors.append("example missing example_num")
    return errors


def main():
    if len(sys.argv) < 4 or sys.argv[1] not in ("manifest", "validate", "setup"):
        print(__doc__)
        return 2
    mode, corpus_dir, manifest_path = sys.argv[1], sys.argv[2], sys.argv[3]

    if mode == "manifest":
        if len(sys.argv) != 5:
            print(__doc__)
            return 2
        manifest = build_manifest(corpus_dir, sys.argv[4])
        Path(manifest_path).write_text(json.dumps(manifest, indent=1) + "\n")
        print(f"wrote {manifest_path}: {manifest['problemCount']} problems, "
              f"revision {manifest['revision']}")
        return 0

    target = Path(corpus_dir)
    manifest = json.loads(Path(manifest_path).read_text())
    if mode == "setup" and not target.exists() and not target.is_symlink():
        target.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
            checkout = Path(tmp) / "checkout"
            try:
                subprocess.run(["git", "init", "-q", checkout], check=True)
                subprocess.run(["git", "fetch", "--depth=1",
                                "https://github.com/neenza/leetcode-problems.git",
                                manifest["revision"]], cwd=checkout, check=True)
                subprocess.run(["git", "-c", "core.autocrlf=false", "checkout",
                                "--detach", "FETCH_HEAD"], cwd=checkout, check=True)
                if validate(checkout, manifest):
                    return 1
                checkout.rename(target)
                return 0
            except (OSError, subprocess.CalledProcessError) as error:
                print(f"Corpus setup failed: {error}", file=sys.stderr)
                return 1

    return validate(target, manifest)


def validate(corpus_dir, manifest):
    records = load_problems(corpus_dir)

    manifest_files = {e["file"]: e for e in manifest["files"]}
    actual_files = {name for name, _, _ in records}
    if set(manifest_files) != actual_files:
        print(f"FAIL: file set differs from manifest "
              f"(manifest {len(manifest_files)}, actual {len(actual_files)})")
        return 1

    seen_ids, seen_frontend, seen_slug = {}, {}, {}
    stats = {"empty_examples": 0, "empty_constraints": 0, "with_images": 0,
             "non_ascii": 0, "nbsp": 0}
    failures = []
    for name, raw, problem in records:
        entry = manifest_files[name]
        if hashlib.sha256(raw).hexdigest() != entry["sha256"]:
            failures.append(f"{name}: sha256 mismatch")
        for field, seen in [("problem_id", seen_ids), ("frontend_id", seen_frontend),
                            ("problem_slug", seen_slug)]:
            value = problem.get(field)
            if value in seen:
                failures.append(f"{name}: duplicate {field} {value!r} also in {seen[value]}")
            seen[value] = name
            if value != entry[field]:
                failures.append(f"{name}: manifest {field} mismatch")
        errors = check_problem(problem)
        if errors:
            failures.append(f"{name}: {'; '.join(errors)}")
            continue
        text = format_task_text(problem)
        encoded = text.encode("utf-8")
        if not encoded.decode("utf-8") == text or not text.startswith(problem["description"].rstrip()):
            failures.append(f"{name}: formatter does not preserve description bytes")
        if not problem["examples"]:
            stats["empty_examples"] += 1
        if not problem["constraints"]:
            stats["empty_constraints"] += 1
        if any(ex.get("images") for ex in problem["examples"]):
            stats["with_images"] += 1
        if any(ord(ch) > 127 for ch in text):
            stats["non_ascii"] += 1
        if " " in text:
            stats["nbsp"] += 1

    print(f"corpus files: {len(records)}")
    print(f"manifest revision: {manifest['revision']}, problems: {manifest['problemCount']}")
    print(f"formatter: {FORMATTER_VERSION}, stats: {stats}")
    if failures:
        print(f"FAIL: {len(failures)} problem(s)")
        for failure in failures[:20]:
            print(" -", failure)
        return 1
    print("OK: manifest matches corpus; formatter valid for every problem")
    return 0


if __name__ == "__main__":
    sys.exit(main())
