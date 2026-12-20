"use client";

import { useState, useRef } from "react";
import { ChevronDown } from "lucide-react";
import { proposalSections, valueRows, type DiffRow } from "./change-diff";
import type { ChangeRecord } from "./changesets-api";

/** Shared presentation for case results and selected process details. */
export function ReadableContent({ value }: { value: unknown }) {
  return <dl className="change-readable-content">{valueRows(undefined, value).map((row, index) => <div key={index}><dt>{row.field}</dt><dd>{row.after}</dd></div>)}</dl>;
}

export function DiffTable({ rows, created = false, beforeKnown = true }: { rows: DiffRow[]; created?: boolean; beforeKnown?: boolean }) {
  if (!rows.length) return <p className="change-section-note change-no-diff">没有字段变化。</p>;
  const compare = !created && beforeKnown;
  return <div className="change-diff-wrap"><table className="change-diff">
    <caption className="sr-only">{compare ? "修改前后对比" : created ? "新增内容" : "本次提交的内容"}</caption>
    <thead><tr><th scope="col">更改项</th>{compare && <th scope="col">修改前</th>}<th scope="col">{compare ? "修改后" : created ? "新增内容" : "提交内容"}</th></tr></thead>
    <tbody>{rows.map((row, index) => <tr key={index} data-changed={row.changed} data-code={["标识", "版本", "格式版本", "文件"].includes(row.field)}><th scope="row">{row.field}</th>{compare && <td data-label="修改前" className="change-before">{row.before}</td>}<td data-label={compare ? "修改后" : created ? "新增内容" : "提交内容"} className={row.changed && (created || beforeKnown) ? "change-after" : ""}>{row.after}</td></tr>)}</tbody>
  </table></div>;
}

/** The primary review surface: actual changes first, context on demand, no raw payloads. */
export function ProposalChanges({ change }: { change: ChangeRecord }) {
  const [showUnchanged, setShowUnchanged] = useState(false);
  const content = useRef<HTMLElement>(null);
  const sections = proposalSections(change);
  const unchanged = sections.reduce((count, section) => count + section.rows.filter(row => !row.changed).length, 0);
  const comparable = sections.every(section => section.beforeKnown);
  const changed = sections.reduce((count, section) => count + section.rows.filter(row => row.changed).length, 0);
  const displayed = sections.map(section => showUnchanged ? section.rows : section.rows.filter(row => row.changed));
  function locate(value: string) {
    const [section, row] = value.split(":").map(Number);
    const panel = content.current?.querySelectorAll<HTMLDetailsElement>(".change-comparison")[section];
    if (!panel) return;
    panel.open = true;
    const field = panel.querySelectorAll<HTMLElement>("tbody th")[row];
    if (!field) return;
    field.tabIndex = -1;
    field.focus({ preventScroll: true });
    field.scrollIntoView({ block: "center" });
  }
  return <section ref={content} className="change-section change-primary-content" aria-label="具体更改内容">
    <div className="change-diff-heading"><div><h3>具体更改</h3><p>{comparable ? `${sections.length} 个对象 · ${changed} 处更改` : `${sections.length} 个对象 · 查看本次提交内容`}</p></div>
      {unchanged > 0 && <label className="change-context-toggle"><input type="checkbox" checked={showUnchanged} onChange={event => setShowUnchanged(event.target.checked)} />显示未变化内容（{unchanged}）</label>}
    </div>
    {(sections.length > 1 || changed + (showUnchanged ? unchanged : 0) > 6) &&
      <select className="change-jump" aria-label="定位更改项" value="" onChange={event => locate(event.target.value)}>
        <option value="" disabled>定位更改项…</option>
        {sections.map((section, i) => displayed[i].length > 0 && <optgroup label={section.label} key={section.id}>
          {displayed[i].map((row, j) => <option key={j} value={`${i}:${j}`}>{row.field}</option>)}
        </optgroup>)}
      </select>}
    {Array.isArray(change.patch) && change.patch[0]?.path === "" && <details className="change-supporting">
      <summary>查看分类、来源与完整属性</summary><ReadableContent value={change.patch[0].value}/>
    </details>}
    {sections.map((section, index) => {
      const rows = displayed[index];
      return <details className="change-comparison" open key={section.id}>
        <summary><span className="change-operation-type" data-type={section.type}>{section.type}</span><span className="change-object-name"><strong>{section.label}</strong><small>{section.kind}</small></span><span className="change-object-count">{section.beforeKnown ? `${section.rows.filter(row => row.changed).length} 处更改` : `${rows.length} 项内容`}</span><ChevronDown size={16} aria-hidden="true" /></summary>
        {!section.beforeKnown && <p className="change-snapshot-note">此提案未保存修改前快照，以下为提交内容，无法确认与原内容的差异。</p>}
        <DiffTable rows={rows} created={section.created} beforeKnown={section.beforeKnown} />
      </details>;
    })}
  </section>;
}
