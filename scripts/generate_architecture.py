#!/usr/bin/env python3
"""Render reviewed architecture content and verify source fingerprints (stdlib only)."""
from __future__ import annotations

import argparse
from datetime import date
import hashlib
import html
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODEL = "docs/architecture.model.json"
OUTPUTS = ("docs/architecture.md", "docs/architecture.html", "prototype/ontology-studio/public/architecture.html",
           "docs/architecture.sources.json")
PATTERNS = ("scripts/personal.sh", "启动KnowledgeOS个人版.command", "pytests/test_personal.py", "pytests/test_libraries.py", "pytests/test_extraction_runner.py", "src/**/*.py", "src/**/*.swift", "pytests/test_extraction_materials.py", "control/**/*", "knowledge/**/*", "connectors/**/*", "evaluation/**/*",
            "prototype/ontology-studio/app/**/*", "docs/*.md", "pytests/test_extraction_evaluation.py",
            "pytests/test_architecture_docs.py", "scripts/generate_architecture.py", MODEL,
            "README.md", "ROADMAP.md", "AGENTS.md", "pyproject.toml", "prototype/ontology-studio/package.json", ".github/workflows/ci.yml")


def snapshot(root):
    paths = {path.relative_to(root).as_posix(): path for pattern in PATTERNS for path in root.glob(pattern)
             if path.is_file() and path.name not in {".gitkeep", ".DS_Store"}}
    return {name: hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).hexdigest()
            for name, path in sorted(paths.items()) if name not in OUTPUTS}


def render(root=ROOT):
    model = json.loads((root / MODEL).read_text(encoding="utf-8"))
    date.fromisoformat(model["reviewed_on"])
    components = {item["id"]: item for item in model["components"]}
    if len(components) != len(model["components"]):
        raise ValueError("duplicate architecture component")
    for item in components.values():
        for ref in item["refs"]:
            if not (root / ref).resolve().is_relative_to(root.resolve()) or not (root / ref).exists():
                raise ValueError(f"invalid architecture reference: {ref}")
    for origin, target, _ in model["flows"]:
        if origin not in components or target not in components:
            raise ValueError("unknown architecture flow endpoint")
    lines = [f"# {model['title']}", "", f"基线：{model['baseline']}。架构复核：{model['reviewed_on']}。", "", model["summary"], "",
             "本页由 `docs/architecture.model.json` 生成；源指纹用于检测漂移，不能替代人工架构复核。历史版本见 [architecture-v3.md](architecture-v3.md)。", "",
             "## 原则", ""]
    lines += [f"- {value}" for value in model["principles"]]
    lines += ["", "## 模块与实现", "", "| 模块 | 职责 | 实现依据 |", "|---|---|---|"]
    for item in components.values():
        refs = " · ".join(f"[{ref}](../{ref})" for ref in item["refs"])
        lines.append(f"| {item['name']} | {item['responsibility']} | {refs} |")
    lines += ["", "## 调用与数据流", ""]
    lines += [f"- {components[a]['name']} → {components[b]['name']}：{label}" for a, b, label in model["flows"]]
    lines += ["", "## 边界", ""] + [f"- {value}" for value in model["limits"]]
    markdown = "\n".join(lines) + "\n"
    esc = html.escape
    content = [f"<h1>{esc(model['title'])}</h1><p>{esc(model['baseline'])} · {esc(model['reviewed_on'])}</p>",
               f"<p>{esc(model['summary'])}</p><p>由架构模型生成，源指纹不代替人工复核。</p>", "<h2>原则</h2><ul>"]
    content += [f"<li>{esc(value)}</li>" for value in model["principles"]]
    content += ["</ul><h2>模块与实现</h2>"]
    for item in components.values():
        refs = " · ".join(f'<a href="https://github.com/non-linear-dai/KnowledgeOS/blob/main/{esc(ref, quote=True)}">{esc(ref)}</a>' for ref in item["refs"])
        content += [f'<section id="{esc(item["id"], quote=True)}"><h3>{esc(item["name"])}</h3><p>{esc(item["responsibility"])}</p><p>{refs}</p></section>']
    content += ["<h2>调用与数据流</h2><ul>"]
    content += [f"<li>{esc(components[a]['name'])} → {esc(components[b]['name'])}：{esc(label)}</li>" for a, b, label in model["flows"]]
    content += ["</ul><h2>边界</h2><ul>"] + [f"<li>{esc(value)}</li>" for value in model["limits"]] + ["</ul>"]
    page = ('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            f'<title>{esc(model["title"])}</title><style>body{{max-width:960px;margin:40px auto;padding:0 24px;font:16px/1.7 system-ui;color:#172033;background:#fff}}'
            'section{border:1px solid #ccd4df;border-radius:8px;padding:4px 20px;margin:16px 0}a{color:#164d96;overflow-wrap:anywhere}'
            '@media print{body{margin:0}section{break-inside:avoid}}</style><body><main>' + "\n".join(content) + '</main></body></html>\n')
    manifest = json.dumps({"reviewed_on": model["reviewed_on"], "baseline": model["baseline"], "sources": snapshot(root)}, ensure_ascii=False, indent=2) + "\n"
    return dict(zip(OUTPUTS, (markdown, page, page, manifest)))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    outputs = render()
    stale = [name for name, content in outputs.items()
             if not (ROOT / name).exists() or (ROOT / name).read_text(encoding="utf-8") != content]
    if args.check:
        if stale:
            print("Architecture outputs require review/regeneration: " + ", ".join(stale))
        return int(bool(stale))
    for name, content in outputs.items():
        (ROOT / name).parent.mkdir(parents=True, exist_ok=True)
        (ROOT / name).write_text(content, encoding="utf-8", newline="\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
