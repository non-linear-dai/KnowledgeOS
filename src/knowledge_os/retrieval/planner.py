"""Literal query templates and bounded, type-scoped vocabulary expansion."""
from __future__ import annotations

from datetime import datetime, timezone
import re

from ..core import ValidationError, load_yaml

MODES = ("keyword", "vector", "hybrid", "hybrid_research", "structured_first", "temporal_graph_first")


def normalize(text):
    return " ".join(text.casefold().split())


def load_rules(config, ontology, predicates):
    path = config.control / "retrieval.yaml"
    rules = load_yaml(path) if path.exists() else {}
    relations = {r["id"] for r in ontology.get("relation_types", [])}
    patterns = {}
    if not isinstance(rules.get("intents", []), list) or not isinstance(rules.get("modifiers", []), list):
        raise ValidationError("retrieval intents and modifiers must be lists")
    for group in rules.get("modifiers", []):
        if not isinstance(group, list) or not 1 <= len(group) <= 8 or not all(isinstance(s, str) and s.strip() for s in group):
            raise ValidationError("invalid retrieval modifier group")
    for intent in rules.get("intents", []):
        if not isinstance(intent, dict) or not isinstance(intent.get("patterns"), list) or not intent["patterns"]:
            raise ValidationError("invalid retrieval intent")
        steps = intent.get("steps")
        if not isinstance(steps, list) or not 1 <= len(steps) <= 3 or any(
                not isinstance(s, str) or not s or s[0] not in "+-" or s[1:] not in relations for s in steps):
            raise ValidationError("retrieval paths require 1–3 registered directed relations")
        for pattern in intent["patterns"]:
            if not isinstance(pattern, str) or pattern.count("{}") != 1 or normalize(pattern) == "{}" or normalize(pattern) in patterns:
                raise ValidationError("invalid or duplicate retrieval pattern")
            patterns[normalize(pattern)] = steps
    facts = {}
    if not isinstance(rules.get("facts", {}), dict):
        raise ValidationError("retrieval facts must be a mapping")
    for key, forms in rules.get("facts", {}).items():
        if key not in predicates or not isinstance(forms, list):
            raise ValidationError("unknown retrieval predicate or missing forms")
        for form in forms:
            if not isinstance(form, str) or form.count("{}") != 1 or normalize(form) in {*patterns, *facts, "{}"}:
                raise ValidationError("invalid or duplicate retrieval fact pattern")
            facts[normalize(form)] = key
    concepts = {item["id"] for item in ontology.get("concept_types", [])}
    terms = rules.get("terms", {})
    if not isinstance(terms, dict):
        raise ValidationError("retrieval terms must be a mapping")
    for concept, groups in terms.items():
        if concept not in concepts or not isinstance(groups, list):
            raise ValidationError("unknown retrieval concept or missing term groups")
        for group in groups:
            if not isinstance(group, list) or not 2 <= len(group) <= 24 or not all(isinstance(t, str) and t.strip() for t in group):
                raise ValidationError("invalid retrieval term group")
    paths = rules.get("context_paths", [])
    if (not isinstance(paths, list) or len(paths) > 8 or any(
            not isinstance(path, list) or not 1 <= len(path) <= 2 or any(
                not isinstance(step, str) or not step or step[0] not in "+-" or step[1:] not in relations
                for step in path) for path in paths)):
        raise ValidationError("context paths require 1–2 registered directed relations")
    advisory = rules.get("advisory_concepts", [])
    if not isinstance(advisory, list) or any(not isinstance(c, str) or c not in concepts for c in advisory):
        raise ValidationError("unknown advisory concept")
    return {"context_paths": paths, "advisory_concepts": advisory,
            "terms": terms, "patterns": dict(sorted(patterns.items(), key=lambda p: -len(p[0]))),
            "facts": dict(sorted(facts.items(), key=lambda p: -len(p[0]))),
            "modifiers": rules.get("modifiers", [])}


def parse_time(term, as_of):
    # Date-only prefixes denote midnight UTC. Never silently override an explicit instant.
    date = re.match(r"^(?:截至\s*|as of\s+)?(\d{4})\s*[-年]\s*(\d{1,2})\s*[-月]\s*(\d{1,2})(?:\s*日|(?=\s|[,，]))[\s,，]*", term, re.I)
    try:
        if date:
            instant = datetime(*map(int, date.groups()), tzinfo=timezone.utc)
            if not as_of:
                as_of = instant.isoformat().replace("+00:00", "Z")
            term = term[date.end():]
        if as_of is not None:
            value = datetime.fromisoformat(str(as_of).replace("Z", "+00:00"))
            if value.tzinfo is None or (date and instant.date() != value.astimezone(timezone.utc).date()):
                raise ValidationError("as_of requires a timezone and must agree with the query date")
    except ValueError as exc:
        raise ValidationError("invalid retrieval date") from exc
    return term, as_of


def intent(term, rules, kind="patterns"):
    text = normalize(term).rstrip("?？。").strip()
    for pattern, steps in rules[kind].items():
        start, end = pattern.split("{}")
        if text.startswith(start) and text.endswith(end):
            anchor = text[len(start):len(text)-len(end)].strip()
            if anchor:
                return anchor, steps
    return text, []


def term_groups(registry):
    for concept, groups in registry.retrieval["terms"].items():
        for group in groups:
            yield concept, group
    for scheme in registry.vocabularies.values():
        for entry in scheme["terms"]:
            labels = list(entry["pref_labels"].values())
            for values in entry.get("alt_labels", {}).values():
                labels.extend(values)
            yield entry.get("concept_ref"), labels


def typed_description(term, registry):
    """Recognize a concept label and literal description without guessing an entity."""
    match = re.fullmatch(r"哪[些个家]\s*(.+?)\s*(?:属于|定位为|包含)\s*(.+?)(?:定位)?", term)
    if not match:
        return term, None
    label, description = match.groups()
    concepts = {concept for concept, labels in term_groups(registry)
                if concept and label in {normalize(value) for value in labels}}
    return (description.strip(), concepts.pop()) if len(concepts) == 1 else (term, None)


def expansions(term, registry):
    """Yield (literal, required concept, relaxed modifier). Do not infer identity."""
    modifiers = next((group for group in registry.retrieval["modifiers"] if any(term.startswith(m) for m in group)), [])
    prefix = next((m for m in modifiers if term.startswith(m)), "")
    base = term[len(prefix):].strip()
    if prefix and not base:
        for word in modifiers:
            if word != term:
                yield word, None, False
        return
    seen = set()
    for concept, labels in term_groups(registry):
        if base not in {normalize(v) for v in labels}:
            continue
        for modifier in [*modifiers, ""]:
            for label in labels:
                value = normalize(modifier + label)
                key = (value, concept, bool(prefix and not modifier))
                if value != term and key not in seen:
                    seen.add(key)
                    yield key
                    if len(seen) >= 24:
                        return
