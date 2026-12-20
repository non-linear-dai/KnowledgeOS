"""Position-sensitive source alignment and table evidence constraints."""
import re
from collections import defaultdict, deque

from .core import digest


def _keys(blocks):
    # A change of row identity, unit or enclosing column header can reinterpret
    # unchanged numbers. Invalidate the row / table conservatively.
    headers, rows = defaultdict(list), defaultdict(list)
    for block in blocks:
        if cell := block.get("table"):
            table = cell["table_id"]
            signature = digest({k: v for k, v in block.items() if k not in ("id", "order")})
            rows[table, cell["row"]].append(signature)
            if cell.get("header") or cell["row"] == 0 or cell.get("row_span", 1) > 1:
                headers[table].append(signature)
        elif block["type"] == "table":
            headers[block["id"]].append(digest({k: v for k, v in block.items() if k != "order"}))
    header_hash = {k: digest(v) for k, v in headers.items()}
    row_hash = {k: digest(v) for k, v in rows.items()}
    for block in blocks:
        cell = block.get("table")
        context = ()
        if cell:
            table = cell["table_id"]
            context = header_hash.get(table), row_hash[table, cell["row"]]
        yield digest([{k: v for k, v in block.items() if k not in ("id", "order")}, context])


def block_diff(old, new):
    old = sorted(old, key=lambda b: b["order"])
    new = sorted(new, key=lambda b: b["order"])
    # Reserve identical stable IDs first. Otherwise an unchanged duplicate
    # can mask the edit/removal of the actual block cited as evidence.
    keys = {b["id"]: key for b, key in zip(old, _keys(old))}
    incoming = list(zip(new, _keys(new)))
    matched = {b["id"]: b["id"] for b, key in incoming if keys.get(b["id"]) == key}
    pool, pending = defaultdict(deque), []
    for identifier, key in keys.items():
        if identifier not in matched:
            pool[key].append(identifier)
    reserved = set(matched)
    for block, key in incoming:
        if block["id"] in reserved:
            continue
        if pool[key]:
            matched[pool[key].popleft()] = block["id"]
        else:
            pending.append(block)

    def position(block):
        cell = block.get("table") or {}
        return (block["type"], tuple(block.get("heading_path") or []), block.get("parent_id"),
                cell.get("table_id"), cell.get("row"), cell.get("col"))

    by_id, positions = {}, defaultdict(deque)
    for b in old:
        if b["id"] not in matched:
            by_id[b["id"]] = b
            positions[position(b)].append(b["id"])
    added, changed, used = [], [], set()
    for block in pending:
        previous = block["id"]
        if previous in used or previous not in by_id or by_id[previous]["type"] != block["type"]:
            candidates = positions[position(block)]
            while candidates and candidates[0] in used:
                candidates.popleft()
            previous = candidates.popleft() if candidates else None
        if previous is None:
            added.append(block["id"])
        else:
            used.add(previous)
            changed.append((previous, block["id"]))
    return {"added": added, "removed": [i for i in by_id if i not in used], "changed": changed,
            "unchanged_count": len(matched), "aligned": matched}


def _covers(label, value, axis):
    return (label["table_id"] == value["table_id"]
            and label[axis] <= value[axis] < label[axis] + label.get(axis + "_span", 1))


def identity_aligned(blocks, label, key):
    def actual(evidence):
        return [blocks[a["block_id"]]["table"] for a in evidence
                if blocks[a["block_id"]].get("table") and a.get("role") != "label"]
    labels, keys = actual(label), actual(key)
    vertical = all(any(a.get("role") == "label" for a in group) for group in (label, key))
    return all(_covers(l, k, "row") or _covers(k, l, "row") or (vertical and _covers(l, k, "col"))
               for l in labels for k in keys)


def table_error(blocks, anchors, identity, value):
    """Check every value against its own header or row label and entity row."""
    def cell(anchor):
        return blocks[anchor["block_id"]].get("table")

    values = [a for a in anchors if a.get("role", "value") == "value"]
    labels = [a for a in anchors if a.get("role") in ("label", "header")]
    units = [a for a in anchors if a.get("role") == "unit"]
    owners = [cell(a) for a in identity if cell(a) and a.get("role") != "label"]
    owner_labels = [cell(a) for a in identity if cell(a) and a.get("role") == "label"]
    if not any(cell(a) for a in values + labels + units):
        return None
    if not labels or not all(cell(a) for a in labels + values + units):
        return "表格取值需要同表的表头或行标签证据"
    for anchor in values:
        v = cell(anchor)
        for a in labels + units:
            c = cell(a)
            if c == v and a in units:
                continue
            column = (c.get("header") or a.get("role") == "header" and c["row"] == 0)
            if column:
                valid = _covers(c, v, "col") and c["row"] < v["row"]
            else:
                valid = _covers(c, v, "row") and c["col"] < v["col"]
            if not valid:
                return "字段名、单位与取值不在同一表格的对应列或行，请按坐标重新定位"
        vertical = (owner_labels and all(a.get("role") == "label" and cell(a)["col"] == 0 for a in labels)
                    and all(_covers(owner, v, "col") and any(_covers(h, owner, "row") and h["col"] == 0
                                                              for h in owner_labels) for owner in owners))
        if owners and not vertical and not all(_covers(owner, v, "row") for owner in owners):
            return "实例名称或编码与取值不属于同一表格记录"
    unit = value.get("unit_raw")
    if unit and not any(re.search(r"(?<![a-zA-Z])" + re.escape(unit) + r"(?![a-zA-Z])", a["quote"])
                        for a in values + units + labels):
        return "单位没有来自取值、表头或单位单元格的原文证据"
    return None
