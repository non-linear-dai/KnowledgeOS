"""Fuse lexical, vocabulary and vector matches inside the permitted concept set."""
import json
import re

from ..semantic import SemanticIndex, tokens, vector
from .planner import expansions

FIELDS = "n.id,n.type,n.label,n.lifecycle,n.source_class"
# lexical, semantic, minimum hash cosine, minimum local model cosine
WEIGHTS = {
    "keyword": (1, 0, 1, 1),
    "vector": (0, 1, .12, .35),
    "hybrid": (.65, .35, .23, .45),
    "hybrid_research": (.45, .55, .14, .35),
    "structured_first": (.85, .15, .33, .55),
    "temporal_graph_first": (.75, .25, .29, .5),
}


def scope(types):
    if types is None:
        return "", []
    if not types:
        return " AND 0", []
    return " AND n.type IN (" + ",".join("?" for _ in types) + ")", sorted(types)


def lexical(db, text, types, historical, *, literal_only=False):
    restriction, args = scope(types)
    indexed = db.fts_enabled and not historical
    body = "f.body" if indexed else ("''" if historical else "n.narrative")
    join = "JOIN node_fts f ON n.id=f.node_id" if indexed else ""
    # FTS unicode61 keeps adjacent Han characters together. Match substrings too.
    sql = f"""SELECT {FIELDS}, CASE WHEN lower(n.id)=? THEN 0 WHEN lower(n.natural_key)=? THEN 1
        WHEN lower(n.label)=? THEN 2 WHEN EXISTS(SELECT 1 FROM json_each(n.aliases_json) WHERE lower(value)=?) THEN 3
        WHEN instr(lower(n.label),?) OR EXISTS(SELECT 1 FROM json_each(n.aliases_json) WHERE instr(lower(value),?)) THEN 4
        ELSE 5 END AS identity_rank FROM node n {join}
        WHERE (identity_rank<5 OR instr(lower({body}),?)) {restriction}
        ORDER BY identity_rank,n.id LIMIT 50"""
    rows = db.execute(sql, [text] * 7 + args)
    tokens = list(dict.fromkeys(re.findall(r"[\w:-]+", text)))[:16]
    if indexed and tokens and not literal_only and len(rows) < 50:
        match = " OR ".join('"' + token + '"' for token in tokens)
        found = {item["id"] for item in rows}
        extra = db.execute(f"""SELECT {FIELDS},bm25(node_fts) AS keyword_score FROM node_fts
            JOIN node n ON n.id=node_fts.node_id WHERE node_fts MATCH ? {restriction}
            ORDER BY keyword_score,n.id LIMIT 50""", [match] + args)
        rows.extend(item for item in extra if item["id"] not in found)
    return rows[:50]


def documents(db, types, historical, keys=None):
    restriction, args = scope(types)
    if keys is not None:
        restriction += " AND n.id IN (" + ",".join("?" for _ in keys) + ")"
        args.extend(keys)
    indexed = db.fts_enabled and not historical
    join = "JOIN node_fts f ON f.node_id=n.id" if indexed else ""
    body = "f.body" if indexed else ("''" if historical else "n.narrative")
    rows = db.execute(f"""SELECT {FIELDS},n.natural_key,n.aliases_json,{body} AS body FROM node n
                          {join} WHERE 1=1 {restriction} ORDER BY n.id""", args)
    texts, nodes = {}, {}
    for row in rows:
        values = [row["label"], row["id"], row.pop("natural_key") or "", *json.loads(row.pop("aliases_json")), row.pop("body")]
        texts[row["id"]] = "\n".join(values)[:4096]
        nodes[row["id"]] = row
    return texts, nodes


def supported_vectors(db, term, semantic, hits, texts, types, historical, threshold):
    # Hash buckets collide. A pure hash hit must share an actual indexed token.
    keys = [row["id"] for row in semantic if row["id"] not in hits and row["vector_score"] >= threshold]
    if not keys:
        return [row for row in semantic if row["id"] in hits]
    if not texts:
        texts, _ = documents(db, types, historical, keys)
    features = {word for word in tokens(term) if len(word) > 1 or len(term) == 1}
    verified = {key for key in keys if not features.isdisjoint(tokens(texts.get(key, "")))}
    return [row for row in semantic if row["id"] in hits or row["id"] in verified]


def recall(service, term, types, historical, mode, info, *, anchor=False):
    from ..maintenance import alerts
    db, models = service.db, service.retrieval_models
    lexical_weight, vector_weight, threshold, model_threshold = WEIGHTS[mode]
    hits = {}

    def add(row, score, reason, **extra):
        if row["type"] in service.registry.retrieval.get("advisory_concepts", []) and row["lifecycle"] != "active":
            return
        key = row["id"]
        if key not in hits:
            hits[key] = {**row, "score": 0., "reasons": []}
        hit = hits[key]
        hit["score"] += score
        hit["reasons"].append(reason)
        hit.update(extra)

    if lexical_weight:
        for rank, row in enumerate(lexical(db, term, types, historical, literal_only=anchor)):
            level = row.get("identity_rank", 6)
            reason = ("id", "key", "label", "alias", "label_phrase", "literal", "fts")[level]
            strength = (10, 9, 8, 7, 2, 1.5, .6 / (rank + 1))[level]
            add(row, strength if level < 4 else lexical_weight * strength, reason)
        if mode != "keyword":
            for text, concept, relaxed in expansions(term, service.registry):
                if concept and types is not None and concept not in types:
                    continue
                if relaxed and anchor:
                    continue
                for row in lexical(db, text, {concept} if concept else types, historical, literal_only=True):
                    strength = (1 if relaxed else 2.5) + (.2 if row["identity_rank"] < 5 else 0)
                    if hits.get(row["id"], {}).get("score", 0) < lexical_weight * strength:
                        hits.pop(row["id"], None)
                        add(row, lexical_weight * strength, "broader_term" if relaxed else "vocabulary", matched_term=text)
    texts = {}
    if vector_weight and not anchor and term:
        if models.embedding or models.reranker or (historical and mode == "vector"):
            texts, nodes = documents(db, types, historical)
        semantic = None
        if models.embedding and texts:
            try:
                similarities = models.similarities(term, texts)
            except Exception:
                info["fallback"].append("local_embedding_unavailable")
            else:
                info["vector_model"] = "local_sentence_transformer"
                threshold = model_threshold
                semantic = [{**nodes[key], "vector_score": score} for key, score in similarities.items()]
        if semantic is None:
            # Current vectors contain live attributes and assertions.
            if historical and mode == "vector":
                query_vector = vector(term)
                semantic = [{**nodes[key], "vector_score": sum(x*y for x, y in zip(query_vector, vector(text)))}
                            for key, text in texts.items()]
            else:
                semantic = [] if historical else SemanticIndex(db).search(term, types=types)
            semantic = supported_vectors(db, term, semantic, hits, texts, types, historical, threshold)
        for row in semantic:
            score = row["vector_score"]
            if score >= threshold or row["id"] in hits:
                add(row, vector_weight * score, "semantic", vector_score=score)
                info["vector"] = True
    if hits and db.first("SELECT 1 FROM review_item WHERE status='open' AND kind='extraction_fact_at_risk' LIMIT 1"):
        for item in hits.values():
            if warnings := alerts(service, item["id"]):
                item["evidence_alerts"] = warnings
                item["score"] *= .95
                item["reasons"].append("review_required")

    def ordered():
        return sorted(hits.values(), key=lambda item: (-item["score"], item["id"]))[:50]

    if models.reranker and texts and hits and mode not in ("keyword", "vector"):
        candidates = [item for item in ordered()[:20] if item["id"] in texts and item.get("identity_rank", 6) >= 4]
        if candidates:
            try:
                scores = models.relevance(term, [texts[item["id"]] for item in candidates])
            except Exception:
                info["fallback"].append("local_reranker_unavailable")
            else:
                info["plan"].append("local_reranker")
                for rank, (_, item) in enumerate(sorted(zip(scores, candidates), key=lambda pair: -pair[0])):
                    item["score"] += .8 / (rank + 1)
                    item["reasons"].append("local_reranker")
    return ordered()
