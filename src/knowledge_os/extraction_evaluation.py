"""Offline gold-set scoring using v2 precheck in disposable Git-only workspaces."""
from __future__ import annotations

import copy
import hashlib
import json
import shutil
import tempfile
from collections import Counter
from decimal import Decimal
from pathlib import Path

import jsonschema

from .core import Config, Registry, ValidationError, digest

FORMAT = "knowledgeos.extraction-evaluation.v1"
METRICS = ("instance_precision", "instance_recall", "field_precision", "field_recall",
           "entity_link_accuracy", "evidence_localization_accuracy", "rule_signal_precision", "rule_signal_recall")
STRING = {"type": "string", "minLength": 1}


def _object(properties, required):
    return {"type": "object", "properties": properties, "required": required, "additionalProperties": False}


def _array(items, minimum=0):
    return {"type": "array", "items": items, "minItems": minimum}


ANCHOR = _object({"block_id": STRING, "start": {"type": "integer", "minimum": 0},
                  "end": {"type": "integer", "minimum": 1}, "quote": STRING,
                  "role": {"enum": ["value", "label", "header", "unit", "key", "subject", "object", "condition", "threshold", "context"]}},
                 ["block_id", "start", "end", "quote"])
EVIDENCE = {**_array(ANCHOR, 1), "uniqueItems": True}
FIELD = _object({"predicate": STRING, "normalized": {"type": "object", "required": ["type", "literal"]},
                 "temporal": _object({key: {"type": ["string", "null"]} for key in ("observed_at", "valid_from", "valid_to")},
                                     ["observed_at", "valid_from", "valid_to"]),
                 "evidence": EVIDENCE}, ["predicate", "normalized", "evidence"])
INSTANCE = _object({"id": STRING, "concept": STRING, "evidence": EVIDENCE, "node_id": STRING,
                    "fields": _array(FIELD)}, ["id", "concept", "evidence", "fields"])
RULE = _object({"subject_concept": STRING, "predicate": STRING, "evidence": EVIDENCE,
                "extracted": _object({"operator": STRING, "value": STRING, "unit": STRING, "scope": STRING},
                                     ["operator", "value", "scope"])},
               ["subject_concept", "predicate", "extracted", "evidence"])
CASE = _object({"id": STRING, "source_document": STRING, "contract_request": {"type": "object"},
                "expected": _object({"instances": _array(INSTANCE), "rule_signals": _array(RULE)},
                                    ["instances", "rule_signals"])},
               ["id", "source_document", "contract_request", "expected"])
SUITE = _object({"format": {"const": FORMAT}, "id": STRING, "description": STRING,
                 "metrics": _object({name: _object({"min": {"type": "number", "minimum": 0, "maximum": 1}}, ["min"])
                                     for name in METRICS}, [m for m in METRICS if m != "rule_signal_recall"]), "cases": _array(CASE, 1)},
                ["format", "id", "cases"])
PREDICTIONS = _object({"format": {"const": "knowledgeos.extraction-predictions.v1"}, "suite_id": STRING,
                       "cases": _array(_object({"id": STRING, "submission": {"type": "object"}}, ["id", "submission"]))},
                      ["format", "suite_id", "cases"])


def _validate(schema, value, label):
    errors = sorted(jsonschema.Draft202012Validator(schema).iter_errors(value), key=lambda error: str(error.path))
    if errors:
        error = errors[0]
        raise ValidationError(f"{label}: {'/'.join(map(str, error.path))}: {error.message}")


def _read(path):
    try:
        def reject_constant(value):
            raise ValueError(f"non-finite JSON number {value}")
        return json.loads(Path(path).read_text(encoding="utf-8-sig"), parse_constant=reject_constant)
    except (OSError, ValueError) as exc:
        raise ValidationError(f"cannot read evaluation JSON {path}: {exc}") from exc


def _unique(items, label):
    ids = [item["id"] for item in items]
    if len(set(ids)) != len(ids):
        raise ValidationError(f"duplicate {label} id")
    return {item["id"]: item for item in items}


def _spans(anchors):
    return Counter((item["block_id"], item["start"], item["end"], item["quote"], item.get("role", "value"))
                   for item in anchors)


def _identity_spans(anchors):
    return {(item["block_id"], item["start"], item["end"], item["quote"]) for item in anchors}


def _baseline_hash(root):
    return digest({path.relative_to(root).as_posix(): hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).hexdigest()
                   for name in ("control", "knowledge", "connectors") for path in sorted((root / name).rglob("*"))
                   if path.is_file()})


def _check_gold(case, source, registry):
    expected = case["expected"]
    _unique(expected["instances"], "gold instance")
    blocks = {block["id"]: block["text"] for block in source["blocks"]}
    seen = set()
    for item in expected["instances"] + expected["rule_signals"]:
        concept = item.get("concept", item.get("subject_concept"))
        definition = next((c for c in registry.ontology["concept_types"] if c["id"] == concept), None)
        if not definition:
            raise ValidationError(f"{case['id']}: unknown gold concept {concept}")
        predicates = {binding["predicate"] for binding in definition.get("properties", [])}
        if "concept" in item:
            for span in _identity_spans(item["evidence"]):
                key = (concept, span)
                if key in seen:
                    raise ValidationError(f"{case['id']}: ambiguous gold instance evidence")
                seen.add(key)
        facts = item.get("fields", []) if "concept" in item else [item]
        if len({digest(fact) for fact in facts}) != len(facts):
            raise ValidationError(f"{case['id']}: duplicate gold fact")
        for fact in facts:
            if fact["predicate"] not in predicates:
                raise ValidationError(f"{case['id']}: gold predicate {fact['predicate']} not bound to {concept}")
        for anchor in item["evidence"] + [a for field in item.get("fields", []) for a in field["evidence"]]:
            text = blocks.get(anchor["block_id"], "")
            if not 0 <= anchor["start"] < anchor["end"] <= len(text) or text[anchor["start"]:anchor["end"]] != anchor["quote"]:
                raise ValidationError(f"{case['id']}: gold evidence does not match source")
    if len({digest(rule) for rule in expected["rule_signals"]}) != len(expected["rule_signals"]):
        raise ValidationError(f"{case['id']}: duplicate gold rule")


def _match(predicted, expected, compatible):
    """Maximum cardinality one-to-one matching; duplicate predictions cannot add credit."""
    edges = [[j for j, gold in enumerate(expected) if compatible(item, gold)] for item in predicted]
    owners = {}

    def visit(index, seen):
        for target in edges[index]:
            if target in seen:
                continue
            seen.add(target)
            if target not in owners or visit(owners[target], seen):
                owners[target] = index
                return True
        return False

    for index in range(len(predicted)):
        visit(index, set())
    return {index: target for target, index in owners.items()}


def _valid_label(item, blocks):
    label = item["label"]
    return any(anchor["block_id"] in blocks and 0 <= anchor["start"] < anchor["end"] <= len(blocks[anchor["block_id"]])
               and blocks[anchor["block_id"]][anchor["start"]:anchor["end"]] == anchor["quote"]
               and label["raw"] in anchor["quote"] for anchor in label["evidence"])


def score_case(case, source, submission, report):
    """Score raw prediction counts, server-normalized values and independent annotations."""
    gold = case["expected"]
    predicted = submission.get("instances", [])
    blocks = {block["id"]: block["text"] for block in source["blocks"]}
    pairs = _match(predicted, gold["instances"], lambda p, g: p["concept"] == g["concept"]
                   and _valid_label(p, blocks) and bool(_identity_spans(p["label"]["evidence"]) & _identity_spans(g["evidence"])))
    counts = Counter(instances_correct=len(pairs), instances_predicted=len(predicted), instances_expected=len(gold["instances"]),
                     fields_predicted=sum(len(item["fields"]) for item in predicted),
                     fields_expected=sum(len(item["fields"]) for item in gold["instances"]),
                     links_expected=sum("node_id" in item for item in gold["instances"]),
                     rules_predicted=len(submission.get("rule_signals", [])), rules_expected=len(gold["rule_signals"]))
    details = []
    for index, target in sorted(pairs.items()):
        item, expected = predicted[index], gold["instances"][target]
        # Precheck preserves submission order, including rejected duplicate local IDs.
        actual = report["instances"][index] if index < len(report["instances"]) else {}
        counts["links_correct"] += int("node_id" in expected and actual.get("node_id") == expected["node_id"])
        fields = {field["field_index"]: field for field in actual.get("fields", [])}
        candidate_fields = [{**fields.get(i, {}), "evidence": field["evidence"]} for i, field in enumerate(item["fields"])]

        def same_value(p, g):
            return (p.get("outcome") != "rejected" and p.get("predicate") == g["predicate"]
                    and p.get("normalized") == g["normalized"] and ("temporal" not in g or p.get("temporal") == g["temporal"]))

        value_pairs = _match(candidate_fields, expected["fields"], same_value)
        evidence_pairs = _match(candidate_fields, expected["fields"],
                                lambda p, g: same_value(p, g) and _spans(p["evidence"]) == _spans(g["evidence"]))
        counts["fields_correct"] += len(value_pairs)
        counts["evidence_correct"] += len(evidence_pairs)
        details.append({"prediction_index": index, "local_id": item["local_id"], "gold_id": expected["id"],
                        "fields_correct": len(value_pairs), "evidence_correct": len(evidence_pairs),
                        "extra_or_incorrect_field_indices": [i for i in range(len(candidate_fields)) if i not in value_pairs],
                        "missed_or_incorrect_fields": [f["predicate"] for i, f in enumerate(expected["fields"]) if i not in value_pairs.values()]})
    rules = []
    for index, item in enumerate(submission.get("rule_signals", [])):
        actual = report["rule_signals"][index] if index < len(report["rule_signals"]) else {}
        rules.append({"subject_concept": item.get("subject_concept"), "predicate": item.get("predicate"),
                      "extracted": actual.get("comparison", {}).get("extracted"),
                      "evidence": item["statement"]["evidence"], "valid": actual.get("outcome") not in (None, "rejected")})
    counts["rules_correct"] = len(_match(rules, gold["rule_signals"],
        lambda p, g: p["valid"] and all(p[key] == g[key] for key in ("subject_concept", "predicate", "extracted"))
        and _spans(p["evidence"]) == _spans(g["evidence"])))
    return {"id": case["id"], "counts": dict(counts), "matches": details,
            "missed_instances": [item["id"] for i, item in enumerate(gold["instances"]) if i not in pairs.values()],
            "extra_instances": [i for i in range(len(predicted)) if i not in pairs], "precheck_status": report["status"],
            "run_manifest": submission.get("run"), "submission_hash": digest(submission)}


def _metrics(counts, thresholds):
    definitions = {"instance_precision": ("instances_correct", "instances_predicted"),
                   "instance_recall": ("instances_correct", "instances_expected"),
                   "field_precision": ("fields_correct", "fields_predicted"),
                   "field_recall": ("fields_correct", "fields_expected"),
                   "entity_link_accuracy": ("links_correct", "links_expected"),
                   "evidence_localization_accuracy": ("evidence_correct", "fields_correct"),
                   "rule_signal_precision": ("rules_correct", "rules_predicted"),
                   "rule_signal_recall": ("rules_correct", "rules_expected")}
    result = {}
    for name, (numerator, denominator) in definitions.items():
        correct, total = counts[numerator], counts[denominator]
        minimum = Decimal(str(thresholds[name]["min"]))
        passed = total > 0 and Decimal(correct) >= minimum * total
        result[name] = {"correct": correct, "total": total, "score": float(Decimal(correct) / total) if total else None,
                        "min": float(minimum), "status": "passed" if passed else "failed" if total else "not_evaluated"}
    return result


def evaluate(config, suite_path, predictions_path):
    """Replay saved outputs only; never open the caller's runtime or invoke a model."""
    from .service import Service

    suite_path = Path(suite_path).resolve()
    suite, predictions = _read(suite_path), _read(predictions_path)
    _validate(SUITE, suite, "suite")
    _validate(PREDICTIONS, predictions, "predictions")
    cases = _unique(suite["cases"], "case")
    candidates = _unique(predictions["cases"], "prediction case")
    if predictions["suite_id"] != suite["id"] or set(candidates) - set(cases):
        raise ValidationError("predictions must target this suite and contain no unknown case ids")
    registry = Registry(config)
    baseline_hash = _baseline_hash(config.root)
    thresholds = suite.get("metrics", registry.skills["document-instance-extraction"]["evaluation"]["metrics"])
    _validate(SUITE["properties"]["metrics"], thresholds, "thresholds")
    # Legacy seven-metric suites inherit their rule precision threshold.
    thresholds = {"rule_signal_recall": thresholds["rule_signal_precision"], **thresholds}
    results, source_hashes, totals = [], {}, Counter()
    for case in suite["cases"]:
        source_path = (suite_path.parent / case["source_document"]).resolve()
        if not source_path.is_relative_to(suite_path.parent):
            raise ValidationError("evaluation sources must stay inside the suite directory")
        source = _read(source_path)
        source_hashes[case["id"]] = digest(source)
        with tempfile.TemporaryDirectory(prefix="knowledgeos-evaluation-") as directory:
            root = Path(directory)
            for name in ("control", "knowledge", "connectors"):
                if (config.root / name).is_dir():
                    shutil.copytree(config.root / name, root / name)
            service = Service(Config(root))
            try:
                if _baseline_hash(root) != baseline_hash or service.registry.fingerprint != registry.fingerprint:
                    raise ValidationError("Git baseline changed during evaluation; retry with a stable checkout")
                service.compile(rebuild=True)
                contract = service.extraction_v2_contract(case["contract_request"])["data"]
                service.extraction_v2_register(source, actor="evaluation:fixture")
                _check_gold(case, source, service.registry)
                if case["id"] in candidates:
                    message = copy.deepcopy(candidates[case["id"]]["submission"])
                    supplied_source = {"document_id": source["document"]["id"], "document_version": source["document"]["version"],
                                       "content_hash": source["document"]["content_hash"]}
                    if message.get("source") != supplied_source:
                        raise ValidationError(f"{case['id']}: prediction source does not match gold source")
                    message["mode"] = "precheck"
                    message["contract"] = {"contract_id": contract["contract_id"], "registry_fingerprint": contract["registry_fingerprint"]}
                    report = service.extraction_v2_precheck(message)["data"]
                    original_hash = digest(candidates[case["id"]]["submission"])
                else:
                    message = {"instances": [], "rule_signals": []}
                    report = {"status": "missing_prediction", "instances": [], "rule_signals": []}
                    original_hash = None
                result = score_case(case, source, message, report)
                result["original_submission_hash"] = original_hash
                results.append(result)
                totals.update(result["counts"])
            finally:
                service.close()
    metrics = _metrics(totals, thresholds)
    missing = sorted(set(cases) - set(candidates))
    return {"format": "knowledgeos.extraction-evaluation-report.v1", "suite_id": suite["id"],
            "passed": not missing and all(item["status"] == "passed" for item in metrics.values()),
            "metrics": metrics, "cases": results, "missing_cases": missing,
            "manifest": {"suite_hash": digest(suite), "predictions_hash": digest(predictions), "source_hashes": source_hashes,
                         "registry_fingerprint": registry.fingerprint, "baseline_hash": baseline_hash,
                         "baseline": "git_only", "scorer_version": "1.1.0"}}
