"""Paired, read-only trials over a bounded set of recorded extraction snapshots."""
import copy
import json

from .core import ValidationError, digest
from .extraction_v2 import _Evaluation

LIMIT = 12
PASS = {"accepted", "already_present"}


def _measure(engine, submission, document, blocks, scope):
    # Reuse only the old input. Both passes see today's graph and their own config.
    allowed = set(engine.extractable())
    concepts = [c for c in scope["concepts"] if c in allowed]
    report = _Evaluation(engine, copy.deepcopy(submission)).run_snapshot({**scope, "concepts": concepts}, document, blocks)
    fields, identities, routed = {}, {}, {}
    for instance in report["instances"]:
        key = instance["local_id"]
        if instance["outcome"] in ("new", "matched"):
            identities[key] = (instance["outcome"], instance.get("node_id"))
        for f in instance.get("fields", []):
            index = (key, f["predicate"], f["field_index"])
            if f["outcome"] in PASS and key in identities:
                fields[index] = (f.get("normalized"), f.get("temporal"))
            if f["outcome"] in ("upstream_required", "conflict"):
                routed[index] = (f["outcome"], f.get("normalized"), f.get("temporal"))
    if report["status"] == "rejected":
        fields.clear()
        identities.clear()
        routed.clear()
    return fields, identities, routed, len(report["coverage"]["uncovered_cue_blocks"])


def _locations(engine, document, blocks, concept):
    # Capture the *binding*, not just the number of recognized cells. A remap loses
    # the old binding even if the same number of new bindings appeared elsewhere.
    from .extraction_samples import Planner
    if concept and concept not in engine.extractable():
        return set()
    planner = Planner(engine, {"document": document, "blocks": copy.deepcopy(blocks)}, concept, None)
    planner.run()
    return {(i["concept"], i["label"]["evidence"][0]["block_id"], f["predicate"], f["evidence"][-1]["block_id"])
            for i in planner.instances for f in i["fields"]}


def replay(current, draft, concepts, kind):
    rows = current.db.execute("""SELECT actor,submission_id,document_id,document_version,submission_hash,contract_id
        FROM durable.extraction_submission ORDER BY recorded_at DESC,rowid DESC LIMIT 120""")
    seen, cases, skipped = set(), [], 0
    for row in rows:
        key = row["document_id"], row["document_version"]
        if key in seen:
            continue
        item = current.db.first("""SELECT s.submission_json,c.scope_json FROM durable.extraction_submission s
            JOIN durable.extraction_contract c ON c.id=s.contract_id
            WHERE s.actor=? AND s.submission_id=?""", (row["actor"], row["submission_id"]))
        if not item:
            skipped += 1
            continue
        submission, scope = json.loads(item["submission_json"]), json.loads(item["scope_json"])
        if kind != "profile" and not set(concepts).intersection(scope["concepts"]):
            continue
        source = current.db.first("""SELECT content_hash,snapshot_hash,document_json,blocks_json
            FROM durable.extraction_source WHERE document_id=? AND document_version=?""", key)
        if (not source or source["content_hash"] != submission["source"]["content_hash"]
                or row["submission_hash"] != digest(submission) or len(source["blocks_json"]) > 2_000_000):
            skipped += 1
            continue
        document, blocks = json.loads(source["document_json"]), json.loads(source["blocks_json"])
        if digest(blocks) != source["snapshot_hash"] or any(c not in current.concepts for c in scope["concepts"]):
            skipped += 1
            continue
        submission["mode"] = "precheck"
        try:
            before, after = [_measure(e, submission, document, blocks, scope) for e in (current, draft)]
            a, b = before[0], after[0]
            mapped, remapped = set(), set()
            if any(block.get("table") or "：" in block["text"] or ":" in block["text"] for block in blocks):
                focus = scope["concepts"][0] if len(scope["concepts"]) == 1 else None
                mapped = _locations(current, document, blocks, focus)
                try:
                    remapped = _locations(draft, document, blocks, focus)
                except ValidationError:
                    # A stricter draft limit must not hide a previously usable sample.
                    remapped = set()
        except ValidationError:
            skipped += 1
            continue
        seen.add(key)
        lost = a.keys() - b.keys()
        changed = {k for k in a.keys() & b.keys() if a[k] != b[k]}
        cases.append(dict(document_id=key[0], document_version=key[1], title=document.get("title") or key[0],
                          before=len(a), after=len(b), gained=len(b.keys() - a.keys()), lost=len(lost), changed=len(changed),
                          predicates=sorted({k[1] for k in lost | changed | (b.keys() - a.keys())}),
                          identity_changes=sum(after[1].get(k) != v for k, v in before[1].items()),
                          new_routes=len(after[2].keys() - before[2].keys()),
                          route_changes=sum(after[2].get(k) != v for k, v in before[2].items()),
                          uncovered_before=before[3], uncovered_after=after[3],
                          mapping_lost=len(mapped - remapped), mapping_gained=len(remapped - mapped)))
        if len(cases) >= LIMIT:
            break
    totals = {k: sum(c[k] for c in cases) for k in ("before", "after", "gained", "lost", "changed", "identity_changes",
                                                   "route_changes", "new_routes", "uncovered_before", "uncovered_after",
                                                   "mapping_lost", "mapping_gained")}
    risk = any(totals[k] for k in ("lost", "changed", "identity_changes", "route_changes", "mapping_lost"))
    return dict(status="review" if risk else "compared" if cases else "no_samples",
                skipped=skipped, cases=cases, totals=totals)
