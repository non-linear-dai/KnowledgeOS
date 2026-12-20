"""Explicit human adoption of preview candidates, checked against freshly parsed bytes."""
from . import __version__
from .core import ConflictError, ValidationError, digest, utcnow
from .extraction_v2 import PROTOCOL


def import_file(s, request, parsed, actor):
    source = parsed[0]
    fields = ("name", "version", "reason")
    if not all(isinstance(request.get(k), str) and 0 < len(request[k].strip()) <= 128 for k in fields):
        raise ValidationError("请填写来源名称、版本和提交依据，各不超过 128 字")
    name, version, reason = (request[k].strip() for k in fields)
    if request.get("confirm") is not True or request.get("hash") != source["document"]["content_hash"]:
        raise ValidationError("请核实原件与候选后重新确认")
    if request.get("fingerprint") != s.registry.fingerprint:
        raise ConflictError("定义已变化，请重新预演")
    document = source["document"]
    document.update(id="source:personal:" + digest(name)[:32], title=name, version=version, kind="personal_document",
                    origin={"system":"personal"}, captured_at=utcnow())
    source["original"] = {**source["original"], "inline_base64": request["content_base64"]}
    instances = request.get("instances")
    if not isinstance(instances, list) or not all(isinstance(i, dict) and isinstance(i.get("concept"), str) for i in instances):
        raise ValidationError("候选格式不正确")
    engine = s._extraction_v2()
    ref = dict(document_id=document["id"], document_version=version, content_hash=document["content_hash"])
    key = "personal-" + digest([ref, instances, request["fingerprint"], reason, bool(request.get("assisted"))])[:40]
    if instances:
        scope = {"concepts":sorted({i["concept"] for i in instances})}
        contract = engine.contract(dict(protocol_version=PROTOCOL, message_type="contract_request", scope=scope))
        guard = {k:contract[k] for k in ("contract_id","registry_fingerprint")}
        run = dict(run_id=key, agent=dict(platform="studio", name=actor, version=__version__),
                   skill=dict(id="document-instance-extraction", version="1.1.0"),
                   parser=source["parser"], stages=[dict(id="model_assisted" if request.get("assisted") else "local",
                                                         kind="human")])
        msg = dict(protocol_version=PROTOCOL, message_type="extraction_submission", submission_id=key,
                   mode="precheck", reason=reason, contract=guard, source=ref, run=run, instances=instances)
        engine.check_message(msg, "extraction_submission")
    receipt = engine.register_source(source, actor)
    if not receipt["stored"]:
        raise ValidationError("原件登记失败，请检查来源与版本")
    result = {"risks":len(receipt.get("facts_at_risk", [])), "changesets":[], "status":"registered"}
    if not instances:
        return result
    checked = engine.evaluate(msg)
    if checked["status"] != "accepted":
        errors = [issue["message"] for i in checked.get("instances", []) for part in [i, *i.get("fields", [])]
                  for issue in part.get("issues", []) if issue.get("severity") == "error"]
        raise ValidationError("原件已登记，未提交变更。请重新核对候选：" + "、".join(errors[:3]))
    report = engine.evaluate({**msg, "mode":"propose"}, actor=actor, propose=True)
    return {**result, "status":report["status"], "changesets":report["changesets"],
            "queued":s.db.first("SELECT count(*) AS n FROM durable.extraction_queue_item WHERE actor=? AND submission_id=?",
                                (actor,key))["n"]}
