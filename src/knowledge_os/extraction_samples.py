"""Read-only material rehearsals. Produce protocol candidates, never publish or register."""
from __future__ import annotations

import base64
import binascii
import copy
import hashlib
import json
import mimetypes
import re
import subprocess
import sys
import threading
from collections import defaultdict
from pathlib import Path

from .core import ValidationError, digest, utcnow
from .extraction_v2 import PROTOCOL, RECIPE_FORMAT, _Evaluation, validate_asset
from .normalization import nfkc

_READERS = threading.BoundedSemaphore(2)
_UNIT = re.compile(r"^(.+?)\s*[（(\[]([^()\[\]（）]{1,24})[）)\]]$")
_PAIR = re.compile(r"^\s*([^:：\n]{1,80}?)\s*[:：]\s*(.+?)\s*$")


def read_sample(request, cache=None, actor=None):
    if "source" in request:
        if "filename" in request or "content_base64" in request:
            raise ValidationError("文件与已解析来源只能选择一种")
        source = request["source"]
        if not isinstance(source, dict):
            raise ValidationError("请输入解析后的来源")
        if not isinstance(source.get("original"), dict) or source["original"].get("inline_base64") is not None:
            raise ValidationError("已解析来源请使用原件 URI，或单独提供文件进行解析")

        return copy.deepcopy(source), ["基于外部解析结果验证，未读取原件"], "disabled"
    filename, encoded = request.get("filename"), request.get("content_base64")
    if not isinstance(filename, str) or not isinstance(encoded, str) or not encoded:
        raise ValidationError("请选择样本文件")
    try:
        raw = base64.b64decode(encoded, validate=True)
    except (ValueError, binascii.Error) as exc:
        raise ValidationError("样本编码无效") from exc
    if len(raw) > 5 * 2**20:
        raise ValidationError("单个样本不能超过 5 MiB")
    ext = Path(filename).suffix.lower().lstrip(".")
    if not re.fullmatch("[a-z]{2,5}", ext):
        raise ValidationError("文件扩展名无效")
    sha = hashlib.sha256(raw).hexdigest()
    key = (actor, ext, sha, "1.0.0")
    reuse = cache is not None and actor and request.get("reuse_parse") is True
    parsed = cache.get(key) if reuse else None
    status = "hit" if parsed is not None else "disabled"
    if parsed is None:
        parsed = _parse(ext, raw)
        if reuse:
            status = "stored" if cache.put(key, parsed) else "oversize"
    media = mimetypes.guess_type("file." + ext)[0] or "application/octet-stream"
    locator = "urn:sha256:" + sha
    source = {"protocol_version": PROTOCOL, "message_type": "source_document",
              "document": {"id": "sample:" + sha, "version": "1", "locator": locator,
                           "content_hash": sha, "kind": "sample", "mime_type": media, "captured_at": utcnow()},
              "original": {"sha256": sha, "media_type": media, "bytes": len(raw), "uri": locator},
              "parser": {"name": "offline-" + ext, "version": "1.0.0"}, "blocks": parsed["blocks"]}
    return source, parsed["notes"], status


def _parse(ext, raw):
    if not _READERS.acquire(False):
        raise ValidationError("文件解析繁忙，请稍后再试")
    try:
        worker = Path(__file__).with_name("material_parser.py")
        out = subprocess.run([sys.executable, "-I", str(worker), ext], input=raw,
                             capture_output=True, timeout=45, check=True)
        parsed = json.loads(out.stdout)
    except (subprocess.SubprocessError, ValueError) as exc:
        raise ValidationError("样本解析超时或失败，请拆分文件或改用外部解析结果") from exc
    finally:
        _READERS.release()
    if parsed.get("error"):
        raise ValidationError(parsed["error"])
    return parsed


def _name(value):
    return re.sub(r"[\s_-]+", "", nfkc(value).casefold())


def _index(concepts):
    """Index ontology labels once. Never guess ambiguous fields by fuzzy similarity."""
    result = defaultdict(set)
    for cid, concept in concepts.items():
        for term in [cid, *concept["labels"].values(), *concept["terms"].get("alt", [])]:
            for suffix in ("名称", "名", " name", ""):
                result[_name(term + suffix)].add((cid, "instance_label", None))
            for suffix in ("编码", "编号", "代码", " id", " code"):
                result[_name(term + suffix)].add((cid, "instance_key", None))
        for key in concept["identity"]["keys"]:
            for pattern in key.get("patterns", []):
                if pattern.get("description"):
                    for part in pattern["description"].split("或"):
                        result[_name(part)].add((cid, "instance_key", None))
        for prop in concept["properties"]:
            for term in [prop["predicate"], *prop["labels"].values(), *prop.get("terms", {}).get("alt", [])]:
                result[_name(term)].add((cid, "field", prop["predicate"]))
    return result


def _anchor(block, text, role, start=None):
    start = block["text"].index(text) if start is None else start
    return dict(block_id=block["id"], start=start, end=start + len(text), quote=text, role=role)


class Planner:
    def __init__(self, engine, source, concept, overrides):
        self.engine, self.source = engine, source
        allowed = engine.extractable()
        if concept and concept not in allowed:
            raise ValidationError("概念未开放抽取")
        self.concepts = {k: engine.concept_contract(k) for k in ([concept] if concept else allowed)}
        self.index = _index(self.concepts)
        self.published = defaultdict(set)
        for recipe in engine.select_recipes(source["document"].get("document_type"), None, self.concepts):
            for mapping in recipe["mappings"]:
                sel = mapping["selector"]
                if mapping["role"] == "relation" or not recipe["id"].startswith("sample_"):
                    continue
                self.published[sel["kind"], sel["pattern"]].add(
                    (mapping["concept"], mapping["role"], mapping.get("predicate")))
        self.groups, self.mappings, self.instances, self.occupied = {}, {}, [], {}
        self.repairs, self.overrides = [], {}
        self.issues_by_block = defaultdict(set)
        self.context = []
        self.quality = engine.profile["acceptance"]["min_confidence"]
        if overrides:
            # Literal labels only. Never execute a regex supplied by an untrusted upload.
            if not isinstance(overrides, list) or len(overrides) > 100:
                raise ValidationError("修正映射需要提供不超过 100 个标签")
            for m in overrides:
                if not isinstance(m, dict) or not isinstance(m.get("label"), str) or not 0 < len(m["label"]) <= 80:
                    raise ValidationError("无效的修正标签")
                cid, role, pred = m.get("concept"), m.get("role"), m.get("predicate")
                if cid not in self.concepts or role not in ("field", "instance_label", "instance_key"):
                    raise ValidationError("修正映射的概念或角色无效")
                if (role == "field" and pred not in [p["predicate"] for p in self.concepts[cid]["properties"]]
                        or role != "field" and pred is not None):
                    raise ValidationError("修正的字段未绑定到目标概念")
                self.overrides[m["label"]] = {(cid, role, pred)}

    def issue(self, kind, message, block):
        self.issues_by_block[block["id"]].add(kind)
        group = self.groups.setdefault((kind, message), dict(code=kind, message=message, count=0, block_ids=[]))
        group["count"] += 1
        if len(group["block_ids"]) < 8:
            group["block_ids"].append(block["id"])

    def options(self, title, kind):
        match = _UNIT.match(title)
        label = match[1] if match else title
        known = self.published.get((kind, "^" + re.escape(title) + "$"), set())
        return self.overrides.get(title, self.index.get(_name(label), set()) | known)

    def headers(self, labels, kind):
        # Prefer explicit identity columns. A common field such as lead time
        # alone cannot resolve which entity owns it.
        options = [self.options(label, kind) for label in labels]
        ids = {c for opts in options for c, role, _ in opts if role != "field"}
        if not ids and len(self.concepts) == 1:
            ids = set(self.concepts)
        if len(ids) != 1:
            return {}
        cid = next(iter(ids))
        resolved = {}
        for idx, (label, opts) in enumerate(zip(labels, options)):
            choices = [entry for entry in opts if entry[0] == cid]
            if not choices and _name(label) in ("名称", "name", "编号", "编码", "id", "code"):
                choices = [(cid, "instance_label" if _name(label) in ("名称", "name") else "instance_key", None)]
            if len(choices) != 1 or len(label) > 80:
                continue
            _, role, pred = choices[0]
            match = _UNIT.match(label)
            resolved[idx] = cid, role, pred, match[2].strip() if match else None
        return resolved

    def record(self, pairs, resolved, kind):
        # pairs: positional index -> (label block, label text, value block, value, offset)
        fields, identity, rules, units = [], {}, [], []
        cid = next(iter(resolved.values()))[0]
        seen = set()
        for i, (h, title, b, raw, start) in pairs.items():
            if i not in resolved:
                self.issue("unknown", f"未唯一匹配「{title[:60]}」，请定向核对该列", h)
                continue
            _, role, predicate, unit = resolved[i]
            if (role, predicate) in seen:
                self.issue("duplicate", "同一记录含重复标识或属性，需核对列含义", b)
                return
            seen.add((role, predicate))
            unreliable = [part for part in (h, b) if part.get("recognition_confidence", 1) < self.quality]
            if unreliable:
                for part in unreliable:
                    self.issue("recognition", "识别质量偏低，请重新识别该区域", part)
                if role != "field":
                    return
                continue
            if len(raw) > 2000 or not raw.strip():
                self.issue("length", "取值为空或过长，请缩小证据范围", b)
                continue
            mapping = dict(selector=dict(kind=kind, pattern="^" + re.escape(title) + "$"), concept=cid, role=role)
            if role == "field":
                mapping["predicate"] = predicate
                evidence = [_anchor(h, title, "header" if h.get("table", {}).get("header") else "label"),
                            _anchor(b, raw, "value", start)]
                field = dict(predicate=predicate, value={"raw": raw}, evidence=evidence)
                if unit and re.fullmatch(r"[+-]?[\d,.]+", nfkc(raw)):
                    units.append((field, unit, h))
                fields.append(field)
            else:
                identity[role] = dict(raw=raw, evidence=[_anchor(b, raw, "key" if role == "instance_key" else "subject", start)])
                if h.get("table") and not h["table"].get("header"):
                    identity[role]["evidence"].append(_anchor(h, title, "label"))
            rules.append((title, mapping))
        label = identity.get("instance_label") or identity.get("instance_key")
        if not label:
            self.issue("identity", "缺少可定位的名称或编号，未创建实例", next(iter(pairs.values()))[2])
            return
        key = identity.get("instance_key")
        if key:
            patterns = [p["pattern"] for k in self.concepts[cid]["identity"]["keys"] for p in k.get("patterns", [])]
            if patterns and not any(re.fullmatch(p, key["raw"]) for p in patterns):
                self.issue("identity", "编码不符合身份规则，请核对原文", next(iter(pairs.values()))[2])
                return
        identity_key = cid, _name((key or label)["raw"])
        item = dict(local_id=f"tmp:r{len(self.instances)+1}", concept=cid, label=label, fields=fields)
        if key:
            item["identity"] = {"key": key}
        if identity_key in self.occupied:
            self.issue("duplicate", "同一身份重复出现，请核对来源与版本", next(iter(pairs.values()))[2])
            self.occupied[identity_key]["duplicate"] = True
            return
        if len(self.instances) >= min(500, self.engine.profile["limits"]["max_instances"]):
            raise ValidationError("候选实例超过单次上限，请按工作表或章节拆分")
        for field, unit, header in units:
            # Never infer a unit from adjacent records. Copy it only from the mapped label.
            field["value"]["unit_raw"] = unit
            self.repairs.append(dict(block_id=header["id"], action=f"从对应字段名补取单位 {unit}"))
        self.occupied[identity_key] = item
        self.instances.append(item)
        for title, mapping in rules:
            self.mappings[kind, title, cid] = mapping

    def table(self, cells):
        rows = defaultdict(dict)
        for b in cells:
            rows[b["table"]["row"]][b["table"]["col"]] = b
        # Vertical key/value tables use a row label rather than a column header.
        if all(set(row) == {0, 1} for row in rows.values()):
            labels = [row[0]["text"].strip() for row in rows.values()]
            vertical = self.headers(labels, "table_header")
            if len(vertical) >= 2 and any(r[1] != "field" for r in vertical.values()) and any(r[1] == "field" for r in vertical.values()):
                pairs = {i: (row[0], labels[i], row[1], row[1]["text"].strip(), None) for i, row in enumerate(rows.values())}
                self.record(pairs, vertical, "table_header")
                return
        header, resolved = {}, {}
        span_headers = {}
        for i in sorted(rows):
            row = rows[i]
            # Only carry explicit vertical merges across header tiers, never data values.
            span_headers = {col: b for col, b in span_headers.items()
                            if i < b["table"]["row"] + b["table"]["row_span"]}
            if not header or span_headers or any(b["table"].get("header") for b in row.values()):
                row = {**span_headers, **row}
                span_headers.update({col: b for col, b in row.items() if b["table"].get("row_span", 1) > 1})
                labels = [b["text"].strip() for b in row.values()]
                found = self.headers(labels, "table_header")
                if any(r[1] != "field" for r in found.values()):
                    header = row
                    columns = list(row)
                    resolved = {columns[k]: v for k, v in found.items()}
                    for b in row.values():
                        b["table"]["header"] = True
                    continue
                self.issue("layout", "尚未识别带实例标识的表头，请核对表格布局", next(iter(row.values())))
                header = {}
                continue
            if any(c not in header for c in row):
                self.issue("layout", "存在没有表头的单元格，请核对错位列", next(iter(row.values())))
                continue
            if all(c in header and b["text"] == header[c]["text"] for c, b in row.items()):
                continue
            pairs = {col: (header[col], header[col]["text"].strip(), b, b["text"].strip(), None)
                     for col, b in row.items() if col in header}
            if pairs:
                self.record(pairs, resolved, "table_header")

    def run(self):
        tables, group, titles = defaultdict(list), [], set()
        def flush():
            if not group:
                return
            resolved = self.headers([p[1] for p in group], "key_value_label")
            if resolved:
                self.record(dict(enumerate(group)), resolved, "key_value_label")
            else:
                for part in group:
                    self.issue("layout", "无法确定键值记录所属概念，请补充标识或指定概念", part[0])
            group.clear()
            titles.clear()

        previous, last_end = None, None
        for block in sorted(self.source["blocks"], key=lambda b: b["order"]):
            if block.get("recognition_confidence", 1) < self.quality:
                self.issues_by_block[block["id"]].add("recognition")
            boundary = block.get("page"), block.get("speaker"), block.get("heading_path")
            time = block.get("time") or {}
            if previous != boundary or (last_end is not None and time.get("start_ms", last_end) - last_end > 5000):
                flush()
            previous, last_end = boundary, time.get("end_ms")
            if block["type"] == "table_cell":
                flush()
                tables[block["table"]["table_id"]].append(block)
            elif match := _PAIR.match(block["text"]):
                if match[1] in titles:
                    flush()
                titles.add(match[1])
                group.append((block, match[1], block, match[2], match.start(2)))
            else:
                flush()
                if block["text"].strip() and block["type"] not in ("table", "heading", "title"):
                    self.context.append(block)
        flush()
        for cells in tables.values():
            self.table(cells)
        self.instances = [item for item in self.instances if not item.pop("duplicate", False)]

    def recipe(self):
        if not self.mappings or not any(i["fields"] for i in self.instances):
            return None
        mappings = [self.mappings[key] for key in sorted(self.mappings)]
        name = "sample_" + digest(mappings)[:12]
        recipe = dict(format=RECIPE_FORMAT, id=name, version="1.0.0", document_types=[name], mappings=mappings)
        return recipe


def rehearse(engine, request, parsed=None):
    from .extraction_runtime import dispatch
    source, notes, cache_status = parsed or read_sample(request)
    engine.check_message(source, "source_document")
    if source["document"]["content_hash"] != source["original"]["sha256"]:
        raise ValidationError("来源与原件哈希不符")
    issues = engine._block_issues(source)
    if issues:
        raise ValidationError(issues[0]["message"])
    planner = Planner(engine, source, request.get("concept"), request.get("corrections"))
    if request.get("registry_fingerprint", engine.registry.fingerprint) != engine.registry.fingerprint:
        raise ValidationError("定义已变化，请重新预演文件")
    planner.run()
    recipe = planner.recipe()
    # Model suggestions are additive. They cannot replace a deterministic record or
    # move table values into prose to avoid row/column verification.
    additions = request.get("supplements", [])
    if not isinstance(additions, list) or len(additions) + len(planner.instances) > min(500, engine.profile["limits"]["max_instances"]):
        raise ValidationError("补抽实例格式或数量超限")
    planner.instances.extend(additions)
    doc = source["document"]
    concepts = sorted({i["concept"] for i in planner.instances}) or list(planner.concepts)
    if recipe:
        engine.recipes = {**engine.recipes, recipe["id"]: validate_asset(engine.registry, "recipe", recipe)}
    token = digest([doc["content_hash"], planner.instances, engine.registry.fingerprint])[:20]
    submission = dict(protocol_version=PROTOCOL, message_type="extraction_submission", mode="precheck",
                      submission_id="sample-" + token,
                      contract={"contract_id": "preview:" + token, "registry_fingerprint": engine.registry.fingerprint},
                      source={"document_id": doc["id"], "document_version": doc["version"], "content_hash": doc["content_hash"]},
                      run={"run_id": "preview-" + token, "agent": {"platform": "local", "name": "sample", "version": "1.0.0"},
                           "skill": {"id": "document-instance-extraction", "version": "1.1.0"},
                           "parser": source["parser"], "stages": [{"id": "mapping", "kind": "deterministic"}]},
                      instances=planner.instances)
    engine.check_message(submission, "extraction_submission")
    contexts = {b["id"] for b in planner.context}
    covered = set()
    seen_ids = set()
    for item in planner.instances:
        if item["local_id"] in seen_ids or item["concept"] not in planner.concepts:
            raise ValidationError("实例编号重复或超出本次抽取范围")
        seen_ids.add(item["local_id"])
    for item in additions:
        origin = item["label"]["evidence"][0]["block_id"]
        parts = [item["label"], (item.get("identity") or {}).get("key") or {}, *item.get("fields", [])]
        if (origin not in contexts or not item.get("fields")
                or any(a["block_id"] != origin for part in parts for a in part.get("evidence", []))):
            raise ValidationError("补抽名称、身份和字段需要来自同一段原文")
        covered.add(origin)
    for block in planner.context:
        if block["id"] not in covered:
            planner.issue("context", "自由文本需要 Agent 按上下文补抽", block)
    report = _Evaluation(engine, submission).run_snapshot({"concepts": concepts}, doc, source["blocks"])
    by_id = {b["id"]: b for b in source["blocks"]}
    results = {r["local_id"]: r for r in report["instances"]}
    passed = total = upstream = rejected = conflicts = 0
    for item in planner.instances:
        r = results[item["local_id"]]
        owner = by_id[item["label"]["evidence"][0]["block_id"]]
        for issue in r.get("issues", []):
            planner.issue(issue["code"], issue["message"], owner)
        field_results = {x["field_index"]: x for x in r.get("fields", [])}
        for i, field in enumerate(item["fields"]):
            total += 1
            f = field_results.get(i)
            if not f or f["outcome"] == "rejected" or r["outcome"] == "rejected":
                rejected += 1
            elif f["outcome"] == "upstream_required":
                upstream += 1
            elif f["outcome"] == "conflict":
                conflicts += 1
            if f and f["outcome"] in ("accepted", "already_present") and r["outcome"] in ("new", "matched"):
                passed += 1
            for issue in (f or {}).get("issues", []):
                planner.issue(issue["code"], issue["message"], by_id[field["evidence"][-1]["block_id"]])
    usable = sum(f["outcome"] != "rejected" for r in results.values() if r["outcome"] != "rejected" for f in r.get("fields", []))
    if not usable:
        recipe = None
    if not planner.instances:
        notes.append("未找到可可靠定位的实例，请按异常提示补充映射或让 Agent 定向补抽")
    plan = dispatch(source, planner.issues_by_block, request.get("models"), request.get("model_block_budget", 128))
    extra = {}
    if request.get("include_catalog") is True:
        extra["catalog"] = list(planner.concepts.values())
        extra["block_issues"] = {k: sorted(v) for k, v in planner.issues_by_block.items()}
    return dict(source=source, submission=submission, report=report, recipe=recipe, notes=notes, **extra,
                execution_plan=plan, parse_cache=cache_status,
                groups=list(planner.groups.values()), repairs=planner.repairs,
                totals=dict(instances=len(planner.instances), fields=total, passed=passed, upstream=upstream, rejected=rejected, conflicts=conflicts,
                            blocks=len(source["blocks"]), mappings=len(planner.mappings)))


def _realign(field, item, by_id, cells, index):
    """Only re-extract at a unique, known column × entity-row intersection."""
    anchors = field["evidence"]
    values = [a for a in anchors if a.get("role", "value") == "value"]
    heads = [a for a in anchors if a.get("role") == "header"]
    if len(values) != 1 or len(heads) != 1 or len(anchors) != 2:
        return None
    header = by_id[heads[0]["block_id"]]
    col = header.get("table", {})
    if not col.get("header") or col.get("col_span", 1) != 1:
        return None
    label = header["text"].strip()
    match = _UNIT.match(label)
    if (item["concept"], "field", field["predicate"]) not in index.get(_name(match[1] if match else label), set()):
        return None
    identity = item["label"]["evidence"] + item.get("identity", {}).get("key", {}).get("evidence", [])
    owners = [by_id[a["block_id"]].get("table", {}) for a in identity if a["block_id"] in by_id]
    if not owners or any(c.get("table_id") != col["table_id"] or c.get("row_span", 1) != 1
                         or c["row"] <= col["row"] or c["row"] != owners[0]["row"] for c in owners):
        return None
    target = cells.get((col["table_id"], owners[0]["row"], col["col"]))
    if not target or target["id"] == values[0]["block_id"] or target["table"].get("header"):
        return None
    raw = target["text"].strip()
    if not 0 < len(raw) <= 2000 or field.get("temporal") or field.get("qualifiers") or field.get("value", {}).get("ref"):
        return None
    old = values[0]["block_id"]
    field["value"] = {"raw": raw}
    if match and re.fullmatch(r"[+-]?[\d,.]+", nfkc(raw)):
        field["value"]["unit_raw"] = match[2].strip()
    field["evidence"] = [_anchor(header, label, "header"), _anchor(target, raw, "value")]
    field.pop("verification", None)
    return {"block_id": target["id"], "from_block_id": old, "action": "按同一实例行和已知属性列重新取值，需重新核验"}


def repair(engine, submission):
    """Recheck a registered snapshot. Do not guess missing values."""
    submission = copy.deepcopy(submission)
    report = engine.evaluate(submission)
    if any(i["code"] in ("CONTRACT_STALE", "SOURCE_UNKNOWN", "SOURCE_HASH_MISMATCH") for i in report["issues"]):
        return {"submission": submission, "report": report, "repairs": [], "rounds": 1}
    source = submission["source"]
    blocks = engine.source(source["document_id"], source["document_version"])["blocks"]
    by_id = {b["id"]: b for b in blocks}
    cells = {(c["table_id"], c["row"], c["col"]): b for b in blocks if (c := b.get("table"))}
    index = _index({c: engine.concept_contract(c) for c in {i["concept"] for i in submission["instances"]} if c in engine.concepts})
    repairs = []
    rounds = 1
    for _ in range(2):
        before = len(repairs)
        for item, result in zip(submission["instances"], report["instances"]):
            for r in result.get("fields", []):
                field = item["fields"][r["field_index"]]
                codes = {i["code"] for i in r.get("issues", [])}
                if "TABLE_EVIDENCE_MISMATCH" in codes:
                    change = _realign(field, item, by_id, cells, index)
                    if change:
                        repairs.append(change)
                if codes & {"QUOTE_MISMATCH", "ANCHOR_OUT_OF_RANGE", "QUOTE_NORMALIZED_MATCH"}:
                    for a in field["evidence"]:
                        block = by_id.get(a["block_id"])
                        if not block or block["text"].count(a["quote"]) != 1:
                            continue
                        start = block["text"].index(a["quote"])
                        if (a["start"], a["end"]) != (start, start + len(a["quote"])):
                            a.update(start=start, end=start + len(a["quote"]))
                            repairs.append(dict(block_id=block["id"], action="按块内唯一引文重算偏移"))
                if "UNIT_NOT_ALLOWED" in codes and "unit_raw" not in field["value"]:
                    headers = [a for a in field["evidence"] if a.get("role") in ("header", "label")]
                    if len(headers) == 1 and (match := _UNIT.match(headers[0]["quote"])) and match[2].strip():
                        field["value"]["unit_raw"] = match[2].strip()
                        repairs.append(dict(block_id=headers[0]["block_id"], action="补取字段名中的单位"))
        if before == len(repairs):
            break
        submission["submission_id"] = "repair-" + digest(submission)[:32]
        report = engine.evaluate(submission)
        rounds += 1
    return {"submission": submission, "report": report, "repairs": repairs, "rounds": rounds}
