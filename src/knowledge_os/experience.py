"""Evidence-bound promotion into immutable decision tables and read-only impact analysis."""
from __future__ import annotations

import json

from . import outcomes
from .core import ConflictError, NotFoundError, ValidationError, digest, utcnow
from .participants import permissions_for


def _edges(service):
    """Dependency direction is from the consumer to its supporting evidence."""
    now = service._instant(utcnow())
    links = {}
    for row in service.db.execute("""SELECT e.* FROM edge e JOIN node n ON n.id=e.src
            WHERE n.lifecycle='active' AND e.predicate IN ('case_about','counterexample_to','derived_from_case')
            ORDER BY e.src,e.predicate,e.dst,e.valid_from"""):
        if ((row["valid_from"] and service._instant(row["valid_from"]) > now) or
                (row["valid_to"] and service._instant(row["valid_to"]) <= now)):
            continue
        src, dst = row["src"], row["dst"]
        if row["predicate"] == "counterexample_to":
            src, dst = dst, src
        links.setdefault(src, []).append((row["predicate"], dst))
    return links


def _closure(links, roots):
    pending, seen = list(roots), set()
    while pending:
        key = pending.pop()
        if key not in seen:
            seen.add(key)
            pending.extend(target for _, target in links.get(key, []))
    return sorted(seen)


def _snapshot(service, roots):
    from . import maintenance
    links = _edges(service)
    nodes, blockers = {}, []
    for key in _closure(links, roots):
        row = service.db.first("SELECT type,lifecycle,source_hash,attrs_json FROM node WHERE id=?", (key,))
        alerts = maintenance.alerts(service, key)
        if not row or row["lifecycle"] != "active" or alerts:
            blockers.append(key)
        info = {"content": digest(row), "links": digest(links.get(key, [])), "alerts": digest(alerts)}
        if row and row["type"] == "experience_case":
            info["evidence"] = digest(maintenance.attribute_evidence(service, key))
            info["outcomes"] = [{k: item[k] for k in ("source_ref", "version", "source_hash")}
                                for item in outcomes.current(service, key)]
        nodes[key] = info
    return nodes, blockers


def _person(service, identifier, permission):
    person = service.participants.get(identifier)
    if not person or person["status"] != "active" or permission not in permissions_for(person["roles"]):
        raise ValidationError(f"experience promotion requires a registered {permission} participant")
    if permission != "template_edit" and person["kind"] != "human":
        raise ValidationError("experience approval and publication require a human")


def independent(service, reviewer, actor):
    _person(service, reviewer, "template_review")
    if not service.participants.independent(reviewer, actor):
        raise ValidationError("experience promotion requires independent expert review")


def promotion(service, actor, kind, definition, mapping, tests):
    """Each entry pairs one reviewed case with one pre-existing regression case."""
    from . import maintenance
    from .logic_workbench import asset_ref
    _person(service, actor, "template_edit")
    if kind != "decision_table" or not isinstance(mapping, dict) or not mapping or not all(
            isinstance(key, str) and isinstance(value, str) and key and value for key, value in mapping.items()):
        raise ValidationError("experience requires a decision table and case_id to test_id mapping")
    cases = {case["id"]: case for case in definition["test_cases"]}
    results = {item["id"]: item["actual"] for item in tests["cases"]}
    if len(set(mapping.values())) != len(mapping) or len(cases) != len(definition["test_cases"]):
        raise ValidationError("experience cases require distinct regression tests")
    nodes, blockers = _snapshot(service, mapping)
    if blockers:
        raise ValidationError(f"inactive or at-risk experience dependencies: {blockers}")
    negatives = {dst for src, edges in _edges(service).items() if src in nodes
                 for pred, dst in edges if pred == "counterexample_to"}
    if negatives - mapping.keys() or not mapping.keys() - negatives:
        raise ValidationError("include a positive case and regression tests for all active counterexamples")
    outputs = {True: set(), False: set()}
    inputs = set()
    for key, test_id in mapping.items():
        negative = key in negatives
        row = service.db.first("SELECT attrs_json FROM node WHERE type='experience_case' AND id=?", (key,))
        if not row or test_id not in cases:
            raise ValidationError("unknown experience or test ID")
        attrs = json.loads(row["attrs_json"])
        required = {"case_context", "case_action", "case_outcome", "case_result_kind"}
        if not negative:
            required.update(("case_applicability", "case_exclusions", "case_lesson"))
        if required - maintenance.attribute_evidence(service, key).keys() or any(not attrs.get(k) for k in required):
            raise ValidationError(f"missing reviewed experience evidence: {key}")
        expected = "failure" if negative else "success"
        actual = [r for r in outcomes.current(service, key) if not r["deleted"]]
        if attrs["case_result_kind"] != expected or not actual or any(r["result"] != expected for r in actual):
            raise ValidationError(f"missing or conflicting actual outcome: {key}")
        test = cases[test_id]
        hashed = digest(test["input"])
        if hashed in inputs or any(r["input_hash"] != hashed for r in actual):
            raise ValidationError("each outcome must match a distinct regression input")
        inputs.add(hashed)
        result = results[test_id].get("result")
        if not result or test["expected"].get("result") != result:
            raise ValidationError("experience tests require explicit complete expected outputs")
        outputs[negative].add(digest(result))
    if outputs[False] & outputs[True]:
        raise ValidationError("counterexample must exclude the positive decision")
    return {"asset_ref": asset_ref(kind, definition), "definition_hash": digest(definition),
            "case_tests": mapping, "dependencies": nodes}


def _feedback(service, ref):
    """Outcomes from later applications may involve cases outside the training set."""
    rows = service.db.execute("""SELECT s.metadata_json FROM source_ref s
        JOIN durable.logic_run r ON r.id=json_extract(s.metadata_json,'$.run_id')
        WHERE s.authority_class=? AND (r.asset_ref=? OR EXISTS (
            SELECT 1 FROM json_each(r.record_json,'$.definition.nodes') n WHERE json_extract(n.value,'$.ref')=?))
        ORDER BY s.id""", (outcomes.KIND, ref, ref))
    return [json.loads(row["metadata_json"]) for row in rows]


def _changes(service, pin):
    before = pin["dependencies"]
    after, blockers = _snapshot(service, pin["case_tests"])
    changed = {key for key in before.keys() | after.keys() if before.get(key) != after.get(key)}
    return sorted(changed.union(blockers))


def check_change(service, row, *, reviewer=None, publisher=None, note=None):
    check_consumers(service, json.loads(row["patch_json"]))
    pin = json.loads(row["proposal_metadata_json"] or "{}").get("experience")
    if not pin:
        return
    if reviewer is not None:
        independent(service, reviewer, row["actor"])
        if not isinstance(note, str) or not note.strip():
            raise ValidationError("experience approval requires an expert review note")
    else:
        _person(service, publisher, "template_publish")
    if changed := _changes(service, pin):
        raise ConflictError(f"experience evidence changed, submit a new proposal: {changed}")


def _pins(service, published=False):
    statuses = "('published')" if published else "('review_required','approved','published')"
    rows = service.db.execute(f"""SELECT id,status,proposal_metadata_json FROM changeset
        WHERE status IN {statuses} AND json_extract(proposal_metadata_json,'$.experience') IS NOT NULL ORDER BY id""")
    for row in rows:
        yield row, json.loads(row["proposal_metadata_json"])["experience"]


def check_tables(service, tables):
    if not tables:
        return
    for _, pin in _pins(service, published=True):
        ref = pin["asset_ref"]
        if ref in tables and (digest(tables[ref]) != pin["definition_hash"] or _changes(service, pin)
                              or any(r["result"] != "success" for r in _feedback(service, ref))):
            raise ConflictError(f"experience rule requires renewed review: {ref}")


def impact(service, target=None):
    from .logic_workbench import LogicWorkbench
    links = _edges(service)
    reverse = {}
    for src, deps in links.items():
        for predicate, dst in deps:
            reverse.setdefault(dst, []).append((predicate, src))
    affected = _closure(reverse, [target]) if target else []
    wb = LogicWorkbench(service)
    assets = {item["ref"]: item for item in wb.catalog()["assets"]}
    items = []
    for row, pin in _pins(service):
        ref = pin["asset_ref"]
        feedback = _feedback(service, ref)
        if target and not (set(affected) & (pin["dependencies"].keys() | {r["case_id"] for r in feedback})):
            continue
        asset = assets.get(ref)
        changed = sorted(set(_changes(service, pin)) | {r["case_id"] for r in feedback if r["result"] != "success"})
        if row["status"] == "published" and (not asset or digest(asset["definition"]) != pin["definition_hash"]):
            changed.append(ref)
        uses = asset["used_by"] if asset else []
        refs = [ref] + [item["id"] for item in uses if item["kind"] == "decision_model"]
        runs = service.db.execute("""SELECT id,asset_ref,recorded_at FROM durable.logic_run
            WHERE asset_ref IN (SELECT value FROM json_each(?)) OR EXISTS (
            SELECT 1 FROM json_each(record_json,'$.definition.nodes') n WHERE json_extract(n.value,'$.ref')=?)
            ORDER BY recorded_at,id""", (json.dumps(refs), ref))
        items.append(dict(changeset_id=row["id"], status=row["status"], asset_ref=ref, case_tests=pin["case_tests"],
                          changed=changed, requires_review=bool(changed), used_by=uses, runs=runs, feedback=feedback))
    if target and not items and not service.db.first("SELECT 1 FROM node WHERE id=?", (target,)):
        raise NotFoundError("unknown experience impact target")
    return {"target": target, "affected_nodes": affected, "rules": items,
            "review_cases": _review_cases(service, reverse, affected),
            "outcomes": outcomes.current(service, target) if target else [],
            "history": outcomes.history(service, target) if target else [], "write_performed": False}


def check_consumers(service, patch):
    if not isinstance(patch, dict):
        return
    if patch.get("op") == "logic_asset" and patch["kind"] == "decision_model":
        check_tables(service, {node["ref"]: node["snapshot"] for node in patch["definition"]["nodes"]
                               if node["kind"] == "decision_table"})
    if patch.get("op") == "template_package":
        from .templates import TemplateWorkbench
        spec = patch["template"]
        workbench = TemplateWorkbench(service)
        refs = {item["decision_binding"]["ref"] for item in [*spec["groups"], *spec["steps"]] if item.get("decision_binding")}
        check_tables(service, {ref: workbench.decision(ref, spec) for ref in refs})


def _review_cases(service, reverse, affected):
    """Find contradictory or withdrawn operational evidence, even before promotion."""
    cases = {}
    affected = set(affected)
    for row in service.db.execute("""SELECT s.metadata_json, n.attrs_json, n.lifecycle FROM source_ref s
            LEFT JOIN node n ON n.id=json_extract(s.metadata_json,'$.case_id')
            WHERE s.authority_class=? ORDER BY s.id""", (outcomes.KIND,)):
        data = json.loads(row["metadata_json"])
        case = data["case_id"]
        reported = json.loads(row["attrs_json"] or "{}").get("case_result_kind")
        if data["deleted"] or data["result"] != "success" or data["result"] != reported or row["lifecycle"] != "active":
            cases.setdefault(case, []).append(data["source_ref"])
    return [{"case_id": case, "source_refs": refs, "affected_nodes": _closure(reverse, [case])}
            for case, refs in cases.items() if not affected or case in affected or affected.intersection(_closure(reverse, [case]))]
