"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useWorkspaceSession } from "../workspace-session";
import { canAccessWorkspace } from "../workspace-navigation";
import { extractSample } from "../assistant/assistant-api";
import { useExtractorStatus } from "../assistant/extractor-status";
import { FileSearch, ArrowRight, Loader2, Bot } from "lucide-react";
import { Button } from "@/components/ui/button";
import { tierNames, sampleBody, sampleFile, sampleLocation, object, type ExtractionAssets, type JsonRecord, type SampleResult } from "./extraction-api";
import { ImportPanel } from "./import-panel";
import "./sample-panel.css";

const status: Record<string, string> = {
  new: "新实例", matched: "匹配已有实例", rejected: "未通过", accepted: "可提案", conflict: "值有冲突",
  already_present: "已存在", upstream_required: "业务系统核对", draft: "缺少必填项", needs_resolution: "身份待确认",
};
const actions: Record<string, string> = {
  CONNECTOR_AUTHORITY_REQUIRED: "由业务系统维护，正式提交后转上游核对",
  REQUIRED_MISSING: "缺少必填信息，需从原件补抽",
  VALUE_UNPARSEABLE: "无法识别取值，请核对原文写法",
  UNIT_NOT_ALLOWED: "单位缺失或不适用，请核对表头和取值",
  VALUE_CONFLICT: "与已有值冲突，请核对版本及生效时间",
  IDENTITY_AMBIGUOUS: "存在多个身份候选，请补充编号或上下文",
  CONSTRAINT_VIOLATION: "取值违反业务约束，请核对原件",
  AUTHORITY_UNVERIFIED: "来源权威性需核实",
};
const demo = "设备编号,设备名称,额定功率(kW)\nEQ-701,一号测试台,7.5\nEQ-702,二号测试台,11\nEQ-703,三号测试台,待确认";

export function SamplePanel({ assets, onDraft }: { assets: ExtractionAssets; onDraft: (recipe: JsonRecord) => void }) {
  const extractor = useExtractorStatus();
  const { session } = useWorkspaceSession();
  const [modelRun, setModelRun] = useState(false);
  const [result, setResult] = useState<SampleResult>();
  const [uploaded,setUploaded] = useState(false);
  const [file, setFile] = useState<File>();
  const [concept, setConcept] = useState("");
  const [error, setError] = useState("");
  const [reuse, setReuse] = useState(false);
  const [busy, setBusy] = useState(false);
  const [focus, setFocus] = useState<string[]>([]);
  const [page, setPage] = useState(0);
  const [imageUrl, setImageUrl] = useState("");
  const source = useRef<HTMLElement>(null);
  const controller = useRef<AbortController | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const blocks = useMemo(() => new Map(result?.source.blocks.map(b => [b.id, b])), [result]);
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => () => { if (imageUrl) URL.revokeObjectURL(imageUrl); }, [imageUrl]);
  function show(ids: string[]) {
    setFocus(Array.from(new Set(ids)));
    source.current?.focus();
  }
  async function run(input: File, selected = concept, withModel = false) {
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true); setError(""); setModelRun(withModel);
    if (!withModel) { setImageUrl(""); setResult(undefined); setFocus([]); setFile(input); }
    setPage(0);
    try {
      const data = withModel ? await extractSample<SampleResult>(await sampleBody(input, selected, reuse), abort.signal)
        : await sampleFile(input, selected, abort.signal, reuse);
      if (abort.signal.aborted) return;
      if (/\.(png|jpe?g)$/i.test(input.name)) setImageUrl(URL.createObjectURL(input));
      setResult(data);
      const first = data.submission.instances[0];
      setFocus(first ? [...first.label.evidence, ...(first.identity?.key?.evidence ?? []), ...(first.fields[0]?.evidence ?? [])].map(a => a.block_id) : data.groups[0]?.block_ids ?? []);
    } catch (cause) {
      if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : "无法验证该样本");
    } finally { if (!abort.signal.aborted) setBusy(false); }
  }
  function clear() {
    controller.current?.abort(); setImageUrl(""); setFile(undefined); setResult(undefined); setError(""); setBusy(false); setFocus([]);
  }
  return <div className="change-detail-content sample-panel">
    <div className="change-title"><h2>样本验证</h2><p>从真实文件识别实例、核对字段归属并生成方案。只使用已发布的定义。样本发送到当前 KnowledgeOS 服务，预演不登记来源、不入库。核对后可展开「正式入库」单独提交。</p></div>
    <section className="change-section">
      <div className="sample-tools">
        <label>抽取范围<select disabled={busy} value={concept} onChange={e => { setConcept(e.target.value); if (file) void run(file, e.target.value); }}>
          <option value="">自动判断概念</option>
          {assets.concepts.filter(c => !c.excluded).map(c => <option key={c.id} value={c.id}>{c.terms.pref.zh || c.label}</option>)}
        </select></label>
        <input hidden ref={picker} type="file" accept=".csv,.tsv,.xlsx,.docx,.pptx,.pdf,.png,.jpg,.jpeg,.srt,.vtt,.txt,.md"
          onChange={e => { const picked = e.target.files?.[0]; e.target.value = ""; if (picked) { setUploaded(true); void run(picked); } }} />
        <Button disabled={busy} onClick={() => picker.current?.click()}><FileSearch />选择文件并验证</Button>
        <Button variant="outline" disabled={busy} onClick={() => { setUploaded(false); setConcept("equipment"); void run(new File(["一号测试台（设备编号 EQ-710）额定功率为7.5kW。"], "设备记录示例.txt"), "equipment"); }}>试用自由文本示例</Button>
        <Button variant="outline" disabled={busy} onClick={() => { setUploaded(false); setConcept(""); void run(new File([demo], "设备台账示例.csv"), ""); }}>试用设备台账示例</Button>
      </div>
      <p className="change-section-note">支持 XLSX、CSV、TSV、DOCX、PPTX、PDF、TXT、Markdown 和 SRT / VTT 字幕。图片与扫描件需服务端启用 macOS 文字识别。单文件上限 5 MiB。</p>
      <label className="change-section-note"><input type="checkbox" checked={reuse} disabled={busy} onChange={event => setReuse(event.target.checked)} /> 允许本账号在 5 分钟内复用服务端内存中的解析结果。清除样本只清空当前页面。</label>
      {file && <div className="sample-tools"><strong>{file.name}</strong>{busy && <span role="status"><Loader2 className="inline animate-spin" size={16} /> {modelRun ? "Agent 正在补抽和复检…" : "正在解析、匹配并校验…"}</span>}
        <Button size="sm" variant="ghost" onClick={clear}>{busy ? "取消" : "清除样本"}</Button></div>}
      <div className="sample-agent">
        <h3><Bot size={17} />Agent 补抽与纠错</h3>
        <p>{extractor.message}</p>
        {extractor.ready ? <>
          <p>点击试跑后，将未识别的标签、自由文本片段和概念定义发送给配置的模型，可能产生费用。只验证当前文件，不登记或提交。</p>
          <Button size="sm" disabled={!file || busy} onClick={() => { if (file) void run(file, concept, true); }}>用模型试跑当前文件</Button>
        </> : <p>仍可使用本地规则验证。{canAccessWorkspace("agents", session.permissions) && <Link className="logic-link" href="/agents">查看 Agent 接入设置</Link>}</p>}
      </div>
      {error && <p role="alert">{error}</p>}
    </section>
    {result && <>
      <section className="change-section">
        <h3 role="status">{result.totals.instances} 个候选实例 · {result.totals.fields} 个字段 · {result.totals.mappings} 条映射</h3>
        <p className="change-section-note">{{ hit: "已复用解析，已按当前配置复检", stored: "解析结果已暂存", oversize: "解析结果过大，未暂存", disabled: "未启用解析复用" }[result.parse_cache]}</p>
        {result.agent && <div className="sample-agent" role="status">
          <strong>{result.agent.ready ? "候选通过预演" : "仍有待处理项"} · 实例 {result.agent.before.instances} → {result.totals.instances} · 字段 {result.agent.before.fields} → {result.totals.fields}</strong>
          <p>模型调用 {result.agent.calls} 次，纠错重试 {result.agent.retries} 次。补充 {result.agent.mappings} 条映射、{result.agent.additions} 个实例。</p>
          {result.agent.warnings.map(message => <p key={message}>{message}</p>)}
        </div>}
        {result.execution_plan && <details open><summary>{result.agent ? "复检结果" : "建议分工"} · {result.execution_plan.deterministic} 块{result.agent ? "无需继续处理" : "沿用规则结果"}，{result.execution_plan.model_blocks} 块{result.agent ? "待核实" : "交给模型"}</summary>
          <p className="change-section-note">{!result.agent && "本次仅使用规则，未调用外部模型。"}选择一组查看对应原文。</p>
          {result.execution_plan.tasks.map(t => <button key={t.tier} className="sample-group" onClick={() => show(t.block_ids)}>{tierNames[t.tier]} · {t.block_ids.length} 块 <ArrowRight size={14} /></button>)}
          {result.execution_plan.deferred.map(t => <button key={t.tier} className="sample-group" onClick={() => show(t.block_ids)}>待处理 · {tierNames[t.tier]} {t.block_ids.length} 块 · {t.reason === "budget" ? "达到处理上限" : "暂无可用模型"}</button>)}
        </details>}
        {!!result.repairs.length && <details><summary>自动补取单位 {result.repairs.length} 次</summary>
          {[...new Set(result.repairs.map(r => r.action))].map(action => <p key={action}>{action}</p>)}</details>}
        {result.notes.map(note => <p key={note}>{note}</p>)}
        {result.groups.map((g, i) => <button key={i} className="sample-group" onClick={() => show(g.block_ids)}>
          <span>{actions[g.code] || (/^[a-z]+$/.test(g.code) ? g.message : "需要进一步核对原文")} · {g.count} 项</span><span>看原文 <ArrowRight size={14} /></span>
        </button>)}
      </section>
      {file && !busy && uploaded && session.permissions.includes("extract") &&
        <ImportPanel key={result.source.document.content_hash} file={file} result={result} />}
      <section className="sample-grid">
        <div><h3>实例与取值</h3>
          {result.submission.instances.slice(page * 15, page * 15 + 15).map((item, index) => {
            const review = result.report.instances[page * 15 + index];
            const card = assets.concepts.find(c => c.id === item.concept);
            const key = item.identity?.key;
            const owner = [...item.label.evidence, ...(key?.evidence ?? [])].map(a => a.block_id);
            return <article key={item.local_id}>
              <button onClick={() => show(owner)}><strong>{item.label.raw}{key && key.raw !== item.label.raw && ` · ${key.raw}`}</strong><span>{status[review?.outcome] || "待核实"}</span></button>
              {item.fields.map((f, i) => {
                const check = review?.fields?.find(x => x.field_index === i);
                const normalized = check?.normalized;
                const label = card?.properties.find(p => p.predicate === f.predicate)?.label;
                const pref = object(object(object(object(card?.card.document?.properties)[f.predicate]).terms).pref).zh;
                const ids = f.evidence.map(a => a.block_id);
                return <button key={i} aria-pressed={ids.every(id => focus.includes(id)) && owner.every(id => focus.includes(id))}
                  onClick={() => show([...owner, ...ids])}>
                  <span>{String(pref || label || "属性")} · {normalized && typeof normalized.literal !== "object" ? [normalized.literal, normalized.unit].filter(v => v != null).join(" ") : f.value.raw}</span>
                  <span>{status[check?.outcome ?? ""] || "未验收"}</span></button>;
              })}
            </article>;
          })}
          {result.totals.instances > 15 && <div className="sample-tools"><Button variant="outline" disabled={!page} onClick={() => setPage(page - 1)}>上一页</Button>
            {page + 1} / {Math.ceil(result.totals.instances / 15)}<Button variant="outline" disabled={(page+1)*15 >= result.totals.instances} onClick={() => setPage(page + 1)}>下一页</Button></div>}
        </div>
        <aside ref={source} tabIndex={-1} aria-label="来源定位"><h3>对应原文</h3>
          <p className="change-section-note">选择实例、取值或异常，查看对应的证据位置。</p>
          {imageUrl && <div className="sample-image">
            {/* Local object URLs are revoked on clear, navigation or a new selection. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={imageUrl} alt="原图及当前字段识别区域" />
            {[...new Set(focus)].map(id => {
              const rect = blocks.get(id)?.bbox;
              return rect && <span key={id} style={{ left: rect[0] * 100 + "%", top: rect[1] * 100 + "%",
                width: (rect[2] - rect[0]) * 100 + "%", height: (rect[3] - rect[1]) * 100 + "%" }} />;
            })}
          </div>}
          {[...new Set(focus)].map(id => {
            const b = blocks.get(id);
            return b && <div key={id}><small>{sampleLocation(b)}</small><p>{b.text}</p></div>;
          })}
        </aside>
      </section>
      {result.recipe && <section className="change-section"><h3>生成的抽取方案</h3>
        <p>映射已通过结构检查。请核对异常和原文，草稿只包含位置与字段映射。审核发布后生效。</p>
        <Button variant="outline" onClick={() => onDraft(result.recipe!)}>查看方案草稿 <ArrowRight /></Button></section>}
    </>}
  </div>;
}
