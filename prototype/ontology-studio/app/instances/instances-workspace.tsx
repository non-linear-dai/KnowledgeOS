"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowDownLeft, ArrowUpRight, ChevronLeft, ChevronRight, Copy, Database, Braces, Calculator, FileText, Link2, Loader2, RefreshCw, Search, SlidersHorizontal, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DetailToolbar, DirectoryCard, DirectorySearch, useDirectoryNavigation } from "../directory-navigation";
import { RecordValue } from "./record-value";
import { ApiError, loadStudioSnapshot } from "../knowledgeos-api";
import { defaultInstanceFilters, displayDate, displayValue, loadInstanceDetail, loadInstances, type InstanceDetail, type InstanceFilters, type InstancePage, type InstanceSelection, type InstanceKind, instanceKindLabels, instanceSourceLabels, instanceStatusLabels } from "./instances-api";

import { NavigationToggle } from "../workspace-navigation-context";
import { RecordInspector } from "./record-inspector";
import { workDomainLabel } from "../work-domains";

const lifecycleLabels = instanceStatusLabels;
const kindIcons = { concept: Database, relation: Link2, predicate: Braces, model: Calculator };
const kindTones = { concept: "blue", relation: "teal", predicate: "violet", model: "amber" } as const;
const sourceLabels = instanceSourceLabels;
const assertionLabels: Record<string, string> = { confirmed: "已确认", proposed: "待确认", rejected: "已驳回", superseded: "已替代", retracted: "已撤回", disputed: "有争议" };

const gapLabels: Record<string, string> = { no_current_assertions: "暂无当前有效的已确认事实", draft_node: "此实例仍为草稿", evidence_review_required: "来源有变化，使用前请复核" };

type Visit = InstanceSelection & { tab?: string; scroll?: number };

function InstanceInspector({ id, labels, onNavigate, revision, tab, setTab, scroll }: {
  id: string; labels: Record<string, string>; onNavigate: (id: string) => void; revision: number;
  tab: string; setTab: (value: string) => void; scroll?: number;
}) {
  const [detail, setDetail] = useState<InstanceDetail | null>(null);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => { if (body.current) body.current.scrollTop = scroll ?? 0; }, [detail, scroll, tab]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    // Reset the inspector before fetching a different external record snapshot.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setBusy(true); setError(""); setDetail(null);
    void loadInstanceDetail(id, controller.signal).then((next) => { if (!controller.signal.aborted) setDetail(next); })
      .catch((cause) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "无法读取实例详情"); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [id, retry, revision]);

  const currentIds = new Set(detail?.card.current_assertions.map(item => item.id));
  const facts = detail?.assertions.filter(item => currentIds.has(item.id)) ?? [];
  const edges = detail?.neighbors.edges ?? [];
  function relation(edge: InstanceDetail["neighbors"]["edges"][number], index: number) {
    const outgoing = edge.src === id;
    const targetId = outgoing ? edge.dst : edge.src;
    const target = detail?.neighbors.nodes.find(node => node.id === targetId);
    return <button key={`${targetId}-${index}`} className="instance-relation" onClick={() => onNavigate(targetId)}>
      <span className="relation-direction">{outgoing ? <ArrowUpRight size={16} /> : <ArrowDownLeft size={16} />}{outgoing ? "出向" : "入向"} · {labels[edge.predicate] ?? edge.predicate}</span>
      <strong>{target?.label ?? targetId}</strong><ChevronRight className="relation-chevron" size={15} />
    </button>;
  }
  return <>
    {busy ? <div role="status" className="instance-detail-empty"><Loader2 className="size-5 animate-spin" /><p>正在读取实例…</p></div> : error ? <div className="instance-detail-empty"><p role="alert">{error}</p><Button variant="outline" onClick={() => setRetry((value) => value + 1)}>重试</Button></div> : detail && <>
      <div className="instance-detail-heading"><span className="neutral-badge">{labels[detail.card.type] ?? detail.card.type}</span><h2>{detail.card.label}</h2><Link className="logic-link" href={`/rules?${new URLSearchParams({ subject: id, concept: detail.card.type })}`}>验证规则与查看运行记录 →</Link></div>
      <div role="tablist" aria-label="实例详情视图" className="detail-tabs">
        {[['overview', '概览'], ['facts', `事实 ${detail.assertions.length}`], ['relations', `关系 ${detail.neighbors.edges.length}`]].map(([value, label], index, tabs) => <button key={value} role="tab" id={`instance-tab-${value}`} aria-controls={`instance-panel-${value}`} aria-selected={tab === value} tabIndex={tab === value ? 0 : -1} onClick={() => setTab(value)} onKeyDown={(event) => {
          const direction = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
          if (direction) { event.preventDefault(); const next = tabs[(index + direction + tabs.length) % tabs.length][0]; setTab(next); document.getElementById(`instance-tab-${next}`)?.focus(); }
        }}>{label}</button>)}
      </div>
      <div ref={body} className="instance-detail-body" role="tabpanel" id={`instance-panel-${tab}`} aria-labelledby={`instance-tab-${tab}`} tabIndex={0}>
        {tab === "overview" && <>
          <section className="detail-section"><h3>稳定属性<span>{Object.keys(detail.card.attrs).length}</span></h3>
            {Object.keys(detail.card.attrs).length ? <dl className="property-list">{Object.entries(detail.card.attrs).map(([key, value]) => <div key={key}><dt>{labels[key] ?? key}</dt><dd><RecordValue value={value} /></dd></div>)}</dl> : <p className="detail-empty-copy">此实例暂无稳定属性。</p>}
          </section>
          {!!facts.length && <section className="detail-section"><h3>当前有效事实<span>{facts.length}</span><button className="logic-link" onClick={() => setTab("facts")}>查看来源与历史</button></h3>
            <dl className="property-list">{facts.slice(0, 4).map(item => <div key={item.id}><dt>{labels[item.predicate] ?? item.predicate}</dt><dd><RecordValue value={item.value} /></dd></div>)}</dl>
          </section>}
          {!!edges.length && <section className="detail-section"><h3>直接关系<span>{edges.length}</span>{edges.length > 4 && <button className="logic-link" onClick={() => setTab("relations")}>全部关系</button>}</h3>
            <div className="relation-grid">{edges.slice(0, 4).map(relation)}</div>
          </section>}
          <section className="detail-section"><h3>来源与索引</h3><dl className="property-list"><div><dt>实例标识</dt><dd><code>{id}</code></dd></div><div><dt>来源类别</dt><dd>{sourceLabels[detail.card.source_class] ?? detail.card.source_class}</dd></div><div><dt>实体卡更新</dt><dd>{displayDate(detail.card.card_updated_at)}</dd></div><div><dt>当前有效事实</dt><dd>{currentIds.size} 条</dd></div></dl></section>
          {detail.card.evidence_alerts?.map(a=><section role="status" key={a.id} className="detail-section"><h3>原文已变化，使用前请复核</h3><p>{a.warning}</p><Link className="logic-link" href="/changesets?view=maintenance">查看最新证据 →</Link></section>)}
          {!!detail.card.knowledge_gaps.length && <section className="detail-section"><h3>数据提示</h3>{detail.card.knowledge_gaps.map((gap) => <p className="detail-empty-copy" key={gap}>{gapLabels[gap] ?? gap}</p>)}</section>}
        </>}
        {tab === "facts" && <><p className="detail-empty-copy mb-4">包含当前与历史事实。展开来源可查看原始引用。</p>
          {detail.assertions.map((assertion) => <article className="assertion-card" key={assertion.id}>
            <div className="flex flex-wrap items-center justify-between gap-2"><h3>{labels[assertion.predicate] ?? assertion.predicate}</h3><span className="neutral-badge">{currentIds.has(assertion.id) ? "当前有效" : assertionLabels[assertion.epistemic.status] ?? assertion.epistemic.status}</span></div>
            <div className="assertion-value"><RecordValue value={assertion.value} /></div>
            <p className="text-xs text-muted-foreground">{assertion.provenance.tier} 级溯源 · 观测于 {displayDate(assertion.temporal.observed_at)}</p>
            <details className="assertion-sources"><summary>来源与证据 · {assertion.provenance.source_refs.length + assertion.provenance.evidence_refs.length} 项</summary>
              <dl className="property-list"><div><dt>事实标识</dt><dd><code>{assertion.id}</code></dd></div><div><dt>有效期</dt><dd>{displayDate(assertion.temporal.valid_from)} → {displayDate(assertion.temporal.valid_to)}</dd></div></dl>
              {!assertion.provenance.source_refs.length && !assertion.provenance.evidence_refs.length && <p className="detail-empty-copy">此事实没有附带来源或证据引用。</p>}
              {assertion.provenance.source_refs.map((ref, index) => <div className="record-source" key={`source-${index}`}><RecordValue value={ref} /></div>)}
              {assertion.provenance.evidence_refs.map((ref, index) => <div className="record-source" key={`evidence-${index}`}><RecordValue value={ref} /></div>)}
            </details>
          </article>)}
          {!detail.assertions.length && <div className="detail-empty-copy"><FileText className="mb-3 size-6" />此实例暂无事实记录。</div>}
        </>}
        {tab === "relations" && <>
          <p className="detail-empty-copy mb-4">查看当前有效的直接关系，点击关联实例继续浏览。</p>
          <div className="relation-grid">{edges.map(relation)}</div>
          {!detail.neighbors.edges.length && <div className="detail-empty-copy"><Link2 className="mb-3 size-6" />此实例暂无当前有效关系。</div>}
        </>}
      </div>
    </>}
  </>;
}

export default function InstancesWorkspace({ active }: { active: boolean }) {
  const params = useSearchParams();
  const [filters, setFilters] = useState<InstanceFilters>(defaultInstanceFilters);
  const [input, setInput] = useState("");
  const [page, setPage] = useState<InstancePage | null>(null);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [selection, setSelection] = useState<Visit | null>(null);
  const [trail, setTrail] = useState<Visit[]>([]);
  const detailRef = useRef<HTMLElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const landing = useRef<"initial" | "first" | "last" | null>("initial");
  const [showFilters, setShowFilters] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const timer = window.setTimeout(() => setFilters((previous) => previous.query === input.trim() ? previous : { ...previous, query: input.trim(), offset: 0 }), 250);
    return () => window.clearTimeout(timer);
  }, [input]);
  useEffect(() => {
    let cancelled = false;
    void loadStudioSnapshot().then((snapshot) => { if (!cancelled) setLabels(Object.fromEntries(snapshot.definitions.map((definition) => [definition.id.replace(/^(concept|relation|predicate|model):/, ""), definition.label]))); }).catch(() => { /* Registry labels are optional; identifiers remain visible. */ });
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    // Reset feedback at the start of this abortable external request.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setBusy(true); setError("");
    void loadInstances(filters, controller.signal).then((next) => {
      if (controller.signal.aborted) return;
      // A concurrent deletion can invalidate the last page; return to the first.
      if (next.total > 0 && filters.offset >= next.total) { setFilters((previous) => ({ ...previous, offset: 0 })); return; }
      setPage(next);
      const target = landing.current;
      landing.current = null;
      if (target && (target !== "initial" || matchMedia("(min-width: 680px)").matches)) {
        const item = target === "last" ? next.items.at(-1) : next.items[0];
        if (item) {
          setSelection(item); setTrail([]);
          if (target !== "initial") requestAnimationFrame(() => detailRef.current?.focus({ preventScroll: true }));
        }
      }
    }).catch((cause) => { if (!controller.signal.aborted) setError(cause instanceof ApiError ? cause.message : "无法连接 KnowledgeOS，请检查连接后重试。"); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [active, filters, revision]);

  useEffect(() => {
    if (resultsRef.current) resultsRef.current.scrollTop = 0;
  }, [filters]);
  const linkedId = params.get("id") ?? "", linkedType = params.get("type") ?? "";
  useEffect(() => {
    if (!active) return;
    // Synchronize the filters and selection with external navigation.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (linkedType) setFilters(previous => ({ ...previous, kind: "concept", type: linkedType, offset: 0 }));
    if (linkedId) { landing.current = null; setTrail([]); setSelection({ key: `concept:${linkedId}`, id: linkedId, kind: "concept" }); }
  }, [active, linkedId, linkedType]);

  function resetFilters() {
    setInput(""); filter(defaultInstanceFilters);
  }
  function filter(patch: Partial<InstanceFilters>) {
    landing.current = null;
    if ("domain" in patch || "kind" in patch || "type" in patch) { setSelection(null); setTrail([]); }
    setFilters(previous => ({ ...previous, ...patch, offset: 0 }));
  }
  function visit(next: Visit) {
    setSelection(next);
    requestAnimationFrame(() => detailRef.current?.focus({ preventScroll: true }));
  }
  function pick(key: string) {
    const item = page?.items.find(entry => entry.key === key);
    if (item) { setTrail([]); visit(item); }
  }
  function follow(item: InstanceSelection) {
    const scroll = detailRef.current?.querySelector(".instance-detail-body")?.scrollTop;
    if (selection) setTrail(previous => [...previous, { ...selection, scroll }]);
    visit(item);
  }
  function back() {
    const last = trail.at(-1);
    if (last) { setTrail(trail.slice(0, -1)); visit(last); }
  }
  async function copyId() {
    if (!selection) return;
    try { await navigator.clipboard.writeText(selection.id); toast.success("已复制实例标识"); }
    catch { toast.error("无法复制，请选中标识后手动复制"); }
  }
  const filtered = Boolean(filters.domain || filters.query || filters.kind || filters.type || filters.lifecycle || filters.source_class);
  const advancedFilterCount = [filters.type, filters.lifecycle, filters.source_class].filter(Boolean).length;
  const stale = busy || Boolean(error) || input.trim() !== filters.query;
  function turnPage(direction: -1 | 1, fromDetail = true) {
    landing.current = !fromDetail ? null : direction > 0 ? "first" : "last";
    setFilters(previous => ({ ...previous, offset: previous.offset + direction * previous.limit }));
  }
  const { root, ...nav } = useDirectoryNavigation({
    active, current: selection?.key ?? "", blocked: stale,
    items: page?.items.map(item => ({ id: item.key, label: item.label })) ?? [],
    onPick: pick, onClose: () => { landing.current = null; setSelection(null); setTrail([]); },
    pagination: page ? { offset: page.offset, total: page.total, onBoundary: turnPage } : undefined,
  });
  function openFirst() {
    if (!stale) { nav.first(); return; }
    landing.current = "first";
    setFilters(previous => ({ ...previous, query: input.trim(), offset: 0 }));
  }
  return <div ref={root} className="instances-workspace">
      <div className="instance-browser" data-detail-open={Boolean(selection)}>
        <section className="instance-results" aria-label="实例搜索结果" aria-busy={busy}>
          <section className="instance-search-area" aria-label="实例搜索与筛选">
            <div className="directory-heading"><NavigationToggle /><h1>实例浏览</h1><Button variant="ghost" size="icon-sm" disabled={busy} onClick={() => setRevision(value => value + 1)} aria-label="刷新实例目录" title="刷新实例目录"><RefreshCw className={busy ? "animate-spin" : ""} /></Button></div>
            <label className="instance-domain-select"><span>工作领域</span><select aria-label="实例工作领域" value={filters.domain} onChange={event => filter({ domain: event.target.value, kind: "", type: "", lifecycle: "", source_class: "" })}><option value="">全部领域</option>{page?.domains?.map(domain => <option key={domain.id} value={domain.id}>{workDomainLabel(domain)}</option>)}</select></label>
            <div className="instance-catalog-heading">
              <label className="instance-kind-select"><span className="sr-only">实例类别</span><select aria-label="实例类别" value={filters.kind} onChange={(event) => filter({ kind: event.target.value as InstanceKind | "", type: "", lifecycle: "", source_class: "" })}><option value="">全部实例 · {page?.overall_total ?? "—"}</option>{(Object.keys(instanceKindLabels) as InstanceKind[]).map((kind) => <option key={kind} value={kind}>{instanceKindLabels[kind]} · {page?.facets.kind.find((facet) => facet.value === kind)?.count ?? 0}</option>)}</select></label>
              <button className="instance-filter-toggle" aria-label="筛选与排序" aria-expanded={showFilters} aria-controls="instance-advanced-filters" data-filtered={advancedFilterCount > 0} onClick={() => setShowFilters((value) => !value)}><SlidersHorizontal size={14} aria-hidden="true" /><span>筛选</span>{advancedFilterCount > 0 && <span className="instance-filter-count">{advancedFilterCount}</span>}</button>
            </div>
            <DirectorySearch navigation={nav} label="搜索所有实例" placeholder="搜索名称、标识或内容…" value={input}
              onChange={text => { landing.current = null; setInput(text); if (!text) filter({ query: "" }); }} onEnter={openFirst} />
            <div className="instance-filter-row" id="instance-advanced-filters" hidden={!showFilters}>
              <label><span>具体类型</span><select aria-label="实例类型" value={filters.type ? `${filters.kind}:${filters.type}` : ""} onChange={(event) => { const facet = page?.facets.type.find((item) => `${item.kind}:${item.value}` === event.target.value); filter(facet ? { kind: facet.kind, type: facet.value } : { type: "" }); }}><option value="">全部具体类型</option>{page?.facets.type.map((facet) => <option key={`${facet.kind}:${facet.value}`} value={`${facet.kind}:${facet.value}`}>{facet.label ?? labels[facet.value] ?? facet.value} · {facet.count}</option>)}</select></label>
              <label><span>记录状态</span><select aria-label="实例记录状态" value={filters.lifecycle} onChange={(event) => filter({ lifecycle: event.target.value })}><option value="">全部状态</option>{page?.facets.lifecycle.map((facet) => <option key={facet.value} value={facet.value}>{lifecycleLabels[facet.value] ?? facet.value}</option>)}</select></label>
              <label><span>来源类别</span><select aria-label="实例来源类别" value={filters.source_class} onChange={(event) => filter({ source_class: event.target.value })}><option value="">全部来源</option>{page?.facets.source_class.map((facet) => <option key={facet.value} value={facet.value}>{sourceLabels[facet.value] ?? facet.value}</option>)}</select></label>
              <label><span>排序</span><select aria-label="实例排序" value={filters.sort} onChange={(event) => filter({ sort: event.target.value })}><option value="label">名称 A–Z</option><option value="updated">最近更新</option></select></label>
            </div>
            <div className="instance-list-summary"><p className="instance-search-count" role="status" aria-live="polite">{busy ? "正在搜索…" : page ? <><strong>{page.total}</strong> 个{filtered ? "匹配实例" : "实例"}</> : "实例目录"}</p>{filtered && <button className="clear-filters" onClick={resetFilters}>重置<X size={12} /></button>}</div>
          </section>
          {error && <div className="instance-error" role="alert"><p>{error}{page ? " 当前显示上次加载的目录。" : ""}</p><Button variant="outline" size="sm" onClick={() => setRevision((value) => value + 1)}>重试</Button></div>}
          <div ref={resultsRef} className="instance-list-scroll" data-directory-list="">
            <ul className={`instance-list${stale ? " instance-rows-stale" : ""}`} aria-label="实例目录">{page?.items.map((item) => {
              const kind = item.kind ?? "concept";
              const key = item.key ?? `concept:${item.id}`;
              const value = item.value;
              const description = kind === "predicate" && (!value || typeof value !== "object" || "literal" in value) ? displayValue(value) : item.type_label ?? labels[item.type] ?? item.type;
              return <li key={key}><DirectoryCard id={key} disabled={stale} selected={selection?.key === key} onPick={pick}
                icon={kindIcons[kind]} tone={kindTones[kind]} label={item.label} title={`${item.label}\n${item.id}`}
                meta={<><span className={`instance-kind-label instance-kind-${kind}`}>{instanceKindLabels[kind]}</span> · {description} · {lifecycleLabels[item.lifecycle] ?? item.lifecycle}</>} /></li>;
            })}</ul>
            {!page && busy && <div className="instance-result-empty" role="status"><Loader2 className="size-6 animate-spin" /><h3>正在加载实例目录</h3></div>}
            {!busy && !error && page?.items.length === 0 && <div className="instance-result-empty"><Search className="size-7" strokeWidth={1.3} /><h3>{filters.kind && !filters.query && !filters.type && !filters.lifecycle && !filters.source_class ? `暂无${instanceKindLabels[filters.kind]}` : filtered ? "没有找到匹配的实例" : "知识库还没有实例"}</h3><p>{filtered ? "试试其他关键词，或减少筛选条件。" : "通过已配置的连接器接入数据，或编译已有知识源后刷新目录。"}</p>{filtered && <Button variant="outline" onClick={resetFilters}>清除筛选</Button>}</div>}
          </div>
          <footer className="instance-pagination"><span>{page?.total ? `${page.offset + 1}–${Math.min(page.offset + page.items.length, page.total)} / ${page.total}` : "0 个实例"}</span><label><span className="sr-only">每页实例数</span><select aria-label="每页实例数" value={filters.limit} onChange={(event) => filter({ limit: Number(event.target.value) })}><option value={25}>25 条 / 页</option><option value={50}>50 条 / 页</option><option value={100}>100 条 / 页</option></select></label><div><Button variant="ghost" size="icon-sm" aria-label="上一页实例" disabled={stale || filters.offset === 0} onClick={() => turnPage(-1, false)}><ChevronLeft /></Button><Button variant="ghost" size="icon-sm" aria-label="下一页实例" disabled={stale || !page || filters.offset + filters.limit >= page.total} onClick={() => turnPage(1, false)}><ChevronRight /></Button></div></footer>
        </section>
        {selection ? <aside ref={detailRef} className="instance-inspector outline-none" tabIndex={-1} aria-label="实例详情">
          <DetailToolbar label="实例" title={instanceKindLabels[selection.kind]} navigation={nav} onBack={trail.length ? back : undefined}>
            <Button variant="ghost" size="icon-sm" aria-label="复制实例标识" title="复制实例标识" onClick={() => void copyId()}><Copy /></Button>
          </DetailToolbar>
          {selection.kind === "concept" ? <InstanceInspector key={selection.key} id={selection.id} labels={labels} revision={revision}
            tab={selection.tab ?? "overview"} setTab={tab => setSelection({ ...selection, tab, scroll: 0 })} scroll={selection.scroll}
            onNavigate={id => follow({ key: `concept:${id}`, id, kind: "concept" })} />
            : <RecordInspector key={selection.key} selection={selection} scroll={selection.scroll} onNavigate={follow} revision={revision} />}
        </aside> : <aside className="instance-inspector-placeholder" aria-label="实例详情提示"><span><FileText size={24} strokeWidth={1.2} /></span><h3>选择一个实例</h3><p>在这里查看属性、关系、判断来源<br />及模型运行结果</p><small>目录始终保留在左侧</small></aside>}
      </div>
  </div>;
}
