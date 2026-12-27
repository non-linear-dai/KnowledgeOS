"""Authenticated HTTP JSON API for the Python application service."""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import sqlite3
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

from .core import AuthenticationError, AuthorizationError, ConflictError, NotFoundError, ValidationError
from .libraries import Libraries, human, identity, routed_library
from .participants import APPROVAL_PERMISSIONS, ROLE_PERMISSIONS, permissions_for
from .service import Service


def permissions_of(principal):
    # A role change can leave a scoped credential with no remaining grants.
    grants = set(principal["permissions"] if "permissions" in principal else permissions_for(principal["roles"]))
    if principal.get("kind") == "agent" or principal["id"].startswith("agent:"):
        grants -= APPROVAL_PERMISSIONS
    return grants


class AccessControl:
    def __init__(self, entries=None, enabled=True):
        self.entries, self.enabled = entries or {}, enabled

    @classmethod
    def from_env(cls, environ=None):
        environ = environ or os.environ
        mode = environ.get("KNOWLEDGEOS_AUTH_MODE", "required")
        if mode == "disabled":
            return cls(enabled=False)
        if mode != "required":
            raise ValidationError("KNOWLEDGEOS_AUTH_MODE must be required or disabled")
        raw = environ.get("KNOWLEDGEOS_AUTH_TOKENS")
        if not raw:
            raise ValidationError("KNOWLEDGEOS_AUTH_TOKENS is required")
        try:
            definitions = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise ValidationError(f"invalid KNOWLEDGEOS_AUTH_TOKENS JSON: {exc}") from exc
        if not isinstance(definitions, dict) or not definitions:
            raise ValidationError("KNOWLEDGEOS_AUTH_TOKENS must be a nonempty JSON object")
        entries = {}
        for token, definition in definitions.items():
            if isinstance(definition, str):
                definition = {"principal": definition, "roles": ["reader"]}
            if not isinstance(definition, dict) or not str(definition.get("principal") or "").strip():
                raise ValidationError("authentication principal is required")
            roles = definition.get("roles") or []
            if not isinstance(roles, list) or any(role not in ROLE_PERMISSIONS for role in roles):
                raise ValidationError("unknown authentication roles")
            entries[hashlib.sha256(token.encode()).hexdigest()] = {"id": definition["principal"], "roles": roles}
        return cls(entries)

    def authenticate(self, header, participants=None, client=None):
        """Configured tokens first, then credentials issued to registered participants."""
        if not self.enabled:
            return {"id": "local:anonymous", "roles": ["admin"]}
        parts = (header or "").split(None, 1)
        if len(parts) != 2 or parts[0].lower() != "bearer" or not parts[1]:
            raise AuthenticationError("Bearer token required")
        hashed = hashlib.sha256(parts[1].encode()).hexdigest()
        for key, principal in self.entries.items():
            if hmac.compare_digest(key, hashed):
                return principal
        if participants is not None:
            principal = participants.authenticate(parts[1].strip(), client)
            if principal:
                return principal
        raise AuthenticationError("invalid Bearer token")

    @staticmethod
    def authorize(principal, permission):
        if permission not in permissions_of(principal):
            raise AuthorizationError(f"principal {principal['id']} is not allowed to {permission}")


PERMISSIONS = {
    "/v1/participants/humans": "manage",
    "/v1/ontology/request": "propose", "/v1/ontology/preview": "propose", "/v1/ontology/propose": "propose",
    "/v1/semantics/impact": "propose", "/v1/semantics/vocabulary/propose": "propose",
    "/v1/changesets/review-batch/preview": "review", "/v1/changesets/review-batch": "review",
    "/v1/agent/request": "agent", "/v1/agent/respond": "agent", "/v1/agent/invoke": "agent",
    "/v1/extraction/request": "extract", "/v1/extraction/candidates": "extract",
    "/v1/extraction/propose": "propose",
    "/v1/calculate": "agent", "/v1/calculate/entity": "agent", "/v1/fx/convert": "agent",
    "/v1/models/preview": "propose", "/v1/business/preview": "propose", "/v1/business/impact": "propose",
    "/v1/maintenance": "review", "/v1/maintenance/decide": "review", "/v2/extraction/import": "propose",
    "/v1/templates/propose": "template_edit", "/v1/review": "review",
    "/v1/logic/run": "agent",
    "/v1/authoring/tasks": "read", "/v1/authoring/feedback": "read",
    "/v1/events": "read", "/v1/inbox": "review", "/v1/auth/logout": "read", "/v1/auth/password": "read",
    "/v1/participants": "manage", "/v1/participants/agents": "manage", "/v1/participants/update": "manage",
    "/v1/participants/credentials": "manage", "/v1/participants/credentials/revoke": "manage", "/v1/participants/policy": "read",
    "/v2/extraction/samples": "propose", "/v2/extraction/repair": "extract", "/v2/extraction/reuse": "extract",
    "/v2/extraction/contract": "read", "/v2/extraction/sources": "extract",
    "/v2/extraction/precheck": "extract", "/v2/extraction/submissions": "propose",
    "/v2/extraction/queue": "read", "/v2/extraction/source": "read",
    "/v2/extraction/assets": "read", "/v2/extraction/feedback": "read", "/v2/extraction/assets/preview": "propose", "/v2/extraction/assets/propose": "propose",
}
LIBRARY_PATHS = {"/v1/libraries", "/v1/libraries/register", "/v1/libraries/search",
                 "/v1/shares", "/v1/shares/preview", "/v1/shares/submit", "/v1/shares/decide"}
POST_ONLY = (LIBRARY_PATHS - {"/v1/libraries", "/v1/shares"}) | {"/v1/participants/humans", "/v1/maintenance/decide", "/v2/extraction/import", "/v1/agent/request", "/v1/agent/respond", "/v1/agent/invoke", "/v1/extraction/request",
             "/v1/ontology/request", "/v1/ontology/preview", "/v1/ontology/propose", "/v1/semantics/validate", "/v1/semantics/impact", "/v1/semantics/vocabulary/propose",
             "/v1/changesets/review-batch/preview", "/v1/changesets/review-batch",
             "/v1/extraction/candidates", "/v1/extraction/propose", "/v1/changesets/review", "/v1/changesets/apply", "/v1/changesets/publish", "/v1/query",
             "/v1/calculate", "/v1/calculate/entity", "/v1/fx/convert", "/v1/models/preview", "/v1/business/preview", "/v1/business/impact", "/v1/business/evaluate", "/v1/propose",
             "/v1/templates/preview", "/v1/templates/calculate", "/v1/templates/propose",
             "/v1/logic/preview", "/v1/logic/propose", "/v1/logic/run", "/v1/logic/replay",
             "/v2/extraction/samples", "/v2/extraction/repair", "/v2/extraction/reuse", "/v2/extraction/contract", "/v2/extraction/sources", "/v2/extraction/precheck", "/v2/extraction/submissions",
             "/v2/extraction/assets/preview", "/v2/extraction/assets/propose",
             "/v1/authoring/context", "/v1/authoring/check", "/v1/auth/login", "/v1/auth/setup", "/v1/auth/logout", "/v1/auth/password",
             "/v1/participants/agents", "/v1/participants/update", "/v1/participants/credentials", "/v1/participants/credentials/revoke"}
PUBLIC = {"/v1/auth/status", "/v1/auth/login", "/v1/auth/setup"}
AUTHORING = {"/v1/authoring/context", "/v1/authoring/check"}
AUTHORING_PERMISSIONS = {"propose", "template_edit"}
LARGE_BODY = {"/v2/extraction/import": 8 * 1_048_576, "/v2/extraction/samples": 8 * 1_048_576, "/v2/extraction/repair": 8 * 1_048_576,
              "/v2/extraction/sources": 16 * 1_048_576, "/v2/extraction/precheck": 8 * 1_048_576,
              "/v2/extraction/submissions": 8 * 1_048_576}


class KnowledgeServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, service: Service, auth: AccessControl):
        from .extraction_runtime import ParseCache
        self.sample_cache = ParseCache()
        self.service, self.auth = service, auth
        self.libraries = Libraries(service, auth)
        super().__init__(address, KnowledgeHandler)

    def server_close(self):
        super().server_close()
        self.libraries.close()

    def service_actions(self):
        super().service_actions()
        self.sample_cache.expire()


class KnowledgeHandler(BaseHTTPRequestHandler):
    server: KnowledgeServer

    def do_GET(self):
        self._handle()

    def do_POST(self):
        self._handle()

    def _send(self, status, data, principal=None, extra=None):
        encoded = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("Content-Length", str(len(encoded)))
        if principal:
            self.send_header("X-KnowledgeOS-Principal", principal["id"])
        for key, value in (extra or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(encoded)

    def _handle(self):
        path = urlsplit(self.path).path
        params = {key: value[-1] for key, value in parse_qs(urlsplit(self.path).query).items()}
        service = self.server.service
        principal = None
        try:
            if path == "/health":
                from . import __version__, __contract_version__
                self._send(200, {"status": "ok", "version": __version__, "contract_version": __contract_version__, "nodes": service.db.first("SELECT count(*) AS count FROM node")["count"]})
                return
            header = self.headers.get("Authorization", "")
            key = self.headers.get("X-KnowledgeOS-Library", routed_library(header))
            self.service = service = self.server.libraries.resolve(key)
            if path in PUBLIC:
                if key != "personal" and path != "/v1/auth/login":
                    raise AuthorizationError("请使用已注册知识库的账号登录")
                self._public(path, service)
                return

            def authenticate():
                return self.server.libraries.authenticate(key, header, self.headers.get("X-KnowledgeOS-Client"))

            principal = authenticate()
            if path == "/v1/participants/policy" and self.command == "POST":
                self.server.auth.authorize(principal, "manage")
            self.server.auth.authorize(principal, PERMISSIONS.get(path, "read"))
            if path in ("/v1/templates/preview", "/v1/templates/calculate"):
                permissions = permissions_of(principal)
                if not permissions.intersection({"template_edit", "template_review", "template_publish"}):
                    raise AuthorizationError("template preview requires expert template permission")
            if path in AUTHORING:
                permissions = permissions_of(principal)
                if not permissions & AUTHORING_PERMISSIONS:
                    raise AuthorizationError("authoring assistance requires proposal or expert template permission")
            if path in POST_ONLY and self.command != "POST":
                self._send(405, {"error": "POST required"}, principal)
                return
            body = self._body(LARGE_BODY.get(path, 1_048_576)) if self.command == "POST" else {}
            if path in LIBRARY_PATHS:
                result = self.server.libraries.dispatch(path, body, key, header)
                self._send(200, {"data": result}, principal)
                return
            if path in ("/v1/logic/preview", "/v1/logic/propose"):
                is_table = body.get("kind") == "decision_table"
                if path.endswith("propose"):
                    self.server.auth.authorize(principal, "template_edit" if is_table else "propose")
                elif is_table:
                    permissions = permissions_of(principal)
                    if not permissions.intersection({"template_edit", "template_review", "template_publish"}):
                        raise AuthorizationError("decision table preview requires expert template permission")
            if path in ("/v2/extraction/samples", "/v2/extraction/import"):
                if path.endswith("/import"):
                    self.server.auth.authorize(principal, "extract")
                    if "source" in body or principal.get("kind") == "agent" or principal["id"].startswith("agent:"):
                        raise ValidationError("此入口仅供人员上传本地文件，请使用专属 Agent 通道")
                # Never hold the shared DB lock while waiting for a file reader / OCR.
                from .extraction_samples import read_sample
                parsed = read_sample(body, self.server.sample_cache, (key, principal["id"]))
                with service.db.lock:
                    if authenticate() != principal:
                        raise AuthorizationError("权限已变化，请重试")
                    service.refresh_registry()
                    if path.endswith("/import"):
                        from .personal_import import import_file
                        result = {"data": import_file(service, body, parsed, principal["id"])}
                    else:
                        result = service.extraction_v2_sample(body, parsed=parsed)
            else:
                with service.db.lock:
                    if authenticate() != principal:
                        raise AuthorizationError("权限已变化，请重试")
                    service.refresh_registry()
                    self._authorize_governed_mutation(path, body, principal)
                    result = self._dispatch(path, params, body, principal)
            status = 201 if path in ("/v1/propose", "/v1/templates/propose", "/v1/extraction/propose", "/v2/extraction/assets/propose") or (
                path == "/v2/extraction/submissions" and result.get("data", {}).get("changesets")) else 200
            self._send(status, result, principal)
        except AuthenticationError as exc:
            self._send(401, {"error": str(exc)}, extra={"WWW-Authenticate": 'Bearer realm="KnowledgeOS"'})
        except AuthorizationError as exc:
            self._send(403, {"error": str(exc)}, principal)
        except NotFoundError as exc:
            self._send(404, {"error": str(exc)}, principal)
        except ConflictError as exc:
            self._send(409, {"error": str(exc), "code": "CONFLICT"}, principal)
        except (ValidationError, KeyError, ValueError, TypeError) as exc:
            self._send(422, {"error": str(exc)}, principal)
        except sqlite3.OperationalError as exc:
            if "locked" in str(exc).lower():
                self._send(503, {"error": "database busy; retry the same idempotent request", "code": "BUSY"}, principal, {"Retry-After": "1"})
            else:
                print(f"KnowledgeOS API error: {exc}", file=sys.stderr)
                self._send(500, {"error": "internal server error"}, principal)
        except Exception as exc:
            print(f"KnowledgeOS API error: {type(exc).__name__}: {exc}", file=sys.stderr)
            self._send(500, {"error": "internal server error"}, principal)

    def _public(self, path, service):
        """Local account bootstrap and sign-in; no Bearer token yet."""
        if path == "/v1/auth/status":
            self._send(200, {"data": {"setup_required": service.participants.setup_required(), "policy_mode": service.participants.policy()["mode"]}})
            return
        if self.command != "POST":
            self._send(405, {"error": "POST required"})
            return
        if not self.server.auth.enabled:
            raise ValidationError("local accounts require authentication to be enabled")
        body = self._body(16_384)
        client = self.headers.get("X-KnowledgeOS-Client") or "Studio"
        with service.db.lock:
            if path == "/v1/auth/setup":
                if self.client_address[0] not in ("127.0.0.1", "::1"):
                    raise AuthorizationError("the first owner account can only be created from this computer")
                service.participants.setup(username=body.get("username"), label=body.get("label"), password=body.get("password"))
            session = service.participants.login(body.get("username"), body.get("password"), client)
        self._send(201 if path == "/v1/auth/setup" else 200, {"data": session})

    def _body(self, limit=1_048_576):
        raw_length = self.headers.get("Content-Length")
        if raw_length is None:
            raise ValidationError("JSON body required")
        length = int(raw_length)
        if length > limit:
            raise ValidationError(f"JSON body exceeds {limit // 1_048_576} MiB")
        if length == 0:
            raise ValidationError("JSON body required")
        try:
            body = json.loads(self.rfile.read(length))
        except json.JSONDecodeError as exc:
            raise ValidationError(f"invalid JSON body: {exc}") from exc
        if not isinstance(body, dict):
            raise ValidationError("JSON body must be an object")
        return body

    @staticmethod
    def _required(params, name):
        value = str(params.get(name) or "").strip()
        if not value:
            raise ValidationError(f"missing parameter: {name}")
        return value

    def _authorize_governed_mutation(self, path, body, principal):
        if path == "/v1/agent/invoke" and body.get("operation") == "propose":
            arguments = body.get("arguments") or {}
            source = str(arguments.get("target_source") or "")
            if any(part.strip().startswith(("knowledge/templates/", "knowledge/operations/", "knowledge/decisions/")) for part in source.split(",")):
                self.server.auth.authorize(principal, "template_edit")
            return
        if path not in ("/v1/propose", "/v1/changesets/review", "/v1/changesets/apply", "/v1/changesets/publish"):
            return
        if path == "/v1/propose":
            source = str(body.get("target_source") or "")
            is_template = any(part.strip().startswith(("knowledge/templates/", "knowledge/operations/", "knowledge/decisions/")) for part in source.split(","))
            if is_template and (not isinstance(body.get("patch"), dict) or not (body["patch"].get("op") == "template_package" or body["patch"].get("op") == "logic_asset" and body["patch"].get("kind") == "decision_table")):
                raise ValidationError("expert templates require the governed template package workflow")
        else:
            row = self.service.db.first("SELECT target_source FROM changeset WHERE id=?", (body.get("id"),))
            if not row:
                fallback = {"/v1/changesets/review": "review", "/v1/changesets/apply": "publish", "/v1/changesets/publish": "publish"}
                self.server.auth.authorize(principal, fallback[path])
                raise NotFoundError("changeset not found")
            is_template = any(part.strip().startswith(("knowledge/templates/", "knowledge/operations/", "knowledge/decisions/")) for part in row["target_source"].split(","))
        ordinary = {"/v1/propose": "propose", "/v1/changesets/review": "review",
                    "/v1/changesets/apply": "publish", "/v1/changesets/publish": "publish"}
        specialized = {"/v1/propose": "template_edit", "/v1/changesets/review": "template_review",
                       "/v1/changesets/apply": "template_publish", "/v1/changesets/publish": "template_publish"}
        self.server.auth.authorize(principal, specialized[path] if is_template else ordinary[path])

    def _dispatch(self, path, p, body, principal):
        s = self.service
        from .service import envelope
        if path == "/v1/experience/impact":
            from .experience import impact
            return envelope(impact(s, p.get("target")), quality={"durable_write": False})
        if path.startswith("/v1/logic"):
            from .logic_workbench import LogicWorkbench
            from .service import envelope
            workbench = LogicWorkbench(s)
            if path == "/v1/logic":
                return envelope(workbench.catalog())
            if path == "/v1/logic/runs":
                return envelope(workbench.runs(p.get("ref"), p.get("subject_id")))
            if path == "/v1/logic/preview":
                return envelope(workbench.preview(body["kind"], body["definition"], body.get("facts"), body.get("entity_bindings"), body.get("as_of")), quality={"preview_only": True, "durable_write": False})
            if path == "/v1/logic/propose":
                if not isinstance(body.get("base_revision"), str) or not body["base_revision"]:
                    raise ValidationError("logic proposals require a catalog baseline")
                return workbench.propose(actor=principal["id"], kind=body["kind"], definition=body["definition"],
                                          reason=body["reason"], base_revision=body["base_revision"], idempotency_key=body.get("idempotency_key"),
                                          assistance=body.get("assistance"), experience=body.get("experience"))
            if path == "/v1/logic/run":
                return envelope(workbench.run(ref=body["ref"], actor=principal["id"], facts=body.get("facts"), entity_bindings=body.get("entity_bindings"),
                                               as_of=body.get("as_of"), idempotency_key=body.get("idempotency_key")))
            if path == "/v1/logic/replay":
                return envelope(workbench.replay(body["id"], body.get("compare_ref")), quality={"durable_write": False})
        if path == "/v1/authoring/tasks":
            return s.authoring_tasks()
        if path == "/v1/authoring/context":
            return s.authoring_context(task=body["task"], input=body.get("input"), include=body.get("include", ["instructions"]))
        if path == "/v1/authoring/check":
            return s.authoring_check(task=body["task"], draft=body["draft"], input=body.get("input"))
        if path == "/v1/authoring/feedback":
            return s.authoring_feedback()
        if path == "/v1/session":
            return {"library": identity(s), "principal": principal["id"], "roles": principal["roles"], "permissions": sorted(permissions_of(principal)),
                    "kind": principal.get("kind"), "label": principal.get("label", principal["id"]), "owner": principal.get("owner"),
                    "credential_kind": principal.get("credential_kind"), "policy": s.participants.policy()}
        if path == "/v1/auth/logout":
            if principal.get("credential_kind") == "session":
                s.participants.revoke(principal["credential_id"], participant_id=principal["id"])
            return {"data": {"signed_out": True}}
        if path == "/v1/auth/password":
            if principal.get("kind") != "human":
                raise ValidationError("only local accounts have passwords")
            return {"data": s.participants.change_password(principal["id"], body.get("current"), body.get("new"))}
        if path == "/v1/events":
            return s.events(p.get("after", 0), p.get("limit", 100))
        if path == "/v1/maintenance":
            from .maintenance import tasks
            return envelope(tasks(s))
        if path == "/v1/maintenance/decide":
            from .maintenance import decide
            return decide(s, body, principal["id"], "propose" in permissions_of(principal))
        if path == "/v1/inbox":
            return s.inbox(principal["id"])
        if path == "/v1/participants":
            return envelope(s.participants.directory())
        if path == "/v1/participants/policy":
            if self.command == "POST":
                return envelope(s.participants.set_policy(body.get("changes"), principal["id"]))
            return envelope(s.participants.policy())
        if path == "/v1/participants/humans":
            human(principal)
            return envelope(s.participants.create_human(username=body["username"], label=body.get("label"),
                            password=body["password"], roles=body["roles"], actor=principal["id"]))
        if path == "/v1/participants/agents":
            owner = body.get("owner") or principal["id"]
            return envelope(s.participants.create_agent(slug=body.get("id"), label=body.get("label"), owner=owner, roles=body.get("roles") or ["agent"],
                                                        actor=principal["id"], host=body.get("host"), model=body.get("model"), description=body.get("description", "")))
        if path == "/v1/participants/update":
            return envelope(s.participants.update(self._required(body, "id"), body.get("changes"), principal["id"]))
        if path == "/v1/participants/credentials":
            return envelope(s.participants.issue(self._required(body, "participant_id"), label=body.get("label"), actor=principal["id"],
                                                 scopes=body.get("scopes"), expires_in_days=body.get("expires_in_days")))
        if path == "/v1/participants/credentials/revoke":
            return envelope(s.participants.revoke(self._required(body, "id")))
        if path == "/v1/resolve":
            return s.resolve(self._required(p, "query"), p.get("scope"))
        if path == "/v1/control":
            return s.control_plane()
        if path == "/v1/semantics":
            return s.semantics()
        if path == "/v1/semantics/export":
            return s.semantic_export(p.get("format", "turtle"), p.get("scope", "control"), p.get("id"))
        if path == "/v1/semantics/evaluate":
            return s.semantic_evaluate()
        if path == "/v1/semantics/history":
            return s.semantic_history()
        if path == "/v1/semantics/validate":
            return s.semantic_validate(document=body["document"])
        if path == "/v1/semantics/impact":
            return s.semantic_impact(target_source=body["target_source"], patch=body["patch"], operations=body.get("operations", []))
        if path == "/v1/ontology/request":
            return s.ontology_request(goal=body["goal"], material=body["material"])
        if path == "/v1/ontology/preview":
            return s.ontology_preview(request=body["request"], model_output=body["model_output"])
        if path == "/v1/ontology/propose":
            return s.ontology_propose(request=body["request"], model_output=body["model_output"], actor=principal["id"], reason=body["reason"],
                                      idempotency_key=body.get("idempotency_key"), assistance=body.get("assistance"))
        if path == "/v1/semantics/vocabulary/propose":
            return s.vocabulary_propose(vocabulary=body["vocabulary"], actor=principal["id"], reason=body["reason"], base_revision=body["base_revision"], idempotency_key=body.get("idempotency_key"))
        if path == "/v1/changesets/review-batch/preview":
            return s.review_batch_preview(ids=body["ids"], reviewer=principal["id"], decision=body["decision"])
        if path == "/v1/changesets/review-batch":
            return s.review_batch(ids=body["ids"], reviewer=principal["id"], decision=body["decision"], note=body["note"], preview_hash=body["preview_hash"])
        if path == "/v1/studio":
            return s.studio()
        if path == "/v1/templates":
            return s.template_catalog()
        if path == "/v1/templates/get":
            return s.template_get(self._required(p, "id"))
        if path == "/v1/models/history":
            return s.model_history(self._required(p, "id"))
        if path == "/v1/changesets":
            result = s.changesets(p.get("status"), p.get("limit", 100))
            s.annotate_changesets(result["data"], principal["id"])
            return result
        if path == "/v1/get":
            return s.get(self._required(p, "id"), p.get("history") == "true")
        if path == "/v1/instances":
            return s.instances(p.get("query", ""), kind=p.get("kind"), type=p.get("type"), lifecycle=p.get("lifecycle"),
                               source_class=p.get("source_class"), domain=p.get("domain"), limit=p.get("limit", 25),
                               offset=p.get("offset", 0), sort=p.get("sort", "label"))
        if path == "/v1/instances/get":
            return s.instance_get(self._required(p, "key"))
        if path == "/v1/search":
            from .sharing import published
            query = self._required(p, "query")
            result = s.search(query, {"type": p["type"]} if p.get("type") else {}, p.get("mode", "hybrid"),
                              domain=p.get("domain"), as_of=p.get("as_of"))
            info = result["source_status"]
            if not (info["steps"] or info.get("predicate") or info["as_of"] or info["domain"]) and p.get("type") in (None, "share"):
                result["data"].extend(published(s, query))
            return result
        if path == "/v1/neighbors":
            return s.neighbors(self._required(p, "id"), p.get("relation_types"), p.get("depth", 1), p.get("as_of"), p.get("recorded_as_of"))
        if path == "/v1/history":
            return s.history(self._required(p, "id"), p.get("predicate"))
        if path == "/v1/explain":
            return s.explain(self._required(p, "target"), p.get("item"))
        if path == "/v1/context":
            return s.context(self._required(p, "id"), domain=self._required(p, "domain"), as_of=p.get("as_of"), recorded_as_of=p.get("recorded_as_of"))
        if path == "/v1/query":
            return s.query(body["template"], body.get("params", {}))
        if path == "/v1/calculate":
            return s.calculate(body["model_id"], body["inputs"], body.get("scenario", "default"))
        if path == "/v1/calculate/entity":
            return s.calculate_for_entity(body["model_id"], body["node_id"], as_of=body.get("as_of"),
                                          scenario=body.get("scenario", "default"))
        if path == "/v1/fx/convert":
            return s.convert_currency(body["amount"], body["quote_node_id"], as_of=body["as_of"],
                                      rate_type=body.get("rate_type", "mid"))
        if path == "/v1/models/preview":
            return s.preview_model(body["model"], body["inputs"])
        if path == "/v1/templates/preview":
            return s.template_preview(body["template"], body["case"])
        if path == "/v1/templates/calculate":
            return s.template_calculate(body["template"], body["case"], body["scenario"])
        if path == "/v1/templates/propose":
            return s.template_propose(actor=principal["id"], template=body["template"],
                                      reason=body["reason"], idempotency_key=body.get("idempotency_key"), assistance=body.get("assistance"))
        if path == "/v1/business/preview":
            return s.preview_business(body["definition"], body["kind"], body["facts"])
        if path == "/v1/business/impact":
            return s.impact_business(body["definition"], body["kind"], body.get("subject_id"),
                                     body.get("candidate_ids"), body.get("as_of"), body.get("context_ids"))
        if path == "/v1/business/evaluate":
            return s.evaluate_business_definition(body["kind"], body["id"], body["subject_id"],
                                                  body.get("candidate_ids"), body.get("as_of"), body.get("context_ids"))
        if path == "/v1/propose":
            return s.propose(actor=principal["id"], target_source=body["target_source"], patch=body["patch"],
                             reason=body["reason"], risk=body.get("risk", "normal"), title=body.get("title"),
                             operations=body.get("operations", []), base_revision=body.get("base_revision"),
                             idempotency_key=body.get("idempotency_key"))
        if path == "/v1/review":
            return s.review(p.get("priority"), p.get("limit", 100))
        if path == "/v1/changesets/review":
            return s.review_changeset(id=body["id"], reviewer=principal["id"], decision=body["decision"], note=body.get("note"))
        if path == "/v1/changesets/apply":
            return s.apply_changeset(id=body["id"], publisher=principal["id"])
        if path == "/v1/changesets/publish":
            return s.publish_changeset(id=body["id"], publisher=principal["id"], source_revision=body["source_revision"])
        if path == "/v1/agent/capabilities":
            return s.agent_capabilities(p.get("domain"))
        if path == "/v1/agent/skill":
            return s.agent_skill(self._required(p, "id"))
        if path == "/v1/agent/request":
            return s.agent_request(question=body["question"], domain=body["domain"], target=body.get("target"),
                                   query=body.get("query"), skill=body.get("skill"), as_of=body.get("as_of"),
                                   max_items=body.get("max_items", 25))
        if path == "/v1/agent/respond":
            return s.agent_respond(request=body["request"], model_output=body["model_output"], tool_results=body.get("tool_results", []))
        if path == "/v1/agent/invoke":
            arguments = body.get("arguments", {})
            if body["operation"] == "propose":
                arguments = {**arguments, "actor": principal["id"]}
            return s.agent_invoke(domain=body["domain"], operation=body["operation"], arguments=arguments)
        if path == "/v2/extraction/reuse":
            return s.extraction_v2_reuse(body, principal["id"])
        if path == "/v2/extraction/repair":
            return s.extraction_v2_repair(body)
        if path == "/v2/extraction/contract":
            return s.extraction_v2_contract(body)
        if path == "/v2/extraction/sources":
            return s.extraction_v2_register(body, actor=principal["id"])
        if path == "/v2/extraction/precheck":
            return s.extraction_v2_precheck(body)
        if path == "/v2/extraction/submissions":
            return s.extraction_v2_submit(body, actor=principal["id"])
        if path == "/v2/extraction/assets":
            return s.extraction_v2_assets()
        if path == "/v2/extraction/feedback":
            return s.extraction_v2_feedback(p.get("concept"), p.get("since"), p.get("until"))
        if path == "/v2/extraction/assets/preview":
            return s.extraction_v2_asset_preview(kind=body["kind"], document=body["document"], samples=body.get("samples"),
                                                 sample_text=body.get("sample_text"), replay=body.get("replay") is True)
        if path == "/v2/extraction/assets/propose":
            return s.extraction_v2_asset_propose(kind=body["kind"], document=body["document"], reason=body["reason"], actor=principal["id"],
                                                 base_revision=body.get("base_revision"), idempotency_key=body.get("idempotency_key"),
                                                 assistance=body.get("assistance"))
        if path == "/v2/extraction/queue":
            return s.extraction_v2_queue(p.get("kind"), p.get("status", "open"), p.get("limit", 100))
        if path == "/v2/extraction/source":
            return s.extraction_v2_source(self._required(p, "id"), p.get("version"))
        if path == "/v1/extraction/request":
            source = body["source"]
            if not source.get("content") and not source.get("segments"):
                raise ValidationError("API extraction sources must include materialized content or a source envelope")
            return s.extraction_request(source=source, profile=body.get("profile", "default"))
        if path == "/v1/extraction/candidates":
            return s.extraction_candidates(request=body["request"], model_output=body["model_output"], profile=body.get("profile", "default"))
        if path == "/v1/extraction/propose":
            if body.get("resolved_id"):
                self.server.auth.authorize(principal, "review")
            return s.propose_extraction_candidate(request=body["request"], model_output=body["model_output"],
                input_index=body["input_index"], actor=principal["id"], reason=body["reason"],
                profile=body.get("profile", "default"), idempotency_key=body.get("idempotency_key"),
                resolved_id=body.get("resolved_id"), resolution_reason=body.get("resolution_reason"))
        raise NotFoundError(f"route not found: {path}")

    def log_message(self, format, *args):
        return
