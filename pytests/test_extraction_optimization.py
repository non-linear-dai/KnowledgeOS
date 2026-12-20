"""P2 checks use synthetic snapshots, no model, rates or enterprise labels."""
import base64
import copy
import json

import pytest

from knowledge_os.core import ValidationError
from knowledge_os.extraction_runtime import ParseCache, dispatch
from knowledge_os.extraction_samples import read_sample
from test_extraction_v2_service import worked_example


def test_review_signals_and_costs_are_scoped_and_read_only(service):
    _, _, msg = worked_example(service)
    msg.update(mode="propose", reason="test")
    stage = dict(id="route", kind="llm", tier="light", model={"provider": "test", "name": "small"},
                 usage=dict(input_tokens=10, cached_input_tokens=4, output_tokens=2, currency="CNY", cost="0.1"))
    msg["run"]["stages"] = [stage, dict(stage, id="retry", usage=dict(cost="0.2", currency="CNY")),
                            dict(stage, id="deep", tier="reasoning", usage=dict(cost="1.03", currency="USD")),
                            {"kind": "ocr", "id": "unknown"}]
    for bad in ({"cost": "0.1"}, {"input_tokens": 1}, {"input_tokens": 1, "output_tokens": 2, "cached_input_tokens": 2},
                {"currency": "CNY", "cost": "-1"}):
        invalid = copy.deepcopy(msg)
        invalid["run"]["stages"][0]["usage"] = bad
        with pytest.raises(ValidationError):
            service.extraction_v2_submit(invalid, actor="agent:test")
    report = service.extraction_v2_submit(msg, actor="agent:test")["data"]
    service.extraction_v2_submit(msg, actor="agent:test")
    change = report["changesets"][0]["id"]
    service.review_changeset(id=change, reviewer="reviewer:a", decision="changes_requested", note="表头错位，内部信息不应进入草稿")
    before = service.db.first("SELECT count(*) AS n FROM changeset")
    feedback = service.extraction_v2_feedback()["data"]
    usage = feedback["usage"]
    assert usage["runs"] == 1 and usage["stages"] == 4 and usage["priced"] == 3
    assert usage["costs"] == {"CNY": "0.3", "USD": "1.03"}
    assert usage["groups"][0]["cached_input_tokens"] == 4
    assert feedback["reviews"]["changes_requested"] == 1
    tip = next(s for s in feedback["suggestions"] if s["kind"] == "review_boundary")
    assert tip["samples"][0]["changeset_id"] == change and "内部信息" not in json.dumps(tip, ensure_ascii=False)
    assert service.extraction_v2_feedback(concept="route_step")["data"]["usage"]["runs"] == 0
    assert before == service.db.first("SELECT count(*) AS n FROM changeset")


def test_replay_is_paired_and_blocks_automated_regression(service):
    _, _, msg = worked_example(service)
    profile = service.extraction_v2_assets()["data"]["profile"]["document"]
    profile["version"] = "9.0.0"
    def check():
        return service.extraction_v2_asset_preview(kind="profile", document=profile, replay=True)["data"]["replay"]
    assert check()["status"] == "no_samples"
    msg.update(mode="propose", reason="test")
    service.extraction_v2_submit(msg, actor="agent:test")
    assert check()["status"] == "compared"
    profile["excluded_concepts"].append("organization")
    before = service.db.first("SELECT count(*) AS n FROM changeset")
    diff = check()
    assert diff["status"] == "review" and diff["totals"]["lost"] == 2
    assert diff["totals"]["before"] == 2 and diff["totals"]["after"] == 0
    with pytest.raises(ValidationError, match="历史回放"):
        service.extraction_v2_asset_propose(kind="profile", document=profile, actor="agent:test", reason="test")
    with pytest.raises(ValidationError, match="历史回放"):
        service.propose(actor="agent:test", reason="generic", target_source="control/extraction/v2/profile.yaml",
                        patch={"op": "extraction_asset", "kind": "profile", "document": profile})
    assert before == service.db.first("SELECT count(*) AS n FROM changeset")
    assert "organization" in service._extraction_v2().extractable()


def test_principal_scoped_parse_cache_revalidates_and_expires(monkeypatch):
    from knowledge_os import extraction_samples as samples
    req = {"filename": "a.csv", "content_base64": base64.b64encode(b"A,B\nC,D").decode(), "reuse_parse": True}
    clock = [1]
    monkeypatch.setattr("knowledge_os.extraction_runtime.time.monotonic", lambda: clock[0])
    cache = ParseCache(ttl=5)
    calls = []
    def parse(ext, raw):
        calls.append(ext)
        return {"blocks": [{"text": "A"}], "notes": []}
    monkeypatch.setattr(samples, "_parse", parse)
    first, _, status = read_sample(req, cache, "a")
    assert status == "stored"
    first["blocks"][0]["text"] = "changed"
    again, _, status = read_sample(dict(req, concept="equipment"), cache, "a")
    assert status == "hit" and again["blocks"][0]["text"] == "A" and calls == ["csv"]
    assert read_sample(req, cache, "b")[2] == "stored"
    assert read_sample(dict(req, filename="b.tsv"), cache, "a")[2] == "stored"
    clock[0] += 6
    assert read_sample(req, cache, "a")[2] == "stored"
    assert read_sample(dict(req, reuse_parse=False), cache, "a")[2] == "disabled"
    assert read_sample(req, ParseCache(limit=1), "a")[2] == "oversize"


def test_model_tiers_have_no_overlap_or_silent_budget_drops():
    source = {"blocks": [{"id": str(i), "time": {"start_ms": 1} if i == 2 else None} for i in range(7)]}
    issues = {"1": {"recognition", "context"}, "2": {"recognition"}, "3": {"unknown"},
              "4": {"CONNECTOR_AUTHORITY_REQUIRED"}, "5": {"context"}, "6": {"layout"}}
    plan = dispatch(source, issues, {"light": "cheap", "vision": "image", "reasoning": "deep"}, 2)
    assert plan["deterministic"] == 1 and plan["model_blocks"] == 2
    assert [t["model"] for t in plan["tasks"]] == [None, "image", "deep"]
    assert [t["reason"] for t in plan["deferred"]] == ["unavailable", "budget"]
    assert sorted(i for t in plan["tasks"] + plan["deferred"] for i in t["block_ids"]) == sorted(issues)
    with pytest.raises(ValidationError):
        dispatch(source, issues, budget=-1)
