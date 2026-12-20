"""Offline paired backup of durable state and ledger databases."""
from __future__ import annotations

import hashlib
import json
import shutil
import sqlite3
from contextlib import closing
from pathlib import Path

from .core import Config, ConflictError, IntegrityError, NotFoundError, ValidationError, json_text, utcnow
from .storage import RuntimeLease
from . import __version__, __contract_version__


FILES = ("knowledge.state.db", "knowledge.ledger.db")


def authored_fingerprint(config: Config):
    entries = []
    for directory in ("control", "knowledge", "connectors"):
        for path in sorted((config.root / directory).rglob("*")):
            if path.is_file() and not any(part.startswith(".") for part in path.relative_to(config.root).parts):
                entries.append([path.relative_to(config.root).as_posix(), hashlib.sha256(path.read_bytes()).hexdigest()])
    return hashlib.sha256(json_text(entries).encode()).hexdigest()


def backup(config: Config, destination, *, include_sources=False):
    destination = Path(destination).expanduser().resolve()
    if destination.exists():
        raise ValidationError("backup destination already exists")
    lease = RuntimeLease(config, exclusive=True)
    try:
        for name in FILES:
            if not (config.runtime / name).is_file():
                raise NotFoundError(f"missing durable file {name}; initialize service first")
        destination.mkdir(mode=0o700, parents=True)
        fingerprint = authored_fingerprint(config)
        if include_sources:
            _copy_sources(config.root, destination)
        hashes = {}
        for name in FILES:
            # A sqlite3 connection used as a context manager only commits; close it
            # explicitly so Windows releases the file handles before restore/cleanup.
            with closing(sqlite3.connect(str(config.runtime / name))) as source, \
                    closing(sqlite3.connect(str(destination / name))) as target:
                source.backup(target)
            hashes[name] = hashlib.sha256((destination / name).read_bytes()).hexdigest()
        with closing(sqlite3.connect(str(destination / FILES[0]))) as state:
            exists = state.execute("SELECT 1 FROM sqlite_master WHERE name='schema_migration'").fetchone()
            schema_version = state.execute("SELECT coalesce(max(version),1) FROM schema_migration").fetchone()[0] if exists else 1
        if include_sources and (authored_fingerprint(Config(destination)) != fingerprint or
                                authored_fingerprint(config) != fingerprint):
            raise ConflictError("source changed during backup")
    finally:
        lease.close()
    manifest = {"format": "knowledgeos.backup.v1", "files": hashes,
                "application_version": __version__, "contract_version": __contract_version__, "durable_schema_version": schema_version,
                "authored_fingerprint": fingerprint, "includes_sources": include_sources, "created_at": utcnow()}
    (destination / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    return manifest


def restore(config: Config, source):
    source = Path(source).expanduser().resolve()
    manifest = json.loads((source / "manifest.json").read_text(encoding="utf-8"))
    if manifest.get("format") != "knowledgeos.backup.v1":
        raise ValidationError("unsupported backup format")
    if manifest.get("durable_schema_version", 1) > 7:
        raise ValidationError("backup requires a newer KnowledgeOS release")
    if manifest.get("authored_fingerprint") != authored_fingerprint(config):
        raise ConflictError("restore requires the same authored knowledge/control checkout")
    for name in FILES:
        if hashlib.sha256((source / name).read_bytes()).hexdigest() != manifest["files"][name]:
            raise IntegrityError(f"backup checksum mismatch: {name}")
    lease = RuntimeLease(config, exclusive=True)
    try:
        if list(config.runtime.glob("knowledge.*.db*")):
            raise ConflictError("restore requires empty runtime")
        for name in FILES:
            shutil.copy2(source / name, config.runtime / name)
    finally:
        lease.close()
    return {"restored": list(FILES), "next_step": "rebuild the disposable index, then verify-ledger"}


def _copy_sources(source, target, *, blank=False):
    for name in ("control", "knowledge", "connectors"):
        root = source / name
        out = target / name
        out.mkdir()
        if blank and name != "control":
            continue
        if root.is_symlink():
            raise ValidationError("workspace roots cannot be symlinks")
        for path in root.rglob("*"):
            rel = path.relative_to(root)
            if any(part.startswith(".") for part in rel.parts):
                continue
            if blank and rel.parts[0] == "decision-models":
                continue
            if path.is_symlink():
                raise ValidationError("refusing to follow symbolic links in authored data")
            if path.is_file():
                (out / rel).parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(path, out / rel)


def workspace_bundle(config, directory, command):
    """Build beside a new destination. Never expose partial workspaces as completed."""
    import tempfile
    from .service import Service
    dest = Path(directory).expanduser().resolve()
    if dest.exists():
        raise ConflictError("choose a new destination directory")
    if any(dest.is_relative_to(config.root / d) for d in ("knowledge", "control", "connectors", "runtime")):
        raise ValidationError("choose a destination outside source and runtime directories")
    dest.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent, prefix=".kos-build-") as temp:
        stage = Path(temp) / "workspace"
        if command == "backup-full":
            manifest = backup(config, stage, include_sources=True)
            result = {"backup":str(dest), **manifest}
        else:
            stage.mkdir(mode=0o700)
            local = Config(stage)
            _copy_sources(config.root, stage, blank=command == "init-personal")
            if command == "restore-full":
                restore(local, config.root)
            instance = Service(local)
            try:
                instance.ledger.verify()
                compiled = instance.compile(rebuild=True)
                result = {"workspace":str(dest), "files":compiled["files"], "ledger":instance.ledger.verify()}
            finally:
                instance.close()
        if dest.exists():
            raise ConflictError("destination appeared during operation")
        stage.rename(dest)
        return result
