"""Offline evaluation of the personal file preview and search against authored data."""
from __future__ import annotations

import base64
import hashlib
import tempfile
from collections import Counter
from decimal import Decimal
from pathlib import Path

from .core import Config, ValidationError
from .extraction_evaluation import STRING, _array, _object, _read, _unique, _validate
from .recovery import _copy_sources, authored_fingerprint
from .service import Service


FIELD = _object({"key": STRING, "predicate": STRING, "literal": STRING, "unit": STRING,
                 "quote": STRING, "node_id": STRING}, ["key", "predicate", "literal"])
SECONDS = {"type": "integer", "minimum": 0}
MATERIAL = _object({"file": STRING, "concept": STRING, "expected": _array(FIELD),
                    "review_seconds": SECONDS, "manual_seconds": SECONDS,
                    "model_cost": {"type": "string", "pattern": r"^[0-9]{1,12}(\.[0-9]{1,10})?$"}},
                   ["file", "concept", "expected"])
QUERY = _object({"query": STRING, "expected_id": STRING}, ["query", "expected_id"])
REUSE = _object({"id": STRING, "scenario": STRING, "case_id": STRING, "applicable": {"type": "boolean"}},
                ["id", "scenario", "case_id", "applicable"])
PREDICTION = _object({"id": STRING, "case_id": STRING, "reuse": {"type": "boolean"}}, ["id", "case_id", "reuse"])
SUITE = _object({"kind": {"enum": ["synthetic", "real"]}, "materials": _array(MATERIAL, 1),
                 "currency": {"type": "string", "pattern": "^[A-Z]{3}$"},
                 "reuse": _array(REUSE, 1), "queries": _array(QUERY), "top_k": {"type": "integer", "minimum": 1, "maximum": 50}},
                ["kind", "materials"])


def _ratio(hit, n):
    return round(hit / n, 6) if n else None


def _metrics(counts):
    return {**counts, "precision": _ratio(counts["correct"], counts["predicted"]),
            "recall": _ratio(counts["correct"], counts["expected"]),
            "evidence_accuracy": _ratio(counts["evidence_hits"], counts["quotes"]),
            "link_accuracy": _ratio(counts["link_hits"], counts["links"])}


def _score(sample, expected):
    blocks = {b["id"]: b["text"] for b in sample["source"]["blocks"]}
    reports = {r["local_id"]: r for r in sample["report"]["instances"]}
    candidates = []
    for item in sample["submission"]["instances"]:
        key = ((item.get("identity") or {}).get("key") or item["label"])["raw"]
        result = reports[item["local_id"]]
        for field in result.get("fields", []):
            value = field.get("normalized") or {}
            anchors = item["fields"][field["field_index"]].get("evidence", [])
            quotes = {a["quote"] for a in anchors if a.get("role", "value") == "value" and
                      a["block_id"] in blocks and
                      blocks[a["block_id"]][a["start"]:a["end"]] == a["quote"]}
            valid = (result["outcome"] in ("new", "matched", "draft", "upstream_required")
                     and field["outcome"] != "rejected" and "literal" in value)
            candidates.append(((key, field["predicate"], str(value.get("literal")), value.get("unit")),
                               quotes, result.get("node_id"), valid))
    counts = Counter(expected=len(expected), predicted=len(candidates), correct=0, quotes=0,
                     evidence_hits=0, links=0, link_hits=0, wrong_links=0)
    # Match once per occurrence. Score quotes and linked targets separately from values.
    for gold in sorted(expected, key=lambda g: -len(g)):
        signature = (gold["key"], gold["predicate"], gold["literal"], gold.get("unit"))
        counts["quotes"] += int("quote" in gold)
        counts["links"] += int("node_id" in gold)
        matches = [c for c in candidates if c[0] == signature and c[3]]
        if not matches:
            continue
        best = max(matches, key=lambda c: (gold.get("node_id") == c[2], gold.get("quote") in c[1]))
        candidates.remove(best)
        counts["correct"] += 1
        counts["evidence_hits"] += int(gold.get("quote") in best[1])
        if "node_id" in gold:
            counts["link_hits"] += int(gold["node_id"] == best[2])
            counts["wrong_links"] += int(bool(best[2]) and gold["node_id"] != best[2])
    return counts


def _reuse(gold, predictions_path):
    if not gold and not predictions_path:
        return None
    if not gold or not predictions_path:
        raise ValidationError("reuse evaluation requires both labels and saved predictions")
    predictions = _read(predictions_path)
    _validate(_array(PREDICTION, 1), predictions, "reuse predictions")
    labels = _unique(gold, "reuse trial")
    saved = _unique(predictions, "reuse prediction")
    if labels.keys() != saved.keys() or any(saved[key]["case_id"] != row["case_id"] for key, row in labels.items()):
        raise ValidationError("reuse predictions must cover the exact labeled trial and case IDs")
    excluded = {key for key, row in labels.items() if not row["applicable"]}
    applicable = labels.keys() - excluded
    reused = {key for key, row in saved.items() if row["reuse"]}
    misuse, missed = excluded & reused, applicable - reused
    return {"trials": len(labels), "excluded": len(excluded), "applicable": len(applicable),
            "misused": sorted(misuse), "missed": sorted(missed),
            "misuse_rate": _ratio(len(misuse), len(excluded)), "miss_rate": _ratio(len(missed), len(applicable)),
            "passed": bool(excluded and applicable and not misuse and not missed)}


def evaluate_personal(config, suite_path, reuse_predictions=None):
    path = Path(suite_path).expanduser().resolve()
    suite = _read(path)
    _validate(SUITE, suite, "personal evaluation")
    reuse = _reuse(suite.get("reuse"), reuse_predictions)
    cases, top_k = suite["materials"], suite.get("top_k", 5)
    costs = [Decimal(c["model_cost"]) for c in cases if "model_cost" in c]
    if costs and not suite.get("currency"):
        raise ValidationError("model_cost requires a common currency")
    total, results, ranks = Counter(), [], []
    with tempfile.TemporaryDirectory(prefix="kos-personal-evaluation-") as temp:
        local = Config(Path(temp))
        _copy_sources(config.root, local.root)
        baseline = authored_fingerprint(local)
        service = Service(local)
        try:
            service.compile(rebuild=True)
            for case in cases:
                file = (path.parent / case["file"]).resolve()
                if not file.is_relative_to(path.parent) or not file.is_file() or file.stat().st_size > 5 * 1024**2:
                    raise ValidationError("expected a local file inside the suite directory, up to 5 MiB")
                data = file.read_bytes()
                sample = service.extraction_v2_sample(dict(filename=file.name, concept=case["concept"],
                                                      content_base64=base64.b64encode(data).decode()))["data"]
                counts = _score(sample, case["expected"])
                total.update(counts)
                results.append(dict(file=case["file"], sha256=hashlib.sha256(data).hexdigest(), **_metrics(counts)))
            for q in suite.get("queries", []):
                found = [r["id"] for r in service.search(q["query"])["data"]]
                ranks.append(1 + found.index(q["expected_id"]) if q["expected_id"] in found else None)
        finally:
            service.close()
    passed = (0 < total["correct"] == total["predicted"] == total["expected"]
              and total["evidence_hits"] == total["quotes"] and total["link_hits"] == total["links"]
              and all(rank == 1 for rank in ranks))
    measurements = {"currency": suite.get("currency"), "model_cost": str(sum(costs)) if len(costs) == len(cases) else None,
                    "cost_samples": len(costs)}
    for key in ("review_seconds", "manual_seconds"):
        times = [case[key] for case in cases if key in case]
        measurements[key] = sum(times) if len(times) == len(cases) else None
        measurements[key + "_samples"] = len(times)
    return dict(kind=suite["kind"], passed=passed and (reuse is None or reuse["passed"]), reuse=reuse,
                baseline=baseline, materials=results, metrics=_metrics(total),
                measurements=measurements, search=dict(ranks=ranks, top_k=top_k, top1=_ratio(ranks.count(1), len(ranks)),
                hit_at_k=_ratio(sum(r is not None and r <= top_k for r in ranks), len(ranks))))
