"""Bounded, offline readers for rehearsal. No URL fetching, formulas or macros."""
from __future__ import annotations

import csv
import io
import os
import json
import posixpath
import re
import subprocess
import sys
import zipfile
from pathlib import Path

from defusedxml import ElementTree as XML


class MaterialError(ValueError):
    """User-facing reader diagnostic."""


class Material:
    def __init__(self):
        self.blocks = []
        self.notes = set()
        self.length = 0

    def add(self, kind, text, **extra):
        self.length += len(text)
        if len(self.blocks) >= 20000 or self.length > 1_000_000 or len(text) > 100000:
            raise MaterialError("材料过长，请按工作表或章节拆分")
        index = len(self.blocks)
        block = dict(id=f"b{index}", order=index, type=kind, text=text, **extra)
        self.blocks.append(block)
        return block["id"]

    def table(self, title, rows, **extra):
        parent = self.add("table", title, **extra)
        for row, col, text, span in rows:
            if text.strip():
                self.add("table_cell", text, parent_id=parent,
                         table=dict(table_id=parent, row=row, col=col, **span), **extra)

    def lines(self, text, **extra):
        path = []
        for line in text.splitlines():
            if not line.strip():
                continue
            if re.match(r"^(#+\s|[一二三四五六七八九十]+、)", line):
                path = [line]
                self.add("heading", line, **extra)
            else:
                self.add("paragraph", line, heading_path=path, **extra)


def _coord(ref):
    match = re.fullmatch(r"([A-Z]{1,3})([1-9][0-9]{0,6})", ref)
    if not match:
        raise MaterialError("工作表坐标无效")
    col = 0
    for letter in match[1]:
        col = col * 26 + ord(letter) - 64
    return int(match[2]) - 1, col - 1


def _text(node):
    return "".join(t.text or "" for t in node.iterfind(".//{*}t"))


def _workbook(doc, archive, read):
    shared = [_text(si) for si in read("xl/sharedStrings.xml")] if "xl/sharedStrings.xml" in archive.namelist() else []
    paths = {rel.get("Id"): posixpath.normpath(posixpath.join("xl", rel.get("Target", ""))).lstrip("/")
             for rel in read("xl/_rels/workbook.xml.rels") if rel.get("TargetMode") != "External"}
    for sheet in read("xl/workbook.xml").iterfind(".//{*}sheet"):
        if sheet.get("state", "visible") != "visible":
            doc.notes.add("已跳过隐藏工作表")
            continue
        rel = next(v for k, v in sheet.attrib.items() if k.endswith("}id"))
        root = read(paths[rel])
        spans = {}
        for merge in root.iterfind(".//{*}mergeCell"):
            start, end = map(_coord, merge.get("ref").split(":"))
            spans[start] = dict(row_span=end[0]-start[0]+1, col_span=end[1]-start[1]+1)
        cells = []
        for row in root.iterfind(".//{*}row"):
            if row.get("hidden") in ("1", "true"):
                doc.notes.add("已跳过隐藏行")
                continue
            for cell in row.findall("{*}c"):
                pos = _coord(cell.get("r"))
                if cell.find("{*}f") is not None or cell.get("t") in ("e", "b"):
                    doc.notes.add("公式、错误值和布尔值已跳过，请核对原表")
                    continue
                v = cell.findtext("{*}v") or ""
                if cell.get("t") == "s":
                    if not v.isdigit() or int(v) >= len(shared):
                        raise MaterialError("共享字符串索引无效")
                    v = shared[int(v)]
                if cell.get("t") == "inlineStr":
                    v = _text(cell)
                if cell.get("s") and cell.get("t", "n") == "n":
                    doc.notes.add("使用工作表底层数值，日期、百分比和前导零等显示格式需核对")
                cells.append((*pos, v, spans.get(pos, {})))
        title = sheet.get("name", "")
        doc.table(title, cells, heading_path=[title])


def _office(doc, data, ext):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        if len(archive.infolist()) > 1500 or sum(i.file_size for i in archive.infolist()) > 32 * 2**20:
            raise MaterialError("Office 文件展开后过大，请拆分")
        seen = set()

        def read(name):
            if name in seen or not name.endswith((".xml", ".rels")):
                raise MaterialError("Office 文件结构异常")
            seen.add(name)
            return XML.fromstring(archive.read(name), forbid_dtd=True)

        if any("/media/" in name for name in archive.namelist()):
            doc.notes.add("嵌入图片未作为文字解析，请单独识别图片")
        if ext == "xlsx":
            return _workbook(doc, archive, read)
        if ext == "docx":
            pages = [(None, read("word/document.xml").find("{*}body"))]
        else:
            slides = sorted((int(m[1]), name) for name in archive.namelist()
                            if (m := re.fullmatch(r"ppt/slides/slide(\d+)\.xml", name)))
            pages = [(i, read(name).find(".//{*}spTree")) for i, name in slides]
        for page, body in pages:
            extra = {"page": page} if page else {}
            for item in body:
                if item.tag.endswith("}tbl"):
                    table = item
                else:
                    table = item.find(".//{*}tbl")
                if table is not None:
                    cells = []
                    for r, row in enumerate(table.findall("{*}tr")):
                        col = 0
                        for c in row.findall("{*}tc"):
                            span = c.find(".//{*}gridSpan")
                            n = int(next(iter(span.attrib.values()))) if span is not None else 1
                            cells.append((r, col, _text(c), {"col_span": n}))
                            col += n
                    doc.table("", cells, **extra)
                else:
                    for par in ([item] if item.tag.endswith("}p") else item.findall(".//{*}p")):
                        doc.lines(_text(par), **extra)


def _transcript(doc, text):
    for group in re.split(r"\n\s*\n", text.replace("\r", "")):
        timestamp = r"(?:(\d{1,3}):)?(\d\d):(\d\d)[.,](\d{3})"
        match = re.search(timestamp + r"\s+-->\s+" + timestamp + r"[^\n]*\n", group)
        if not match:
            continue
        def ms(h, m, s, f):
            return ((int(h or 0)*60 + int(m))*60 + int(s))*1000 + int(f)
        utterance = group[match.end():].strip()
        speaker = re.match(r"<v ([^>]+)>", utterance)
        doc.add("speaker_turn", utterance, time={"start_ms": ms(*match.groups()[:4]), "end_ms": ms(*match.groups()[4:])},
                **({"speaker": speaker[1]} if speaker else {}))


def _vision(data, pages):
    if sys.platform != "darwin":
        raise MaterialError("此环境没有本地 Vision，请用外部 Agent 提交带坐标与置信度的 OCR 块")
    cmd = ["/usr/bin/swift"]
    sdk = os.environ.get("KNOWLEDGEOS_VISION_SDK")
    default = Path("/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk")
    if not sdk and default.exists():
        sdk = str(default.resolve())
    if sdk:
        cmd.extend(["-sdk", sdk])
    cmd.extend([str(Path(__file__).with_name("recognize.swift")), *map(str, pages)])
    try:
        result = subprocess.run(cmd, input=data, capture_output=True, timeout=35)
    except subprocess.TimeoutExpired as exc:
        raise MaterialError("本机文字识别超时，请分批识别或提供外部 OCR 结果") from exc
    if result.returncode or len(result.stdout) > 6_000_000:
        raise MaterialError("本地文字识别失败，请检查 Swift 和 Vision 或提供 OCR 结果")
    return json.loads(result.stdout)


def parse(data, ext):
    doc = Material()
    if ext in ("xlsx", "docx", "pptx"):
        _office(doc, data, ext)
    elif ext in ("pdf", "png", "jpg", "jpeg"):
        pages, scan = {}, []
        if ext == "pdf":
            from pypdf import PdfReader
            reader = PdfReader(io.BytesIO(data))
            if reader.is_encrypted or len(reader.pages) > 80:
                raise MaterialError("请先解密 PDF 并将样本拆分至 80 页以内")
            for i, page in enumerate(reader.pages, 1):
                pages[i] = page.extract_text() or ""
                if not pages[i].strip():
                    scan.append(i)
        if len(scan) > 12:
            raise MaterialError("每次最多识别 12 页扫描件")
        if scan or ext != "pdf":
            for line in _vision(data, scan):
                if line.pop("cpu_fallback", False):
                    doc.notes.add("本机 Vision 默认计算失败，已使用 CPU 重试，识别结果仍需核对")
                if line.pop("retry", False):
                    doc.notes.add("已对低置信度区域复识，采用两次读数一致且识别质量更高的结果")
                doc.add("paragraph", **line)
            doc.notes.add("已用本机 Vision 识别文字，区域坐标为页面比例，请核对数字与单位")
        for page, content in pages.items():
            if page in scan and not any(b.get("page") == page for b in doc.blocks):
                doc.notes.add(f"第 {page} 页未识别到文字")
            doc.lines(content, page=page)
        doc.blocks.sort(key=lambda b: b["page"])
        for i, block in enumerate(doc.blocks):
            block["order"] = i
    elif ext in ("csv", "tsv", "txt", "md", "srt", "vtt"):
        try:
            text = data.decode("utf-8-sig")
        except UnicodeDecodeError:
            text = data.decode("gb18030")
            doc.notes.add("已按 GB18030 解码")
        if "\x00" in text:
            raise MaterialError("请提供 UTF-8 或 GB18030 文本")
        if ext in ("csv", "tsv"):
            rows = csv.reader(io.StringIO(text, newline=""), delimiter="," if ext == "csv" else "\t", strict=True)
            doc.table("", ((r, c, value, {}) for r, row in enumerate(rows) for c, value in enumerate(row)))
        elif ext in ("srt", "vtt"):
            _transcript(doc, text)
        else:
            doc.lines(text)
    else:
        raise MaterialError("请提供支持的文件或外部 Agent 解析的来源块")
    if not any(b["text"].strip() and b["type"] != "table" for b in doc.blocks):
        raise MaterialError("未找到可读取的文字或单元格，请检查材料或使用外部解析器")
    return {"blocks": doc.blocks, "notes": sorted(doc.notes)}


if __name__ == "__main__":
    # Run complex readers outside the HTTP process with a bounded lifetime.
    if sys.platform.startswith("linux"):
        import resource
        resource.setrlimit(resource.RLIMIT_AS, (768 * 2**20, 768 * 2**20))
    try:
        output = parse(sys.stdin.buffer.read(), sys.argv[1])
    except Exception as exc:
        output = {"error": str(exc) if isinstance(exc, MaterialError) else "无法解析该文件，请检查格式、内容和文件大小"}
    sys.stdout.buffer.write(json.dumps(output, ensure_ascii=False).encode())
