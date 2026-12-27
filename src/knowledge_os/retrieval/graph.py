"""Directed, time-filtered paths. Each hop stays in the selected library."""
from ..core import digest, utcnow
from .candidates import FIELDS, scope


def edge_ref(edge):
    return "relation:" + digest(edge)[:20]


def traverse(service, anchor, steps, types, output_types, as_of, info):
    from ..maintenance import alerts
    instant = service._instant(as_of or utcnow())
    frontier = [(anchor, [])]
    for index, step in enumerate(steps):
        source, dest = ("src", "dst") if step[0] == "+" else ("dst", "src")
        restriction, args = scope(output_types if index == len(steps)-1 else types)
        next_hop = {}
        for node, path in frontier:
            rows = service.db.execute(f"""SELECT e.*, {FIELDS} FROM edge e JOIN node n ON n.id=e.{dest}
                WHERE e.{source}=? AND e.predicate=? {restriction}
                ORDER BY n.id,e.valid_from DESC,e.rel_id LIMIT 501""", [node["id"], step[1:], *args])
            if len(rows) > 500:
                info["truncated"] = True
            for row in rows[:500]:
                if row["type"] in service.registry.retrieval.get("advisory_concepts", []) and row["lifecycle"] != "active":
                    continue
                if row["valid_from"] and service._instant(row["valid_from"]) > instant:
                    continue
                if row["valid_to"] and service._instant(row["valid_to"]) <= instant:
                    continue
                hit = {key: row.pop(key) for key in ("id", "type", "label", "lifecycle", "source_class")}
                next_hop.setdefault(hit["id"], (hit, path + [row]))
                if len(next_hop) > 100:
                    info["truncated"] = True
                    break
            if len(next_hop) > 100:
                break
        frontier = list(next_hop.values())[:100]
    result = []
    for hit, path in frontier:
        score = 1 / len(path)
        if warnings := alerts(service, hit["id"]):
            hit["evidence_alerts"] = warnings
            score *= .95
        result.append({**hit, "score": score, "reasons": ["directed_path"], "anchor": anchor["id"],
                       "steps": steps, "path": path, "evidence_refs": [edge_ref(edge) for edge in path]})
    if len(result) > 50:
        info["truncated"] = True
    return sorted(result, key=lambda item: (-item["score"], item["id"]))[:50]


def explore(service, hits, types, as_of, pack, info):
    """Broaden only an unambiguous seed. Related nodes are never identity matches."""
    if not hits or hits[0].get("identity_rank", 6) > 4 or (len(hits) > 1 and hits[1]["score"] == hits[0]["score"]):
        return hits
    info["plan"].append("one_hop_discovery")
    seed = hits[0]
    policy = pack.get("retrieval", {}) if pack else None
    if policy is not None and not policy.get("depth", 1):
        return hits
    allowed = set(policy["relation_types"]) if policy else {r["id"] for r in service.registry.ontology["relation_types"]}
    existing = {item["id"] for item in hits}
    edges = service.db.execute("""SELECT DISTINCT predicate, CASE WHEN src=? THEN '+' ELSE '-' END AS direction
                                FROM edge WHERE src=? OR dst=? ORDER BY predicate,direction""", [seed["id"]]*3)
    for edge in edges:
        if edge["predicate"] not in allowed:
            continue
        step = edge["direction"] + edge["predicate"]
        for item in traverse(service, seed, [step], types, types, as_of, info):
            if item["id"] in existing:
                continue
            item["reasons"] = ["related"]
            item["score"] *= .05
            existing.add(item["id"])
            hits.append(item)
    if len(hits) > 50:
        info["truncated"] = True
    return hits[:50]
