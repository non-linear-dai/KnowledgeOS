"""Versioned business outcomes. Operational records stay in the connector ledger."""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone

from .core import ConflictError, ValidationError, digest, json_text, utcnow

KIND = "experience_outcome"


def _timestamp(value):
    try:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        if dt.tzinfo is not None:
            return dt.astimezone(timezone.utc).isoformat()
    except (ValueError, OverflowError):
        pass
    raise ValidationError("outcome timestamp requires an explicit timezone")


def _normalize(mapping, record):
    from .connector import field

    def read(key):
        path = mapping.get(key + "_field")
        if not isinstance(path, str) or not path:
            raise ValidationError(f"missing outcome mapping: {key}_field")
        return field(record, path)

    system, obj = mapping.get("source_system"), mapping.get("source_object")
    identity, version = read("record_id"), read("version")
    if not all(isinstance(x, str) and re.fullmatch(r"[\w.-]{1,128}", x) for x in (system, obj, identity)):
        raise ValidationError("outcome identity requires stable system, object and record keys")
    if not re.fullmatch(r"[1-9][0-9]{0,17}", str(version)):
        raise ValidationError("outcome version must be a positive integer")
    case = read("case_id")
    deleted = read("deleted") if mapping.get("deleted_field") else False
    if not isinstance(case, str) or not case.strip() or not isinstance(deleted, bool):
        raise ValidationError("outcome requires a case ID and boolean deletion marker")
    result = None if deleted else read("result")
    if not deleted and result not in ("success", "mixed", "failure", "unverified"):
        raise ValidationError("invalid outcome classification")
    sample = read("validation_input") if not deleted and mapping.get("validation_input_field") else None
    if sample is not None and (not isinstance(sample, dict) or not sample):
        raise ValidationError("validation input must be a nonempty object")
    run = read("run_id") if mapping.get("run_id_field") else None
    if run is not None and (not isinstance(run, str) or not run):
        raise ValidationError("invalid outcome run ID")
    return dict(case_id=case, record_id=identity, result=result, deleted=deleted, version=str(version),
                observed_at=_timestamp(read("timestamp")), run_id=run, input_hash=digest(sample) if sample else None,
                source_ref=f"outcome:{system}:{obj}:{identity}", source_hash=digest(record))


def ingest(service, mapping, record, *, replay=False):
    data = _normalize(mapping, record)
    ref, case = data["source_ref"], data["case_id"]
    db = service.db
    with db.transaction():
        previous = db.first("SELECT * FROM source_ref WHERE id=?", (ref,))
        if previous:
            old = json.loads(previous["metadata_json"])
            if old.get("case_id") != case or old.get("run_id") != data["run_id"]:
                raise ConflictError("outcome cannot be reassigned to another case or run")
            if int(data["version"]) < int(old["version"]):
                return False
            if data["version"] == old["version"]:
                if old != data:
                    raise ConflictError("conflicting outcome version")
                return False
            if data["observed_at"] < old["observed_at"]:
                raise ConflictError("outcome timestamp regressed")
        if not replay:
            if not previous and not db.first("SELECT 1 FROM node WHERE id=? AND type='experience_case' AND lifecycle='active'", (case,)):
                raise ValidationError("outcome requires an active experience case")
            if data["run_id"]:
                run = db.first("SELECT recorded_at,record_json FROM durable.logic_run WHERE id=?", (data["run_id"],))
                if not run or data["observed_at"] < _timestamp(run["recorded_at"]):
                    raise ValidationError("missing run or outcome predates the decision")
                if not data["deleted"] and json.loads(run["record_json"])["input_hash"] != data["input_hash"]:
                    raise ValidationError("outcome run input mismatch")
            db.write("""INSERT INTO durable.connector_record(source_ref_id,source_hash,version,observed_at,record_json,mapping_json)
                        VALUES(?,?,?,?,?,?)""", (ref, data["source_hash"], data["version"], data["observed_at"],
                                               json_text(record), json_text(mapping)))
        db.write("""INSERT OR REPLACE INTO source_ref(id,source_system,source_object,source_record_id,source_timestamp,
                    source_version,source_hash,authority_class,locator,captured_at,metadata_json) VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
                 (ref, mapping["source_system"], mapping["source_object"], data["record_id"], data["observed_at"],
                  data["version"], data["source_hash"], KIND, ref, utcnow(), json_text(data)))
        if not replay:
            service.audit.stage(event_type="connector_delete" if data["deleted"] else "connector_ingest",
                                actor="connector", target_id=case, source_ref=ref,
                                before_hash=previous["source_hash"] if previous else None, after_hash=data["source_hash"],
                                reason="business outcome", payload={"version": data["version"], "run_id": data["run_id"]},
                                event_id=digest([ref, data["version"], data["source_hash"]]))
    if not replay:
        service.audit.flush()
    return True


def current(service, case):
    rows = service.db.execute("""SELECT metadata_json FROM source_ref WHERE authority_class=?
        AND json_extract(metadata_json,'$.case_id')=? ORDER BY id""", (KIND, case))
    return [json.loads(row["metadata_json"]) for row in rows]


def history(service, case):
    rows = service.db.execute("""SELECT c.mapping_json,c.record_json FROM durable.connector_record c
        JOIN source_ref s ON s.id=c.source_ref_id WHERE s.authority_class=? AND json_extract(s.metadata_json,'$.case_id')=?
        ORDER BY c.source_ref_id, CAST(c.version AS INTEGER)""", (KIND, case))
    return [_normalize(json.loads(row["mapping_json"]), json.loads(row["record_json"])) for row in rows]
