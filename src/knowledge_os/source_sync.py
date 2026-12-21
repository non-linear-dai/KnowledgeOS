"""Offline, source-only Git exchange. Never check out a remote working tree."""
from __future__ import annotations

import difflib
import json
import os
import re
import shutil
import subprocess
import tempfile
import uuid
from contextlib import closing
from pathlib import Path, PurePosixPath

from . import __contract_version__
from .core import Config, ConflictError, ValidationError, digest, frontmatter, json_text
from .libraries import identity
from .recovery import workspace_bundle
from .service import Service
from .storage import RuntimeLease

BRANCH = "refs/heads/knowledge"
BASE = "refs/knowledgeos/base"
MANIFEST = "knowledgeos.json"


class Exchange:
    def __init__(self, config, remote):
        if not remote or remote.startswith("-") or "::" in remote or re.search(r"https?://[^/]*@", remote):
            raise ValidationError("使用独立 Git 仓库地址，不要在地址中填写凭据")
        self.remote = str(Path(remote).resolve()) if Path(remote).exists() else remote
        self.repo = config.runtime / "source-sync.git"
        if not self.repo.exists():
            self.repo.mkdir(mode=0o700)
            self.git("init", "--bare", ".")

    def git(self, *args, data=None, optional=False):
        env = {k: v for k, v in os.environ.items() if k not in (
            "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY")}
        result = subprocess.run(["git", "-c", "user.name=KnowledgeOS", "-c", "user.email=local@knowledgeos.invalid",
                                 *args], cwd=self.repo, input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
        if result.returncode:
            if optional and result.returncode == 1:
                return None
            raise ConflictError(f"Git {args[0]} 失败，请检查仓库、凭据和远端分支，或先拉取最新版本")
        return result.stdout

    def fetch(self):
        line = self.git("ls-remote", self.remote, BRANCH)
        if not line:
            return None
        self.git("fetch", "--no-tags", self.remote, BRANCH)
        return self.git("rev-parse", "FETCH_HEAD").decode().strip()

    def read(self, ref, expected):
        if not ref:
            return {}
        files = {}
        for entry in self.git("ls-tree", "-r", "-z", ref).split(b"\0"):
            if not entry:
                continue
            meta, raw = entry.split(b"\t", 1)
            name = raw.decode()
            if not meta.startswith(b"100644 blob ") or (name != MANIFEST and not _allowed(name)):
                raise ValidationError("远端含非知识源文件或链接，已暂停")
            files[name] = self.git("cat-file", "blob", meta.split()[-1].decode())
        manifest = json.loads(files.pop(MANIFEST, b"{}"))
        if manifest != {**expected, "sources": _fingerprint(files)}:
            raise ConflictError("知识库、控制配置、契约或源文件指纹不匹配，已暂停")
        return files

    def push(self, files, expected, parent):
        self.git("read-tree", "--empty")
        manifest = {**expected, "sources": _fingerprint(files)}
        for name, content in sorted({**files, MANIFEST: json_text(manifest).encode()}.items()):
            blob = self.git("hash-object", "-w", "--stdin", data=content).decode().strip()
            self.git("update-index", "--add", "--cacheinfo", "100644", blob, name)
        tree = self.git("write-tree").decode().strip()
        ref = self.git("commit-tree", tree, *(["-p", parent] if parent else []),
                       "-m", "KnowledgeOS source snapshot").decode().strip()
        self.git("push", self.remote, f"{ref}:{BRANCH}")
        return ref


def _allowed(name):
    path = PurePosixPath(name)
    return (name.startswith("knowledge/") and name == str(path) and path.suffix in (".md", ".ndjson")
            and not any(part.startswith(".") or part.lower() in ("runtime", "backups", "credentials")
                        for part in path.parts) and not re.search(r"[\\:\x00-\x1f]", name))


def _files(config):
    files = {}
    if config.knowledge.is_symlink():
        raise ValidationError("知识目录不能是链接")
    for path in config.knowledge.rglob("*"):
        name = path.relative_to(config.root).as_posix()
        if path.is_symlink():
            raise ValidationError("知识目录中不能包含链接")
        if path.is_file() and _allowed(name):
            files[name] = path.read_bytes()
        elif path.is_file() and path.suffix in (".md", ".ndjson"):
            raise ValidationError("请先移走知识目录中的隐藏或保留路径")
    return files


def _fingerprint(files):
    return digest({key: value.decode("utf-8") for key, value in files.items()})


def _check(config, files):
    identifiers = set()
    for name, content in files.items():
        if re.search(rb"SQLite format 3\x00|kos_[\w.-]{24,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?i:bearer\s+\S{8,})", content):
            raise ValidationError(f"{name} 可能包含凭据或数据库，已暂停")
        if name.endswith(".md"):
            data, _ = frontmatter(config.root / name)
            identifier = data["base"]["node"]["id"]
            if identifier in identifiers:
                raise ConflictError(f"同一条目出现在多个文件中，已暂停：{identifier}")
            identifiers.add(identifier)
        else:
            for line in content.splitlines():
                if line.strip() and not isinstance(json.loads(line), dict):
                    raise ValidationError("断言文件格式无效")


def _merge(base, local, incoming, resolved):
    merged, conflicts = {}, []
    for path in sorted(set(base) | set(local) | set(incoming)):
        old, ours, theirs = (files.get(path) for files in (base, local, incoming))
        if ours != theirs and old != ours and old != theirs and not resolved:
            def lines(data):
                return (data or b"").decode().splitlines(keepends=True)

            diff = difflib.unified_diff(lines(ours), lines(theirs), "local/" + path, "remote/" + path)
            conflicts.append({"path": path, "diff": "".join(diff)})
        value = theirs if ours == old else ours
        if value is not None:
            merged[path] = value
    return merged, conflicts


def _rebuild(service, files):
    _check(service.config, files)
    result = service.compile(rebuild=True)
    count = service.db.first("SELECT count(*) AS n FROM node WHERE source_class='git_authored'")["n"]
    if count != result["files"] or _files(service.config) != files:
        raise ConflictError("重建后的条目数或源文件与预期不符")
    return {"nodes": count, "sources": _fingerprint(files), "ledger": service.ledger.verify()}


def _apply(service, local, merged):
    config = service.config
    snapshot = config.root / ".sync-backups" / uuid.uuid4().hex
    workspace_bundle(config, snapshot, "backup-full")
    with tempfile.TemporaryDirectory(dir=config.root, prefix=".sync-") as temp:
        stage = Config(temp)
        # Compile the candidate against a copy of this device's state, including
        # connector projections. Reject bad sources before touching the live tree.
        for directory in ("control", "connectors"):
            shutil.copytree(snapshot / directory, stage.root / directory)
        stage.ensure_runtime()
        for name in ("knowledge.state.db", "knowledge.ledger.db"):
            shutil.copy2(snapshot / name, stage.runtime / name)
        shutil.copytree(config.knowledge, stage.knowledge)
        for name in local.keys() - merged.keys():
            (stage.root / name).unlink()
        for name, content in merged.items():
            path = stage.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(content)
        if _files(stage) != merged or _files(config) != local:
            raise ConflictError("路径冲突或本地源文件已改变")
        with closing(Service(stage)) as check:
            _rebuild(check, merged)
        if _files(config) != local or service.registry.source_fingerprint() != service.registry.fingerprint:
            raise ConflictError("验证过程中本地文件已变化")
        previous = stage.root / "previous"
        config.knowledge.rename(previous)
        try:
            stage.knowledge.rename(config.knowledge)
            result = _rebuild(service, merged)
        except BaseException:
            if config.knowledge.exists():
                config.knowledge.rename(stage.knowledge)
            previous.rename(config.knowledge)
            service.compile(rebuild=True)
            raise
    return {**result, "backup": str(snapshot)}


def sync(config, remote, *, push=False, resolved=None):
    if not config.control.is_dir() or not config.knowledge.is_dir():
        raise ValidationError("请先初始化工作区")
    with RuntimeLease.offline(config), closing(Service(config)) as service:
        if service.db.first("SELECT id FROM changeset WHERE status='approved' AND source_revision IS NOT NULL"):
            raise ConflictError("请先验证发布已应用的变更")
        service.ledger.verify()
        expected = {"format": "knowledgeos.sources.v1", "contract": __contract_version__,
                    "control": service.registry.fingerprint, "library": identity(service)["id"]}
        exchange = Exchange(config, remote)
        base = exchange.git("rev-parse", "--verify", "--quiet", BASE, optional=True)
        base = base.decode().strip() if base else None
        head = exchange.fetch()
        if base and (not head or exchange.git("merge-base", "--is-ancestor", base, head, optional=True) is None):
            raise ConflictError("远端历史已改变，请核对仓库")
        if resolved and resolved != head:
            raise ConflictError("待解决版本已改变，请重新拉取")
        local = _files(config)
        incoming = exchange.read(head, expected)
        if push:
            if head != base:
                raise ConflictError("远端已更新，请先执行 sync-pull")
            result = _rebuild(service, local)
            if local != incoming or not head:
                head = exchange.push(local, expected, head)
        else:
            if not head:
                raise ConflictError("远端尚未提交知识")
            merged, conflicts = _merge(exchange.read(base, expected), local, incoming, resolved)
            if conflicts:
                return {"status": "conflict", "revision": head, "conflicts": conflicts}
            result = _apply(service, local, merged)
        exchange.git("update-ref", BASE, head)
        return {"status": "pushed" if push else "pulled", "revision": head, **result}
