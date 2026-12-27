"""Cross-domain acceptance, including counterexamples and the review boundary."""
from copy import deepcopy

import pytest

from knowledge_os.core import ValidationError
from knowledge_os.maintenance import decide, tasks
from test_extraction_v2_service import (anchor, assert_protocol, contract_for, source_document,
                                        submission, worked_example)
from test_personal import publish
from test_templates import pcb_template


def test_rule_parts_must_be_supported_and_scoped(service):
    c, _, msg = worked_example(service)
    for concept in c["concepts"]:
        assert set(concept["relation_ids"]) == {r["id"] for r in c["relations"]
                                               if any(concept["id"] in edge.values() for edge in r["endpoints"])}
    for change in (dict(scope_raw="所有设备"), dict(operator_raw="低于"), dict(value={"raw": "0W"}),
                   dict(value={"raw": "5", "unit_raw": "W"}), dict(operator_raw="大于", value={"raw": "0W"})):
        trial = deepcopy(msg)
        rule = trial["rule_signals"][0]
        rule.pop("scope_raw")
        rule.update(change)
        report = service.extraction_v2_precheck(trial)["data"]
        assert_protocol(service, report)
        result, = report["rule_signals"]
        assert result["outcome"] == "rejected"
        assert "VALUE_NOT_IN_EVIDENCE" in {i["code"] for i in result["issues"]}
    msg["rule_signals"][0].pop("scope_raw")
    msg.update(mode="propose", reason="范围缺失")
    result, = service.extraction_v2_submit(msg, actor="agent:test")["data"]["rule_signals"]
    assert result["comparison"]["extracted"]["scope"] == "unknown"
    assert result["next_action"] == "clarify_scope"
    assert len(service.extraction_v2_queue(kind="rule_signal")["data"]) == 1


def test_threshold_only_explicit_complete_active_clause_can_match(service, workspace):
    def check(suffix="", **overrides):
        c = contract_for(service, concepts=["equipment"])
        text = "所有设备额定功率大于0W"
        source = source_document("source:all:" + ("exception" if suffix else "simple"), "1",
                                 [{"id": "b", "text": text + suffix}])
        service.extraction_v2_register(source, actor="agent:test")
        rule = dict(local_id="tmp:r", kind="threshold", subject_concept="equipment", predicate="rated_power",
                    operator_raw="大于", scope_raw="所有设备", value={"raw": "0W"},
                    statement=dict(raw=text, evidence=[anchor(source, "b", text)]))
        rule.update(overrides)
        msg = submission(c, source, [], rule_signals=[rule])
        report = service.extraction_v2_precheck(msg)["data"]
        assert_protocol(service, report)
        return report["rule_signals"][0]

    assert check()["outcome"] == "differs_from_existing"
    path = workspace / "control/constraints/business/equipment_power_positive.yaml"
    path.write_text(path.read_text(encoding="utf-8").replace("lifecycle: draft", "lifecycle: active"), encoding="utf-8")
    service.refresh_registry()
    service.compile()
    assert check()["outcome"] == "matches_existing"
    assert check("，试制设备除外。")["next_action"] == "clarify_scope"
    assert check(value={"raw": "0W"}, operator_raw="")["next_action"] == "clarify_scope"
    assert check(confidence=0.1)["outcome"] == "rejected"


def add_case(service, name, context, action, *, target=None, predicate="case_about", extra=None):
    c = contract_for(service, domains=["experience"])
    fields = dict(case_context=context, **(extra or {}))
    if action:
        fields["case_action"] = action
    text = "。".join([name, *fields.values(), target or ""])
    doc = source_document("source:case:" + name, "1", [{"id": "a", "text": text}])
    service.extraction_v2_register(doc, actor="agent:test")
    item = dict(local_id="tmp:case", concept="experience_case",
                label=dict(raw=name, evidence=[anchor(doc, "a", name)]),
                fields=[dict(predicate=k, value=dict(raw=v), evidence=[anchor(doc, "a", v)])
                        for k, v in fields.items()])
    relations = [dict(local_id="tmp:link", predicate=predicate, source=dict(local_id="tmp:case"),
                      target=dict(node_id=target), evidence=[anchor(doc, "a", text)])] if target else []
    msg = submission(c, doc, [item], mode="propose", submission_id="sub-" + name, relations=relations)
    report = service.extraction_v2_submit(msg, actor="agent:test")["data"]
    assert_protocol(service, report)
    if not action:
        assert report["instances"][0]["outcome"] == "draft" and not report["changesets"]
        return
    assert report["status"] == "accepted", report
    identifier = report["instances"][0]["node_id"]
    publish(service, report["changesets"][0]["id"])
    assert not service.search(identifier, domain="experience")["data"]
    with pytest.raises(ValidationError, match="active"):
        service.agent_request(question=name, domain="experience", target=identifier)
    task = next(t for t in tasks(service)["items"] if t["id"] == "activation:" + identifier)
    change = decide(service, dict(**task, action="activate", note="核实适用范围"), "user:author", True)
    publish(service, change["data"]["id"])
    return identifier


def test_cross_business_reviewed_cases_and_counterexamples(service):
    add_case(service, "HR01", "入职资料待更新", None)
    delivery = add_case(service, "PM01", "联调延期", "分批验收", target="project:atlas",
                        extra=dict(case_rationale="模块可以独立交付", case_alternatives="延期整体验收",
                                   case_applicability="允许拆批", case_exclusions="整体验收合同",
                                   case_outcome="首批交付", case_lesson="提前确认验收边界", case_result_kind="部分成功"))
    failure = add_case(service, "PM02", "整体验收合同", "尝试拆批", target=delivery,
                       predicate="counterexample_to", extra=dict(case_result_kind="失败", case_outcome="客户拒收"))
    support = add_case(service, "CS01", "客户重复报障", "合并工单并指定联系人", target="org:acme")
    for q, expected in [("ATLAS有哪些经验？", delivery), ("Acme有哪些复盘案例？", support),
                        ("PM01有哪些反例？", failure), ("ATLAS的经验有哪些反例？", failure)]:
        packet = service.agent_request(question=q, domain="experience")["data"]
        hit, = packet["context"]["search_matches"]
        assert hit["id"] == expected
        node = next(e for e in packet["evidence"] if e.get("subject") == expected)
        assert node["advisory_only"] and node["attribute_evidence"]["case_action"]
        assert set(hit["evidence_refs"]) <= {e["ref"] for e in packet["evidence"]}
        assert node["case_review"]["requires_human_judgment"]
        if expected == delivery:
            assert node["case_review"]["has_counterexamples"]
        if expected == support:
            assert "case_applicability" in node["case_review"]["missing"]
        if expected == failure:
            assert node["attrs"]["case_result_kind"] == "failure"
    assert service.search("合并工单", domain="experience")["data"][0]["id"] == support
    assert not service.search("ATLAS有哪些经验？", domain="cost")["data"]
    assert service.ledger.verify()["valid"]


def test_context_scopes_honor_project_membership(service):
    query = "ATLAS中的ATLAS-M1依赖谁？"
    assert service.search(query, domain="pm")["knowledge_gaps"] == ["no_matching_path"]
    result = service.search(query, domain="experience")
    assert result["data"][0]["id"] == "org:acme"
    assert result["data"][0]["steps"] == ["+contains", "+depends_on"]
    assert service.search("ATLAS中的不存在依赖谁？", domain="pm")["knowledge_gaps"] == ["member_not_found"]
    assert service.search(query, domain="industry")["knowledge_gaps"] == ["path_outside_domain"]
    limited = service.agent_request(question=query, domain="experience", max_items=1)
    assert "path_exceeds_evidence_limit" in limited["knowledge_gaps"]
    assert not limited["data"]["context"]["search_matches"]


def test_versioned_route_membership_evidence_and_ambiguity(service):
    spec = pcb_template()
    spec["label"] = "板件路线"
    spec["steps"][0]["label"] = "内层加工"
    spec["steps"][1]["label"] = "压合"
    spec["operations"][0]["label"] = "内层加工"
    spec["steps"][1]["parent"] = "inner_circuit"
    spec["edges"][0]["from"] = "inner_etch"
    for case in spec["cases"]:
        case["expected_operations"] = len(case["sets"]["inner_surfaces"]) * 2
    publish(service, service.template_propose(actor="expert:pcb", template=spec, reason="复核顺序")["data"]["id"])
    assert service.search("内层加工的下一道工序是什么？", domain="cost")["knowledge_gaps"] == ["ambiguous_anchor"]
    question = "板件路线中的内层加工下一步使用哪个标准工序？"
    result = service.agent_request(question=question, domain="cost")
    packet = result["data"]
    hit, = packet["context"]["search_matches"]
    assert hit["id"] == "operation:laminate:1.0.0"
    assert hit["steps"] == ["+route_contains", "+group_contains", "+route_precedes", "+route_uses_operation"]
    assert len(hit["evidence_refs"]) == 4 and set(hit["evidence_refs"]) <= set(result["trace_refs"])
    assert service.search(question, domain="industry")["knowledge_gaps"] == ["path_outside_domain"]
    assert not service.search(question, filters={"type": "product"}, domain="cost")["data"]
    step_id = "route-step:rigid_multilayer:1.0.0:inner_etch"
    before = service.get(step_id)["data"]["attrs"]
    case = add_case(service, "RE01", "内层偏差", "核对首件", target=step_id)
    hits = service.search("板件路线中的内层加工有哪些案例？", domain="experience")["data"]
    assert [r["id"] for r in hits] == [case]
    assert service.get(step_id)["data"]["attrs"] == before
    # An unrelated quote cannot establish a protected reference, even when both endpoints exist.
    c = contract_for(service, domains=["experience"])
    doc = source_document("source:bad-link", "1", [{"id": "a", "text": "只提到了内层加工"}])
    service.extraction_v2_register(doc, actor="agent:test")
    link = dict(local_id="tmp:link", predicate="case_about", source=dict(node_id=case), target=dict(node_id=step_id),
                evidence=[anchor(doc, "a", "只提到了内层加工")])
    result = service.extraction_v2_precheck(submission(c, doc, [], relations=[link]))["data"]
    assert result["relations"][0]["issues"][0]["code"] == "VALUE_NOT_IN_EVIDENCE"
    link.update(source=dict(node_id=step_id), target=dict(node_id=case))
    result = service.extraction_v2_precheck(submission(c, doc, [], relations=[link]))["data"]
    assert result["relations"][0]["issues"][0]["code"] == "RELATION_ENDPOINT_INVALID"
    # A second step with the same display name cannot be chosen by sort order.
    service.db.write("UPDATE node SET label='内层加工' WHERE type='route_step'")
    assert service.search(question, domain="cost")["knowledge_gaps"] == ["ambiguous_member"]


def test_support_file_rehearsal_has_field_evidence_without_writes(service):
    from pathlib import Path
    from test_extraction_materials import sample
    text = (Path(__file__).parents[1] / "docs/examples/experience/support.txt").read_text(encoding="utf-8")
    before = service.ledger.verify()
    data = sample(service, "support.txt", text)
    assert data["totals"]["instances"] == 1 and data["totals"]["passed"] == 9, data["groups"]
    case, = data["submission"]["instances"]
    assert case["concept"] == "experience_case" and case["identity"]["key"]["raw"] == "CS-001"
    assert all(field["evidence"] for field in case["fields"])
    assert service.ledger.verify() == before and not service.changesets()["data"]


def test_preview_validates_whole_profile_and_restricts_to_writable_endpoints(service):
    assets = service.extraction_v2_assets()["data"]
    profile = {**assets["profile"]["document"], "version": "1.1.0"}
    preview = service.extraction_v2_asset_preview(kind="profile", document=profile)["data"]
    assert preview["valid"]
    assert "route_step" not in preview["contract"]["extractable_concepts"]
    assert "experience_case" in preview["contract"]["extractable_concepts"]
    assert "route_step" not in preview["instructions"]["markdown"]
