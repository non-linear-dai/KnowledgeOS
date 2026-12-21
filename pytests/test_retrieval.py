"""End-to-end retrieval and evidence invariants on isolated, compiled knowledge."""
from pathlib import Path

import pytest
import yaml

from knowledge_os.core import ValidationError
from knowledge_os.retrieval import models
from knowledge_os.retrieval.graph import edge_ref
from test_personal import published_minutes


def test_seed_suite(service):
    cases = yaml.safe_load((Path(__file__).parents[1] / "evaluation/retrieval/seed.yaml").read_text(encoding="utf-8"))
    for case in cases:
        result = service.search(case["query"])
        hits = result["data"]
        if case["id"] is None:
            assert not hits and result["knowledge_gaps"], case
            continue
        assert hits[0]["id"] == case["id"], case
        if "path" in case:
            hit = hits[0]
            assert hit["steps"] == case["path"]
            node = hit["anchor"]
            for step, edge, ref in zip(hit["steps"], hit["path"], hit["evidence_refs"], strict=True):
                start, end = ("src", "dst") if step[0] == "+" else ("dst", "src")
                assert edge["predicate"] == step[1:] and edge[start] == node
                assert ref == edge_ref(edge) and ref in result["trace_refs"]
                node = edge[end]
            assert node == hit["id"]


def test_original_comparison_and_agent_grounding(service):
    published_minutes(service)
    assert service.search("中档伺服组件")["data"][0]["matched_term"] == "中端伺服模块"
    assert [r["id"] for r in service.search("servo module")["data"]] == ["product:servo-module"]
    for q in ("哪个产品属于中端定位？", "哪些产品定位为中档？"):
        assert [item["id"] for item in service.search(q)["data"]] == ["product:servo-module"]
        assert not service.search(q, domain="pm")["data"]
    for q in ("中端伺服模块由谁供应？", "哪些供应商提供中档伺服组件？"):
        packet = service.agent_request(question=q, domain="cost", max_items=1)["data"]
        assert packet["target"] == "product:servo-module"
        match, = packet["context"]["search_matches"]
        assert match["id"] == "org:acme"
        edge, = [item for item in packet["evidence"] if item["kind"] == "relation"]
        assert edge["value"]["predicate"] == "supplies"
        assert edge["value"]["src"] == "org:acme"
        claim = dict(statement="Acme supplies it.", confidence=1, evidence_refs=match["evidence_refs"])
        output = dict(answer=claim["statement"], claims=[claim], protocol_version=packet["protocol_version"],
                      request_id=packet["request_id"])
        assert service.agent_respond(request=packet, model_output=output)["trace_refs"] == [edge["ref"]]
        other = service.db.first("SELECT * FROM edge WHERE predicate='uses'")
        claim["evidence_refs"] = [edge_ref(other)]
        with pytest.raises(ValidationError, match="unknown evidence"):
            service.agent_respond(request=packet, model_output=output)
    assert not service.search("高端伺服组件由谁供应？")["data"]
    assert not service.search("中端伺服模块由谁供应？", as_of="2026-09-01T00:00:00Z")["data"]


def test_time_and_scope_applied_before_graph_answers(service):
    q = "伺服组件由谁供应？"
    start, end = "2026-09-01T00:00:00Z", "2026-10-01T00:00:00Z"
    service.db.write("UPDATE edge SET valid_from=?,valid_to=? WHERE predicate='supplies'", (start, end))
    assert not service.search(q, {"type": "product"}, as_of=start)["data"]
    assert service.search(q, {"type": "organization"}, domain="cost", as_of=start)["data"][0]["id"] == "org:acme"
    assert service.search(q, domain="pm")["knowledge_gaps"] == ["path_outside_domain"]
    assert not service.search("哪些项目依赖伺服模块的供应商？", domain="cost")["data"]
    assert not service.search("哪些项目依赖伺服模块的供应商？", as_of=end)["data"]
    assert service.search("哪些项目依赖伺服模块的供应商？", as_of=start)["data"][0]["id"] == "project:atlas"
    for when in ("2026-08-31T23:59:59Z", "2026-10-01T08:00:00+08:00"):
        result = service.agent_request(question=q, domain="cost", as_of=when)
        assert "no_matching_path" in result["knowledge_gaps"]
        assert not any(r["kind"] == "relation" for r in result["data"]["evidence"])
    assert service.search("截至2026年9月10日，" + q)["data"][0]["id"] == "org:acme"
    with pytest.raises(ValidationError):
        service.search(q, as_of="2026-09-01")
    with pytest.raises(ValidationError):
        service.search("2026-09-01 " + q, as_of=end)


def test_historical_query_and_context_share_an_assertion_projection(service):
    q = "2026年9月10日伺服模块的单位成本是多少？"
    packet = service.agent_request(question=q, domain="cost")["data"]
    assert packet["as_of"] == "2026-09-10T00:00:00Z"
    assert packet["context"]["crltp"]["assertions"][0]["value"]["literal"] == 128.45
    refs = [item["ref"] for item in packet["evidence"] if item["kind"] == "assertion"]
    assert refs == service.search(q)["trace_refs"] == ["assertion:servo-unit-cost-2026q3"]
    for day in ("2026-08-31", "2026-10-01"):
        result = service.search(day + " unit cost of Servo Module X1")
        assert not result["data"] and result["knowledge_gaps"] == ["no_effective_assertion"]


def test_ambiguous_anchor_is_not_guessed_and_rules_are_validated(service, workspace):
    service.db.write("UPDATE node SET aliases_json=? WHERE id='project:atlas'", ('["Acme"]',))
    ambiguous = service.search("Acme供应哪些产品？")
    assert ambiguous["knowledge_gaps"] == ["ambiguous_anchor"]
    assert set(ambiguous["source_status"]["candidate_ids"]) == {"project:atlas", "org:acme"}
    assert not ambiguous["data"]
    assert service.search("Acme供应哪些产品？", domain="cost")["data"][0]["id"] == "product:servo-module"
    rules = workspace / "control/retrieval.yaml"
    rules.write_text(rules.read_text(encoding="utf-8").replace("-supplies", "-invalid"), encoding="utf-8")
    with pytest.raises(ValidationError, match="directed relations"):
        service.registry.reload()
    assert service.ledger.verify()["valid"]


def test_distinct_modes_and_domain_policies(service):
    query = "SERVO-MODULE-X1"
    structured = service.search(query, mode="structured_first")["data"]
    assert [s["id"] for s in structured] == ["product:servo-module"]
    research = service.search(query, mode="hybrid_research", domain="industry")["data"]
    assert any(r["id"] == "org:acme" and "related" in r["reasons"] for r in research)
    assert not service.search("伺服模组", mode="keyword")["data"]
    assert not service.search("伺服模组", domain="pm")["data"]
    before = service.search(query, mode="temporal_graph_first", as_of="2026-08-01T00:00:00Z")["data"][0]
    after = service.search(query, mode="temporal_graph_first", as_of="2026-09-15T00:00:00Z")["data"][0]
    assert after["score"] > before["score"] and "effective_assertion" in after["reasons"]
    service.db.fts_enabled = False
    assert service.search("伺服模组")["data"][0]["id"] == "product:servo-module"


def test_local_model_adapter_is_scoped_and_fails_back_offline(service, monkeypatch):
    calls = []

    class Vector:
        def __init__(self, text):
            self.text = text

        def __matmul__(self, other):
            return .9 if "Servo Module" in other.text else .65

    class Model:
        def encode(self, texts, **kwargs):
            calls.append(texts)
            return [Vector(text) for text in texts]

        def predict(self, pairs, **kwargs):
            return [1. if "Acme Industrial Systems" in text else .1 for _, text in pairs]

    service.retrieval_models.embedding = service.retrieval_models.reranker = "stub"
    with monkeypatch.context() as patch:
        patch.setattr(models, "_load", lambda *args: Model())
        hits = service.search("驱动部件", domain="cost", mode="vector")["data"]
        assert hits[0]["id"] == "product:servo-module"
        assert {r["type"] for r in hits} == {"organization", "product"}
        assert len(calls[0]) == 3
        hits = service.search("驱动部件", domain="cost")["data"]
        assert len(calls[1]) == 1 and hits[0]["id"] == "org:acme"
        assert "local_reranker" in hits[0]["reasons"]
        assert service.search("SERVO-MODULE-X1")["data"][0]["id"] == "product:servo-module"
    result = service.search("伺服模组")
    assert result["data"][0]["id"] == "product:servo-module"
    assert result["source_status"]["fallback"] == ["local_embedding_unavailable", "local_reranker_unavailable"]


def test_hash_collision_cannot_invent_matches(service, monkeypatch):
    from knowledge_os.semantic import SemanticIndex

    def collide(*args, **kwargs):
        return [dict(id="project:atlas", label="Project Atlas", type="project", vector_score=.95)]

    monkeypatch.setattr(SemanticIndex, "search", collide)
    assert not service.search("QX-unknown-987")["data"]
    assert [row["id"] for row in service.search("SERVO-MODULE-X1")["data"]] == ["product:servo-module"]
    assert service.search("Atlas", mode="vector")["data"][0]["id"] == "project:atlas"
