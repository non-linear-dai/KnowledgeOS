"""Gold scoring must penalize omissions/duplicates and never touch the live runtime."""
import copy
import hashlib
import json
import shutil
from pathlib import Path

import pytest

from knowledge_os.cli import run
from knowledge_os.core import Config, ValidationError
from knowledge_os.extraction_evaluation import METRICS, _match, _metrics, evaluate

REPO = Path(__file__).resolve().parents[1]


@pytest.fixture
def inputs(workspace):
    directory = workspace / "evaluation"
    shutil.copytree(REPO / "evaluation/extraction", directory)
    suite = directory / "demo-suite.json"
    predictions = directory / "demo-predictions.json"
    return Config(workspace), suite, predictions


def edit(path, change):
    document = json.loads(path.read_text(encoding="utf-8"))
    change(document)
    path.write_text(json.dumps(document, ensure_ascii=False), encoding="utf-8")


def message(document):
    return document["cases"][0]["submission"]


def test_demo_scores_independent_annotations_and_is_reproducible(inputs):
    config, suite, predictions = inputs
    first = evaluate(config, suite, predictions)
    assert first == evaluate(config, suite, predictions)
    assert first["passed"]
    assert set(first["metrics"]) == set(METRICS)
    assert all(metric["score"] == 1 for metric in first["metrics"].values())
    assert first["cases"][0]["counts"]["fields_correct"] == 4  # includes conflict and upstream-only facts
    assert first["cases"][0]["run_manifest"]["agent"]["platform"] == "example-agent-platform"
    assert not config.runtime.exists()


def test_cli_never_opens_live_runtime_and_gate_controls_exit(inputs, capsys):
    config, suite, predictions = inputs
    config.runtime.mkdir()
    for name in ("knowledge.index.db", "knowledge.state.db", "knowledge.ledger.db"):
        (config.runtime / name).write_bytes(b"not a database: must not open")
    before = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in config.runtime.iterdir()}
    argv = ["--root", str(config.root), "extract-v2-evaluate", "--suite", str(suite), "--predictions", str(predictions)]
    assert run(argv) == 0
    assert json.loads(capsys.readouterr().out)["data"]["passed"]
    edit(predictions, lambda d: message(d)["instances"][0]["fields"].pop())
    assert run(argv) == 1
    assert json.loads(capsys.readouterr().out)["data"]["metrics"]["field_recall"]["score"] == 0.75
    assert before == {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in config.runtime.iterdir()}


def test_missing_cases_cannot_pass_by_scoring_only_easy_cases(inputs):
    config, suite, predictions = inputs
    edit(predictions, lambda d: d.update(cases=[]))
    report = evaluate(config, suite, predictions)
    assert not report["passed"] and report["missing_cases"] == ["supplier-review"]
    assert report["metrics"]["instance_recall"]["score"] == 0
    assert report["metrics"]["field_recall"]["score"] == 0
    assert report["metrics"]["entity_link_accuracy"]["score"] == 0
    assert report["metrics"]["instance_precision"]["score"] is None


def test_local_ids_are_not_gold_ids_and_duplicates_do_not_inflate_credit(inputs):
    config, suite, predictions = inputs
    text = predictions.read_text(encoding="utf-8").replace("tmp:org-1", "tmp:renamed")
    predictions.write_text(text, encoding="utf-8")
    assert evaluate(config, suite, predictions)["passed"]

    def duplicate(document):
        instance = copy.deepcopy(message(document)["instances"][0])
        instance["local_id"] = "tmp:duplicate"
        message(document)["instances"].append(instance)

    edit(predictions, duplicate)
    report = evaluate(config, suite, predictions)
    assert not report["passed"]
    assert report["metrics"]["instance_precision"]["correct"] == 2
    assert report["metrics"]["instance_precision"]["total"] == 3
    assert report["metrics"]["field_precision"]["correct"] == 4
    assert report["metrics"]["field_precision"]["total"] == 6


@pytest.mark.parametrize("mutation,expected_precision,expected_evidence", [
    ("duplicate", 0.8, 1.0), ("hallucination", 0.75, 1.0), ("extra_evidence", 1.0, 0.75),
])
def test_field_errors_and_exact_evidence_are_scored_separately(inputs, mutation, expected_precision, expected_evidence):
    config, suite, predictions = inputs

    def change(document):
        instance = message(document)["instances"][0]
        if mutation == "duplicate":
            instance["fields"].append(copy.deepcopy(instance["fields"][0]))
        elif mutation == "hallucination":
            instance["fields"][1]["value"]["raw"] = "原文中没有的事实"
        else:
            instance["fields"][0]["evidence"].append(copy.deepcopy(instance["label"]["evidence"][0]))

    edit(predictions, change)
    report = evaluate(config, suite, predictions)
    assert not report["passed"]
    assert report["metrics"]["field_precision"]["score"] == expected_precision
    assert report["metrics"]["evidence_localization_accuracy"]["score"] == expected_evidence


def test_micro_aggregation_and_decimal_threshold_comparisons():
    thresholds = {name: {"min": 0.8} for name in METRICS}
    from collections import Counter
    counts = Counter(fields_correct=8, fields_predicted=10, fields_expected=11)
    result = _metrics(counts, thresholds)
    assert result["field_precision"]["status"] == "passed"
    assert result["field_recall"]["status"] == "failed"
    assert result["rule_signal_precision"]["status"] == "not_evaluated"
    assert _match(["ambiguous", "specific"], ["a", "b"], lambda p, g: p == "ambiguous" or g == "a") == {0: 1, 1: 0}


def test_entity_resolution_not_agent_hint_controls_link_score(inputs):
    config, suite, predictions = inputs
    edit(predictions, lambda d: message(d)["instances"][0].setdefault("identity", {}).update(node_hint="product:servo-module"))
    assert evaluate(config, suite, predictions)["metrics"]["entity_link_accuracy"]["score"] == 1
    edit(suite, lambda d: d["cases"][0]["expected"]["instances"][0].update(node_id="org:wrong"))
    report = evaluate(config, suite, predictions)
    assert not report["passed"]
    assert report["metrics"]["entity_link_accuracy"]["score"] == 0.5


def test_rule_signal_semantics_and_temporal_values_are_not_ignored(inputs):
    config, suite, predictions = inputs
    edit(predictions, lambda d: message(d)["rule_signals"][0].update(scope_raw="all equipment"))
    report = evaluate(config, suite, predictions)
    assert report["metrics"]["rule_signal_precision"]["score"] == 0
    edit(suite, lambda d: d["cases"][0]["expected"]["instances"][0]["fields"][1]["temporal"].update(observed_at="2026-11-01T00:00:00+08:00"))
    assert evaluate(config, suite, predictions)["metrics"]["field_recall"]["score"] == 0.75


def test_multiple_cases_aggregate_counts_and_do_not_share_state(inputs):
    config, suite, predictions = inputs

    def add_case(document):
        case = copy.deepcopy(document["cases"][0])
        case["id"] = "another-review"
        document["cases"].append(case)

    edit(suite, add_case)
    edit(predictions, add_case)
    edit(predictions, lambda d: message({"cases": d["cases"][1:]})["instances"][0]["fields"].pop())
    report = evaluate(config, suite, predictions)
    assert report["metrics"]["field_recall"]["correct"] == 7
    assert report["metrics"]["field_recall"]["total"] == 8
    assert report["metrics"]["field_precision"]["score"] == 1
    assert len(report["cases"]) == 2


@pytest.mark.parametrize("kind", ["duplicate_case", "unknown_case", "wrong_source", "bad_gold", "path_escape", "bad_threshold"])
def test_invalid_inputs_fail_closed(inputs, kind):
    config, suite, predictions = inputs
    if kind == "duplicate_case":
        edit(predictions, lambda d: d["cases"].append(copy.deepcopy(d["cases"][0])))
    elif kind == "unknown_case":
        edit(predictions, lambda d: d["cases"][0].update(id="unknown"))
    elif kind == "wrong_source":
        edit(predictions, lambda d: message(d)["source"].update(content_hash="0" * 64))
    elif kind == "bad_gold":
        edit(suite, lambda d: d["cases"][0]["expected"]["instances"][0]["evidence"][0].update(quote="错误标注"))
    elif kind == "path_escape":
        edit(suite, lambda d: d["cases"][0].update(source_document="../outside.json"))
    else:
        edit(suite, lambda d: d.update(metrics={name: {"min": 1.1} for name in METRICS}))
    with pytest.raises(ValidationError):
        evaluate(config, suite, predictions)


def test_missing_rules_are_counted_even_with_legacy_thresholds(inputs):
    config, suite, predictions = inputs
    edit(suite, lambda d: d.update(metrics={m: {"min": 0.85} for m in METRICS if m != "rule_signal_recall"}))
    edit(predictions, lambda d: message(d).update(rule_signals=[]))
    result = evaluate(config, suite, predictions)
    recall = result["metrics"]["rule_signal_recall"]
    assert recall["score"] == 0 and recall["min"] == 0.85 and not result["passed"]
