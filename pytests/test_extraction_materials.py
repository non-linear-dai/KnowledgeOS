"""Regression cases for source quality, row ownership and sample rehearsal."""
import base64
import copy
import json
from pathlib import Path

import pytest

from knowledge_os.core import ValidationError
from knowledge_os.extraction_v2 import ExtractionV2
from test_extraction_v2_service import anchor, assert_protocol, contract_for, example


def check(service, source, message):
    contract = contract_for(service)
    message["contract"] = {k: contract[k] for k in ("contract_id", "registry_fingerprint")}
    assert service.extraction_v2_register(source, actor="agent:test")["data"]["stored"]
    report = service.extraction_v2_precheck(message)["data"]
    assert_protocol(service, report)
    return report


def test_wrong_row_even_with_valid_quote(service):
    src, msg = example("03-source-document.json"), example("05-extraction-submission.json")
    src["blocks"].append({"id": "wrong", "type": "table_cell", "text": "90天", "order": 18,
                          "table": {"table_id": "t1", "row": 2, "col": 1}})
    field = msg["instances"][1]["fields"][1]
    field["value"] = {"raw": "90天"}
    field["evidence"][1] = anchor(src, "wrong", "90天", "value")
    result = check(service, src, msg)["instances"][1]["fields"][1]
    assert result["outcome"] == "rejected"
    assert result["issues"][0]["code"] == "TABLE_EVIDENCE_MISMATCH"


def test_low_recognition_cannot_be_overridden_by_model(service):
    src, msg = example("03-source-document.json"), example("05-extraction-submission.json")
    next(b for b in src["blocks"] if b["id"] == "t1.r1c1")["recognition_confidence"] = 0.1
    msg["instances"][1]["fields"][1]["confidence"] = 1
    result = check(service, src, msg)["instances"][1]["fields"][1]
    assert result["outcome"] == "rejected"
    assert result["issues"][0]["code"] == "RECOGNITION_UNRELIABLE"


def test_swaps_and_header_updates_invalidate_dependent_cells():
    cells = [{"id": f"c{i}", "type": "table_cell", "text": v, "order": i,
              "table": {"table_id": "t", "row": i, "col": 1, "header": i == 0}}
             for i, v in enumerate(["交期", "30天", "90天"])]
    changed = copy.deepcopy(cells)
    changed[1]["text"], changed[2]["text"] = changed[2]["text"], changed[1]["text"]
    assert ExtractionV2._diff(cells, changed)["changed"] == [("c1", "c1"), ("c2", "c2")]
    changed = copy.deepcopy(cells)
    changed[0]["text"] = "质保期"
    assert len(ExtractionV2._diff(cells, changed)["changed"]) == 3
    assert ExtractionV2._diff(cells, copy.deepcopy(cells))["unchanged_count"] == 3


MATERIALS = Path(__file__).resolve().parents[1] / "evaluation/extraction/materials"


def sample(service, name, text=None, **options):
    data = (MATERIALS / name).read_bytes() if text is None else text.encode()
    return service.extraction_v2_sample({"filename": name, "content_base64": base64.b64encode(data).decode(), **options})["data"]


def test_material_gold_replay_does_not_store_sources_or_candidates(service):
    def state():
        return [service.db.first(f"SELECT count(*) AS n FROM {table}")["n"] for table in
                ("durable.extraction_source", "durable.extraction_submission", "durable.extraction_contract",
                 "durable.extraction_queue_item", "changeset")]

    before = state()
    recipes = set()
    for name, expected in json.loads((MATERIALS / "expected.json").read_text(encoding="utf-8")).items():
        if name.startswith("scan"):
            continue
        data = sample(service, name)
        for key in ("source", "submission", "report"):
            assert_protocol(service, data[key])
        assert data["report"]["changesets"] == []
        assert data["recipe"] and "EQ-" not in json.dumps(data["recipe"])
        instances = data["submission"]["instances"]
        assert len(instances) == len(expected)
        blocks = {b["id"]: b for b in data["source"]["blocks"]}
        for item, result, (code, power) in zip(instances, data["report"]["instances"], expected):
            assert item["concept"] == "equipment" and item["identity"]["key"]["raw"] == code
            assert result["fields"][0]["outcome"] == "upstream_required"
            assert result["fields"][0]["normalized"] == {"type": "quantity", "unit": "kW", "literal": power}
            for a in item["fields"][0]["evidence"]:
                b = blocks[a["block_id"]]
                assert a["quote"] == b["text"][a["start"]:a["end"]]
                if name == "meeting.srt":
                    assert b["time"]["start_ms"] == 2010
        if name in ("ledger.csv", "ledger.xlsx", "check.docx"):
            recipes.add(data["recipe"]["id"])
            assert len(data["repairs"]) == len(expected)
    assert len(recipes) == 1
    assert before == state()


def test_orientation_duplicates_unit_and_corrected_mapping(service):
    vertical = sample(service, "v.csv", "设备编号,EQ-710\n额定功率,7.5kW")
    assert vertical["report"]["instances"][0]["fields"][0]["normalized"]["literal"] == "7.5"
    text = "设备编号,负载额定值(kW)\nEQ-711,11\nEQ-712,22"
    unrecognized = sample(service, "a.csv", text)
    assert unrecognized["recipe"] is None and unrecognized["groups"][0]["count"] == 2
    correction = {"label": "负载额定值(kW)", "concept": "equipment", "role": "field", "predicate": "rated_power"}
    result = sample(service, "a.csv", text, corrections=[correction])
    assert len(result["recipe"]["mappings"]) == 2 and len(result["repairs"]) == 2
    with pytest.raises(ValidationError):
        sample(service, "a.csv", text, corrections=[{**correction, "predicate": "unknown"}])
    duplicated = sample(service, "a.csv", text.replace("EQ-712", "EQ-711"))
    assert duplicated["recipe"] is None and not duplicated["submission"]["instances"]
    assert any(g["code"] == "duplicate" for g in duplicated["groups"])
    invalid = sample(service, "a.csv", "设备编号,额定功率\nEQ-711,不是数值")
    assert invalid["recipe"] is None and invalid["report"]["instances"][0]["fields"][0]["outcome"] == "rejected"


def test_registered_repair_and_ownership(service):
    data = sample(service, "ledger.csv")
    src, msg = data["source"], data["submission"]
    service.extraction_v2_register(src, actor="agent:test")
    c = contract_for(service, concepts=["equipment"])
    msg["contract"] = {k: c[k] for k in ("contract_id", "registry_fingerprint")}
    fields = [i["fields"][0] for i in msg["instances"]]
    fields[0]["evidence"][-1]["start"] = 30
    del fields[0]["value"]["unit_raw"]
    before = copy.deepcopy(msg)
    repaired = service.extraction_v2_repair(msg)["data"]
    assert repaired["rounds"] == 3 and len(repaired["repairs"]) == 2
    assert repaired["report"]["instances"][0]["fields"][0]["normalized"]["literal"] == "7.5"
    assert repaired["submission"]["submission_id"] != msg["submission_id"] and msg == before
    msg["instances"][0]["fields"][0] = copy.deepcopy(fields[1])
    report = service.extraction_v2_precheck(msg)["data"]
    assert report["instances"][0]["fields"][0]["issues"][0]["code"] == "TABLE_EVIDENCE_MISMATCH"
    assert not report["changesets"]
    corrected = service.extraction_v2_repair(msg)["data"]
    assert corrected["repairs"][0]["from_block_id"] == fields[1]["evidence"][-1]["block_id"]
    assert corrected["report"]["instances"][0]["fields"][0]["normalized"]["literal"] == "7.5"


def test_bad_files_and_malformed_tables_fail_closed(service):
    for name in ("broken.docx", "broken.xlsx", "broken.pdf", "x.exe"):
        with pytest.raises(ValidationError):
            sample(service, name, "bad input")
    src = sample(service, "ledger.csv")["source"]
    src["blocks"][2]["table"] = src["blocks"][1]["table"]
    with pytest.raises(ValidationError, match="坐标重复"):
        service.extraction_v2_sample({"source": src})


def test_swapped_identity_header_and_unit_are_rejected(service):
    data = sample(service, "ledger.csv")
    msg = data["submission"]
    items = msg["instances"]
    swapped = copy.deepcopy(msg)
    swapped["instances"][0]["identity"] = items[1]["identity"]
    result = check(service, data["source"], swapped)
    assert result["instances"][0]["outcome"] == "rejected"
    assert result["instances"][0]["issues"][0]["code"] == "TABLE_EVIDENCE_MISMATCH"
    field = items[0]["fields"][0]
    field["value"]["unit_raw"] = "W"
    assert check(service, data["source"], msg)["instances"][0]["fields"][0]["outcome"] == "rejected"
    field["value"]["unit_raw"] = "kW"
    field["predicate"] = "useful_life_hours"
    assert check(service, data["source"], msg)["instances"][0]["fields"][0]["issues"][0]["code"] == "TABLE_EVIDENCE_MISMATCH"


def test_real_ocr_materials_when_enabled(service):
    import os
    if os.environ.get("KNOWLEDGEOS_TEST_VISION") != "1":
        pytest.skip("本机 Vision 识别需要 macOS 与 Command Line Tools")
    for name in ("scan.png", "scan.pdf"):
        data = sample(service, name)
        assert all(b["bbox"] and b["recognition_confidence"] >= 0.5 for b in data["source"]["blocks"])
        assert data["submission"]["instances"][0]["identity"]["key"]["raw"] == "EQ-710"
        assert data["report"]["instances"][0]["fields"][0]["normalized"] == {"type": "quantity", "literal": "7.5", "unit": "kW"}


def test_batch_reuses_definitions_not_validation_outcomes(service, workspace):
    from knowledge_os.compiler import Compiler
    from knowledge_os.core import frontmatter
    path = workspace / "knowledge/entities/org-acme.md"
    original, _ = frontmatter(path)
    docs = [original, copy.deepcopy(original), copy.deepcopy(original), original]
    docs[1]["base"]["version"]["entity_revision"] = "invalid"
    docs[2]["knowledge"]["attrs"].pop("legal_name")
    def results(batch):
        compiler = Compiler(service.config, service.registry, service.db, service.ledger)
        if batch:
            compiler.prepare_validation_batch()
        messages = []
        for doc in docs:
            try:
                compiler.validate(path, doc, doc["knowledge"]["assertions"])
                messages.append("ok")
            except ValidationError as exc:
                messages.append(str(exc))
        return messages
    normal = results(False)
    assert normal == results(True)
    assert normal[0] == normal[-1] == "ok" and "ok" not in normal[1:3]
    assert service.ledger.verify()["valid"]


def test_vision_retry_keeps_original_confidence_and_reports_timeout(monkeypatch):
    import subprocess
    from knowledge_os import material_parser as parser

    monkeypatch.setattr(parser.sys, "platform", "darwin")
    line = {"text": "故障复盘", "page": 1, "bbox": [0, 0, 1, 1],
            "recognition_confidence": 0.42, "cpu_fallback": True}
    monkeypatch.setattr(parser.subprocess, "run", lambda *args, **kw:
                        subprocess.CompletedProcess([], 0, stdout=json.dumps([line]).encode()))
    parsed = parser.parse(b"sample", "png")
    assert any("CPU" in note for note in parsed["notes"])
    block, = parsed["blocks"]
    assert "cpu_fallback" not in block and block["recognition_confidence"] == 0.42

    def timeout(*args, **kwargs):
        raise subprocess.TimeoutExpired("vision", 35)

    monkeypatch.setattr(parser.subprocess, "run", timeout)
    with pytest.raises(parser.MaterialError, match="识别超时"):
        parser.parse(b"sample", "png")
