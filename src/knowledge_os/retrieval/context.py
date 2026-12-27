"""Resolve a member inside an explicit, bounded context before following a path."""
from .candidates import lexical
from .graph import traverse


def scoped_member(service, parent, member, steps, paths, scopes, output_types, as_of, pack, info):
    candidates = lexical(service.db, parent, scopes, bool(as_of), literal_only=True)
    eligible = [r for r in candidates if r["identity_rank"] < 4 and r["lifecycle"] == "active"]
    choices = [r for r in eligible if r["identity_rank"] == 0] or eligible
    if len(choices) != 1:
        info.update(gap="ambiguous_context" if choices else "context_not_found",
                    candidate_ids=[r["id"] for r in choices[:10]])
        return []
    root = choices[0]
    policy = pack["retrieval"] if pack else None
    matches = {}
    for path in paths:
        if policy and (len(path) + len(steps) > policy["depth"] or
                       any(step[1:] not in policy["relation_types"] for step in path)):
            continue
        for hit in traverse(service, root, path, scopes, scopes, as_of, info):
            if hit["lifecycle"] != "active":
                continue
            matches[hit["id"]] = hit
    if info.get("truncated"):
        info["gap"] = "context_search_truncated"
        return []
    if matches:
        ids = list(matches)
        placeholders = ",".join("?" for _ in ids)
        # Match within the context before limiting results. Reused step names elsewhere are irrelevant.
        rows = service.db.execute(f"""SELECT id FROM node WHERE id IN ({placeholders}) AND
            (lower(id)=? OR lower(natural_key)=? OR lower(label)=? OR
             EXISTS (SELECT 1 FROM json_each(aliases_json) WHERE lower(value)=?))""", ids + [member] * 4)
        matches = {row["id"]: matches[row["id"]] for row in rows}
    if len(matches) != 1:
        info.update(gap="ambiguous_member" if matches else "member_not_found",
                    candidate_ids=list(matches)[:10])
        return []
    selected = next(iter(matches.values()))
    full_steps = selected["steps"] + steps
    info.update(steps=full_steps, context_member=selected["id"], anchor=root["id"])
    info["plan"].insert(1, "context_membership")
    hits = traverse(service, selected, steps, scopes, output_types, as_of, info)
    for hit in hits:
        hit.update(anchor=root["id"], steps=full_steps, path=selected["path"] + hit["path"],
                   evidence_refs=selected["evidence_refs"] + hit["evidence_refs"])
    if not hits:
        info["gap"] = "path_search_truncated" if info.get("truncated") else "no_matching_path"
    return hits
