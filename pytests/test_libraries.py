"""4.7 joint acceptance with isolated directories and real HTTP/Git transports."""
import base64
import shutil
import subprocess
import threading
from contextlib import closing

import pytest

from knowledge_os.api import AccessControl, KnowledgeServer
from knowledge_os.core import Config, ConflictError, ValidationError
from knowledge_os.extraction_samples import read_sample
from knowledge_os.personal_import import import_file
from knowledge_os.recovery import workspace_bundle
from knowledge_os.service import Service
from knowledge_os.source_sync import sync
from test_participants import call
from test_personal import publish


def blank(workspace, name):
    config = Config(workspace / name)
    workspace_bundle(Config(workspace), config.root, "init-personal")
    return config


def ingest(service):
    raw = "名称,法定名称\nOrchid Tools,Orchid Tools Private Ltd"
    body = dict(filename="test.csv", concept="organization", content_base64=base64.b64encode(raw.encode()).decode())
    sample = service.extraction_v2_sample(body)["data"]
    body.update(name="供应商", version="v7", reason="核对", confirm=True, hash=sample["source"]["document"]["content_hash"],
                fingerprint=service.registry.fingerprint, instances=sample["submission"]["instances"])
    result = import_file(service, body, read_sample(body), "user:owner")
    publish(service, result["changesets"][0]["id"])
    return service.search("Orchid Tools")["data"][0]["id"]


def test_source_exchange(workspace):
    a, b = blank(workspace, "device-a"), blank(workspace, "device-b")
    remote = workspace / "exchange.git"
    subprocess.run(["git", "init", "--bare", remote], check=True)
    with closing(Service(a)) as s:
        identifier = ingest(s)
        with pytest.raises(ConflictError):
            sync(a, str(remote), push=True)
    (a.runtime / "credentials.env").write_text("private")
    (a.knowledge / "backup.db").write_text("private")
    first = sync(a, str(remote), push=True)
    tree = subprocess.check_output(["git", "-C", remote, "ls-tree", "-r", "--name-only", "knowledge"], text=True)
    assert all(name == "knowledgeos.json" or name.startswith("knowledge/") and name.endswith(".md") for name in tree.splitlines())
    pulled = sync(b, str(remote))
    assert pulled["nodes"] == 1 and pulled["sources"] == first["sources"]
    with closing(Service(b)) as s:
        assert s.search("Orchid Tools")["data"][0]["id"] == identifier
        assert s.participants.setup_required() and not s.changesets()["data"]
    left, right = [next(root.knowledge.rglob("*.md")) for root in (a, b)]
    left.write_text(left.read_text().replace("Private Ltd", "Left Ltd"))
    right.write_text(right.read_text().replace("Private Ltd", "Right Ltd"))
    second = sync(a, str(remote), push=True)
    with pytest.raises(ConflictError):
        sync(b, str(remote), push=True)
    conflict = sync(b, str(remote))
    assert conflict["status"] == "conflict" and "Left Ltd" in conflict["conflicts"][0]["diff"]
    assert "Right Ltd" in right.read_text() and "Left Ltd" in left.read_text()
    sync(b, str(remote), resolved=second["revision"])
    sync(b, str(remote), push=True)
    (a.control / "other.yaml").write_text("extra: true")
    with pytest.raises(ConflictError, match="指纹"):
        sync(a, str(remote))
    assert "Left Ltd" in left.read_text()
    right.write_text(right.read_text() + "\nkos_" + "x" * 40)
    with pytest.raises(ValidationError, match="凭据"):
        sync(b, str(remote), push=True)


def test_three_libraries(workspace):
    personal = blank(workspace, "main")
    primary = Service(personal)
    server = KnowledgeServer(("127.0.0.1", 0), primary, AccessControl())
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_address[1]
    account = dict(username="owner", password="correct horse")
    def post(path, token=None, body=None, status=200, key=None):
        code, result = call(port, "POST", "/v1/" + path, token, body or {}, {"X-KnowledgeOS-Library": key} if key else {})
        assert code == status, (path, code, result)
        return result.get("data", result)

    def login(key, username="owner"):
        return post("auth/login", body={**account, "username": username}, key=key)["token"]

    try:
        owner = post("auth/setup", body=account, status=201)["token"]
        for key in ("team", "shared"):
            post("libraries/register", owner, dict(**account, id=key, kind=key, name=key))
        team, shared = login("team"), login("shared")
        child = server.libraries.services["team"]
        other = server.libraries.services["shared"]
        assert len({s.config.root for s in (primary, child, other)}) == 3
        assert primary.agent.fingerprint() != child.agent.fingerprint()
        identifier = ingest(primary)
        assert not child.search("Orchid")["data"] and not other.search("Orchid")["data"]
        assert call(port, "GET", "/v1/session", team, headers={"X-KnowledgeOS-Library": "shared"})[0] == 401
        post("participants/humans", team, dict(username="jo", password=account["password"], roles=["reviewer", "publisher"]))
        reviewer = login("team", "jo")
        post("participants/agents", team, dict(id="reader", roles=["agent"]))
        issued = post("participants/credentials", team, dict(participant_id="agent:reader", label="MCP"))
        agent = issued["token"]
        scope = dict(personal=None, team=team, shared=shared)
        def search(query="Orchid"):
            return post("libraries/search", owner, dict(scope=scope, query=query))
        assert len(search()) == 1 and "v7" in str(search())
        assert not post("libraries/search", owner, dict(scope={"team": team}, query="Orchid Tools", mode="hybrid_research"))
        assert not post("libraries/search", owner, dict(scope=scope, query="Orchid Tools", type="product"))
        assert not post("libraries/search", owner, dict(scope=scope, query="Orchid Tools", domain="pm"))
        assert post("libraries/search", owner, dict(scope=scope, query="Orchid Tools", mode="structured_first"))[0]["library"]["id"] == "personal"
        intent = dict(target="team", target_token=team, id=identifier)
        preview = post("shares/preview", owner, intent)
        assert preview["references"] and not preview["attachments"]
        post("shares/preview", owner, {**intent, "source_version": preview["source_version"],
             "content": dict(label="Orchid", body="private@example.com", references=[], attachments=[])}, 422)
        post("shares/preview", owner, {**intent, "target": "shared"}, 401)
        content = dict(label="Orchid Tools", body="公开摘要", attachments=["核对摘录"], references=[])
        intent.update(source_version=preview["source_version"], content=content)
        target = post("shares/preview", owner, intent)
        intent.update(target_version=target["target_version"], redacted=True)
        post("shares/submit", owner, {**intent, "content": {**content, "body": "modified"}}, 409)
        posted = post("shares/submit", owner, intent)
        assert "Private" not in str(posted) and len(search()) == 1
        decision = dict(id=posted["id"], target_version=posted["target_version"], note="verified", action="approve")
        post("shares/decide", team, decision, 403)
        post("shares/decide", agent, decision, 403)
        post("shares/decide", team, {**decision, "action": "publish"}, 409)
        post("shares/decide", reviewer, decision)
        assert len(search()) == 1
        decision.update(action="publish")
        post("shares/decide", agent, decision, 403)
        post("shares/decide", reviewer, decision)
        assert [i["library"]["id"] for i in search()] == ["personal", "team"]
        assert len(search("核对摘录")) == 1 and not search("Private")  # legal_name is not indexed
        assert "Private" in preview["body"]
        agent_hits = call(port, "GET", "/v1/search?query=Orchid", agent)[1]["data"]
        assert len(agent_hits) == 1 and "Private" not in str(agent_hits)
        assert not call(port, "GET", "/v1/search?query=Orchid", shared)[1]["data"]
        scope.update(team=agent)
        assert len(search()) == 2
        post("participants/credentials/revoke", team, {"id": issued["id"]})
        denied = post("libraries/search", owner, dict(scope=scope, query="Orchid"), 401)
        assert "Orchid" not in str(denied)
        assert call(port, "GET", "/v1/search?query=Orchid", agent)[0] == 401
        assert call(port, "POST", "/v1/agent/request", agent, {})[0] == 401
        scope.update(team=team)
        post("shares/decide", team, {**decision, "action": "withdraw"})
        assert len(search()) == 1 and not search("核对摘录")
        assert child.ledger.events(event_type="share_withdrawn") and child.ledger.verify()["valid"]
        post("participants/agents", team, dict(id="second", owner="user:jo", roles=["agent"]))
        second = post("participants/credentials", team, dict(participant_id="agent:second", label="MCP"))["token"]
        assert call(port, "GET", "/v1/session", second)[0] == 200
        post("participants/update", team, dict(id="user:jo", changes={"status": "disabled"}))
        assert call(port, "GET", "/v1/session", second)[0] == 401
        assert call(port, "GET", "/v1/shares", reviewer)[0] == 401
        assert call(port, "GET", "/v1/search?query=Orchid", team)[1]["data"] == []
        history = primary.ledger.verify()
        config = child.config
    finally:
        server.shutdown()
        server.server_close()
        primary.close()
    snapshot = workspace / "team-copy"
    workspace_bundle(config, snapshot, "backup-full")
    shutil.move(config.root, workspace / "retained")
    workspace_bundle(Config(snapshot), config.root, "restore-full")
    with closing(Service(personal)) as s:
        assert s.ledger.verify() == history and s.search("Orchid")["data"]
        with KnowledgeServer(("127.0.0.1", 0), s, AccessControl()) as reopened:
            restored = reopened.libraries.services["team"]
            assert restored.ledger.events(event_type="share_withdrawn")
            assert restored.participants.authenticate(team)["id"] == "user:owner"


def test_invalid_pull_keeps_local_sources_index_and_ledger(workspace):
    from knowledge_os.source_sync import _apply, _files
    from knowledge_os.storage import RuntimeLease
    config = blank(workspace, "rollback")
    with RuntimeLease.offline(config), closing(Service(config)) as service:
        identifier = ingest(service)
        before = service.ledger.verify()
        files = _files(config)
        bad = {name: raw.replace(b"organization", b"invalid-type") for name, raw in files.items()}
        with pytest.raises(ValidationError):
            _apply(service, files, bad)
        assert _files(config) == files and service.ledger.verify() == before
        assert service.search("Orchid")["data"][0]["id"] == identifier
