"""Private, reviewed excerpts. A share is never an alias for the source node."""
import json
import re
import uuid

from .core import (AuthorizationError, ConflictError, NotFoundError, ValidationError,
                   digest, frontmatter, json_text, utcnow)
from .libraries import human, identity
from .maintenance import attribute_evidence
from .participants import permissions_for, require

SENSITIVE = re.compile(r"(?i)\bkos_[\w.-]+|[\w.+-]+@[\w.-]+\.\w+|(?<!\d)(?:\+?86[- ]?)?1[3-9]\d{9}(?!\d)")


def _refs(service, identifier):
    evidence = attribute_evidence(service, identifier)
    return sorted({item["ref"] for group in evidence.values() for item in group})


def search(service, query, *, mode, typ, domain, as_of):
    library = identity(service)
    items = []
    result = service.search(query, {"type": typ}, mode=mode, domain=domain, as_of=as_of)
    info = result["source_status"]
    for hit in result["data"]:
        node = service.db.first("SELECT source_hash,revision FROM node WHERE id=?", (hit["id"],))
        refs = [] if info["as_of"] else _refs(service, hit["id"])
        items.append(dict(id=hit["id"], label=hit["label"], type=hit["type"], library=library,
                          version=node["source_hash"], revision=node["revision"], references=refs,
                          score=hit["score"], reasons=hit["reasons"],
                          **{key: hit[key] for key in ("anchor", "path", "steps", "evidence_refs", "evidence_alerts") if key in hit}))
    if not (info["as_of"] or info["steps"] or info.get("predicate") or domain) and typ in (None, "share"):
        items.extend(published(service, query))
    return items


def published(service, query):
    library = identity(service)
    items = []
    for row in service.db.execute("SELECT * FROM library_share WHERE status='published' ORDER BY updated_at DESC"):
        content = json.loads(row["content_json"])
        if any(query.casefold() in text.casefold() for text in (
                content["label"], content["body"], *content["attachments"], *content["references"])):
            items.append(dict(**content, library=library, id=row["id"], type="share",
                              version=row["target_version"], source_version=row["source_version"]))
    return items


def _source(service, identifier):
    service.instance_get("concept:" + identifier)  # Enforce visibility of the published instance.
    row = service.db.first("SELECT * FROM node WHERE id=? AND source_class='git_authored'", (identifier,))
    if not row:
        raise ValidationError("只可分享本库撰写的知识条目")
    if service.db.first("SELECT 1 FROM changeset WHERE target_source=? AND status='approved' AND source_revision IS NOT NULL",
                        (row["source_path"],)):
        raise ConflictError("请先完成验证发布")
    data, narrative = frontmatter(service.config.root / row["source_path"])
    attrs = data["knowledge"].get("attrs") or {}
    lines = [narrative.strip(), *[f"{key} · {value}" for key, value in attrs.items()]]
    refs = _refs(service, identifier)
    for assertion in data["knowledge"].get("assertions", []):
        provenance = assertion.get("provenance", {})
        refs.extend(item for key in ("source_refs", "evidence_refs") for item in provenance.get(key, []) if isinstance(item, str))
    version = digest([row["source_hash"], data, narrative, refs])
    # Originals, local paths and evidence bytes are never copied into the outgoing draft.
    return dict(source_version=version, label=SENSITIVE.sub("[已隐藏]", row["label"]),
                body=SENSITIVE.sub("[已隐藏]", "\n".join(filter(None, lines)))[:16000],
                references=sorted(set(refs)), attachments=[])


def _projection(source, body):
    content = body["content"]
    if not isinstance(content, dict) or set(content) != {"label", "body", "attachments", "references"}:
        raise ValidationError("请只提交脱敏后的标题、正文、文本附件和引用")
    for key in ("attachments", "references"):
        if not isinstance(content[key], list) or len(content[key]) > 32:
            raise ValidationError("附件或引用格式无效")
    if any(ref not in source["references"] for ref in content["references"]):
        raise ValidationError("请仅选择本条目的引用")
    for value in (content["label"], content["body"], *content["attachments"], *content["references"]):
        if not isinstance(value, str) or not 1 <= len(value.strip()) <= 16000 or SENSITIVE.search(value):
            raise ValidationError("请检查空白或过长的内容，移除邮箱、手机号和凭证")
    if len(content["label"]) > 160:
        raise ValidationError("标题不能超过 160 字")
    return content


def _entry(row):
    return {**{k: v for k, v in row.items() if k != "content_json"}, "content": json.loads(row["content_json"])}


def _record(service, row, actor, note):
    service.audit.stage(event_type="share_" + row["status"], target_id=row["id"], actor=actor,
                        after_hash=row["target_version"], reason=note,
                        payload={k: row[k] for k in ("source_version", "submitted_by", "reviewed_by", "published_by")})


def _transfer(service, actor, selected, body, submit):
    human(actor)
    require(actor, "propose")
    target, recipient = selected[body["target"]]
    human(recipient)
    require(recipient, "propose")
    if identity(service)["kind"] != "personal" or identity(target)["kind"] not in ("team", "shared"):
        raise ValidationError("请选择个人库条目及团队库或分享库")
    source = _source(service, body["id"])
    if "content" not in body and not submit:
        return source
    if source["source_version"] != body["source_version"]:
        raise ConflictError("来源已经变化，请重新预览")
    content = _projection(source, body)
    version = digest([body["target"], source["source_version"], content, recipient["id"]])
    if not submit:
        return dict(content=content, target_version=version, target=identity(target))
    if body.get("redacted") is not True or body.get("target_version") != version:
        raise ConflictError("请重新核对目标库预览并确认脱敏")
    now = utcnow()
    key = "share:" + uuid.uuid4().hex
    with target.db.transaction():
        target.db.write("""INSERT INTO library_share(id,source_version,content_json,target_version,submitted_by,status,
            created_at,updated_at) VALUES(?,?,?,?,?,'pending',?,?)""",
                        (key, source["source_version"], json_text(content), version, recipient["id"], now, now))
        row = target.db.first("SELECT * FROM library_share WHERE id=?", (key,))
        _record(target, row, recipient["id"], "已确认脱敏，等待独立审核")
    target.audit.flush()
    service.audit.stage(event_type="share_sent", target_id=body["id"], actor=actor["id"],
                        before_hash=source["source_version"], after_hash=version,
                        payload={"target": body["target"], "share": key})
    service.audit.flush()
    return _entry(row)


def share(service, actor, selected, path, body):
    if path in ("/v1/shares/preview", "/v1/shares/submit"):
        return _transfer(service, actor, selected, body, path.endswith("/submit"))
    if path == "/v1/shares":
        privileged = bool({"review", "publish"} & set(actor["permissions"]))
        return [_entry(row) for row in service.db.execute("SELECT * FROM library_share ORDER BY updated_at DESC")
                if privileged or row["submitted_by"] == actor["id"] or row["status"] == "published"]
    human(actor)
    action = body["action"]
    transitions = {"approve": ("review", ("pending",), "approved"),
                   "reject": ("review", ("pending",), "rejected"),
                   "publish": ("publish", ("approved",), "published"),
                   "withdraw": ("publish", ("pending", "approved", "published"), "withdrawn")}
    permission, allowed, status = transitions[action]
    if not isinstance(body.get("note"), str):
        raise ValidationError("请填写处理依据")
    note = body["note"].strip()
    if not 1 <= len(note) <= 500:
        raise ValidationError("请填写处理依据（最多 500 字）")
    with service.db.transaction():
        row = service.db.first("SELECT * FROM library_share WHERE id=?", (body["id"],))
        if not row:
            raise NotFoundError("分享不存在")
        if action != "withdraw" or actor["id"] != row["submitted_by"]:
            require(actor, permission)
        if row["status"] not in allowed or body["target_version"] != row["target_version"]:
            raise ConflictError("分享状态或版本已变化，请刷新")
        if permission == "review":
            if not service.participants.independent(actor["id"], row["submitted_by"]):
                raise AuthorizationError("需要另一位人员独立审核")
            row["reviewed_by"] = actor["id"]
        if action == "publish":
            reviewer = service.participants.get(row["reviewed_by"])
            if not reviewer or reviewer["status"] != "active" or "review" not in permissions_for(reviewer["roles"]):
                raise AuthorizationError("审核授权已失效，请撤回并重新提交")
            row["published_by"] = actor["id"]
        row.update(status=status, updated_at=utcnow())
        if status in ("rejected", "withdrawn"):
            row["content_json"] = "null"
        service.db.write("""UPDATE library_share SET status=:status,reviewed_by=:reviewed_by,published_by=:published_by,
            content_json=:content_json,updated_at=:updated_at WHERE id=:id""", row)
        _record(service, row, actor["id"], note)
    service.audit.flush()
    return _entry(row)
