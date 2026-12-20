"""V4.6 personal-use acceptance tests."""
import base64
import json
import pytest

from test_extraction_v2_service import worked_example, example, source_document, anchor, submission, contract_for


def publish(s, cid, user="reviewer:local"):
    s.review_changeset(id=cid, reviewer=user, decision="approved", note="核对原文")
    revision = s.apply_changeset(id=cid, publisher=user)["data"]["source_revision"]
    return s.publish_changeset(id=cid, publisher=user, source_revision=revision)


def published_minutes(s):
    _, _, msg = worked_example(s)
    msg.update(mode="propose", reason="验收")
    for c in s.extraction_v2_submit(msg, actor="agent:test")["data"]["changesets"]:
        publish(s, c["id"])
    return msg


def test_duplicate_blocks_preserve_stable_ids():
    from knowledge_os.extraction_structure import block_diff
    blocks = [dict(id=f"b{i}", order=i, text="same", type="paragraph") for i in range(2)]
    result = block_diff(blocks, blocks[1:])
    assert result["removed"] == ["b0"] and result["aligned"] == {"b1": "b1"}


def test_multiversion_evidence_and_retrieval(service):
    s = service
    published_minutes(s)
    product = "product:servo-module"
    for q in (product, "中端伺服模块", "SERVO-MODULE-X1"):
        assert s.search(q)["data"][0]["id"] == product
    detail = s.instance_get(s.instances("中端伺服模块")["data"]["items"][0]["key"])["data"]
    assert detail["evidence_refs"] and detail["source_refs"]
    doc = example("03-source-document.json")
    block = next(b for b in doc["blocks"] if b["id"] == "b5")
    block["id"] = "renumbered"
    doc["document"].update(version="v2", previous_version="v1")
    assert not s.extraction_v2_register(doc, actor="agent:test")["data"]["facts_at_risk"]
    doc["document"].update(version="v3", previous_version="v2")
    block["text"] = block["text"].replace("中端", "高端")
    for _ in range(2):
        result = s.extraction_v2_register(doc, actor="agent:test")["data"]
        assert any(i["target"] == product + "#summary" for i in result["facts_at_risk"])
    assert len(s.context(product, domain="cost")["data"]["entity_card"]["evidence_alerts"]) == 1
    assert s.search(product)["data"][0]["evidence_alerts"]
    assert s.get(product)["data"]["attribute_evidence"]["summary"][0]["version"] == "v1"
    assert not s.get("org:acme")["data"]["evidence_alerts"]
    from knowledge_os.maintenance import tasks, decide
    changed = next(t for t in tasks(s)["items"] if t["kind"] == "extraction_fact_at_risk")
    assert "中端" in changed["before"] and "高端" in changed["after"]
    decide(s, dict(id=changed["id"], action="resolved", note="已复核"), "user:alice", False)
    assert not s.get(product)["data"]["evidence_alerts"]
    assert s.ledger.events(event_type="maintenance_decision")


def test_maintenance_claim_and_draft(service):
    from knowledge_os.maintenance import tasks, decide
    from knowledge_os.core import ValidationError
    s = service
    published_minutes(s)
    claim = next(t for t in tasks(s)["items"] if t["kind"] == "claim")
    assert "装配线" in claim["after"]
    body = dict(**claim, action="confirm", note="原件已核实")
    with pytest.raises(ValidationError):
        decide(s, body, "reviewer:alice", False)
    cid = decide(s, body, "reviewer:alice", True)["data"]["id"]
    publish(s, cid)
    assert "装配线" in str(s.get("org:acme")["data"]["current_assertions"])
    assert s.search("装配线")["data"][0]["id"] == "org:acme"
    c = contract_for(s)
    for v, legal in enumerate(["", "Gamma Motion Co., Ltd."], 1):
        src = source_document("source:gamma", str(v), [{"id":"r", "text":"Gamma Motion " + legal}])
        s.extraction_v2_register(src, actor="agent:test")
        item = dict(local_id="tmp:g" + str(v), concept="organization", label=dict(raw="Gamma Motion",
                    evidence=[anchor(src,"r","Gamma Motion")]), fields=[])
        if legal:
            item["fields"].append(dict(predicate="legal_name", value=dict(raw=legal), evidence=[anchor(src,"r",legal)]))
        msg = submission(c, src, [item], mode="propose", submission_id="gamma" + str(v))
        r = s.extraction_v2_submit(msg, actor="agent:test")["data"]
        if legal:
            publish(s, r["changesets"][0]["id"])
        assert bool(s.extraction_v2_queue(kind="draft_instance")["data"]) == (v == 1)
    task = next(t for t in tasks(s)["items"] if t["kind"] == "activation")
    cid = decide(s, dict(**task,action="activate",note="资料已完整"),"user:owner",True)["data"]["id"]
    publish(s,cid)
    assert "draft_node" not in s.get("org:gamma-motion")["data"]["knowledge_gaps"]
    assert s.ledger.verify()["valid"]


def test_studio_import(service):
    from knowledge_os.personal_import import import_file
    from knowledge_os.extraction_samples import read_sample
    from knowledge_os.core import ConflictError
    raw = "名称,法定名称\nOrchid Tools,Orchid Tools Ltd"
    body = dict(filename="test.csv", concept="organization", content_base64=base64.b64encode(raw.encode()).decode())
    sample = service.extraction_v2_sample(body)["data"]
    assert sample["submission"]["instances"]
    body.update(name="供应商",version="1",reason="核对",confirm=True,hash=sample["source"]["document"]["content_hash"],
                fingerprint=service.registry.fingerprint,instances=sample["submission"]["instances"])
    for _ in range(2):
        r = import_file(service,body,read_sample(body),"user:test")
        assert len(r["changesets"]) == 1
    assert len(service.changesets()["data"]) == 1
    with pytest.raises(ConflictError):
        updated = {**body,"content_base64":base64.b64encode((raw+" Inc").encode()).decode()}
        parsed = read_sample(updated)
        import_file(service, {**updated,"hash":parsed[0]["document"]["content_hash"]}, parsed, "user:test")
    with pytest.raises(ConflictError):
        import_file(service,{**body,"fingerprint":"stale"},read_sample(body),"user:test")


def test_full_backup_and_blank_workspace(workspace):
    from knowledge_os.recovery import workspace_bundle
    from knowledge_os.core import Config, ConflictError, IntegrityError
    from knowledge_os.service import Service
    config = Config(workspace)
    blank = workspace / "blank"
    assert workspace_bundle(config, blank, "init-personal")["files"] == 0
    s = Service(config)
    try:
        s.compile(rebuild=True)
        published_minutes(s)
        with pytest.raises(ConflictError):
            workspace_bundle(config, workspace/"snapshot", "backup-full")
    finally:
        s.close()
    pair = workspace / "snapshot"
    workspace_bundle(config, pair, "backup-full")
    dest = workspace / "restored"
    assert workspace_bundle(Config(pair), dest, "restore-full")["ledger"]["valid"]
    s = Service(Config(dest))
    try:
        assert len(s.changesets("published")["data"]) == 2
        assert s.search("中端伺服模块")["data"][0]["id"] == "product:servo-module"
    finally:
        s.close()
    with pytest.raises(ConflictError):
        workspace_bundle(Config(pair), dest, "restore-full")
    (pair/"knowledge.state.db").write_bytes(b"broken")
    with pytest.raises(IntegrityError):
        workspace_bundle(Config(pair), workspace/"bad", "restore-full")
    assert not (workspace/"bad").exists()


def test_personal_metrics(workspace, tmp_path):
    from knowledge_os.core import Config, ValidationError
    from knowledge_os.personal_evaluation import evaluate_personal
    file = tmp_path / "sample.csv"
    file.write_text("设备编号,设备名称,额定功率(kW)\nEQ-701,一号测试台,7.5", encoding="utf-8")
    gold = dict(key="EQ-701", predicate="rated_power", literal="7.5", unit="kW", quote="7.5", node_id="equipment:wrong")
    case = dict(file=file.name, concept="equipment", expected=[gold, gold], review_seconds=30, model_cost="0.02")
    suite = tmp_path / "suite.json"
    suite.write_text(json.dumps(dict(kind="synthetic", currency="CNY", materials=[case])), encoding="utf-8")
    result = evaluate_personal(Config(workspace), suite)
    assert not result["passed"]
    assert result["metrics"]["wrong_links"] == 1 and result["metrics"]["recall"] == 0.5
    assert result["measurements"]["model_cost"] == "0.02" and result["measurements"]["manual_seconds"] is None
    assert result["search"]["top1"] is None
    case["file"] = "../outside.csv"
    suite.write_text(json.dumps(dict(kind="synthetic", currency="CNY", materials=[case])), encoding="utf-8")
    with pytest.raises(ValidationError):
        evaluate_personal(Config(workspace), suite)


def test_personal_http_permissions(service):
    import threading
    from knowledge_os.api import AccessControl, KnowledgeServer
    from test_participants import call
    server = KnowledgeServer(("127.0.0.1", 0), service, AccessControl.from_env(
        {"KNOWLEDGEOS_AUTH_TOKENS": json.dumps({"reader": "user:reader"})}))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_address[1]
    try:
        owner = call(port, "POST", "/v1/auth/setup", body=dict(username="alice", label="Alice", password="test owner 46"))[1]["data"]["token"]
        call(port, "POST", "/v1/participants/agents", owner, dict(id="a46", label="A46", roles=["agent"]))
        token = call(port, "POST", "/v1/participants/credentials", owner, dict(participant_id="agent:a46", label="A46"))[1]["data"]["token"]
        for principal in (token, "reader"):
            assert call(port, "POST", "/v1/maintenance/decide", principal, {})[0] == 403
            assert call(port, "POST", "/v2/extraction/import", principal, {})[0] in (403, 422)
        content = "名称,法定名称\nOrchid Tools,Orchid Tools Ltd"
        body = dict(filename="test.csv", concept="organization", content_base64=base64.b64encode(content.encode()).decode())
        sample = call(port, "POST", "/v2/extraction/samples", owner, body)[1]["data"]
        body.update(name="企业名录", version="v1", reason="原件核对", confirm=True, hash=sample["source"]["document"]["content_hash"],
                    fingerprint=service.registry.fingerprint, instances=sample["submission"]["instances"])
        assert call(port, "POST", "/v2/extraction/import", token, body)[0] in (403, 422)
        assert not service.changesets()["data"]
        report = call(port, "POST", "/v2/extraction/import", owner, body)[1]["data"]
        publish(service, report["changesets"][0]["id"])
        todo = call(port, "GET", "/v1/maintenance", owner)[1]["data"]["items"]
        item = next(t for t in todo if t["kind"] == "activation")
        assert item["document"] == "企业名录" and item["version"] == "v1"
        req = dict(id=item["id"], action="activate", revision=item["revision"], note="已核对")
        status, result = call(port, "POST", "/v1/maintenance/decide", owner, req)
        assert status == 200 and result["data"]["id"]
        assert call(port, "POST", "/v1/maintenance/decide", owner, req)[0] == 409
    finally:
        server.shutdown()
        server.server_close()
