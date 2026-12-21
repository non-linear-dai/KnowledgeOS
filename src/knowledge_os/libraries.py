"""One process, independent workspaces. A library name is never an access grant."""
from __future__ import annotations

import re
import tempfile
from contextlib import ExitStack, contextmanager
from pathlib import Path

from .core import (AuthenticationError, AuthorizationError, Config, ConflictError,
                   ValidationError)
from .participants import require
from .recovery import workspace_bundle
from .service import Service

PERSONAL = {"id": "personal", "name": "个人库", "kind": "personal"}
SLUG = re.compile(r"[a-z][a-z0-9_-]{1,39}")


def human(actor):
    if actor.get("kind") != "human" or actor.get("credential_kind") != "session":
        raise AuthorizationError("请用本库人员账号和密码登录后操作")


def directory(config):
    return config.root.with_name(config.root.name + ".libraries")


def identity(service):
    return service.db.first("SELECT id,name,kind FROM durable.library WHERE singleton=1") or PERSONAL


def routed_library(header):
    # The prefix is part of the hashed credential. Existing 4.6 tokens have no prefix.
    match = re.match(r"(?i:bearer)\s+kos_([a-z][a-z0-9_-]{1,39})\.", header or "")
    return match[1] if match else "personal"


class Libraries:
    def __init__(self, primary, auth):
        self.primary, self.auth = primary, auth
        self.folder = directory(primary.config)
        self.services = {"personal": primary}
        self.template = Config(Path(__file__).resolve().parents[2])
        if identity(primary)["id"] != "personal":
            raise ValidationError("请从个人库根目录启动多库服务")
        self.catalog = [PERSONAL]
        if self.folder.is_symlink():
            raise ValidationError("知识库目录不能是符号链接")
        try:
            if self.folder.is_dir():
                for path in sorted(self.folder.iterdir()):
                    if SLUG.fullmatch(path.name) and path.name != "personal":
                        if path.is_symlink() or not (path / "runtime/knowledge.state.db").is_file():
                            raise ValidationError(f"知识库目录异常：{path.name}")
                        self._open(path)
        except BaseException:
            self.close()
            raise

    def _open(self, path):
        service = Service(Config(path))
        try:
            if identity(service)["id"] != path.name or service.participants.setup_required():
                raise ValidationError("知识库身份不匹配或缺少所有者")
            service.ledger.verify()
            service.compile(rebuild=True)
            self.services[path.name] = service
            self.catalog.append(identity(service))
        except BaseException:
            service.close()
            raise
        return service

    def close(self):
        for key, service in list(self.services.items()):
            if service is not self.primary:
                service.close()
                del self.services[key]

    def register(self, body, actor):
        human(actor)
        require(actor, "manage")
        if not isinstance(body.get("name"), str):
            raise ValidationError("请填写库名")
        key, kind, name = body["id"], body["kind"], body["name"].strip()
        if not SLUG.fullmatch(key) or key == "personal" or kind not in ("team", "shared") or not 1 <= len(name) <= 60:
            raise ValidationError("请检查库名、类型和标识（2–40 位小写字母、数字、- 或 _，字母开头）")
        with self.primary.db.lock:
            path = self.folder / key
            if key in self.services or path.exists() or path.is_symlink():
                raise ConflictError("这个知识库标识已注册")
            self.folder.mkdir(mode=0o700, exist_ok=True)
            with tempfile.TemporaryDirectory(dir=self.folder) as temp:
                stage = Config(temp).root / key
                if not (self.template.control / "ontology").is_dir():
                    raise ValidationError("请从 KnowledgeOS 源码安装目录加载空白控制定义")
                workspace_bundle(self.template, stage, "init-personal")
                child = Service(Config(stage))
                try:
                    owner = child.participants.setup(username=body["username"], label=body.get("label"), password=body["password"])
                    child.participants.set_policy({"mode": "organization"}, owner["id"])
                    child.db.write("INSERT INTO durable.library VALUES(1,?,?,?)", (key, name, kind))
                    child.audit.stage(event_type="library_created", actor=owner["id"], target_id=key, payload={"kind": kind})
                    child.audit.flush()
                finally:
                    child.close()
                stage.rename(path)
            return identity(self._open(path))

    def resolve(self, key):
        if not isinstance(key, str) or key not in self.services:
            raise AuthenticationError("知识库或凭证无效")
        return self.services[key]

    def authenticate(self, key, header, client=None):
        service = self.resolve(key)
        if routed_library(header) != key:
            raise AuthenticationError("凭证与知识库不匹配")
        if key == "personal":
            return self.auth.authenticate(header, service.participants, client)
        principal = service.participants.authenticate(header.split(None, 1)[1].strip(), client)
        if not principal:
            raise AuthenticationError("知识库或凭证无效")
        return principal

    @contextmanager
    def authorized(self, scope, current, header):
        """Lock in stable order, then revalidate *all* grants before any lookup."""
        if not isinstance(scope, dict) or not scope or len(scope) > 32:
            raise ValidationError("请指定检索范围")
        if not self.auth.enabled:
            raise AuthorizationError("多库操作需要启用身份验证")
        with ExitStack() as stack:
            selected = {}
            for key in sorted(set(scope) | {current}):
                service = self.resolve(key)
                stack.enter_context(service.db.lock)
                credential = header if key == current else f"Bearer {scope[key]}"
                principal = self.authenticate(key, credential)
                require(principal, "read")
                selected[key] = (service, principal)
            yield selected

    def dispatch(self, path, body, current, header):
        from .sharing import search, share
        scope = {current: None}
        if path == "/v1/libraries/search":
            scope = body["scope"]
        if path in ("/v1/shares/preview", "/v1/shares/submit"):
            scope = {body["target"]: body["target_token"]}
        with self.authorized(scope, current, header) as selected:
            service, actor = selected[current]
            if path == "/v1/libraries/search":
                if not isinstance(body.get("query"), str):
                    raise ValidationError("请填写检索词")
                query = body["query"].strip()
                if not 1 <= len(query) <= 256:
                    raise ValidationError("请输入 1–256 字检索词")
                hits = [item for key in scope for item in search(
                    selected[key][0], query, mode=body.get("mode", "hybrid"), typ=body.get("type"),
                    domain=body.get("domain"), as_of=body.get("as_of"))]
                # Stable ties preserve the requested library order. Never join paths across libraries.
                return sorted(hits, key=lambda item: -item.get("score", 0))
            if path == "/v1/libraries/register":
                if current != "personal":
                    raise AuthorizationError("请在个人库注册新库")
                return self.register(body, actor)
            if path == "/v1/libraries":
                if current == "personal" and "manage" in actor.get("permissions", []):
                    return list(self.catalog)
                return [identity(service)]
            return share(service, actor, selected, path, body)
