import copy
import importlib.util
import json
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("architecture", ROOT / "scripts/generate_architecture.py")
architecture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(architecture)


def test_generated_views_and_fingerprints_are_current():
    for name, content in architecture.render().items():
        assert (ROOT / name).read_text(encoding="utf-8") == content, name
    sources = architecture.snapshot(ROOT)
    assert "src/knowledgeos_mcp/tools.py" in sources
    assert "src/knowledgeos_assistant/gateway.py" in sources
    assert "src/knowledge_os/extraction_evaluation.py" in sources
    assert not any(name.startswith("runtime/") or name in architecture.OUTPUTS for name in sources)


def test_architecture_detects_source_drift_and_rejects_unsafe_references(tmp_path):
    source = tmp_path / "src/new.py"
    source.parent.mkdir()
    source.write_bytes(b"a\r\n")
    first = architecture.snapshot(tmp_path)
    metadata = tmp_path / "prototype/ontology-studio/app/.DS_Store"
    metadata.parent.mkdir(parents=True)
    metadata.write_bytes(b"local Finder metadata")
    assert architecture.snapshot(tmp_path) == first
    source.write_bytes(b"a\n")
    assert architecture.snapshot(tmp_path) == first
    source.write_bytes(b"b\n")
    assert architecture.snapshot(tmp_path) != first
    model = copy.deepcopy(json.loads((ROOT / architecture.MODEL).read_text(encoding="utf-8")))
    model["components"][0]["refs"] = ["../../outside"]
    (tmp_path / "docs").mkdir()
    (tmp_path / architecture.MODEL).write_text(json.dumps(model), encoding="utf-8")
    with pytest.raises(ValueError, match="architecture reference"):
        architecture.render(tmp_path)
