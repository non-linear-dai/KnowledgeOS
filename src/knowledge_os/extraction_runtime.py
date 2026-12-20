"""Ephemeral parse reuse, selective model dispatch and self-reported run accounting."""
from collections import OrderedDict, defaultdict
from decimal import Decimal, localcontext
import json
import re
import threading
import time

from .core import ValidationError


class ParseCache:
    """Per-server, principal-scoped JSON snapshots. No original bytes, decisions or drafts."""
    def __init__(self, ttl=300, limit=16 * 1024 * 1024):
        self.ttl, self.limit = ttl, limit
        self.lock = threading.Lock()
        self.entries = OrderedDict()
        self.size = 0

    def _drop(self, key):
        self.size -= len(self.entries.pop(key)[1])

    def expire(self):
        with self.lock:
            now = time.monotonic()
            for old, (expiry, _) in list(self.entries.items()):
                if expiry <= now:
                    self._drop(old)

    def get(self, key):
        self.expire()
        with self.lock:
            if key not in self.entries:
                return None
            self.entries.move_to_end(key)
            payload = self.entries[key][1]
        return json.loads(payload)

    def put(self, key, parsed):
        payload = json.dumps(parsed, ensure_ascii=False).encode()
        if len(payload) > self.limit:
            return False
        with self.lock:
            if key in self.entries:
                self._drop(key)
            while self.size + len(payload) > self.limit:
                self._drop(next(iter(self.entries)))
            self.entries[key] = (time.monotonic() + self.ttl, payload)
            self.size += len(payload)
        return True


TIERS = ("light", "reasoning", "vision", "speech")


def dispatch(source, issues, models=None, budget=128):
    """Assign each problematic block once. A missing capability never silently downgrades."""
    if models is not None and (not isinstance(models, dict) or any(
            k not in TIERS or not isinstance(v, str) or not v.strip() or len(v) > 128 for k, v in models.items())):
        raise ValidationError("请按 light、reasoning、vision、speech 提供可用模型名称")
    if type(budget) is not int or not 0 <= budget <= 1000:
        raise ValidationError("模型处理块数上限须为 0 至 1000 的整数")
    queues = defaultdict(list)
    for block in source["blocks"]:
        key = block["id"]
        codes = issues.get(key, set())
        if not codes:
            continue
        if codes & {"recognition", "RECOGNITION_UNRELIABLE"}:
            tier = "speech" if block.get("time") else "vision"
        elif "CONNECTOR_AUTHORITY_REQUIRED" in codes:
            tier = "connector"
        elif codes <= {"unknown", "layout", "length"}:
            tier = "light"
        else:
            tier = "reasoning"
        queues[tier].append(key)
    tasks, deferred = [], []
    for tier in ("connector", "vision", "speech", "reasoning", "light"):
        ids = queues[tier]
        enabled = tier == "connector" or models is None or tier in models
        count = len(ids) if tier == "connector" else min(len(ids), budget) if enabled else 0
        if count:
            tasks.append(dict(tier=tier, model=(models or {}).get(tier), block_ids=ids[:count]))
            if tier != "connector":
                budget -= count
        if len(ids) > count:
            deferred.append(dict(tier=tier, reason="budget" if enabled else "unavailable", block_ids=ids[count:]))
    return dict(tasks=tasks, deferred=deferred, deterministic=len(source["blocks"]) - sum(map(len, queues.values())),
                model_blocks=sum(len(t["block_ids"]) for t in tasks if t["tier"] != "connector"))


def validate_usage(run):
    for stage in run["stages"]:
        usage = stage.get("usage", {})
        if usage.get("cached_input_tokens", 0) > usage.get("input_tokens", 0):
            raise ValidationError("cached_input_tokens cannot exceed input_tokens")
        if ("cost" in usage) != ("currency" in usage) or (
                "cost" in usage and not re.fullmatch(r"(0|[1-9]\d{0,11})(\.\d{1,12})?", usage["cost"], re.ASCII)):
            raise ValidationError("provide a non-negative decimal cost and currency together")


class Accounting:
    def __init__(self):
        self.seen = set()
        self.groups = {}
        self.costs = defaultdict(Decimal)

    def add(self, row, run):
        key = (row["actor"], row["document_id"], row["document_version"], run["run_id"])
        if key in self.seen:
            return
        self.seen.add(key)
        for stage in run["stages"]:
            model, usage = stage.get("model", {}), stage.get("usage", {})
            group = (stage["kind"], stage.get("tier"), model.get("provider"), model.get("name"), model.get("version"))
            item = self.groups.setdefault(group, dict(kind=group[0], tier=group[1], model=model, stages=0,
                input_tokens=0, cached_input_tokens=0, output_tokens=0, token_reports=0, priced=0, costs=defaultdict(Decimal)))
            item["stages"] += 1
            if "input_tokens" in usage and "output_tokens" in usage:
                item["token_reports"] += 1
                for name in ("input_tokens", "cached_input_tokens", "output_tokens"):
                    item[name] += usage.get(name, 0)
            if "cost" in usage:
                item["priced"] += 1
                with localcontext() as ctx:
                    ctx.prec = 48
                    for totals in (item["costs"], self.costs):
                        totals[usage["currency"]] += Decimal(usage["cost"])

    def summary(self):
        def formatted(costs):
            return {k: format(v, "f") for k, v in sorted(costs.items())}
        groups = [dict(g, costs=formatted(g["costs"])) for g in self.groups.values()]
        return dict(runs=len(self.seen), stages=sum(g["stages"] for g in groups), priced=sum(g["priced"] for g in groups),
                    costs=formatted(self.costs), groups=groups)


def _signature(run):
    """Only fully versioned workflows can share model output. Ignore metering and wall time."""
    stages = []
    if not run["skill"].get("package_hash") or not run.get("parser", {}).get("settings_hash"):
        return None
    for stage in run["stages"]:
        if stage["kind"] == "human":
            return None
        if stage["kind"] != "deterministic":
            if not stage.get("model", {}).get("version") or not stage.get("parameters_hash"):
                return None
            if stage["kind"] == "llm" and not stage.get("prompt_hash"):
                return None
        stages.append({k: v for k, v in stage.items() if k not in ("started_at", "finished_at", "usage")})
    return run["agent"], run["skill"], run["parser"], stages


def reuse_candidates(engine, request, actor):
    """Read the caller's latest proposal only. Never copy a decision, run charge or approval."""
    from .core import digest
    from .extraction_v2 import PROTOCOL
    run = request.get("run")
    probe = dict(protocol_version=PROTOCOL, message_type="extraction_submission", submission_id="reuse",
                 mode="precheck", instances=[], run=run, source=request.get("source"), contract=request.get("contract"))
    engine.check_message(probe, "extraction_submission")
    validate_usage(run)
    source = probe["source"]
    signature = _signature(run)
    if signature is None:
        return {"hit": False, "reason": "incomplete_manifest"}
    row = engine.db.first("""SELECT * FROM durable.extraction_submission WHERE actor=? AND document_id=?
        AND document_version=? ORDER BY recorded_at DESC,rowid DESC LIMIT 1""",
        (actor, source["document_id"], source["document_version"]))
    if not row or row["registry_fingerprint"] != engine.registry.fingerprint or row["status"] != "accepted":
        return {"hit": False, "reason": "no_match"}
    prior = json.loads(row["submission_json"])
    if (prior["source"] != source or prior["contract"] != probe["contract"] or digest(prior) != row["submission_hash"]
            or _signature(prior["run"]) != signature):
        return {"hit": False, "reason": "no_match"}
    links = json.loads(row["report_json"])["changesets"]
    for link in links:
        change = engine.db.first("SELECT status FROM changeset WHERE id=? AND actor=?", (link["id"], actor))
        if not change or change["status"] not in ("proposed", "review_required", "approved", "published"):
            return {"hit": False, "reason": "review_changed"}
    candidates = {k: prior[k] for k in ("instances", "relations", "rule_signals", "unmapped_facts") if k in prior}
    report = engine.evaluate({**probe, **candidates})
    if report["status"] != "accepted" or any(i["outcome"] not in ("matched", "new", "upstream_required")
            or any(f["outcome"] not in ("accepted", "already_present", "upstream_required") for f in i.get("fields", []))
            for i in report["instances"]):
        return {"hit": False, "reason": "recheck_failed"}
    return {"hit": True, "submission_id": prior["submission_id"], "candidates": candidates, "report": report,
            "existing_changesets": [link["id"] for link in links]}
