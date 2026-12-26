"""Public search orchestration shared by HTTP, CLI, libraries and Agents."""
from ..core import ValidationError
from ..semantic import MODEL_ID
from .candidates import recall
from .graph import explore, traverse
from .context import scoped_member
from .planner import MODES, intent, parse_time, typed_description


def search(service, query, filters, mode, domain, as_of):
    if mode not in MODES:
        raise ValidationError(f"unsupported search mode: {mode}")
    if any(value is not None and not isinstance(value, str) for value in (domain, filters.get("type"), as_of)):
        raise ValidationError("invalid search filters")
    if not isinstance(query, str) or not 1 <= len(query.strip()) <= 2000:
        raise ValidationError("search requires 1–2000 characters")
    pack = service.registry.domain(domain) if domain else None
    scopes = set(pack["concept_scopes"]) if pack else None
    typ = filters.get("type")
    types = scopes if not typ else ({typ} if scopes is None else scopes & {typ})
    text, as_of = parse_time(query.strip(), as_of)
    term, steps = intent(text, service.registry.retrieval) if mode not in ("keyword", "vector") else (text.casefold(), [])
    if not term:
        raise ValidationError("missing search terms")
    info = {"mode": mode, "domain": domain, "as_of": as_of, "fts": service.db.fts_enabled and not bool(as_of),
            "vector": False, "vector_model": MODEL_ID, "plan": [], "fallback": [], "steps": steps}
    if not as_of:
        service._refresh_temperatures()
    if not steps:
        predicate = concept = None
        if mode not in ("keyword", "vector"):
            term, predicate = intent(term, service.registry.retrieval, "facts")
            if not predicate:
                term, concept = typed_description(term, service.registry)
                if concept:
                    types = {concept} if types is None else types & {concept}
                    info["plan"].append("concept_filter")
        literal_only = bool(predicate or concept)
        if mode != "vector":
            info["plan"].extend(["identity", "literal"])
            if info["fts"] and not literal_only:
                info["plan"].append("fts")
            if mode != "keyword":
                info["plan"].append("vocabulary")
        if mode != "keyword" and not literal_only and (not as_of or mode == "vector" or service.retrieval_models.embedding):
            info["plan"].append("embedding")
        if mode not in ("keyword", "vector"):
            info["plan"].append("rank_fusion")
        hits = recall(service, term, types, bool(as_of), mode, info, anchor=literal_only)
        if predicate or mode == "temporal_graph_first":
            hits = rank_facts(service, hits, pack, predicate, as_of, info)
        if mode == "hybrid_research" and not literal_only:
            hits = explore(service, hits, types, as_of, pack, info)
        if mode == "structured_first" and hits and hits[0].get("identity_rank", 6) < 4:
            info["plan"].append("prefer_identity")
            hits = [item for item in hits if item.get("identity_rank", 6) < 4]
        return hits, info
    info["plan"] = ["anchor_resolution", "directed_path", "temporal_filter"]
    if pack:
        policy = pack.get("retrieval", {})
        if len(steps) > policy.get("depth", 1) or any(s[1:] not in policy.get("relation_types", []) for s in steps):
            info["gap"] = "path_outside_domain"
            return [], info
    paths = service.registry.retrieval.get("context_paths", [])
    separator = next((token for token in ("::", "中的") if token in term), None) if paths else None
    if separator:
        parent, member = (part.strip() for part in term.split(separator, 1))
        if not parent or not member:
            info["gap"] = "anchor_not_found"
            return [], info
        return scoped_member(service, parent, member, steps, paths, scopes, types, as_of, pack, info), info
    candidates = recall(service, term, scopes, bool(as_of), mode, info, anchor=True)
    # Only a unique, literal identity or reviewed term can authorize traversal.
    identities = [c for c in candidates if "id" in c["reasons"]]
    exact = [c for c in candidates if c.get("identity_rank", 6) < 4 and "vocabulary" not in c["reasons"]]
    choices = identities or exact or candidates
    if len(choices) != 1:
        info["gap"] = "ambiguous_anchor" if choices else "anchor_not_found"
        info["candidate_ids"] = [c["id"] for c in choices[:10]]
        return [], info
    anchor = choices[0]
    info["anchor"] = anchor["id"]
    info["anchor_reasons"] = anchor["reasons"]
    result = traverse(service, anchor, steps, scopes, types, as_of, info)
    if not result:
        info["gap"] = "path_search_truncated" if info.get("truncated") else "no_matching_path"
    return result, info


def rank_facts(service, hits, pack, predicate, as_of, info):
    """Reuse context visibility, including observation date, supersession and expiry."""
    priorities = (pack or {}).get("retrieval", {}).get("predicate_priority", [])
    info["plan"].append("effective_assertions")
    ranked = []
    if predicate:
        info["predicate"] = predicate
    for hit in hits:
        facts = service._visible_assertions(hit["id"], as_of)
        if predicate:
            facts = [fact for fact in facts if fact["predicate"] == predicate]
            if not facts:
                continue
        if facts:
            tier = max({"A": .2, "B": .1}.get(fact["provenance"]["tier"], .05) for fact in facts)
            hit["score"] += tier + (.1 if any(f["predicate"] in priorities for f in facts) else 0)
            hit["reasons"].append("effective_assertion")
            if predicate:
                hit["evidence_refs"] = [fact["id"] for fact in facts]
        ranked.append(hit)
    if predicate and not ranked:
        info["gap"] = "no_effective_assertion"
    return sorted(ranked, key=lambda item: (-item["score"], item["id"]))
