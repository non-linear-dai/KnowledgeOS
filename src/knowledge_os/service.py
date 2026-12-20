"""Domain independent KnowledgeOS application service."""
from __future__ import annotations

import hashlib
import json
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path

from . import __contract_version__, __version__
from .compiler import Compiler, card_assertion, decode_assertion
from .core import Config, ConflictError, NotFoundError, Registry, ValidationError, digest, frontmatter, json_text, utcnow
from .models import ModelEngine
from .storage import Audit, Database, Ledger
from .governance import ChangePlan
from .semantic import SemanticIndex, MODEL_ID


def envelope(data, *, source=None, temporal=None, quality=None, conflicts=None, gaps=None, traces=None):
    return {"data": data, "source_status": source or {}, "temporal_status": temporal or {},
            "quality_status": quality or {}, "conflicts": conflicts or [], "knowledge_gaps": gaps or [], "trace_refs": traces or []}


class Service:
    def __init__(self, config: Config | None = None):
        self.config = config or Config()
        self.registry = Registry(self.config)
        self.db = Database(self.config)
        self.ledger = Ledger(self.config)
        self.audit = Audit(self.db, self.ledger)
        self.audit.flush()
        self.models = ModelEngine(self.registry, self.db, self.audit)
        from .agent import AgentService
        from .participants import Participants
        self.agent = AgentService(self)
        self.participants = Participants(self.db)

    def close(self):
        self.db.close()
        self.ledger.close()

    def refresh_registry(self):
        if self.registry.source_fingerprint() != self.registry.fingerprint:
            self.registry.reload()

    def compile(self, rebuild=False):
        result = Compiler(self.config, self.registry, self.db, self.ledger).compile(rebuild=rebuild)
        self._record_model_revisions()
        self._record_semantic_revision()
        return result

    def _record_semantic_revision(self):
        from .semantic_contract import SemanticContract
        definition = SemanticContract(self.registry).intermediate()
        identifier = digest([self.registry.fingerprint, definition])
        with self.db.transaction():
            inserted = self.db.write("INSERT OR IGNORE INTO durable.semantic_revision(id,registry_fingerprint,contract_version,definition_json,recorded_at) VALUES(?,?,?,?,?)",
                                     (identifier, self.registry.fingerprint, __contract_version__, json_text(definition), utcnow()))
            if inserted:
                self.audit.stage(event_type="semantic_revision_recorded", actor="compiler", target_id=identifier,
                                 after_hash=identifier, reason="compiled semantic application profile snapshot",
                                 payload={"contract_version": __contract_version__, "registry_fingerprint": self.registry.fingerprint})
        self.audit.flush()

    def semantics(self):
        self.refresh_registry()
        from .semantic_contract import SemanticContract
        return envelope({**SemanticContract(self.registry).summary(), "application_version": __version__})

    def semantic_export(self, format="turtle", scope="control", id=None):
        self.refresh_registry()
        from .semantic_contract import SemanticContract
        contract = SemanticContract(self.registry)
        if scope == "control":
            return envelope(contract.export(format))
        if scope != "provenance":
            raise ValidationError("semantic export scope must be control or provenance")
        return envelope(contract.export_provenance(self, format, id))

    def semantic_validate(self, *, document):
        if not isinstance(document, dict):
            raise ValidationError("document must be a canonical object")
        assertions = document.get("knowledge", {}).get("assertions", [])
        Compiler(self.config, self.registry, self.db, self.ledger).validate(Path("candidate"), document, assertions)
        from .semantic_contract import SemanticContract
        return envelope(SemanticContract(self.registry).validate_document(document, assertions), quality={"native_checks_passed": True, "write_performed": False})

    def semantic_evaluate(self):
        from .semantic_workbench import SemanticWorkbench
        return envelope(SemanticWorkbench(self).evaluate())

    def semantic_impact(self, **arguments):
        from .semantic_workbench import SemanticWorkbench
        return envelope(SemanticWorkbench(self).impact(**arguments))

    def ontology_request(self, **arguments):
        from .semantic_workbench import SemanticWorkbench
        return envelope(SemanticWorkbench(self).prepare(**arguments))

    def ontology_preview(self, **arguments):
        from .semantic_workbench import SemanticWorkbench
        return envelope(SemanticWorkbench(self).finalize(**arguments))

    def ontology_propose(self, **arguments):
        from .semantic_workbench import SemanticWorkbench
        return SemanticWorkbench(self).propose(**arguments)

    def vocabulary_propose(self, **arguments):
        from .semantic_workbench import SemanticWorkbench
        return SemanticWorkbench(self).vocabulary_propose(**arguments)

    def authoring_tasks(self):
        from .authoring import Authoring
        return envelope(Authoring(self).tasks())

    def authoring_context(self, *, task, input=None, include=("instructions",)):
        from .authoring import Authoring
        return envelope(Authoring(self).context(task, input, include), quality={"write_performed": False, "model_calls": 0})

    def authoring_check(self, *, task, draft, input=None):
        from .authoring import Authoring
        return envelope(Authoring(self).check(task, draft, input), quality={"preview_only": True, "write_performed": False})

    def authoring_feedback(self):
        from .authoring import Authoring
        return envelope(Authoring(self).feedback(), quality={"write_performed": False})

    def semantic_history(self):
        rows = self.db.execute("SELECT * FROM durable.semantic_revision ORDER BY recorded_at DESC,id DESC LIMIT 50")
        return envelope([{**r, "definition": json.loads(r["definition_json"])} for r in rows])

    def _record_model_revisions(self):
        with self.db.transaction():
            for model in self.registry.models.values():
                definition = {key: value for key, value in model.items() if not key.startswith("_")}
                identifier = digest(definition)
                path = Path(model["_path"]).relative_to(self.config.root).as_posix()
                inserted = self.db.write("INSERT OR IGNORE INTO durable.model_revision(id,model_id,version,definition_json,recorded_at,source_path) VALUES(?,?,?,?,?,?)",
                                         (identifier, model["id"], model["version"], json_text(definition), utcnow(), path))
                if inserted:
                    self.audit.stage(event_type="model_revision_recorded", actor="compiler", target_id=model["id"],
                                     source_ref=path, after_hash=identifier, reason="compiled control definition snapshot",
                                     payload={"version": model["version"], "definition_hash": identifier})
        self.audit.flush()

    def model_history(self, model_id):
        if model_id not in self.registry.models and not self.db.first("SELECT 1 FROM durable.model_revision WHERE model_id=?", (model_id,)):
            raise NotFoundError(f"model not found: {model_id}")
        rows = self.db.execute("SELECT * FROM durable.model_revision WHERE model_id=? ORDER BY recorded_at DESC,id DESC", (model_id,))
        return envelope([{"id": row["id"], "model_id": row["model_id"], "version": row["version"],
                          "definition": json.loads(row["definition_json"]), "recorded_at": row["recorded_at"],
                          "source_path": row["source_path"]} for row in rows])

    def resolve(self, query, scope=None):
        needle = str(query).strip()
        rows = self.db.execute("""SELECT id,type,natural_key,label,aliases_json,lifecycle,source_class FROM node
          WHERE id=? OR natural_key=? OR lower(label)=lower(?) OR instr(lower(label),lower(?)) OR EXISTS (SELECT 1 FROM json_each(aliases_json) WHERE instr(lower(value),lower(?)))
          ORDER BY CASE WHEN id=? THEN 0 WHEN natural_key=? THEN 1 WHEN lower(label)=lower(?) THEN 2 ELSE 3 END,label LIMIT 20""",
          (needle, needle, needle, needle, needle, needle, needle, needle))
        return envelope([{**{k: v for k, v in row.items() if k != "aliases_json"}, "aliases": json.loads(row["aliases_json"])}
                         for row in rows if not scope or row["type"] == scope])

    def get(self, identifier, include_history=False):
        self._refresh_temperatures(identifier)
        card = self.db.first("SELECT card_json,updated_at FROM entity_card WHERE node_id=?", (identifier,))
        if not card:
            raise NotFoundError(f"node not found: {identifier}")
        data = json.loads(card["card_json"])
        data["current_assertions"] = [card_assertion(row) for row in self.db.execute(
            "SELECT * FROM assertion WHERE node_id=? AND temperature='hot' AND status='confirmed' ORDER BY predicate,id", (identifier,))]
        from .maintenance import alerts, attribute_evidence
        data["evidence_alerts"] = alerts(self, identifier)
        if data["evidence_alerts"]:
            data["knowledge_gaps"].append("evidence_review_required")
        if refs := attribute_evidence(self, identifier):
            data["attribute_evidence"] = refs
        data["card_updated_at"] = card["updated_at"]
        if include_history:
            data["history"] = self.history(identifier)["data"]
        return envelope(data, gaps=data.get("knowledge_gaps", []))

    def instances(self, query="", **filters):
        from .instances import InstanceDirectory
        return envelope(InstanceDirectory(self).list(query, **filters))

    def instance_get(self, key):
        from .instances import InstanceDirectory
        return envelope(InstanceDirectory(self).get(key))

    def query(self, template, params=None):
        params = params or {}
        if template == "nodes_by_type":
            data = self.db.execute("SELECT id,type,label,lifecycle,source_class FROM node WHERE type=? ORDER BY label", (params["type"],))
        elif template == "current_assertions":
            identifier = params["node_id"]
            self._refresh_temperatures(identifier)
            data = [decode_assertion(row) for row in self.db.execute("SELECT * FROM assertion WHERE node_id=? AND temperature='hot' AND status='confirmed' ORDER BY COALESCE(valid_from,observed_at,'') DESC,id", (identifier,))]
        elif template == "review_queue":
            data = self.review(params.get("priority"), params.get("limit", 100))["data"]
        else:
            raise ValidationError(f"unknown query template: {template}")
        return envelope(data)

    @staticmethod
    def _instant(value):
        try:
            return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        except ValueError as exc:
            raise ValidationError(f"invalid timestamp: {value}") from exc

    def neighbors(self, identifier, relation_types=None, depth=1, as_of=None, recorded_as_of=None):
        as_of = as_of or recorded_as_of or utcnow()
        instant = self._instant(as_of)
        types = relation_types or []
        if isinstance(types, str):
            types = types.split(",")
        if recorded_as_of:
            snapshots = self._snapshots_at(recorded_as_of)
            historical_edges = {}
            for snapshot in snapshots.values():
                for row in snapshot.get("edge_history", []):
                    if types and row["predicate"] not in types:
                        continue
                    if row.get("valid_from") and self._instant(row["valid_from"]) > instant:
                        continue
                    if row.get("valid_to") and self._instant(row["valid_to"]) <= instant:
                        continue
                    key = (row["src"], row["predicate"], row["dst"], row.get("rel_id", ""), row.get("valid_from", ""))
                    historical_edges[key] = row
            visited, frontier, found = {identifier: 0}, [identifier], {}
            for level in range(min(max(int(depth), 1), 5)):
                next_frontier = []
                for row in historical_edges.values():
                    if row["src"] not in frontier and row["dst"] not in frontier:
                        continue
                    key = (row["src"], row["predicate"], row["dst"], row.get("rel_id", ""), row.get("valid_from", ""))
                    found[key] = row
                    for other in (row["src"], row["dst"]):
                        if other not in visited:
                            visited[other] = level + 1
                            next_frontier.append(other)
                frontier = next_frontier
            nodes = [{"id": node_id, "label": snapshots.get(node_id, {}).get("label"),
                      "type": snapshots.get(node_id, {}).get("type"), "distance": distance,
                      "missing": node_id not in snapshots} for node_id, distance in visited.items()]
            return envelope({"nodes": nodes, "edges": list(found.values()), "as_of": as_of, "recorded_as_of": recorded_as_of})
        visited, frontier, edges = {identifier: 0}, [identifier], {}
        for level in range(min(max(int(depth), 1), 5)):
            next_frontier = []
            for node_id in frontier:
                for row in self.db.execute("SELECT * FROM edge WHERE src=? OR dst=?", (node_id, node_id)):
                    if types and row["predicate"] not in types:
                        continue
                    if row["valid_from"] and self._instant(row["valid_from"]) > instant:
                        continue
                    if row["valid_to"] and self._instant(row["valid_to"]) <= instant:
                        continue
                    key = (row["src"], row["predicate"], row["dst"], row["rel_id"], row["valid_from"])
                    edges[key] = row
                    other = row["dst"] if row["src"] == node_id else row["src"]
                    if other not in visited:
                        visited[other] = level + 1
                        next_frontier.append(other)
            frontier = next_frontier
            if not frontier:
                break
        nodes = []
        for node_id, distance in visited.items():
            row = self.db.first("SELECT id,type,label,lifecycle FROM node WHERE id=?", (node_id,))
            nodes.append({**row, "distance": distance} if row else {"id": node_id, "distance": distance, "missing": True})
        return envelope({"nodes": nodes, "edges": list(edges.values()), "as_of": as_of})

    def history(self, identifier, predicate=None, range=None):
        sql, binds = "SELECT * FROM assertion WHERE node_id=?", [identifier]
        if predicate:
            sql += " AND predicate=?"
            binds.append(predicate)
        if range and range[0]:
            sql += " AND COALESCE(observed_at,valid_from,'')>=?"
            binds.append(range[0])
        if range and len(range) > 1 and range[1]:
            sql += " AND COALESCE(observed_at,valid_from,'')<=?"
            binds.append(range[1])
        sql += " ORDER BY COALESCE(valid_from,observed_at,'') DESC,id"
        events = self.ledger.events(target_id=identifier)
        node = self.db.first("SELECT source_path FROM node WHERE id=?", (identifier,))
        if node and node["source_path"]:
            events.extend(self.ledger.events(target_id=node["source_path"]))
            events = list({item["event_id"]: item for item in events}.values())
            events.sort(key=lambda item: -item["sequence"])
        return envelope({"assertions": [decode_assertion(row) for row in self.db.execute(sql, binds)], "events": events[:100]})

    def search(self, query, filters=None, mode="hybrid"):
        if mode not in ("keyword", "vector", "hybrid", "hybrid_research", "structured_first", "temporal_graph_first"):
            raise ValidationError(f"unsupported search mode: {mode}")
        self._refresh_temperatures()
        filters = filters or {}
        typ = filters.get("type")
        term = str(query).strip()
        rows = []
        if self.db.fts_enabled and term:
            tokens = re.findall(r"[\w:-]+", term, re.UNICODE)
            if tokens:
                match = " OR ".join('"' + token.replace('"', '""') + '"' for token in tokens)
                try:
                    sql = "SELECT n.id,n.type,n.label,n.lifecycle,n.source_class,bm25(node_fts) AS keyword_score FROM node_fts JOIN node n ON n.id=node_fts.node_id WHERE node_fts MATCH ?"
                    binds = [match]
                    if typ:
                        sql += " AND n.type=?"
                        binds.append(typ)
                    rows = self.db.execute(sql + " ORDER BY keyword_score LIMIT 50", binds)
                except Exception:
                    rows = []
        if not rows:
            sql = "SELECT id,type,label,lifecycle,source_class FROM node WHERE (instr(lower(label),lower(?)) OR instr(lower(narrative),lower(?)))"
            binds = [term, term]
            if typ:
                sql += " AND type=?"
                binds.append(typ)
            rows = self.db.execute(sql + " ORDER BY label LIMIT 50", binds)
        exact = set()
        if term:
            # unicode61 groups adjacent Han characters. Include literal substring
            # matches in the same policy-filtered projection before rank fusion.
            body = "f.body" if self.db.fts_enabled else "n.narrative"
            join = "JOIN node_fts f ON n.id=f.node_id" if self.db.fts_enabled else ""
            literal = self.db.execute(f"""SELECT n.id,n.type,n.label,n.lifecycle,n.source_class,
                CASE WHEN lower(n.id)=lower(?) THEN 0 WHEN lower(n.natural_key)=lower(?) THEN 1
                WHEN lower(n.label)=lower(?) THEN 2
                WHEN EXISTS(SELECT 1 FROM json_each(n.aliases_json) WHERE lower(value)=lower(?)) THEN 3
                ELSE 4 END AS identity_rank FROM node n {join}
                WHERE (? IS NULL OR n.type=?) AND (identity_rank<4 OR instr(lower(n.label),lower(?))
                OR instr(lower({body}),lower(?))) ORDER BY identity_rank,n.label,n.id LIMIT 50""",
                (term, term, term, term, typ, typ, term, term))
            exact = {r["id"] for r in literal}
            rows = (literal + [r for r in rows if r["id"] not in exact])[:50]
        semantic = [] if mode == "keyword" or not term else SemanticIndex(self.db).search(term, typ)
        if mode == "vector":
            result = semantic
        elif mode == "keyword":
            result = rows
        else:
            combined = {row["id"]: {**row, "score": 0.55 / (index + 1)} for index, row in enumerate(rows)}
            for index, row in enumerate(semantic):
                current = combined.get(row["id"], {})
                combined[row["id"]] = {**current, **row, "score": current.get("score", 0.0) + 0.45 / (index + 1)}
            for key in exact:
                combined[key]["score"] += 1 + (4 - combined[key]["identity_rank"])
            result = sorted(combined.values(), key=lambda row: -row["score"])[:50]
        plans = {"keyword": ["fts_or_label"], "vector": ["deterministic_embedding"],
                 "structured_first": ["structured_identity", "fts", "deterministic_embedding"],
                 "temporal_graph_first": ["temporal_filter", "graph_context", "fts", "deterministic_embedding"]}
        from .maintenance import alerts
        if self.db.first("SELECT 1 FROM review_item WHERE status='open' AND kind='extraction_fact_at_risk' LIMIT 1"):
            for item in result:
                if warnings := alerts(self, item["id"]):
                    item["evidence_alerts"] = warnings
        return envelope(result, source={"mode": mode, "fts": self.db.fts_enabled, "vector": bool(semantic),
                                        "vector_model": MODEL_ID, "plan": plans.get(mode, ["fts", "deterministic_embedding", "rank_fusion"])})

    def explain(self, target, field_or_assertion=None):
        row = self.db.first("SELECT * FROM assertion WHERE id=?", (field_or_assertion or target,))
        if row:
            data = decode_assertion(row)
            data["ledger_events"] = self.ledger.events(target_id=row["id"], limit=50)
            return envelope(data, traces=data["provenance"]["source_refs"])
        node = self.db.first("SELECT * FROM node WHERE id=?", (target,))
        if not node:
            raise NotFoundError(f"target not found: {target}")
        node["attrs"] = json.loads(node["attrs_json"])
        node["ledger_events"] = self.ledger.events(target_id=target, limit=50)
        return envelope(node, source={key: node[key] for key in ("source_class", "source_path", "source_hash")})

    def calculate(self, model_id, inputs, scenario="default"):
        result = self.models.calculate(model_id, inputs, scenario)
        return envelope(result, traces=[result["run_id"]])

    def preview_model(self, model, inputs):
        from .model_contract import validate_model
        if not isinstance(model, dict):
            raise ValidationError("model definition must be an object")
        validate_model(model, self.registry.predicates, self.registry.ontology, self.registry.units)
        return envelope(self.models.preview(model, inputs), quality={"preview_only": True})

    def _effective_assertion(self, node_id, predicate, as_of, *, rate_type=None):
        instant = self._instant(as_of)
        if instant.tzinfo is None:
            raise ValidationError("as_of requires a timezone offset")
        candidates = []
        for row in self.db.execute("SELECT * FROM assertion WHERE node_id=? AND predicate=? AND status='confirmed'",
                                   (node_id, predicate)):
            if row["observed_at"] and self._instant(row["observed_at"]) > instant:
                continue
            if row["valid_from"] and self._instant(row["valid_from"]) > instant:
                continue
            if row["valid_to"] and self._instant(row["valid_to"]) <= instant:
                continue
            if rate_type and json.loads(row["qualifiers_json"]).get("rate_type") != rate_type:
                continue
            candidates.append(row)
        if not candidates:
            raise ValidationError(f"no confirmed {predicate} assertion for {node_id} at {as_of}")
        floor = datetime.min.replace(tzinfo=timezone.utc)
        ranking = lambda row: (self._instant(row["valid_from"]) if row["valid_from"] else floor,
                               self._instant(row["observed_at"]) if row["observed_at"] else floor)
        candidates.sort(key=ranking, reverse=True)
        if len(candidates) > 1 and ranking(candidates[0]) == ranking(candidates[1]):
            raise ConflictError(f"ambiguous {predicate} assertions for {node_id} at {as_of}")
        return candidates[0]

    @staticmethod
    def _assertion_ref(row):
        return {"assertion_id": row["id"], "source_refs": json.loads(row["source_refs_json"]),
                "evidence_refs": json.loads(row["evidence_refs_json"]), "source_hash": row["source_hash"],
                "observed_at": row["observed_at"], "valid_from": row["valid_from"], "valid_to": row["valid_to"]}

    def calculate_for_entity(self, model_id, node_id, *, as_of=None, scenario="default"):
        model = self.registry.models.get(model_id)
        if not model or not model.get("applies_to"):
            raise ValidationError(f"model {model_id} has no entity input bindings")
        node = self.db.first("SELECT id,type FROM node WHERE id=?", (node_id,))
        if not node or node["type"] != model["applies_to"]:
            raise ValidationError(f"model {model_id} requires a {model['applies_to']} entity")
        as_of = as_of or utcnow()
        inputs, refs = {}, {}
        for definition in model["inputs"]:
            row = self._effective_assertion(node_id, definition["predicate"], as_of)
            inputs[definition["id"]] = json.loads(row["value_json"])
            refs[definition["id"]] = self._assertion_ref(row)
        result = self.models.calculate(model_id, inputs, scenario, input_refs=refs)
        return envelope(result, temporal={"as_of": as_of}, traces=[result["run_id"]])

    def convert_currency(self, amount, quote_node_id, *, as_of, rate_type="mid"):
        from .fx import validate_exchange_rate
        from .models import decimal
        if not isinstance(amount, dict) or not isinstance(amount.get("unit"), str) or not re.fullmatch(r"[A-Z]{3}", amount["unit"]):
            raise ValidationError("amount requires a three-letter currency unit")
        decimal(amount.get("literal"))
        node = self.db.first("SELECT id,type FROM node WHERE id=?", (quote_node_id,))
        if not node or node["type"] != "exchange_quote":
            raise ValidationError("quote_node_id must identify an exchange_quote")
        row = self._effective_assertion(quote_node_id, "exchange_rate", as_of, rate_type=rate_type)
        if not str(row["source_path"]).startswith("connector:"):
            raise ValidationError("exchange quote must originate from a connector")
        value, qualifiers = json.loads(row["value_json"]), json.loads(row["qualifiers_json"])
        validate_exchange_rate({"value": value, "qualifiers": qualifiers}, self.registry.currencies)
        freshness_days = self.registry.freshness_days("exchange_rate")
        if freshness_days is not None and row["observed_at"] and (self._instant(as_of) - self._instant(row["observed_at"])).total_seconds() > freshness_days * 86400:
            raise ValidationError("exchange quote is stale at the requested time")
        if amount["unit"] != qualifiers["base_currency"]:
            raise ValidationError("amount currency does not match quote base_currency")
        result = self.models.calculate("fx_conversion", {"amount": amount, "rate": value["literal"]},
                                       scenario=f"{quote_node_id}:{rate_type}:{as_of}",
                                       input_refs={"rate": self._assertion_ref(row)},
                                       output_currency=qualifiers["quote_currency"], governed=True)
        return envelope(result, temporal={"as_of": as_of}, traces=[result["run_id"]])

    def context(self, identifier, *, domain, max_items=25, as_of=None, recorded_as_of=None):
        pack = self.registry.domain(domain)
        snapshot = self._snapshots_at(recorded_as_of).get(identifier) if recorded_as_of else None
        card = (snapshot or {"id": identifier, "knowledge_gaps": ["no_recorded_snapshot"]}) if recorded_as_of else self.get(identifier)["data"]
        if as_of and not recorded_as_of:
            historical = self._snapshots_at(as_of).get(identifier)
            card = {**card, "attrs": historical.get("attrs", {}) if historical else {}}
            if not historical:
                card["knowledge_gaps"] = list(dict.fromkeys(card.get("knowledge_gaps", []) + ["historical_attributes_unavailable"]))
        retrieval = pack.get("retrieval", {})
        relations = self.neighbors(identifier, retrieval.get("relation_types"), retrieval.get("depth", 1), as_of, recorded_as_of)["data"]
        if recorded_as_of:
            instant = self._instant(as_of or recorded_as_of)
            rows = [row for row in (snapshot or {}).get("assertion_history", [])
                    if row["status"] in ("confirmed", "superseded", "stale") and all(
                        not row.get(key) or (self._instant(row[key]) <= instant if key != "valid_to" else self._instant(row[key]) > instant)
                        for key in ("observed_at", "valid_from", "valid_to"))]
        elif as_of:
            instant = self._instant(as_of)
            rows = [row for row in self.db.execute("SELECT * FROM assertion WHERE node_id=? AND status IN ('confirmed','superseded','stale')", (identifier,))
                    if all(not row[key] or (self._instant(row[key]) <= instant if key != "valid_to" else self._instant(row[key]) > instant)
                           for key in ("observed_at", "valid_from", "valid_to"))]
        else:
            rows = self.db.execute("SELECT * FROM assertion WHERE node_id=? AND status='confirmed' AND temperature='hot'", (identifier,))
        assertions = [decode_assertion(row) for row in rows]
        superseded = {item["supersedes"] for item in assertions if item.get("supersedes")}
        assertions = [item for item in assertions if item["id"] not in superseded]
        priorities = retrieval.get("predicate_priority", [])
        assertions.sort(key=lambda item: priorities.index(item["predicate"]) if item["predicate"] in priorities else len(priorities))
        assertions = assertions[:min(max(int(max_items), 1), 100)]
        tiers = {}
        for item in assertions:
            tier = item["provenance"]["tier"]
            tiers[tier] = tiers.get(tier, 0) + 1
        steps = [{"dimension": "C", "action": "resolve", "result": identifier},
                 {"dimension": "R", "action": "traverse", "result": len(relations["edges"])},
                 {"dimension": "L", "action": "select_logic", "result": pack.get("required_models", [])},
                 {"dimension": "T", "action": "filter", "result": as_of or "current"},
                 {"dimension": "P", "action": "verify", "result": {"tiers": tiers, "checked": len(assertions)}}]
        gaps = card.get("knowledge_gaps", [])
        return envelope({"domain": domain, "workflow": pack.get("workflow", []), "steps": steps,
                         "retrieval_profile": self.registry.retrieval_profiles.get(domain, {}), "entity_card": card,
                         "assertions": assertions, "relations": relations},
                        temporal={"as_of": as_of or "current", "recorded_as_of": recorded_as_of,
                                  "assertion_projection": "historical" if as_of or recorded_as_of else "current"}, gaps=gaps)

    def _snapshots_at(self, recorded_as_of):
        if not recorded_as_of:
            return {}
        timestamp = self._instant(recorded_as_of).astimezone(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")
        rows = self.db.execute("SELECT node_id,recorded_at,snapshot_json FROM entity_snapshot WHERE recorded_at<=? ORDER BY node_id,recorded_at DESC", (timestamp,))
        snapshots = {}
        for row in rows:
            snapshots.setdefault(row["node_id"], json.loads(row["snapshot_json"]))
        return snapshots

    def review(self, priority=None, limit=100):
        budget = self.registry.policies.get("maintenance", {}).get("budgets", {})
        limit = min(max(int(limit), 1), 1000, int(budget.get("daily_review_items", 1000)), int(budget.get("weekly_review_items", 1000)))
        sql = "SELECT * FROM review_item WHERE status='open'"
        binds = []
        if priority:
            sql += " AND priority=?"
            binds.append(priority)
        sql += " ORDER BY CASE priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 ELSE 3 END,severity DESC,created_at LIMIT ?"
        binds.append(limit)
        return envelope([{**{k: v for k, v in row.items() if k != "details_json"}, "details": json.loads(row["details_json"])}
                         for row in self.db.execute(sql, binds)])

    def changesets(self, status=None, limit=100):
        sql, binds = "SELECT * FROM changeset", []
        if status:
            sql += " WHERE status=?"
            binds.append(status)
        sql += " ORDER BY created_at DESC LIMIT ?"
        binds.append(min(max(int(limit), 1), 500))
        data = []
        for row in self.db.execute(sql, binds):
            data.append({**{k: v for k, v in row.items() if k not in ("patch_json", "operations_json", "publication_json")},
                         "patch": json.loads(row["patch_json"]), "operations": json.loads(row["operations_json"] or "[]"),
                         "publication": json.loads(row["publication_json"]) if row["publication_json"] else None,
                         "proposal_metadata": json.loads(row["proposal_metadata_json"]) if row.get("proposal_metadata_json") else None})
        return envelope(data)

    PUBLIC_EVENTS = ("agent_proposal", "changeset_approved", "changeset_rejected", "changeset_changes_requested",
                     "changeset_source_applied", "changeset_published", "extraction_source_registered", "extraction_v2_submission",
                     "git_publication", "semantic_revision_recorded", "model_revision_recorded")

    def events(self, after=0, limit=100):
        """Governance and publication events after a cursor; payloads stay in the ledger."""
        try:
            after, limit = int(after or 0), min(max(int(limit or 100), 1), 500)
        except (TypeError, ValueError):
            raise ValidationError("after and limit must be integers")
        if after < 0:
            raise ValidationError("after must be ≥ 0")
        rows, head = self.ledger.since(after, event_types=self.PUBLIC_EVENTS, limit=limit)
        events = [{"sequence": row["sequence"], "type": row["event_type"], "actor": row["actor"], "target_id": row["target_id"],
                   "source_ref": row["source_ref"], "reason": row["reason"], "timestamp": row["timestamp"]} for row in rows]
        has_more = len(events) == limit
        # Without more public events everything up to the ledger head has been scanned.
        return envelope({"events": events, "cursor": events[-1]["sequence"] if has_more else head, "has_more": has_more})

    def annotate_changesets(self, items, principal_id):
        """Add actor identity and the review governance that applies to this reviewer."""
        cache = {}
        def who(identifier):
            if identifier not in cache:
                found = self.participants.get(identifier)
                cache[identifier] = {"kind": found["kind"] if found else None, "label": found["label"] if found else identifier,
                                     "owner": found["owner"] if found else None, "accountable": self.participants.accountable(identifier),
                                     "host": found["host"] if found else None, "model": found["model"] if found else None}
            return cache[identifier]
        for item in items:
            item["actor_info"] = who(item["actor"])
            if item["status"] in ("proposed", "review_required"):
                item["governance"] = self.participants.review_decision(principal_id, item["actor"], item["risk"])
        return items

    def inbox(self, principal_id):
        """Pending ChangeSets for one reviewer: what they may approve first, highest risk first."""
        rows = []
        for status in ("review_required", "proposed"):
            rows.extend(self.changesets(status, 500)["data"])
        items = self.annotate_changesets(rows, principal_id)
        order = {"high": 0, "normal": 1, "low": 2}
        items.sort(key=lambda item: (not item["governance"]["allowed"], order.get(item["risk"], 3), item["created_at"]))
        mine = [item for item in items if self.participants.accountable(item["actor"]) == self.participants.accountable(principal_id)]
        def summary(item):
            # Keep the queue light: the patch kind is enough to categorize; details open in change review.
            patch = item["patch"]
            return {**{key: value for key, value in item.items() if key not in ("patch", "operations", "expected_json")},
                    "patch": {"op": patch.get("op")} if isinstance(patch, dict) else {}, "operation_count": len(item["operations"])}
        from .maintenance import count_tasks
        return envelope({"items": [summary(item) for item in items], "maintenance_count": count_tasks(self),
                         "counts": {"total": len(items), "can_approve": sum(1 for item in items if item["governance"]["allowed"]),
                                    "from_my_agents_or_me": len(mine)},
                         "policy": self.participants.policy()})

    def propose(self, *, actor, target_source, patch, reason, risk="normal", title=None, operations=None,
                base_revision=None, idempotency_key=None, extraction=None, proposal_metadata=None):
        if risk not in ("low", "normal", "high"):
            raise ValidationError("risk must be low, normal, or high")
        if not str(actor).strip() or not str(reason).strip():
            raise ValidationError("actor and reason are required")
        if isinstance(patch, dict) and patch.get("op") in ("template_package", "logic_asset"):
            if patch["op"] == "template_package":
                patch = {**patch, "actor": actor}
            risk = "high"
        operations = operations or []
        if any((operation.get("targetKind") or operation.get("target_kind")) in ("schema", "model", "unit", "currency", "business_constraint", "business_rule") for operation in operations) or any(
            path.strip().startswith(("control/schemas/", "control/models/", "control/units/", "control/currencies/", "control/constraints/business/", "control/rules/business/", "control/vocabularies/", "control/semantics/", "control/extraction/")) for path in target_source.split(",")
        ):
            risk = "high"
        plan = ChangePlan(self)
        identifier, now = str(uuid.uuid4()), utcnow()
        status = "proposed" if risk == "low" else "review_required"
        with self.db.transaction():
            existing = self.db.first("SELECT * FROM changeset WHERE actor=? AND request_key=?", (actor, idempotency_key)) if idempotency_key else None
            if existing:
                if any((existing["patch_json"] != json_text(patch), existing["operations_json"] != json_text(operations),
                        existing["target_source"] != target_source, existing["risk"] != risk, existing["reason"] != reason,
                        existing["extraction_json"] != (json_text(extraction) if extraction else None),
                        existing["proposal_metadata_json"] != (json_text(proposal_metadata) if proposal_metadata else None))):
                    raise ConflictError("idempotency key was already used with different content")
                return envelope({"id": existing["id"], "status": existing["status"], "target_source": target_source,
                                 "base_revision": existing["base_revision"]})
            revision = plan.revision(target_source)
            if base_revision and base_revision not in (revision, self.registry.fingerprint):
                raise ConflictError("proposal baseline has changed; refresh and merge your draft")
            expected = plan.expectation(target_source, patch, operations)
            # Check after the idempotency lookup so retries can retrieve existing
            # ChangeSets. Both the generic and extraction-specific APIs come here.
            if (isinstance(patch, dict) and patch.get("op") == "extraction_asset"
                    and (actor.startswith("agent:") or self.participants.kind(actor) == "agent")):
                from .extraction_v2 import ExtractionV2
                preview = ExtractionV2(self).asset_preview(patch["kind"], patch["document"], replay=True)
                if not preview["valid"] or preview["replay"]["status"] == "review":
                    raise ValidationError("自动提案未通过配置检查或历史回放，请修正后重试")
            if plan.revision(target_source) != revision:
                raise ConflictError("source changed while preparing proposal")
            self.db.write("""INSERT INTO changeset(id,actor,title,target_source,risk,status,patch_json,operations_json,reason,created_at,base_revision,expected_json,request_key,extraction_json,proposal_metadata_json)
              VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
              (identifier, actor, title, target_source, risk, status, json_text(patch), json_text(operations), reason, now,
               revision, json_text(expected), idempotency_key, json_text(extraction) if extraction else None, json_text(proposal_metadata) if proposal_metadata else None))
            self.audit.stage(event_type="agent_proposal", actor=actor, target_id=identifier, source_ref=target_source,
                             before_hash=revision, reason=reason,
                             payload={"actor": actor, "risk": risk, "patch": patch, "operations": operations,
                                      "expected": expected, "title": title, "base_revision": revision, "proposal_metadata": proposal_metadata})
        self.audit.flush()
        return envelope({"id": identifier, "status": status, "target_source": target_source, "base_revision": revision})

    def review_changeset(self, *, id, reviewer, decision, note=None):
        if decision not in ("approved", "rejected", "changes_requested"):
            raise ValidationError("decision must be approved, rejected, or changes_requested")
        with self.db.transaction():
            row = self.db.first("SELECT * FROM changeset WHERE id=?", (id,))
            if not row:
                raise NotFoundError(f"changeset not found: {id}")
            if row["status"] not in ("proposed", "review_required"):
                raise ValidationError(f"changeset in {row['status']} cannot be reviewed")
            if decision == "approved" and not row["expected_json"]:
                raise ValidationError("approval requires a verifiable patch")
            governed = self.participants.review_decision(reviewer, row["actor"], row["risk"]) if decision == "approved" else {"allowed": True, "self_review": False}
            if not governed["allowed"]:
                raise ValidationError(governed["reason"])
            review_note = str(note or "").strip() or f"governance decision: {decision}"
            if governed["self_review"]:
                review_note = f"［个人模式自审］{review_note}"
            updated = self.db.write("UPDATE changeset SET status=?,reviewed_by=?,reviewed_at=?,review_note=?,lock_version=lock_version+1 WHERE id=? AND lock_version=?",
                                    (decision, reviewer, utcnow(), review_note, id, row["lock_version"]))
            if updated != 1:
                raise ConflictError("ChangeSet changed concurrently")
            self.audit.stage(event_type="changeset_" + decision, actor=reviewer, target_id=id,
                             source_ref=row["target_source"], reason="review decision", payload={"reviewer": reviewer, "note": review_note,
                                                                                                  "self_review": governed["self_review"],
                                                                                                  "approval_basis": governed.get("basis"),
                                                                                                  "accountable_reviewer": self.participants.accountable(reviewer),
                                                                                                  "accountable_actor": self.participants.accountable(row["actor"])})
        self.audit.flush()
        return envelope({"id": id, "status": decision,
                         "note": "Approval records governance only; apply the patch to the real source of truth, then compile."})

    def review_batch_preview(self, *, ids, reviewer, decision):
        if not isinstance(ids, list) or not 1 <= len(ids) <= 50 or any(not isinstance(i, str) for i in ids) or len(ids) != len(set(ids)):
            raise ValidationError("select 1–50 unique ChangeSets")
        if decision not in ("approved", "rejected", "changes_requested"):
            raise ValidationError("invalid review decision")
        items = []
        for identifier in ids:
            row = self.db.first("SELECT * FROM changeset WHERE id=?", (identifier,))
            if not row:
                raise NotFoundError(f"changeset not found: {identifier}")
            # Template review has separate permissions; batching is deliberately
            # scoped to ordinary ontology/knowledge changes in this first phase.
            if any(p.strip().startswith(("knowledge/templates/", "knowledge/operations/", "knowledge/decisions/")) for p in row["target_source"].split(",")):
                raise ValidationError("expert template changes require their separate review workflow")
            blockers = []
            if row["status"] not in ("proposed", "review_required"):
                blockers.append("变更已处理，请刷新列表")
            if decision == "approved":
                if not row["expected_json"]:
                    blockers.append("缺少可验证的变更内容")
                governed = self.participants.review_decision(reviewer, row["actor"], row["risk"])
                if not governed["allowed"]:
                    blockers.append(governed["reason"].split("（")[0])
                elif governed["self_review"]:
                    blockers.append("批量审核不支持自审，请逐条审核")
                if ChangePlan(self).revision(row["target_source"]) != row["base_revision"]:
                    blockers.append("来源已变化，需要重新提交")
            items.append({"id": identifier, "title": row["title"] or row["reason"], "target_source": row["target_source"],
                          "actor": row["actor"], "risk": row["risk"], "status": row["status"], "lock_version": row["lock_version"],
                          "base_revision": row["base_revision"], "expected_hash": digest(row["expected_json"]), "blockers": blockers})
        groups = {}
        for item in items:
            key = item["target_source"] + ":" + item["risk"]
            groups.setdefault(key, []).append(item["id"])
        payload = {"items": items, "decision": decision, "reviewer": reviewer, "registry_fingerprint": self.registry.fingerprint}
        return envelope({**payload, "groups": [{"key": key, "ids": value} for key, value in groups.items()],
                         "can_review": all(not i["blockers"] for i in items), "preview_hash": digest(payload),
                         "automatic_approval": False, "write_performed": False})

    def review_batch(self, *, ids, reviewer, decision, preview_hash, note):
        if not isinstance(note, str) or not note.strip():
            raise ValidationError("batch review requires a reason")
        with self.db.transaction():
            preview = self.review_batch_preview(ids=ids, reviewer=reviewer, decision=decision)["data"]
            if preview["preview_hash"] != preview_hash:
                raise ConflictError("batch review preview changed; preview again")
            if not preview["can_review"]:
                raise ValidationError("resolve batch review blockers before confirming")
            for item in preview["items"]:
                updated = self.db.write("UPDATE changeset SET status=?,reviewed_by=?,reviewed_at=?,review_note=?,lock_version=lock_version+1 WHERE id=? AND lock_version=?",
                                        (decision, reviewer, utcnow(), note.strip(), item["id"], item["lock_version"]))
                if updated != 1:
                    raise ConflictError("ChangeSet changed concurrently")
                self.audit.stage(event_type="changeset_" + decision, actor=reviewer, target_id=item["id"], source_ref=item["target_source"],
                                 reason="explicit batch review decision", payload={"reviewer": reviewer, "note": note.strip(), "preview_hash": preview_hash})
        self.audit.flush()
        return envelope({"ids": ids, "status": decision, "automatic_approval": False})

    def publish_changeset(self, *, id, publisher, source_revision):
        self.participants.assert_may_publish(publisher)
        plan = ChangePlan(self)
        row = self.db.first("SELECT * FROM changeset WHERE id=?", (id,))
        if not row:
            raise NotFoundError(f"changeset not found: {id}")
        if row["status"] == "published" and row["source_revision"] == source_revision:
            verification = json.loads(row["publication_json"])
            return envelope({"id": id, "status": "published", "source_revision": source_revision, "verification": verification})
        if row["status"] != "approved":
            raise ValidationError("changeset must be approved before publication")
        if not source_revision:
            raise ValidationError("source_revision is required")
        meta = json.loads(row["proposal_metadata_json"] or "{}")
        if meta.get("maintenance_id") and meta.get("action") != "reject":
            from .maintenance import alerts
            node = self.db.first("SELECT id FROM node WHERE source_path=?", (row["target_source"],))
            if not node or alerts(self, node["id"]):
                raise ConflictError("实例或来源已变化，请重新核对后再发布")
        actual = plan.revision(row["target_source"])
        accepted = {actual}
        if not plan.is_git_source(row["target_source"]):
            source = self.db.first("SELECT source_hash FROM source_ref WHERE id=? OR locator=?", (row["target_source"], row["target_source"]))
            accepted.add(source["source_hash"])
        if source_revision not in accepted:
            raise ValidationError("source_revision does not match current authoritative source")
        if row["base_revision"] == actual:
            raise ValidationError("target source has not changed since ChangeSet was proposed")
        expected = json.loads(row["expected_json"])
        plan.verify(row["target_source"], expected)
        if plan.is_git_source(row["target_source"]):
            self.compile(rebuild=False)
            plan.verify(row["target_source"], expected)
        if plan.revision(row["target_source"]) != actual:
            raise ConflictError("source changed during compilation")
        verification = ({"kind": "git_authored", "verified_revision": source_revision,
                         "paths": list(plan.paths(row["target_source"]))} if plan.is_git_source(row["target_source"])
                        else {"kind": "upstream_source_system", "verified_revision": source_revision,
                              "source_ref": row["target_source"]})
        with self.db.transaction():
            current = self.db.first("SELECT status,lock_version FROM changeset WHERE id=?", (id,))
            if not current or current["status"] != "approved" or current["lock_version"] != row["lock_version"]:
                raise ConflictError("ChangeSet changed concurrently")
            if plan.revision(row["target_source"]) != actual:
                raise ConflictError("source changed during publication")
            updated = self.db.write("""UPDATE changeset SET status='published',published_by=?,published_at=?,source_revision=?,
              publication_json=?,lock_version=lock_version+1 WHERE id=? AND status='approved' AND lock_version=?""",
              (publisher, utcnow(), source_revision, json_text(verification), id, row["lock_version"]))
            if updated != 1:
                raise ConflictError("ChangeSet changed concurrently")
            if row.get("extraction_json"):
                binding = json.loads(row["extraction_json"])
                node = self.db.first("SELECT type,source_path FROM node WHERE id=?", (binding["target_id"],))
                if not node or node["type"] != binding["entity_type"] or node["source_path"] != row["target_source"]:
                    raise ConflictError("published extraction target no longer matches the resolved instance")
                context_json = json_text(sorted(binding["context_ids"]))
                prior = self.db.first("""SELECT node_id FROM durable.source_entity_binding
                  WHERE source_id=? AND entity_type=? AND mention=? AND context_json=?""",
                  (binding["source_id"], binding["entity_type"], binding["mention"], context_json))
                if prior and prior["node_id"] != binding["target_id"]:
                    raise ConflictError("source mention is already bound to a different instance")
                self.db.write("""INSERT INTO durable.source_entity_binding(source_id,entity_type,mention,context_json,
                  node_id,source_hash,locator,evidence_json,changeset_id,confirmed_by,confirmed_at)
                  VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(source_id,entity_type,mention,context_json)
                  DO UPDATE SET source_hash=excluded.source_hash,locator=excluded.locator,
                  evidence_json=excluded.evidence_json,changeset_id=excluded.changeset_id,
                  confirmed_by=excluded.confirmed_by,confirmed_at=excluded.confirmed_at""",
                  (binding["source_id"], binding["entity_type"], binding["mention"], context_json,
                   binding["target_id"], binding["source_hash"], binding["locator"], json_text(binding["evidence"]),
                   id, row["reviewed_by"] or publisher, utcnow()))
                from .maintenance import complete_drafts
                complete_drafts(self, binding, publisher, id)
                self.audit.stage(event_type="source_entity_bound", actor=publisher, target_id=binding["target_id"],
                                 source_ref=binding["source_id"], after_hash=binding["source_hash"],
                                 reason="published extraction identity binding",
                                 payload={"changeset_id": id, "mention": binding["mention"], "context_ids": binding["context_ids"]})
            self.audit.stage(event_type="changeset_published", actor=publisher, target_id=id,
                             source_ref=row["target_source"], before_hash=row["base_revision"], after_hash=source_revision,
                             reason="approved source result verified and compiled",
                             payload={"publisher": publisher, "source_revision": source_revision, "verification": verification})
        self.audit.flush()
        return envelope({"id": id, "status": "published", "source_revision": source_revision, "verification": verification})

    def apply_changeset(self, *, id, publisher):
        """Write an approved standalone control definition or expert template package."""
        self.participants.assert_may_publish(publisher)
        row = self.db.first("SELECT * FROM changeset WHERE id=?", (id,))
        if not row:
            raise NotFoundError(f"changeset not found: {id}")
        if row["status"] != "approved":
            raise ValidationError("changeset must be approved before source application")
        plan = ChangePlan(self)
        current_revision = plan.revision(row["target_source"])
        if row["source_revision"] and current_revision == row["source_revision"]:
            plan.verify(row["target_source"], json.loads(row["expected_json"]))
            return envelope({"id": id, "status": "approved", "source_revision": current_revision,
                             "next_action": "publish_changeset"})
        if current_revision != row["base_revision"]:
            raise ConflictError("source changed since ChangeSet approval; refresh and propose again")
        patch = json.loads(row["patch_json"])
        if isinstance(patch, dict) and patch.get("op") in ("studio_batch", "semantic_control"):
            impact = self.semantic_impact(target_source=row["target_source"], patch=patch, operations=json.loads(row["operations_json"]))["data"]
            if not impact["compatible"]:
                raise ValidationError(f"source application requires a compatible semantic preview: {impact['issues']}")
        if isinstance(patch, dict) and patch.get("op") in ("template_package", "logic_asset"):
            apply = plan.apply_approved_template
        elif row["target_source"].startswith("knowledge/entities/"):
            from functools import partial
            meta = json.loads(row["proposal_metadata_json"] or "{}")
            maintenance = bool(meta.get("maintenance_id"))
            if maintenance and meta.get("action") != "reject":
                from .maintenance import alerts
                node = self.db.first("SELECT id FROM node WHERE source_path=?", (row["target_source"],))
                if not node or alerts(self, node["id"]):
                    raise ConflictError("实例或来源已变化，请重新核对")
            apply = partial(plan.apply_approved_instance, maintenance=maintenance)
        else:
            apply = plan.apply_approved_control
        revision = apply(row["target_source"], patch, json.loads(row["operations_json"]), json.loads(row["expected_json"]))
        with self.db.transaction():
            updated = self.db.write("UPDATE changeset SET source_revision=?,lock_version=lock_version+1 WHERE id=? AND status='approved' AND lock_version=?",
                                    (revision, id, row["lock_version"]))
            if updated != 1:
                raise ConflictError("ChangeSet changed concurrently during source application")
            self.audit.stage(event_type="changeset_source_applied", actor=publisher, target_id=id,
                             source_ref=row["target_source"], before_hash=row["base_revision"], after_hash=revision,
                             reason="approved control definition written to Git-authored source",
                             payload={"publisher": publisher, "source_revision": revision})
        self.audit.flush()
        return envelope({"id": id, "status": "approved", "source_revision": revision,
                         "next_action": "publish_changeset"})

    def _unpublished_template_assets(self):
        """Keep proposed package identities private until verification is published."""
        templates, operations, published_templates, published_operations = set(), set(), set(), set()
        for row in self.db.execute("SELECT status,patch_json FROM changeset"):
            patch = json.loads(row["patch_json"])
            # Entity ChangeSets (e.g. extraction proposals) carry a JSON Patch list.
            if not isinstance(patch, dict) or patch.get("op") != "template_package":
                continue
            spec = patch["template"]
            template_id = f"route:{spec['id']}:{spec['version']}"
            operation_ids = {f"operation:{item['id']}:{item['version']}" for item in spec["operations"]}
            if row["status"] == "published":
                published_templates.add(template_id)
                published_operations.update(operation_ids)
            else:
                templates.add(template_id)
                operations.update(operation_ids)
        return templates - published_templates, operations - published_operations

    def template_catalog(self):
        from .templates import TemplateWorkbench
        workbench = TemplateWorkbench(self)
        hidden_templates, hidden_operations = self._unpublished_template_assets()
        return envelope({"templates": [item for item in workbench.list_templates() if item["id"] not in hidden_templates],
                         "operations": [item for item in workbench.list_operations() if item["id"] not in hidden_operations],
                         "decisions": [table for table in workbench.list_decisions() if workbench.decision_id(table) not in self._unpublished_decision_assets()],
                         "currencies": sorted(self.registry.currencies),
                         "quantity_models": [{"id":m["id"],"version":m["version"],"description":m.get("description", ""),"inputs":m.get("inputs", []),"output_unit":m["output_unit"]} for m in self.registry.models.values() if m["output_unit"] in self.registry.units and m.get("status", {}).get("lifecycle", "active") == "active"],
                         "units": sorted(self.registry.units), "models": [
                             {"id": model["id"], "version": model["version"], "description": model.get("description", ""), "inputs": model.get("inputs", []), "output_unit": model["output_unit"]}
                             for model in self.registry.models.values()
                             if self.registry.units.get(model["output_unit"], {}).get("dimension") == "duration"],
                         "registry_fingerprint": self.registry.fingerprint},
                        source={"class": "git_authored", "roots": ["knowledge/templates", "knowledge/operations", "knowledge/decisions"]})

    def _unpublished_decision_assets(self):
        pending, published = set(), set()
        for row in self.db.execute("SELECT status,patch_json FROM changeset"):
            patch = json.loads(row["patch_json"])
            if not isinstance(patch, dict):
                continue  # entity ChangeSets carry a JSON Patch list
            if patch.get("op") == "template_package":
                refs = {f"decision:{d['id']}:{d['version']}" for d in patch["template"].get("decisions", [])}
                (published if row["status"] == "published" else pending).update(refs)
            elif patch.get("op") == "logic_asset" and patch.get("kind") == "decision_table":
                definition = patch["definition"]
                (published if row["status"] == "published" else pending).add(f"decision:{definition['id']}:{definition['version']}")
        return pending - published

    def template_calculate(self, template, case, scenario):
        from .route_costs import calculate_route
        return envelope(calculate_route(self, template, case, scenario), quality={"write_performed": False, "preview_only": True})

    def template_get(self, identifier):
        from .templates import TemplateWorkbench
        if identifier in self._unpublished_template_assets()[0]:
            raise NotFoundError(f"route template not published: {identifier}")
        return envelope(TemplateWorkbench(self).get(identifier), source={"class": "git_authored"})

    def template_preview(self, template, case):
        from .templates import TemplateWorkbench
        workbench = TemplateWorkbench(self)
        result = workbench.preview(template, case)
        return envelope(result, quality={"write_performed": False})

    def template_propose(self, *, actor, template, reason, idempotency_key=None, assistance=None):
        from .authoring import assistance_metadata
        from .templates import TemplateWorkbench
        metadata = {"assistance": assistance_metadata(assistance, template)} if assistance is not None else None
        if idempotency_key:
            existing = self.db.first("SELECT id,status,patch_json,reason,base_revision,target_source FROM changeset WHERE actor=? AND request_key=?",
                                     (actor, idempotency_key))
            if existing:
                patch = json.loads(existing["patch_json"])
                if not isinstance(patch, dict) or patch.get("op") != "template_package" or patch.get("template") != template or existing["reason"] != reason:
                    raise ConflictError("idempotency key was already used with different content")
                return envelope({"id": existing["id"], "status": existing["status"],
                                 "target_source": existing["target_source"], "base_revision": existing["base_revision"]})
        workbench = TemplateWorkbench(self)
        documents = workbench.render(template, actor)
        failures = []
        for case in template["cases"]:
            result = workbench.preview(template, case)
            if not result["matches_expected"]:
                failures.append(f"{case['id']} (expected {case['expected_operations']}, actual {result['operation_count']})")
        if failures:
            raise ValidationError("expert sample cases failed: " + ", ".join(failures))
        return self.propose(actor=actor, target_source=",".join(sorted(documents)),
                            patch={"op": "template_package", "template": template}, operations=[],
                            reason=reason, title=f"Expert route {template['label']} v{template['version']}",
                            risk="high", idempotency_key=idempotency_key, proposal_metadata=metadata)

    def control_plane(self):
        self.refresh_registry()
        policy_sets = {}
        for name in ("authority", "freshness", "provenance"):
            groups = [value for value in self.registry.policies.get(name, {}).values() if isinstance(value, list)]
            policy_sets[name] = {item["id"]: item for group in groups for item in group}
        policy_sets["maintenance"] = self.registry.policies.get("maintenance", {})
        return envelope({"contract_version": __contract_version__, "application_version": __version__, "ontology": self.registry.ontology,
                         "semantics": self.semantics()["data"],
                         "predicates": self.registry._public(self.registry.predicates), "policies": policy_sets,
                         "models": self.registry._public(self.registry.models), "units": self.registry._public(self.registry.units),
                         "decision_models": self.registry._public(self.registry.decision_models),
                         "currencies": self.registry._public(self.registry.currencies),
                         "domains": self.registry._public(self.registry.domains),
                         "retrieval_profiles": self.registry.retrieval_profiles, "schemas": self.registry.schemas,
                         "connectors": self.registry._public(self.registry.connectors),
                         "extraction_profiles": self.registry._public(self.registry.extraction_profiles),
                         "extraction_v2": {"profile": {k: v for k, v in self.registry.extraction_v2["profile"].items() if not k.startswith("_")},
                                           "cards": self.registry._public(self.registry.extraction_v2["cards"]),
                                           "recipes": self.registry._public(self.registry.extraction_v2["recipes"]),
                                           "warnings": list(self.registry.extraction_v2["warnings"])},
                         "extensions": {"constraints": list(self.registry._public(self.registry.constraints).values()),
                                        "rules": list(self.registry._public(self.registry.rules).values()),
                                        "skills": list(self.registry.skills.values())},
                         "capabilities": {"durable_writes": "changeset_only"}},
                        source={"class": "git_authored", "roots": ["control", "connectors"]})

    def agent_capabilities(self, domain=None):
        self.refresh_registry()
        data = self.agent.capabilities(domain)
        return envelope(data, source={"class": "git_authored", "roots": ["control/domains", "control/skills"]},
                        quality={"registry_fingerprint": data["registry_fingerprint"], "write_performed": False})

    def agent_skill(self, identifier):
        self.refresh_registry()
        data = self.registry.skill_bundle(identifier)
        return envelope(data, source={"class": "git_authored", "path": data["package"]["path"]},
                        quality={"portable": True, "required_files": list(data["files"]), "write_performed": False})

    def agent_request(self, **arguments):
        self.refresh_registry()
        data = self.agent.prepare(**arguments)
        return envelope(data, source={"class": "compiled_projection", "domain": data["domain"]},
                        temporal={"as_of": data["as_of"] or "current"},
                        quality={"grounding_evidence": len(data["evidence"]), "write_performed": False},
                        gaps=data.get("context", {}).get("crltp", {}).get("entity_card", {}).get("knowledge_gaps", []),
                        traces=[item["ref"] for item in data["evidence"]])

    def agent_respond(self, *, request, model_output, tool_results=None):
        self.refresh_registry()
        data = self.agent.finalize(request, model_output, tool_results)
        return envelope(data, source={"class": "model_output", "request_id": data["request_id"]},
                        quality={**data["grounding"], "write_performed": False}, gaps=data["knowledge_gaps"],
                        traces=data["grounding"]["cited_evidence_refs"])

    def agent_invoke(self, *, domain, operation, arguments=None):
        self.refresh_registry()
        return self.agent.invoke(domain=domain, operation=operation, arguments=arguments)

    def extraction_request(self, *, source, profile="default"):
        self.refresh_registry()
        from .extraction import Extraction
        data = Extraction(self, profile).prepare(source)
        return envelope(data, source={"class": data["source"]["kind"], "source_id": data["source"]["id"],
                                      "content_hash": data["source"]["content_hash"]},
                        quality={"registry_fingerprint": data["registry_fingerprint"], "write_performed": False})

    def extraction_candidates(self, *, request, model_output, profile="default"):
        self.refresh_registry()
        from .extraction import Extraction
        data = Extraction(self, profile).finalize(request, model_output)
        return envelope(data, source=data["source"], quality={"valid_candidates": len(data["candidates"]),
                                                                  "unresolved_candidates": len(data["unresolved"]),
                                                                  "rejected_candidates": len(data["rejected"]),
                                                                  "registry_fingerprint": data["registry_fingerprint"],
                                                                  "write_performed": False},
                        gaps=data["unmapped_facts"], traces=[data["source"]["id"]])

    def propose_extraction_candidate(self, *, request, model_output, input_index, actor, reason,
                                     profile="default", idempotency_key=None, resolved_id=None,
                                     resolution_reason=None):
        """Re-resolve against the current index before binding an extracted patch to a ChangeSet."""
        if resolved_id and not str(resolution_reason or "").strip():
            raise ValidationError("manual resolution requires a reason")
        input_digest = digest([request, model_output, input_index, profile, resolved_id, resolution_reason])
        if idempotency_key:
            prior = self.db.first("SELECT * FROM changeset WHERE actor=? AND request_key=?", (actor, idempotency_key))
            if prior:
                metadata = json.loads(prior["extraction_json"]) if prior["extraction_json"] else {}
                if metadata.get("input_digest") != input_digest or prior["reason"] != reason:
                    raise ConflictError("idempotency key was already used with different extraction content")
                return envelope({"id": prior["id"], "status": prior["status"], "target_source": prior["target_source"],
                                 "base_revision": prior["base_revision"]})
        if resolved_id:
            from .extraction import Extraction
            data = Extraction(self, profile).finalize(request, model_output, {input_index: resolved_id})
        else:
            data = self.extraction_candidates(request=request, model_output=model_output, profile=profile)["data"]
        candidate = next((item for item in data["candidates"] if item["input_index"] == input_index), None)
        if not candidate:
            raise ValidationError("extracted entity is unresolved or rejected; no ChangeSet can be proposed")
        if candidate["publication_route"] != "governed_changeset":
            raise ValidationError("connector-backed instances must be updated in the authoritative source system")
        if candidate["action"] == "no_change":
            raise ValidationError("extracted entity has no incremental change")
        binding = {**candidate["source_binding"], "input_digest": input_digest}
        if resolved_id:
            binding["manual_resolution"] = {"resolved_id": resolved_id, "reason": resolution_reason, "actor": actor}
        return self.propose(actor=actor, target_source=candidate["target_source"], patch=candidate["operations"],
                            reason=reason, risk="high" if resolved_id else "normal", base_revision=candidate["base_revision"],
                            idempotency_key=idempotency_key, extraction=binding)

    # Extraction protocol v2 (docs/extraction-v2.md). data is the protocol message itself.

    def _extraction_v2(self):
        self.refresh_registry()
        from .extraction_v2 import ExtractionV2
        return ExtractionV2(self)

    def extraction_v2_contract(self, request):
        data = self._extraction_v2().contract(request)
        return envelope(data, source={"class": "git_authored", "registry_fingerprint": data["registry_fingerprint"]},
                        quality={"write_performed": False})

    def extraction_v2_register(self, message, *, actor):
        data = self._extraction_v2().register_source(message, actor)
        return envelope(data, source={"class": "extraction_source", "source_id": data["document_id"],
                                      "content_hash": data["content_hash"]},
                        quality={"stored": data["stored"], "facts_at_risk": len(data.get("facts_at_risk") or [])})

    def extraction_v2_precheck(self, submission):
        data = self._extraction_v2().evaluate(submission, propose=False)
        return envelope(data, quality={"status": data["status"], "write_performed": False},
                        traces=[submission["source"]["document_id"]])

    def extraction_v2_submit(self, submission, *, actor):
        data = self._extraction_v2().evaluate(submission, actor=actor, propose=True)
        return envelope(data, quality={"status": data["status"], "changesets": len(data.get("changesets") or []),
                                       "write_performed": bool(data.get("changesets"))},
                        traces=[submission["source"]["document_id"]])

    def extraction_v2_reuse(self, request, actor):
        from .extraction_runtime import reuse_candidates
        return envelope(reuse_candidates(self._extraction_v2(), request, actor), quality={"write_performed": False})

    def extraction_v2_assets(self):
        return envelope(self._extraction_v2().assets(), source={"class": "git_authored", "roots": ["control/extraction/v2"]})

    def extraction_v2_sample(self, request, *, parsed=None):
        from .extraction_samples import rehearse
        return envelope(rehearse(self._extraction_v2(), request, parsed), quality={"preview_only": True, "write_performed": False})

    def extraction_v2_repair(self, submission):
        from .extraction_samples import repair
        return envelope(repair(self._extraction_v2(), submission), quality={"preview_only": True, "write_performed": False})

    def extraction_v2_asset_preview(self, *, kind, document, samples=None, sample_text=None, replay=False):
        return envelope(self._extraction_v2().asset_preview(kind, document, samples=samples, sample_text=sample_text, replay=replay),
                        quality={"preview_only": True, "write_performed": False})

    def extraction_v2_asset_propose(self, *, kind, document, reason, actor, base_revision=None, idempotency_key=None, assistance=None):
        from .authoring import assistance_metadata
        from .extraction_v2 import asset_path, validate_asset
        metadata = {"assistance": assistance_metadata(assistance, document)} if assistance is not None else None
        engine = self._extraction_v2()
        validate_asset(self.registry, kind, document)
        label = {"profile": "抽取配置", "card": "抽取说明卡", "recipe": "抽取方案"}[kind]
        name = document.get("concept") or document.get("id") or "profile"
        if kind == "card" and name in engine.concepts:
            name = f"{engine.concepts[name].get('label') or name}（{name}）"
        version = document.get("card_version") if kind == "card" else document.get("version")
        return self.propose(actor=actor, target_source=asset_path(kind, document),
                            patch={"op": "extraction_asset", "kind": kind, "document": document}, reason=reason, risk="high",
                            title=f"{label}：{name} v{version}", base_revision=base_revision, idempotency_key=idempotency_key,
                            proposal_metadata=metadata)

    def extraction_v2_feedback(self, concept=None, since=None, until=None):
        from .extraction_feedback import Feedback
        data = Feedback(self._extraction_v2()).build(concept=concept or None, since=since or None, until=until or None)
        return envelope(data, quality={"write_performed": False, "open_suggestions": data["totals"]["open_suggestions"]})

    def extraction_v2_queue(self, kind=None, status="open", limit=100):
        return envelope(self._extraction_v2().queue(kind, status, limit))

    def extraction_v2_source(self, document_id, version=None):
        data = self._extraction_v2().source(document_id, version)
        return envelope(data, source={"class": "extraction_source", "source_id": document_id})

    def studio(self):
        from .domain_scope import domain_scope, domain_definition_ids
        self.refresh_registry()
        definitions = []
        for kind, collection in (("concept", "concept_types"), ("relation", "relation_types")):
            for item in self.registry.ontology.get(collection, []):
                ontology_path = item.get("_source_path", "control/ontology/core.yaml")
                definition = {"id": item["id"], "kind": kind, "label": item.get("label", item["id"]),
                              "description": item.get("description", ""), "lifecycle": item.get("status", {}).get("lifecycle", "active"),
                              "source_path": ontology_path, "refs": 1, "files": [ontology_path], "config": {}, "read_only": False}
                if kind == "concept":
                    definition["bindings"] = [{"predicate_id": binding["predicate"], "required": binding.get("required", False),
                                               "cardinality": binding.get("cardinality", "inherit"), "group": binding.get("group", "other")}
                                              for binding in item.get("properties", [])]
                    definition["binding_usage"] = self.binding_usage(item["id"])
                else:
                    definition["relation_mode"] = item.get("mode", "simple")
                    definition["endpoints"] = [{"source_concept_id": endpoint["source_type"], "target_concept_id": endpoint["target_type"],
                                                "source_cardinality": endpoint.get("source_cardinality", "many"), "target_cardinality": endpoint.get("target_cardinality", "many")}
                                               for endpoint in item.get("connections", [])]
                    definition["endpoint_usage"] = self.endpoint_usage(item["id"])
                    if item.get("reification"):
                        definition["reification"] = item["reification"]
                definitions.append(definition)
        for item in self.registry.predicates.values():
            path = Path(item["_path"]).relative_to(self.config.root).as_posix()
            config = {"value_type": item.get("value", {}).get("type"), "cardinality": item.get("value", {}).get("cardinality"),
                      "allowed": item.get("value", {}).get("allowed"),
                      "dimension": item.get("value", {}).get("dimension"), "units": item.get("value", {}).get("units"),
                      "default_unit": item.get("value", {}).get("default_unit"),
                      "minimum": item.get("value", {}).get("minimum"), "maximum": item.get("value", {}).get("maximum"),
                      "storage_mode": item.get("storage", {}).get("mode"), **item.get("policy", {}),
                      "equivalent_to": item.get("status", {}).get("equivalent_to")}
            definitions.append({"id": item["id"], "kind": "predicate", "label": item.get("label", item["id"]),
                                "description": item.get("semantics", {}).get("description") or "",
                                "lifecycle": item.get("status", {}).get("lifecycle") or "active", "source_path": path,
                                "refs": 1, "files": [path], "config": config, "read_only": False})
        policy_labels = {"authority": ("Authority policies", "Source priority and conflict handling."),
                         "freshness": ("Freshness policies", "Freshness windows for stable and operational knowledge."),
                         "provenance": ("Provenance policies", "Evidence and source requirements for provenance tiers."),
                         "maintenance": ("Maintenance policy", "Review budgets, priority thresholds, storage tiers, and externalization limits.")}
        for name, item in self.registry.policies.items():
            path = f"control/policies/{name}.yaml"
            label, description = policy_labels.get(name, (name, ""))
            definitions.append({"id": "policy:" + name, "kind": "policy", "label": label, "description": description,
                                "lifecycle": "active", "source_path": path, "refs": 1, "files": [path],
                                "config": item, "read_only": True})
        for kind, values in (("model", self.registry.models), ("domain", self.registry.domains)):
            for item in values.values():
                path = Path(item["_path"]).relative_to(self.config.root).as_posix()
                config = {k: v for k, v in item.items() if k != "_path"}
                if kind == "model":
                    identifier, description = "model:" + item["id"], item.get("description") or ""
                    config["model_id"] = item["id"]
                else:
                    identifier, description = "domain:" + item["id"], "Domain workflow, retrieval, model, and tool policy."
                    config["retrieval_profile"] = self.registry.retrieval_profiles.get(item["id"])
                    config["definition_scope"] = domain_definition_ids(domain_scope(self.registry, item["id"]))
                definition = {"id": identifier, "kind": kind, "label": item.get("label", item["id"]),
                              "description": description, "lifecycle": item.get("status", {}).get("lifecycle", "active"), "source_path": path, "refs": 1,
                              "files": [path], "config": config, "read_only": kind != "model"}
                if kind == "domain":
                    definition["concept_scopes"] = item.get("concept_scopes", [])
                definitions.append(definition)
        for item in self.registry.units.values():
            path = Path(item["_path"]).relative_to(self.config.root).as_posix()
            definitions.append({"id": "unit:" + item["id"], "kind": "unit", "label": item.get("label", item["id"]),
                                "description": f"{item['dimension']} physical unit", "lifecycle": item.get("status", {}).get("lifecycle", "active"),
                                "source_path": path, "refs": 1, "files": [path],
                                "config": {k: v for k, v in item.items() if not k.startswith("_")}, "read_only": False})
        for item in self.registry.currencies.values():
            path = Path(item["_path"]).relative_to(self.config.root).as_posix()
            definitions.append({"id": "currency:" + item["id"], "kind": "currency", "label": item.get("label", item["id"]),
                                "description": "Registered monetary currency and minor-unit precision.",
                                "lifecycle": item.get("status", {}).get("lifecycle", "active"),
                                "source_path": path, "refs": 1, "files": [path],
                                "config": {k: v for k, v in item.items() if not k.startswith("_")}, "read_only": False})
        from .business_logic import KINDS, validate_business
        for kind, items in (("business_constraint", self.registry.constraints), ("business_rule", self.registry.rules)):
            for item in items.values():
                if item.get("format") != KINDS[kind]:
                    continue
                validate_business(item, kind, self.registry.predicates, self.registry.ontology, self.registry.units)
                path = Path(item["_path"]).relative_to(self.config.root).as_posix()
                directory = "constraints" if kind == "business_constraint" else "rules"
                if path != f"control/{directory}/business/{item['id']}.yaml":
                    raise ValidationError("business definition must be stored in its dedicated control directory")
                config = {key: value for key, value in item.items() if key not in ("_path", "label", "description", "status")}
                definitions.append({"id": kind + ":" + item["id"], "kind": kind,
                                    "label": item["label"], "description": item["description"],
                                    "lifecycle": item["status"]["lifecycle"], "source_path": path,
                                    "refs": 0, "files": [path], "config": config, "read_only": False})
        for name, item in self.registry.schemas.items():
            path = f"control/schemas/{name}.schema.json"
            base = item.get("properties", {}).get("base", {})
            node = base.get("properties", {}).get("node", {})
            knowledge = item.get("properties", {}).get("knowledge", {})
            config = {"version": base.get("properties", {}).get("schema", {}).get("properties", {}).get("ckm", {}).get("const"),
                      "required_root": item.get("required", []), "required_base": base.get("required", []),
                      "required_node": node.get("required", []), "required_knowledge": knowledge.get("required", []),
                      "external_assertions": "assertions_ref" in item.get("properties", {}).get("external", {}).get("properties", {})}
            definitions.append({"id": "schema:" + name.replace("-", "_"), "kind": "schema", "label": item.get("title", name),
                                "description": item.get("description") or "", "lifecycle": "active", "source_path": path,
                                "refs": 1, "files": [path], "config": config, "read_only": False})
        for path in sorted((self.config.root / "connectors").glob("**/*.mapping.yaml")):
            from .core import load_yaml
            mapping = load_yaml(path)
            name = path.name.removesuffix(".mapping.yaml")
            definitions.append({"id": "connector:" + name.replace("-", "_"), "kind": "connector", "label": name,
                                "description": f"Deterministic mapping from {mapping.get('source_system')} {mapping.get('source_object')} into the canonical contract.",
                                "lifecycle": "active", "source_path": path.relative_to(self.config.root).as_posix(), "refs": 1,
                                "files": [path.relative_to(self.config.root).as_posix()], "config": mapping, "read_only": True})
        coverage = {}
        for item in definitions:
            coverage[item["kind"]] = coverage.get(item["kind"], 0) + 1
        data = {"contract_version": __contract_version__, "registry_fingerprint": self.registry.fingerprint,
                "definitions": definitions, "coverage": coverage, "extensions": {"constraints": len(self.registry.constraints),
                                                                                      "rules": len(self.registry.rules), "skills": len(self.registry.skills)},
                "capabilities": {"durable_writes": "changeset_only", "review_decisions": ["approved", "rejected", "changes_requested"]},
                "changesets": self.changesets()["data"]}
        result = envelope(data, source={"class": "git_authored", "roots": ["control", "connectors"]}, quality={"registry_valid": True})
        import jsonschema
        jsonschema.validate(result, self.registry.schemas["studio-snapshot"])
        return result

    def binding_usage(self, concept_id):
        """Return existing instance IDs for every predicate used by a concept."""
        usage = {}
        for row in self.db.execute("SELECT id,attrs_json FROM node WHERE type=?", (concept_id,)):
            for predicate_id in json.loads(row["attrs_json"]):
                usage.setdefault(predicate_id, set()).add(row["id"])
        for row in self.db.execute("SELECT a.node_id,a.predicate FROM assertion a JOIN node n ON n.id=a.node_id WHERE n.type=?", (concept_id,)):
            usage.setdefault(row["predicate"], set()).add(row["node_id"])
        compiler = Compiler(self.config, self.registry, self.db, self.ledger)
        for path in self.config.knowledge.rglob("*.md"):
            data, _ = frontmatter(path)
            node = data.get("base", {}).get("node", {})
            if node.get("type") != concept_id:
                continue
            node_id = node["id"]
            for predicate_id in data.get("knowledge", {}).get("attrs") or {}:
                usage.setdefault(predicate_id, set()).add(node_id)
            for assertion in compiler._assertions(path, data):
                usage.setdefault(assertion["predicate"], set()).add(node_id)
        return {predicate_id: sorted(node_ids) for predicate_id, node_ids in usage.items()}

    def endpoint_usage(self, relation_id):
        """Return existing instance edges grouped by source and target concept types."""
        usage = {}
        node_types = {row["id"]: row["type"] for row in self.db.execute("SELECT id,type FROM node")}
        authored = []
        for path in self.config.knowledge.rglob("*.md"):
            data, _ = frontmatter(path)
            node = data.get("base", {}).get("node", {})
            if node.get("id") and node.get("type"):
                node_types[node["id"]] = node["type"]
                authored.append((node, data.get("knowledge", {}).get("relations") or []))
        def add(source_id, target_id):
            source_type, target_type = node_types.get(source_id), node_types.get(target_id)
            if source_type and target_type:
                usage.setdefault(f"{source_type}->{target_type}", set()).add(f"{source_id} → {target_id}")
        for row in self.db.execute("SELECT src,dst FROM edge WHERE predicate=?", (relation_id,)):
            add(row["src"], row["dst"])
        for node, relations in authored:
            for relation in relations:
                if relation.get("predicate") == relation_id:
                    add(node["id"], relation.get("target"))
        return {key: sorted(edges) for key, edges in usage.items()}

    def preview_business(self, definition, kind, facts):
        from .business_logic import evaluate_business
        result = evaluate_business(definition, kind, facts, self.registry.predicates, self.registry.ontology, self.registry.units)
        return envelope(result, quality={"preview_only": True, "durable_write": False})

    def _business_facts_for(self, definition, node_id, role, as_of):
        node = self.db.first("SELECT id,type,attrs_json,source_path,source_hash FROM node WHERE id=?", (node_id,))
        if not node:
            raise NotFoundError(f"node not found: {node_id}")
        from .business_logic import business_roles
        if node["type"] != business_roles(definition).get(role):
            raise ValidationError(f"{node_id} is not in the {role} concept scope")
        attrs = json.loads(node["attrs_json"])
        facts, refs = {"id": node_id}, {}
        for item in definition["inputs"]:
            if item["role"] != role:
                continue
            predicate = item["predicate"]
            if predicate in attrs:
                facts[predicate] = attrs[predicate]
                refs[predicate] = {"source_path": node["source_path"], "source_hash": node["source_hash"]}
            else:
                try:
                    row = self._effective_assertion(node_id, predicate, as_of)
                    facts[predicate] = json.loads(row["value_json"])
                    refs[predicate] = self._assertion_ref(row)
                except ValidationError as exc:
                    if not str(exc).startswith("no confirmed "):
                        raise
        return facts, refs

    def _business_candidate_ids(self, definition, candidate_ids):
        if candidate_ids is not None and (not isinstance(candidate_ids, list) or len(candidate_ids) > 500 or any(not isinstance(item, str) for item in candidate_ids) or len(set(candidate_ids)) != len(candidate_ids)):
            raise ValidationError("business rule accepts up to 500 unique candidate ids")
        if candidate_ids is None:
            rows = self.db.execute("SELECT id FROM node WHERE type=? AND lifecycle='active' ORDER BY id LIMIT 501",
                                   (definition["scope"]["candidate_concept"],))
            if len(rows) > 500:
                raise ValidationError("candidate scope exceeds 500 entities; provide an explicit candidate list")
            candidate_ids = [row["id"] for row in rows]
        return candidate_ids

    def _business_context_facts(self, definition, context_ids, as_of):
        context_ids = {} if context_ids is None else context_ids
        if not isinstance(context_ids, dict) or any(role not in definition.get("scope", {}).get("context_concepts", {}) for role in context_ids):
            raise ValidationError("instance context roles must match declared concepts")
        facts, refs = {}, {}
        for role, identifier in context_ids.items():
            facts[role], refs[role] = self._business_facts_for(definition, identifier, role, as_of)
        return facts, refs

    def impact_business(self, definition, kind, subject_id=None, candidate_ids=None, as_of=None, context_ids=None):
        from .business_logic import evaluate_business, validate_business
        validate_business(definition, kind, self.registry.predicates, self.registry.ontology, self.registry.units)
        as_of = as_of or utcnow()
        contexts, context_refs = self._business_context_facts(definition, context_ids, as_of)
        if kind == "business_constraint":
            rows = self.db.execute("SELECT id FROM node WHERE type=? AND lifecycle='active' ORDER BY id LIMIT 501",
                                   (definition["scope"]["subject_concept"],))
            if len(rows) > 500:
                raise ValidationError("constraint impact scope exceeds 500 entities")
            results, refs = [], {}
            for row in rows:
                facts, source_refs = self._business_facts_for(definition, row["id"], "subject", as_of)
                outcome = evaluate_business(definition, kind, {"subject": facts}, self.registry.predicates,
                                            self.registry.ontology, self.registry.units)
                results.append({"entity_id": row["id"], **outcome["results"][0]})
                refs[row["id"]] = source_refs
            return envelope({"definition_id": definition["id"], "version": definition["version"], "kind": kind,
                             "as_of": as_of, "results": results, "source_refs": refs,
                             "verdict_counts": {verdict: sum(item["verdict"] == verdict for item in results)
                                                for verdict in ("valid", "invalid", "unknown")}},
                            quality={"impact_only": True, "durable_write": False})
        if not str(subject_id or "").strip():
            raise ValidationError("business rule impact requires a subject entity id")
        subject, subject_refs = self._business_facts_for(definition, subject_id, "subject", as_of)
        candidate_ids = self._business_candidate_ids(definition, candidate_ids)
        candidates, candidate_refs = [], {}
        for node_id in candidate_ids:
            facts, refs = self._business_facts_for(definition, node_id, "candidate", as_of)
            candidates.append(facts)
            candidate_refs[node_id] = refs
        result = evaluate_business(definition, kind, {"subject": subject, "candidates": candidates, "contexts": contexts},
                                   self.registry.predicates, self.registry.ontology, self.registry.units)
        result["as_of"] = as_of
        result["source_refs"] = {"subject": subject_refs, "candidates": candidate_refs}
        if context_refs:
            result["source_refs"]["contexts"] = context_refs
        result["verdict_counts"] = {verdict: sum(item["verdict"] == verdict for item in result["results"])
                                    for verdict in ("eligible", "not_matched", "condition_failed", "unknown")}
        return envelope(result, quality={"impact_only": True, "durable_write": False})

    def evaluate_business_definition(self, kind, identifier, subject_id, candidate_ids=None, as_of=None, context_ids=None):
        from .business_logic import evaluate_business, validate_business
        if kind not in ("business_constraint", "business_rule"):
            raise ValidationError("unknown business definition kind")
        collection = self.registry.constraints if kind == "business_constraint" else self.registry.rules
        definition = collection.get(identifier)
        if not definition:
            raise NotFoundError(f"business definition not found: {identifier}")
        validate_business(definition, kind, self.registry.predicates, self.registry.ontology, self.registry.units)
        if definition["status"]["lifecycle"] != "active":
            raise ValidationError("only active business definitions may evaluate entity data")
        if kind == "business_rule":
            candidate_ids = self._business_candidate_ids(definition, candidate_ids)
        as_of = as_of or utcnow()
        contexts, context_refs = self._business_context_facts(definition, context_ids, as_of)
        subject, subject_refs = self._business_facts_for(definition, subject_id, "subject", as_of)
        candidates, candidate_refs = [], {}
        for node_id in candidate_ids or []:
            facts, refs = self._business_facts_for(definition, node_id, "candidate", as_of)
            candidates.append(facts)
            candidate_refs[node_id] = refs
        result = evaluate_business(definition, kind, {"subject": subject, "candidates": candidates, "contexts": contexts},
                                   self.registry.predicates, self.registry.ontology, self.registry.units)
        result["as_of"] = as_of
        result["source_refs"] = {"subject": subject_refs, "candidates": candidate_refs}
        if context_refs:
            result["source_refs"]["contexts"] = context_refs
        if result["relation_type"]:
            result["derived_edges"] = [{"source": subject_id, "relation": result["relation_type"], "target": node_id}
                                       for node_id in result["eligible_candidate_ids"]]
        return envelope(result, quality={"deterministic": True, "definition_version": definition["version"]})

    def _refresh_temperatures(self, identifier=None):
        rows = self.db.execute("SELECT id,node_id,predicate,status,observed_at,valid_from,valid_to,temperature FROM assertion" + (" WHERE node_id=?" if identifier else ""),
                               (identifier,) if identifier else ())
        changed = set()
        for row in rows:
            temperature = self.registry.temperature(row)
            if temperature != row["temperature"]:
                self.db.write("UPDATE assertion SET temperature=? WHERE id=?", (temperature, row["id"]))
                changed.add(row["node_id"])
        if changed:
            compiler = Compiler(self.config, self.registry, self.db, self.ledger)
            with self.db.transaction():
                compiler._refresh_cards(changed)
