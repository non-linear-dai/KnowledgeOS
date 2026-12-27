"""Enterprise outcomes, audited promotion, dependency review and historical decisions."""
import json
from pathlib import Path

import pytest

from knowledge_os.connector import Connector
from knowledge_os.core import ConflictError, ValidationError
from knowledge_os.experience import impact
from knowledge_os.logic_workbench import LogicWorkbench, asset_ref
from knowledge_os.outcomes import current
from test_foundation_49 import add_case
from test_logic_workbench import graph, publish, table

EXAMPLES = Path(__file__).resolve().parents[1] / "docs/examples/experience"


def ingest(service, *records, isolate=False):
    path = service.config.root / "tickets.ndjson"
    path.write_text("".join(json.dumps(row) + "\n" for row in records), encoding="utf-8")
    return Connector(service).ingest_ndjson(path, EXAMPLES / "outcome.yaml", isolate)


def ticket(case, **updates):
    return {**json.loads((EXAMPLES / "outcome.ndjson").read_text(encoding="utf-8")), "case_id": case, "outcome": "success",
            "sample": table()["test_cases"][0]["input"], **updates}


def test_outcomes_rebuild_and_history(service):
    key = add_case(service, "CS01", "重复报障", "指定联系人", extra={"case_result_kind": "成功"})
    first = ticket(key)
    assert ingest(service, first, first)["skipped"] == 1
    assert ingest(service, ticket(key, revision=2, outcome="failure"))["ingested"] == 1
    assert ingest(service, first)["skipped"] == 1
    errors = ingest(service, ticket(key, revision=2), ticket("missing", revision=3),
                    ticket("missing", ticket_id="T002"), ticket(key, revision=0),
                    ticket(key, revision=3, updated_at="2026-12-11"), ticket(key, revision=3, outcome=""),
                    ticket(key, revision=3, updated_at="2026-12-20T00:00:00Z"), isolate=True)
    assert len(errors["rejected"]) == 7
    packet = service.agent_request(question="CS01", domain="experience", target=key)["data"]
    review = next(e["case_review"] for e in packet["evidence"] if e.get("subject") == key)
    assert review["outcome_conflict"] and review["business_outcomes"][0]["version"] == "2"
    ingest(service, ticket(key, revision=3, withdrawn=True))
    service.compile(rebuild=True)
    report = impact(service, key)
    assert [r["result"] for r in report["history"]] == ["success", "failure", None]
    assert current(service, key)[0]["deleted"]
    assert service.ledger.verify()["valid"]


@pytest.fixture
def verified(service):
    user = service.participants.setup(username="expert", label="Author", password="test pass")["id"]
    service.participants.create_human(username="peer", label="Reviewer", password="test pass",
                                      roles=["template_reviewer"], actor=user)
    service.participants.create_agent(slug="helper", label="Draft", owner=user, roles=["template_author"], actor=user)
    case = add_case(service, "PM01", "小型设备需求", "分批交付", target="project:atlas",
                    extra=dict(case_outcome="按时交付", case_result_kind="成功", case_applicability="小型设备",
                               case_exclusions="大型设备", case_lesson="先核对尺寸"))
    ingest(service, ticket(case))
    return case


def propose(service, mapping, definition=None):
    return LogicWorkbench(service).propose(actor="agent:helper", kind="decision_table", definition=definition or table(),
                                            reason="案例验证", base_revision=service.registry.fingerprint,
                                            experience=mapping)["data"]["id"]


def approve(service, identifier):
    service.review_changeset(id=identifier, reviewer="user:peer", decision="approved", note="核实适用范围和例外")


def release(service, identifier):
    approve(service, identifier)
    revision = service.apply_changeset(id=identifier, publisher="user:expert")["data"]["source_revision"]
    service.publish_changeset(id=identifier, publisher="user:expert", source_revision=revision)


def test_expert_review_and_counterexample(service, verified):
    negative = add_case(service, "PM02", "大型设备", "分批交付", predicate="counterexample_to", target=verified,
                        extra=dict(case_outcome="拒收", case_result_kind="失败"))
    with pytest.raises(ValidationError, match="counterexample"):
        propose(service, {verified: "small"})
    mapping = {verified: "small", negative: "large"}
    with pytest.raises(ValidationError, match="actual outcome"):
        propose(service, mapping)
    ingest(service, ticket(negative, ticket_id="T002", outcome="failure", sample=table()["test_cases"][2]["input"]))
    with pytest.raises(ValidationError, match="input"):
        propose(service, {**mapping, negative: "boundary"})
    identifier = propose(service, mapping)
    for reviewer in ("user:expert", "agent:helper", "unknown"):
        with pytest.raises(ValidationError):
            service.review_changeset(id=identifier, reviewer=reviewer, decision="approved", note="self")
    with pytest.raises(ValidationError, match="note"):
        service.review_changeset(id=identifier, reviewer="user:peer", decision="approved")
    with pytest.raises(ValidationError, match="separate"):
        service.review_batch_preview(ids=[identifier], reviewer="user:peer", decision="approved")
    release(service, identifier)
    assert not impact(service, negative)["rules"][0]["requires_review"]
    assert service.ledger.verify()["valid"]


@pytest.mark.parametrize("stage", ["approve", "apply", "publish"])
def test_recheck_at_every_stage(service, verified, stage):
    identifier = propose(service, {verified: "small"})
    if stage != "approve":
        approve(service, identifier)
    if stage == "publish":
        revision = service.apply_changeset(id=identifier, publisher="user:expert")["data"]["source_revision"]
    ingest(service, ticket(verified, revision=2, withdrawn=True))
    with pytest.raises(ConflictError, match="evidence changed"):
        if stage == "approve":
            approve(service, identifier)
        elif stage == "apply":
            service.apply_changeset(id=identifier, publisher="user:expert")
        else:
            service.publish_changeset(id=identifier, publisher="user:expert", source_revision=revision)


def test_impact_blocks_runs_preserves_replay_and_compares_replacement(service, verified):
    release(service, propose(service, {verified: "small"}))
    wb = LogicWorkbench(service)
    publish(service, "decision_model", graph(table()))
    refs = [asset_ref("decision_table", table()), asset_ref("decision_model", graph(table()))]
    inputs = table()["test_cases"][1]["input"]
    runs = [wb.run(ref=ref, actor="operator", facts=inputs, idempotency_key=ref) for ref in refs]
    service.compile(rebuild=True)
    assert not impact(service, verified)["rules"][0]["requires_review"]
    ingest(service, ticket(verified, revision=2))
    report = impact(service, "project:atlas")
    assert verified in report["affected_nodes"]
    rule, = report["rules"]
    assert rule["requires_review"] and rule["changed"] == [verified]
    assert {run["id"] for run in rule["runs"]} == {run["id"] for run in runs}
    for ref, run in zip(refs, runs):
        with pytest.raises(ConflictError, match="renewed review"):
            wb.run(ref=ref, actor="operator", facts=inputs, idempotency_key="next-" + ref)
        assert wb.run(ref=ref, actor="operator", facts=inputs, idempotency_key=ref)["id"] == run["id"]
        assert wb.replay(run["id"])["matches_recorded"]
    new = table()
    new["version"] = "2.0.0"
    for row in new["rules"]:
        row["when"]["size"]["value"] = "200"
    new["test_cases"][1]["expected"] = new["test_cases"][2]["expected"]
    release(service, propose(service, {verified: "small"}, new))
    assert wb.replay(runs[0]["id"], asset_ref("decision_table", new))["comparison"]["changed"]
    assert len(wb.runs()) == 2 and service.ledger.verify()["valid"]


def test_negative_feedback_from_a_new_case_links_to_the_original_run(service, verified):
    release(service, propose(service, {verified: "small"}))
    wb = LogicWorkbench(service)
    ref = asset_ref("decision_table", table())
    facts = table()["test_cases"][0]["input"]
    run = wb.run(ref=ref, actor="expert", facts=facts, idempotency_key="abc")
    followup = add_case(service, "PM03", "客户变更交付要求", "拆分交付")
    mapping = service.config.root / "run.yaml"
    mapping.write_text((EXAMPLES / "outcome.yaml").read_text(encoding="utf-8") + "run_id_field: run_id\n", encoding="utf-8")
    record = ticket(followup, ticket_id="T003", updated_at=run["recorded_at"], outcome="failure", run_id=run["id"])
    path = service.config.root / "run.ndjson"
    path.write_text(json.dumps(dict(record, sample={"facts": {"size": "999"}})), encoding="utf-8")
    with pytest.raises(ValidationError, match="input mismatch"):
        Connector(service).ingest_ndjson(path, mapping)
    path.write_text(json.dumps(record), encoding="utf-8")
    Connector(service).ingest_ndjson(path, mapping)
    report = impact(service, followup)
    assert report["review_cases"][0]["case_id"] == followup
    assert report["rules"][0]["feedback"][0]["run_id"] == run["id"]
    with pytest.raises(ConflictError, match="renewed review"):
        wb.run(ref=ref, actor="expert", facts=facts, idempotency_key="next")


def test_evaluation_scores_exclusions_independently_and_preserves_unknowns(service, tmp_path):
    from knowledge_os.personal_evaluation import evaluate_personal
    suite, predictions = EXAMPLES / "gold.json", EXAMPLES / "predictions.json"
    result = evaluate_personal(service.config, suite, predictions)
    assert result["passed"] and result["metrics"]["correct"] == result["metrics"]["evidence_hits"] == 9
    assert result["measurements"]["review_seconds"] is result["measurements"]["model_cost"] is None
    data = json.loads(predictions.read_text(encoding="utf-8"))
    data[2]["reuse"], data[0]["reuse"] = True, False
    path = tmp_path / "predictions.json"
    path.write_text(json.dumps(data), encoding="utf-8")
    report = evaluate_personal(service.config, suite, path)
    assert not report["passed"] and report["reuse"]["misuse_rate"] == 0.5 and report["reuse"]["miss_rate"] == 1
    path.write_text(json.dumps(data[:2]), encoding="utf-8")
    with pytest.raises(ValidationError, match="exact"):
        evaluate_personal(service.config, suite, path)


def test_http_promotion_and_impact(service, verified):
    import http.client
    import threading
    from knowledge_os.api import AccessControl, KnowledgeServer
    server = KnowledgeServer(("127.0.0.1", 0), service, AccessControl())
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    def call(token, path, body=None):
        connection = http.client.HTTPConnection("127.0.0.1", server.server_port)
        connection.request("GET" if body is None else "POST", "/v1/" + path, json.dumps(body) if body else None,
                           {"Authorization": f"Bearer {token}", "Content-Type": "application/json"})
        response = connection.getresponse()
        data = json.loads(response.read())
        connection.close()
        return response.status, data

    try:
        user, peer = (service.participants.login(name, "test pass")["token"] for name in ("expert", "peer"))
        body = dict(kind="decision_table", definition=table(), reason="案例验证", base_revision=service.registry.fingerprint,
                    experience={verified: "small"})
        assert call(peer, "logic/propose", body)[0] == 403
        status, response = call(user, "logic/propose", body)
        assert status == 200, response
        request = dict(id=response["data"]["id"], decision="approved", note="核实依据")
        assert call(user, "changesets/review", request)[0] == 422
        assert call(peer, "changesets/review", request)[0] == 200
        assert call("invalid", "experience/impact")[0] == 401
        report = call(peer, "experience/impact?target=" + verified)[1]["data"]
        assert report["rules"][0]["case_tests"] == body["experience"] and not report["write_performed"]
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def test_support_promotion_invalidated_by_new_counterexample(service):
    service.participants.setup(username="expert", label="客服主管", password="test pass")
    service.participants.create_human(username="peer", label="服务专家", password="test pass",
                                      roles=["template_reviewer"], actor="user:expert")
    case = add_case(service, "CS02", "确认同一客户同一故障", "合并工单", target="org:acme",
                    extra=dict(case_outcome="按时响应", case_result_kind="成功", case_applicability="同一客户同一故障",
                               case_exclusions="不同客户或不同故障", case_lesson="保留最早的响应期限"))
    definition = json.loads((EXAMPLES / "support-rule.json").read_text(encoding="utf-8"))
    inputs = definition["test_cases"][0]["input"]
    ingest(service, ticket(case, sample=inputs))
    wb = LogicWorkbench(service)
    change = wb.propose(actor="user:expert", kind="decision_table", definition=definition,
                        reason="合并边界已核对", base_revision=service.registry.fingerprint, experience={case: "same"})
    release(service, change["data"]["id"])
    ref = asset_ref("decision_table", definition)
    assert wb.run(ref=ref, actor="cs", facts=inputs, idempotency_key="before")["record"]["result"]["result"]["merge"]
    failure = add_case(service, "CS03", "不同客户报告同一故障", "合并工单", predicate="counterexample_to",
                       target=case, extra=dict(case_outcome="客户投诉", case_result_kind="失败"))
    assert failure in impact(service, case)["rules"][0]["changed"]
    with pytest.raises(ConflictError, match="renewed review"):
        wb.run(ref=ref, actor="cs", facts=inputs, idempotency_key="after")
