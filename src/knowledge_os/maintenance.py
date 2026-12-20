"""Human review of evidence and controlled promotion of published knowledge."""
import json

from .core import ConflictError, ValidationError, frontmatter, utcnow
from .service import envelope
from .entity_resolution import norm
from .governance import ChangePlan


def alerts(s, node):
    rows = s.db.execute("""SELECT r.id,r.target_id,r.reason FROM review_item r
        LEFT JOIN assertion a ON a.id=r.target_id
        WHERE r.kind='extraction_fact_at_risk' AND r.status='open'
        AND (r.target_id=? OR instr(r.target_id,?||'#')=1 OR instr(r.target_id,?||'->')=1 OR a.node_id=?)
        ORDER BY r.created_at DESC""", (node, node, node, node))
    return [dict(id=r["id"], target=r["target_id"], warning=r["reason"]) for r in rows]


def evidence(s, target):
    rows = s.db.execute("""SELECT e.*,c.patch_json FROM durable.extraction_fact_evidence e
        JOIN changeset c ON c.id=e.changeset_id AND c.status='published'
        WHERE e.target=? ORDER BY c.published_at DESC,e.rowid""", (target,))
    if not rows:
        return []
    # Only attach a published attribute's evidence to the value it actually supports.
    if "#" in target:
        node, key = target.rsplit("#", 1)
        current = s.db.first("SELECT attrs_json FROM node WHERE id=?", (node,))
        if not current:
            return []
        patch = json.loads(rows[0]["patch_json"])
        expected = [op["value"] for op in patch if op["path"] == "/knowledge/attrs/" + key]
        if patch[0]["path"] == "":
            expected = [patch[0]["value"]["knowledge"]["attrs"].get(key)]
        if not expected or expected[-1] != json.loads(current["attrs_json"]).get(key):
            return []
    return [dict(document_id=r["document_id"], version=r["document_version"], block=r["block_id"],
                 ref=f"{r['document_id']}@{r['document_version']}#{r['block_id']}")
            for r in rows if r["changeset_id"] == rows[0]["changeset_id"]]


def attribute_evidence(s, node):
    targets = s.db.execute("""SELECT DISTINCT target FROM durable.extraction_fact_evidence
                            WHERE instr(target,?||'#')=1""", (node,))
    refs = {}
    for row in targets:
        target = row["target"]
        if supported := evidence(s, target):
            refs[target[len(node) + 1:]] = supported
    return refs


def close_review(s, item, actor, decision, note):
    now = utcnow()
    changed = s.db.write("UPDATE review_item SET status=?,updated_at=? WHERE id=? AND status='open'",
                         (decision, now, item["id"]))
    if not changed:
        raise ConflictError("该事项已处理，请刷新")
    queue_id = json.loads(item["details_json"]).get("queue_item")
    if queue_id:
        s.db.write("UPDATE durable.extraction_queue_item SET status=? WHERE id=? AND status='open'", (decision, queue_id))
    s.audit.stage(event_type="maintenance_decision", actor=actor, target_id=item["target_id"], reason=note,
                  payload={"review_id": item["id"], "queue_id": queue_id, "decision": decision})


def complete_drafts(s, binding, actor, cid):
    # A row number can change between versions. Match source, target and mention.
    if not binding.get("local_id"):
        return
    node = binding["target_id"]
    present = set(json.loads(s.db.first("SELECT attrs_json FROM node WHERE id=?", (node,))["attrs_json"]))
    present.update(r["predicate"] for r in s.db.execute(
        "SELECT predicate FROM assertion WHERE node_id=? AND status IN ('confirmed','proposed')", (node,)))
    for r in s.db.execute("""SELECT r.*,q.payload_json FROM review_item r JOIN durable.extraction_queue_item q
        ON q.id=json_extract(r.details_json,'$.queue_item') WHERE q.kind='draft_instance' AND q.status='open'
        AND r.status='open' AND q.document_id=? AND q.target_id=?""",
        (binding["source_id"], node)):
        draft = json.loads(r["payload_json"])
        if norm(draft["label"]) == binding["mention"] and set(draft["missing"]) <= present:
            close_review(s, r, actor, "completed", "补全内容已发布 " + cid)


def tasks(s):
    result = []
    cache = {}

    engine = s._extraction_v2()
    titles = {}

    def title(doc, version):
        if not doc or not version:
            return doc
        if (doc, version) not in titles:
            row = s.db.first("""SELECT json_extract(document_json,'$.title') AS title FROM durable.extraction_source
                                WHERE document_id=? AND document_version=?""", (doc, version))
            titles[doc, version] = row["title"] if row and row["title"] else doc
        return titles[doc, version]

    def field(concept, predicate):
        prop = (engine.cards.get(concept, {}).get("properties") or {}).get(predicate, {})
        return ((prop.get("terms") or {}).get("pref") or {}).get("zh") or s.registry.predicates.get(predicate, {}).get("label") or predicate

    def excerpt(doc, version, block):
        if not doc or not version or not block:
            return ""
        if (doc, version) not in cache:
            row = s.db.first("SELECT blocks_json FROM durable.extraction_source WHERE document_id=? AND document_version=?",
                             (doc, version))
            cache[doc, version] = {b["id"]: b["text"][:800] for b in json.loads(row["blocks_json"])} if row else {}
        return cache[doc, version].get(block, "")

    pending = {json.loads(r["proposal_metadata_json"]).get("maintenance_id"): r["id"]
               for r in s.db.execute("""SELECT id,proposal_metadata_json FROM changeset
               WHERE status IN ('proposed','review_required','approved') AND proposal_metadata_json IS NOT NULL""")}
    for row in s.db.execute("""SELECT r.*,q.payload_json,n.label,n.type,a.value_json,coalesce(a.predicate,q.predicate) AS predicate FROM review_item r
            LEFT JOIN durable.extraction_queue_item q ON json_extract(r.details_json,'$.queue_item')=q.id
            LEFT JOIN assertion a ON a.id=r.target_id
            LEFT JOIN node n ON n.id=coalesce(a.node_id,q.target_id,r.target_id)
            WHERE r.status='open' ORDER BY r.priority,r.created_at"""):
        d = json.loads(row["details_json"])
        payload = json.loads(row["payload_json"] or "{}")
        doc, ver = d.get("document_id"), d.get("document_version")
        before = excerpt(doc, d.get("previous_version"), d.get("block_id"))
        after = excerpt(doc, ver, d.get("new_block_id") or (d.get("block_id") if d.get("change") != "removed" else None))
        label = row["label"] or payload.get("label") or row["target_id"]
        if row["kind"] == "extraction_fact_at_risk" and "#" in row["target_id"]:
            n = s.db.first("SELECT label,type FROM node WHERE id=?", (row["target_id"].split("#")[0],))
            if n:
                label = n["label"]
                row["type"], row["predicate"] = n["type"], row["target_id"].split("#", 1)[1]
        value = json.loads(row["value_json"]) if row["value_json"] else payload.get("normalized") or {}
        concept = row["type"] or payload.get("concept")
        if not after and payload.get("evidence"):
            after = "\n".join(a["quote"] for a in payload["evidence"] if a.get("quote"))
        result.append(dict(id=row["id"], kind=row["kind"], title=label, priority=row["priority"],
                           reason=row["reason"], before=before, after=after, document=title(doc, ver), version=ver,
                           personal=bool(doc and doc.startswith("source:personal:")), observed=d.get("observed_at"),
                           unit=value.get("unit") if isinstance(value, dict) else None,
                           missing=[field(concept, k) for k in payload.get("missing", [])], value=value.get("literal") if isinstance(value, dict) else value,
                           predicate=field(concept, row["predicate"] or payload.get("predicate"))))
    for row in s.db.execute("""SELECT n.id AS node,n.label,n.type,n.source_path,n.revision,a.id AS claim,a.value_json,a.predicate
            FROM assertion a JOIN node n ON n.id=a.node_id WHERE a.status='proposed' AND a.source_path=n.source_path
            AND n.source_path LIKE 'knowledge/entities/%'
            UNION ALL SELECT id,label,type,source_path,revision,NULL,NULL,NULL FROM node
            WHERE lifecycle='draft' AND source_path LIKE 'knowledge/entities/%' ORDER BY label"""):
        target = row["claim"] or row["node"]
        kind = "claim" if row["claim"] else "activation"
        key = kind + ":" + target
        refs = evidence(s, target)
        value = json.loads(row["value_json"]) if row["claim"] else {}
        result.append(dict(id=key, title=row["label"], kind=kind, predicate=field(row["type"], row["predicate"]), priority="P2",
                           value=value.get("literal"), unit=value.get("unit"), pending=pending.get(key),
                           revision=row["revision"], document=title(refs[0]["document_id"], refs[0]["version"]) if refs else None,
                           version=refs[0]["version"] if refs else None,
                           after="\n".join(dict.fromkeys(excerpt(r["document_id"], r["version"], r["block"]) for r in refs))))
    return {"items": result, "total": len(result)}


def decide(s, body, actor, can_propose):
    key, action = body.get("id"), body.get("action")
    note = body.get("note")
    if not isinstance(key, str) or not isinstance(note, str) or not note.strip() or len(note) > 1000:
        raise ValidationError("请填写核对依据（最多 1000 字）")
    if s.participants.kind(actor) == "agent" or actor.startswith("agent:"):
        raise ValidationError("维护决定须由人完成")
    if action in ("resolved", "dismissed", "referred"):
        with s.db.transaction():
            row = s.db.first("SELECT * FROM review_item WHERE id=? AND status='open'", (key,))
            if not row:
                raise ConflictError("待办已变化，请刷新")
            close_review(s, row, actor, action, note)
        s.audit.flush()
        return envelope({"status": action})
    if not can_propose or action not in ("confirm", "reject", "activate"):
        raise ValidationError("需要提案权限及有效操作")
    kind, _, target = key.partition(":")
    claim = action != "activate"
    if kind != ("claim" if claim else "activation"):
        raise ValidationError("待办类型与操作不符")
    node = s.db.first("""SELECT * FROM node WHERE id=(SELECT node_id FROM assertion WHERE id=? AND status='proposed')"""
                      if claim else "SELECT * FROM node WHERE id=? AND lifecycle='draft'", (target,))
    if not node or node["revision"] != body.get("revision") or not node["source_path"].startswith("knowledge/entities/"):
        raise ConflictError("实例已变化，请刷新后重新核对")
    path = node["source_path"]
    rev = ChangePlan(s).revision(path)
    doc, _ = frontmatter(s.config.root / path)
    if doc["base"]["version"]["entity_revision"] != node["revision"]:
        raise ConflictError("请先完成上一笔变更发布")
    if action != "reject" and alerts(s, node["id"]):
        raise ValidationError("请先处理该实例的来源变化")
    if s.db.first("""SELECT id FROM changeset WHERE target_source=? AND status IN ('approved','review_required','proposed')
                     AND json_extract(proposal_metadata_json,'$.maintenance_id') IS NOT NULL""", (path,)):
        raise ConflictError("请先处理该实例已提交的维护变更")
    patch = []
    def replace(pointer, value):
        before = doc
        for token in pointer.split("/")[1:]:
            before = before[int(token)] if isinstance(before, list) else before[token]
        patch.append(dict(op="replace", path=pointer, value=value, before=before))
    if claim:
        assertions = doc["knowledge"]["assertions"]
        idx = next((i for i, a in enumerate(assertions) if a["id"] == target and a["epistemic"]["status"] == "proposed"), None)
        if idx is None:
            raise ConflictError("断言已变化")
        item = assertions[idx]
        replace(f"/knowledge/assertions/{idx}/epistemic/status", "confirmed" if action == "confirm" else "rejected")
        prior = (item.get("version") or {}).get("supersedes")
        if prior and action == "confirm":
            old = next((i for i,a in enumerate(assertions) if a["id"] == prior and a["predicate"] == item["predicate"]
                        and a["epistemic"]["status"] == "confirmed"), None)
            if old is None:
                raise ConflictError("原事实已变化，请重新核对")
            replace(f"/knowledge/assertions/{old}/epistemic/status", "superseded")
    else:
        replace("/base/lifecycle/state", "active")
    replace("/base/version/entity_revision", node["revision"] + 1)
    label = {"activate":"启用实例", "confirm":"确认事实", "reject":"驳回事实"}[action]
    subject = str(item["value"].get("literal", "")) if claim else ""
    return s.propose(actor=actor, target_source=path, patch=patch, reason=note, base_revision=rev,
                     title=f"{label} · {node['label']} {subject}"[:200], risk="high" if len(patch)>2 else "normal",
                     proposal_metadata={"maintenance_id":key, "action":action, "subject":subject})


def count_tasks(s):
    return s.db.first("""SELECT (SELECT count(*) FROM review_item WHERE status='open') +
        (SELECT count(*) FROM assertion a JOIN node n ON n.id=a.node_id AND a.source_path=n.source_path
        WHERE a.status='proposed' AND n.source_path LIKE 'knowledge/entities/%') +
        (SELECT count(*) FROM node WHERE lifecycle='draft' AND source_path LIKE 'knowledge/entities/%') AS n""")["n"]
