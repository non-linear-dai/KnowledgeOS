"""Run the offline retrieval suite in an isolated copy of authored sources."""
import argparse
import json
from pathlib import Path
import sys
import tempfile
from time import perf_counter

import yaml

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from knowledge_os.core import Config
from knowledge_os.recovery import _copy_sources
from knowledge_os.service import Service


def evaluate(service, cases, mode):
    top1 = top5 = paths = abstained = positives = relations = 0
    failures, timings = [], []
    for case in cases:
        start = perf_counter()
        found = service.search(case["query"], mode=mode, **case.get("options", {}))["data"]
        timings.append((perf_counter() - start) * 1000)
        ids = [hit["id"] for hit in found]
        expected = case["id"]
        if expected is None:
            ok = not ids
            abstained += ok
        else:
            positives += 1
            ok = ids[:1] == [expected]
            top1 += ok
            top5 += expected in ids[:5]
            if "path" in case:
                relations += 1
                ok = ok and found[0].get("steps") == case["path"]
                paths += ok
        if not ok:
            failures.append({"query": case["query"], "expected": expected, "found": ids[:5]})
    return dict(mode=mode, positives=positives, top1=top1, top5=top5, relations=relations,
                correct_paths=paths, negatives=len(cases)-positives, abstained=abstained,
                mean_ms=round(sum(timings)/len(cases), 2), failures=failures)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", default="hybrid")
    parser.add_argument("--suite", type=Path, default=ROOT / "evaluation/retrieval/seed.yaml")
    args = parser.parse_args()
    cases = yaml.safe_load(args.suite.read_text(encoding="utf-8"))
    with tempfile.TemporaryDirectory() as temp:
        _copy_sources(ROOT, Path(temp))
        service = Service(Config(temp))
        try:
            service.compile(rebuild=True)
            report = evaluate(service, cases, args.mode)
            print(json.dumps(report, ensure_ascii=False, indent=2))
            return int(bool(report["failures"]))
        finally:
            service.close()


if __name__ == "__main__":
    sys.exit(main())
