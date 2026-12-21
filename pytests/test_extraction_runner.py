"""Real transports throughout, except the model endpoint is a loopback fixture."""
import base64
from dataclasses import replace
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import threading
import pytest

from knowledgeos_assistant.config import GatewayConfig
from knowledgeos_assistant.gateway import Assistant
from knowledgeos_extractor.client import ExtractionError
from knowledgeos_extractor.runner import Runner
from test_assistant_gateway import call, gateway
from test_mcp import stack  # noqa: F401


def material(text, ext="txt"):
    return dict(filename="fixture." + ext, concept="equipment", content_base64=base64.b64encode(text.encode()).decode())


PROSE = material("一号测试台（设备编号 EQ-710）额定功率为7.5kW。")
TABLE = material("设备编号,负载额定值(kW)\nEQ-711,11\nEQ-712,22", "csv")
META = dict(id="source:test:runner", version="v1", origin=dict(system="dms"), kind="meeting_minutes",
            locator="dms://example/test", captured_at="2026-10-28T09:00:00Z")


@pytest.fixture
def models(stack):
    seen = []
    class Stub(BaseHTTPRequestHandler):
        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            seen.append(body)
            packet = json.loads(body["messages"][-1]["content"])
            if "proposed" in packet:
                output = {"supported": body["model"] != "veto"}
            elif packet.get("probe"):
                output = {"ready": True}
            else:
                block = packet["blocks"][0]
                if "负载额定值" in block["text"]:
                    output = {"mappings": [dict(block_id=block["id"], concept="equipment", role="field", predicate="rated_power")]}
                else:
                    quote = "7.5kW" if packet.get("repair") else "88MW"
                    output = {"instances": [dict(block_id=block["id"], concept="equipment", label="一号测试台",
                               key="EQ-710", fields=[dict(predicate="rated_power", quote=quote)])]}
            value = json.dumps(output, ensure_ascii=False)
            if self.path == "/v1/messages":
                reply = dict(content=[dict(text=value, type="text")], usage=dict(input_tokens=6, output_tokens=4))
            else:
                reply = dict(choices=[dict(message=dict(content=value))],
                             usage=dict(prompt_tokens=6, completion_tokens=4, prompt_tokens_details={"cached_tokens": 2}))
            data = json.dumps(reply).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Stub)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        config = GatewayConfig(kernel_url=stack["mcp"].mcp.api_base_url, mcp_url=f"http://127.0.0.1:{stack['port']}",
                               provider="openai_compatible", model="deep", light_model="small", api_key="secret-fixture",
                               base_url=f"http://127.0.0.1:{server.server_address[1]}", extractor_token=stack["tokens"]["modeler"])
        yield config, seen
    finally:
        server.shutdown()
        server.server_close()


def test_runner_repairs_prose_rechecks_and_only_proposes_when_requested(stack, models):
    config, seen = models
    service = stack["service"]
    runner = Runner(config)
    data, _ = runner.run(PROSE)
    assert data["agent"]["ready"] and data["agent"]["calls"] == 3 and data["agent"]["retries"] == 1
    assert data["agent"]["additions"] == 1
    assert data["report"]["instances"][0]["fields"][0]["normalized"]["literal"] == "7.5"
    assert not service.db.first("SELECT 1 FROM durable.extraction_source")
    assert not service.db.first("SELECT 1 FROM durable.extraction_contract")
    assert not service.db.first("SELECT 1 FROM changeset")
    assert "secret-fixture" not in json.dumps(seen) and config.extractor_token not in json.dumps(seen)
    with pytest.raises(ExtractionError):
        runner.propose(PROSE, data, "test")
    report = runner.propose(PROSE, data, "test", META)
    assert report["status"] == "accepted"
    assert report["instances"][0]["fields"][0]["outcome"] == "upstream_required"
    row = service.db.first("SELECT * FROM durable.extraction_submission")
    assert row["actor"] == "agent:modeler" and row["document_id"] == META["id"]
    assert not service.db.first("SELECT 1 FROM changeset WHERE status IN ('approved','published')")
    assert service.extraction_v2_feedback()["data"]["usage"]["groups"][1]["cached_input_tokens"] == 6


def test_mapping_routes_to_light_verification_and_cross_sample_recipe(models, stack):
    config, seen = models
    runner = Runner(replace(config, provider="anthropic"))
    data, changes = runner.run(TABLE)
    assert data["agent"]["ready"] and data["agent"]["mappings"] == 1
    assert changes["corrections"][0]["label"] == "负载额定值(kW)"
    assert [b["model"] for b in seen] == ["small", "deep"]
    assert "EQ-711" not in json.dumps(seen)
    assert not runner.recipe(TABLE, TABLE, "test")["check"]["valid"]
    held = material("设备编号,负载额定值(kW)\nEQ-777,10", "csv")
    change = runner.recipe(TABLE, held, "test")
    row = stack["service"].db.first("SELECT * FROM changeset WHERE id=?", (change["id"],))
    assert row["risk"] == "high" and row["actor"] == "agent:modeler" and row["status"] == "review_required"
    assert "EQ-777" not in row["patch_json"]


def test_runner_rejects_semantic_veto_and_stops_at_budget(models):
    config, seen = models
    runner = Runner(replace(config, model="veto", extraction_calls=3))
    data, _ = runner.run(PROSE)
    assert len(seen) == 3 and not data["agent"]["ready"] and not data["submission"]["instances"]
    with pytest.raises(ExtractionError):
        runner.propose(PROSE, data, "test", META)
    clean = material("设备编号,额定功率(kW)\nEQ-711,11", "csv")
    data, _ = runner.run(clean)
    assert data["agent"]["calls"] == 0 and data["agent"]["ready"]
    assert runner.check()["calls"] == 2
    assert "secret-fixture" not in repr(config) and config.extractor_token not in repr(config)
    assert runner.optimize("equipment")["totals"]["submissions"] == 0


def test_gateway_scopes_and_disables_execution_without_keys(models, stack):
    config, seen = models
    with pytest.raises(ExtractionError):
        Runner(replace(config, send_document_samples=False))
    with pytest.raises(ExtractionError):
        Runner(replace(config, provider="demo"))
    with pytest.raises(ExtractionError):
        Runner(replace(config, extractor_token=stack["tokens"]["observer"]))
    with pytest.raises(ExtractionError):
        Runner(config, owner="user:other")
    with pytest.raises(ExtractionError):
        Runner(config, owner="user:ricky", library="team")
    assert not seen
    p = stack["service"].participants
    owner = p.issue("user:ricky", label="test", actor="user:ricky")["token"]
    server = gateway(Assistant(config))
    try:
        port = server.server_address[1]
        _, info = call(port, "GET", "/v1/assistant/status")
        assert info["data"]["extraction"]["configured"] and config.extractor_token not in str(info)
        path = "/v1/assistant/extract"
        assert call(port, "POST", path, stack["tokens"]["modeler"], TABLE)[0] == 403
        assert call(port, "POST", path, owner, dict(TABLE, propose=True))[0] == 422
        assert not seen
        status, reply = call(port, "POST", path, owner, TABLE)
        assert status == 200, reply
        assert reply["data"]["agent"]["ready"]
        assert not stack["service"].db.first("SELECT 1 FROM changeset")
    finally:
        server.shutdown()
        server.server_close()
