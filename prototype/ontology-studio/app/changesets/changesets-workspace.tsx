"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Check, History, FileCheck2, FlaskConical, GitPullRequestArrow, Loader2, RefreshCw, Settings2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { applyChangeSet, publishChangeSet, reviewChangeSet } from "../knowledgeos-api";
import { useWorkspaceSession } from "../workspace-session";
import { announceReviewChange } from "../workspace-navigation";
import { DetailToolbar, DirectoryCard, DirectorySearch, useDirectoryNavigation, type DirectoryNavigation } from "../directory-navigation";
import { NavigationToggle } from "../workspace-navigation-context";
import { BatchReview } from "../batch-review";
import { displayDate } from "../instances/instances-api";
import { previewTemplate, type ExpertTemplate, type Preview } from "../templates/template-api";
import { RouteCanvas } from "../templates/route-canvas";
import { actorText, assistanceOf, batchReviewRecords, changeCategory, changeStatusLabels, isTemplateChange, loadChangeRecords, reviewAccess, supportsSourceApplication, type ChangeRecord } from "./changesets-api";
import { AssistanceSection, AssistantMetrics } from "./assistance-review";
import { isPending, nextAfter, parseReviewView, queueFor, reviewViews, riskLabels, viewCounts, type ReviewView } from "./review-queue";
import { workspaceLink } from "./change-diff";
import { ProposalChanges, ReadableContent } from "./proposal-changes";
import { updatePolicy } from "../agents/agents-api";
import { previewLogic, object, type LogicDocument, type LogicKind, type TestReport } from "../rules/logic-api";

import { Maintenance } from "./maintenance";

const noop = () => {};

function LogicProposal({ change }: { change: ChangeRecord }) {
  const [report, setReport] = useState<TestReport | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const operation = change.operations[0], after = object(operation?.after);
  const kind = (change.patch.kind ?? operation?.targetKind ?? operation?.target_kind) as LogicKind;
  const definition = (change.patch.definition ?? { ...object(after.config), id: String(after.id ?? "").replace(/^[^:]+:/, ""), label: after.label, description: after.description, status: { lifecycle: after.lifecycle } }) as LogicDocument;
  async function verify() {
    setBusy(true); setError(""); setReport(null);
    try { setReport((await previewLogic(kind, definition)).tests); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "验证失败"); }
    finally { setBusy(false); }
  }
  return <section className="change-section"><h3>业务逻辑验证</h3><p className="change-section-note">重新运行提案中的案例，检查实际结果是否符合预期。</p><Button size="sm" variant="outline" disabled={busy} onClick={() => void verify()}>{busy ? <Loader2 className="animate-spin" /> : <FlaskConical />}验证逻辑案例</Button>{error && <p role="alert" className="text-sm text-destructive">{error}</p>}{report && <div className="logic-test-report" role="status"><strong>{report.passed ? "全部案例通过" : "案例未全部通过"}</strong>{report.cases.map(item => <details className="change-validation-case" key={item.id}><summary>{item.passed ? "通过" : "未通过"} · {item.id}{item.error && ` · ${item.error}`}</summary><ReadableContent value={{ expected: item.expected, actual: item.actual }} /></details>)}</div>}<Link className="logic-link" href="/rules">前往规则与决策工作台</Link></section>;
}

function TemplateProposal({ template }: { template: ExpertTemplate }) {
  const { session } = useWorkspaceSession();
  const canPreview = session.permissions.some(permission => ["template_edit", "template_review", "template_publish"].includes(permission));
  const [selected, setSelected] = useState<string[]>([]);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [caseId, setCaseId] = useState(template.cases[0]?.id ?? "");
  const [result, setResult] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const item = template.steps.find(step => step.id === selected[0]) ?? template.groups.find(group => group.id === selected[0]);
  async function runCase() {
    const sample = template.cases.find(value => value.id === caseId);
    if (!sample) return;
    setBusy(true); setError(""); setResult(null);
    try { setResult(await previewTemplate(template, sample)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "案例验证失败"); }
    finally { setBusy(false); }
  }
  return <section className="change-section"><h3>工艺与案例</h3><p className="change-section-note">{template.label} · v{template.version} · {template.steps.length} 道工序</p>
    <div className="change-template-canvas"><RouteCanvas template={template} operations={template.operations.map(operation => ({ ...operation, id: `operation:${operation.id}:${operation.version}` }))} editable={false} selectedIds={selected} selectedEdges={[]} layoutRevision={0} restoredPositions={null} collapsedGroups={collapsed} onToggleGroup={id => setCollapsed(values => values.includes(id) ? values.filter(value => value !== id) : [...values, id])} onSelect={ids => setSelected(ids)} onInspect={id => setSelected([id])} onRename={noop} onAppend={noop} onInside={noop} onDuplicate={noop} onConnect={noop} onDeleteEdge={noop} onMove={noop} onDragStart={noop} onDragEnd={noop} onDropOperation={() => undefined} onFlow={noop} onWorkspaceFocus={noop} /></div>
    {item && <details open className="change-validation-case"><summary>所选工序 · {item.label}</summary><ReadableContent value={item} /></details>}
    <div className="change-case-controls"><label><span className="sr-only">审核验证案例</span><select aria-label="审核验证案例" value={caseId} onChange={event => { setCaseId(event.target.value); setResult(null); }}>{template.cases.map(sample => <option key={sample.id} value={sample.id}>{sample.id} · 预期 {sample.expected_operations} 道工序</option>)}</select></label><Button size="sm" variant="outline" disabled={busy || !caseId || !canPreview} onClick={() => void runCase()}>{busy ? <Loader2 className="animate-spin" /> : <FlaskConical />}验证案例</Button></div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {result && <div role="status" className="change-case-result"><p>{result.matches_expected ? "案例通过" : "与专家预期不一致"} · 展开 {result.operation_count} 道工序</p><details className="change-validation-case"><summary>查看工序与决策结果</summary><ReadableContent value={result} /></details></div>}
  </section>;
}

type ActionRunner = (action: () => Promise<unknown>, message: string, advance?: boolean) => Promise<void>;

/** The decision stays in view at the bottom of the detail, whatever the length of the proposal. */
type NoteDraft = { note: string; setNote: (note: string) => void };
function DecisionBar({ change, blocked, onAction, note, setNote }: NoteDraft & { change: ChangeRecord; blocked: boolean; onAction: ActionRunner }) {
  const { session } = useWorkspaceSession();
  const access = reviewAccess(change, session);
  const [sourceRevision, setSourceRevision] = useState(change.source_revision ?? "");
  // Refresh the editable revision after an external review updates the record.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { setSourceRevision(change.source_revision ?? ""); }, [change.source_revision]);
  if (isPending(change)) {
    if (!access.canReview) return <footer className="change-decision-bar"><p className="change-section-note">当前账户可以查看此提案。{isTemplateChange(change) ? "需要模板审核权限才能处理。" : "需要审核权限才能处理。"}</p></footer>;
    return <footer className="change-decision-bar" aria-label="审核决定">
      {access.approvalNote && <p className="change-section-note">{access.approvalNote}</p>}
      <label className="change-review-label" htmlFor={`review-note-${change.id}`}>审核意见 <span>{note.trim() ? "切换提案时暂存于本页" : "必填"}</span></label>
      <Textarea id={`review-note-${change.id}`} aria-label="审核意见" aria-required="true" aria-describedby={`review-help-${change.id}`} rows={2} value={note} onChange={event => setNote(event.target.value)} placeholder="请说明同意的理由，或需要修改、补充的内容" disabled={blocked} />
      <div className="change-decision-row">
        <p id={`review-help-${change.id}`} className="change-decision-help">{!access.canApprove ? "可要求修改或驳回，批准需由其他审核人完成。" : note.trim() ? "批准后还需应用更改并验证发布。" : "填写审核意见后，即可选择处理方式。"}</p>
        <Button variant="outline" disabled={blocked || !note.trim()} onClick={() => void onAction(() => reviewChangeSet(change.id, "rejected", note.trim()), "已驳回提案", true)}><X />驳回</Button>
        <Button variant="outline" disabled={blocked || !note.trim()} onClick={() => void onAction(() => reviewChangeSet(change.id, "changes_requested", note.trim()), "已要求修改", true)}>要求修改</Button>
        <Button disabled={blocked || !access.canApprove || !note.trim()} onClick={() => void onAction(() => reviewChangeSet(change.id, "approved", note.trim()), "审核已批准", !(Array.isArray(change.patch) && session.permissions.includes("publish")))}><Check />批准更改</Button>
      </div>
    </footer>;
  }
  if (change.status !== "approved") return null;
  if (!access.canPublish) return <footer className="change-decision-bar"><p className="change-section-note">需要{isTemplateChange(change) ? "模板" : ""}发布权限才能应用真源或发布。</p></footer>;
  return <footer className="change-decision-bar" aria-label="应用与发布">
    <p className="change-section-note">{supportsSourceApplication(change) ? sourceRevision ? "更改已应用。验证通过后即可正式发布。" : "审核已通过。先应用到正式定义，再验证并发布。" : "请先通过 Git 应用更改，再填写对应版本并验证发布。"}</p>
    <div className="change-decision-row">
      <Input aria-label="待发布版本" value={sourceRevision} onChange={event => setSourceRevision(event.target.value)} disabled={blocked} placeholder="应用更改后自动填写；也可填写已应用的 Git 版本" />
      {supportsSourceApplication(change) && <Button variant="outline" disabled={blocked || Boolean(change.source_revision)} onClick={() => void onAction(async () => { const revision = await applyChangeSet(change.id); setSourceRevision(revision); }, "更改已应用，等待验证发布")}>应用更改</Button>}
      <Button disabled={blocked || !sourceRevision.trim()} onClick={() => void onAction(() => publishChangeSet(change.id, sourceRevision.trim()), "真源已验证并发布", !Array.isArray(change.patch))}><FileCheck2 />验证发布</Button>
    </div>
  </footer>;
}

function ChangeDetail({ change, blocked, onAction, navigation, ...draft }: NoteDraft & {
  change: ChangeRecord; blocked: boolean; onAction: ActionRunner; navigation: DirectoryNavigation;
}) {
  const history = useRef<HTMLDetailsElement>(null);
  function showHistory() {
    if (!history.current) return;
    history.current.open = true;
    history.current.querySelector("summary")?.focus({ preventScroll: true });
    history.current.scrollIntoView({ block: "start" });
  }
  const detailRef = useRef<HTMLElement>(null);
  useEffect(() => { detailRef.current?.focus({ preventScroll: true }); }, []);
  return <article ref={detailRef} tabIndex={-1} className="change-detail outline-none" aria-label="变更详情">
    <DetailToolbar label="变更" title={change.title} navigation={navigation}>
      <Button size="icon-sm" variant="ghost" aria-label="定位来源与审核记录" title="来源与审核记录" onClick={showHistory}><History /></Button>
    </DetailToolbar>
    <div className="change-detail-content">
      <div className="change-title"><div className="flex flex-wrap items-center gap-2"><span className="neutral-badge">{changeStatusLabels[change.status] ?? change.status}</span><span className="review-risk" data-risk={change.risk}>{riskLabels[change.risk] ?? change.risk}{change.risk === "high" ? " · 独立审核" : ""}</span></div><h2>{change.title}</h2><p><span className="change-reason-label">更改原因</span>{change.reason || "提交人未填写更改原因。"}</p><span>{actorText(change)} · {displayDate(change.created_at)}</span>{(() => { const link = workspaceLink(changeCategory(change), change); return link && <Link className="logic-link" href={link.href}>{link.label}</Link>; })()}</div>
      <ProposalChanges change={change} />
      {(isTemplateChange(change) && change.patch.template || changeCategory(change) === "业务逻辑") && <details className="change-supporting"><summary>辅助验证与案例</summary>{isTemplateChange(change) && change.patch.template && <TemplateProposal template={change.patch.template} />}{changeCategory(change) === "业务逻辑" && <LogicProposal change={change} />}</details>}
      {assistanceOf(change) && <details className="change-supporting"><summary>助手起草说明</summary><AssistanceSection assistance={assistanceOf(change)!} /></details>}
      {change.status==="published" && Array.isArray(change.patch) && <div className="flex flex-wrap gap-4 text-sm">
        <Link className="underline" href="/instances">查看知识实例 →</Link>
        <Link className="underline" href="/changesets?view=maintenance">继续确认事实和启用实例 →</Link>
      </div>}
      <details ref={history} className="change-supporting"><summary>来源与审核记录</summary><dl className="property-list"><div><dt>提案编号</dt><dd>{change.id}</dd></div><div><dt>来源文件</dt><dd>{change.target_source.split(",").map(path => <span className="change-source-path" key={path}>{path.trim()}</span>)}</dd></div>{change.reviewed_by && <div><dt>审核人</dt><dd>{change.reviewed_by} · {displayDate(change.reviewed_at)}</dd></div>}{change.review_note && <div><dt>审核意见</dt><dd>{change.review_note}</dd></div>}{change.source_revision && <div><dt>应用版本</dt><dd>{change.source_revision}</dd></div>}{change.published_by && <div><dt>发布人</dt><dd>{change.published_by} · {displayDate(change.published_at)}</dd></div>}</dl></details>
    </div>
    <DecisionBar {...draft} key={change.id} change={change} blocked={blocked} onAction={onAction} />
  </article>;
}

/** Approval policy, shown where review happens; owners can change the personal-mode self-review switch here. */
function ReviewSettings() {
  const { session, setPolicy } = useWorkspaceSession();
  const policy = session.policy;
  const canManage = Boolean(session.permissions.includes("manage"));
  const [busy, setBusy] = useState(false);
  async function setSelfReview(value: boolean) {
    setBusy(true);
    try { const next = await updatePolicy({ self_review_high_risk: value }); setPolicy(next); toast.success(value ? "已允许个人模式自审高风险变更" : "已关闭自审"); announceReviewChange(); }
    catch (cause) { toast.error(cause instanceof Error ? cause.message : "无法修改审批策略"); }
    finally { setBusy(false); }
  }
  return <Popover><PopoverTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="审核设置" title="审核设置"><Settings2 /></Button></PopoverTrigger>
    <PopoverContent side="bottom" align="end" className="review-settings space-y-3"><h2 className="text-sm font-medium">审核设置 · {policy?.mode === "organization" ? "组织模式" : "个人模式"}</h2>
      <p className="text-xs leading-5 text-muted-foreground">{policy?.mode === "organization" ? "Agent 与其负责人视为同一责任方，高风险变更须由另一位成员批准。" : "你审核本人名下 Agent 的提案即为独立审核；Agent 之间不相互独立，也不能批准。"}</p>
      <label className="agent-toggle"><input type="checkbox" checked={policy?.human_final_approval ?? true} disabled readOnly /><span>最终批准与发布须由人完成</span></label>
      <label className="agent-toggle"><input type="checkbox" checked={policy?.self_review_high_risk ?? false} disabled={busy || !canManage || !policy || policy.mode !== "personal"} onChange={event => void setSelfReview(event.target.checked)} /><span>允许自审你本人提交的高风险变更（批准记录标注“个人模式自审”；批量审核不适用）</span></label>
      {!canManage && <p className="text-xs text-muted-foreground">需要管理权限才能修改。</p>}
    </PopoverContent></Popover>;
}

export default function ChangesetsWorkspace({ active }: { active: boolean }) {
  const params = useSearchParams();
  const pathname = usePathname();
  const { session } = useWorkspaceSession();
  const canReview = Boolean(session.permissions.some(permission => permission === "review" || permission === "template_review"));
  const linkedView = parseReviewView(params.get("view")) ?? (pathname.replace(/\/$/, "") === "/inbox" ? "mine" : null);
  const requestedView = !canReview && (linkedView === "mine" || linkedView === "others") ? "all" : linkedView;
  const [view, setView] = useState<ReviewView>(requestedView ?? (canReview ? "mine" : "all"));
  const [records, setRecords] = useState<ChangeRecord[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const autoOpened = useRef(false);
  function resetFilters() { setQuery(""); setCategory(""); setStatus(""); }
  // Follow external links: a view in the query or path, or a specific proposal.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { if (active && requestedView) setView(requestedView); }, [active, requestedView]);
  const targetId = params.get("id") ?? "";
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { if (active && targetId) { if (!requestedView) setView("all"); resetFilters(); setSelectedId(targetId); autoOpened.current = true; } }, [active, targetId, requestedView]);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    // Reset feedback at the start of this abortable external request.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true); setError("");
    void loadChangeRecords(controller.signal).then(next => { if (!controller.signal.aborted) { setRecords(next); setLoaded(true); } }).catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "无法加载审核队列"); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [active, session, revision, targetId]);
  const counts = viewCounts(records, session.principal);
  const queue = queueFor(view, records, session.principal);
  const filtered = !!(query.trim() || category || status);
  const visible = queue.filter(change => (!category || changeCategory(change) === category) && (!status || (status === "pending" ? isPending(change) : change.status === status)) && `${change.title} ${change.id} ${change.actor} ${actorText(change)} ${change.target_source} ${change.reason}`.toLowerCase().includes(query.trim().toLowerCase()));
  // Open the first item of "待我处理" once, so a reviewer lands on work rather than an empty detail.
  useEffect(() => {
    if (!active || !loaded || autoOpened.current || selectedId || filtered || view !== "mine" || !visible.length || !matchMedia("(min-width: 680px)").matches) return;
    autoOpened.current = true;
    setSelectedId(visible[0].id);
  }, [active, loaded, view, visible, selectedId, filtered]);
  const selected = (filtered ? visible : records).find(change => change.id === selectedId);
  async function action(run: () => Promise<unknown>, message: string, advance = false) {
    const next = advance && selectedId ? nextAfter(selectedId, visible) : selectedId;
    setBusy(true); setError("");
    try { await run();
      if (advance) setNotes(current => { const next = { ...current }; delete next[selectedId]; return next; });
      toast.success(advance && next ? `${message}，已打开下一条` : message); setRevision(value => value + 1); announceReviewChange(); if (advance) setSelectedId(next); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "操作未完成，请重试"); }
    finally { setBusy(false); }
  }
  const { root, ...nav } = useDirectoryNavigation({
    active, current: selectedId, blocked: busy || loading,
    items: visible.map(change => ({ id: change.id, label: change.title })),
    onPick: id => {
      autoOpened.current = true;
      setSelectedId(id);
      if (id === selectedId) root.current?.querySelector<HTMLElement>(".change-detail")?.focus({ preventScroll: true });
    }, onClose: () => setSelectedId(""),
  });
  function chooseView(next: ReviewView, id = "") {
    if (busy) return;
    resetFilters(); setView(next); setSelectedId(id);
  }
  const tabs = reviewViews.filter(item => canReview || item.id === "submitted" || item.id === "all");
  function proposalCard(change: ChangeRecord, recent = false) {
    const pending = isPending(change);
    const badge = pending ? riskLabels[change.risk] ?? change.risk : changeStatusLabels[change.status] ?? change.status;
    return <DirectoryCard key={change.id} id={change.id} selected={selectedId === change.id} disabled={busy || loading}
      icon={pending ? GitPullRequestArrow : FileCheck2}
      tone={pending ? change.risk === "high" ? "red" : "amber" : change.status === "published" ? "teal" : change.status === "rejected" ? "red" : "blue"}
      label={change.title} badge={badge}
      status={pending ? change.risk === "high" ? "error" : "warning" : change.status === "published" ? "ok" : change.status === "rejected" ? "error" : "neutral"}
      meta={recent ? `${actorText(change)} · ${displayDate(change.created_at)}` : `${changeCategory(change)}${pending ? " · 待审核" : ""}${assistanceOf(change) ? " · 助手起草" : ""}${notes[change.id]?.trim() && pending ? " · 意见暂存" : ""}`}
      foot={recent ? undefined : `${actorText(change)} · ${displayDate(change.created_at)}`}
      onPick={id => recent ? chooseView("all", id) : setSelectedId(id)} />;
  }
  const othersNote = session.policy?.mode === "organization" ? "你或你名下 Agent 提交的高风险变更，需另一位成员批准；你可以驳回或要求修改。" : "你本人提交的高风险变更，需另一位成员批准，或在「审核设置」中开启个人模式自审。";
  if (active && params.get("view")==="maintenance" && session.permissions.includes("review"))
    return <Maintenance propose={session.permissions.includes("propose")} />;
  return <div className="changesets-workspace" ref={root}>
      {error && <div role="alert" className="instance-error"><p>{error}</p><Button variant="outline" size="sm" disabled={busy || loading} onClick={() => setRevision(value => value + 1)}>重试</Button></div>}
      <div className="changesets-layout" data-detail-open={Boolean(selected)}><aside className="changeset-directory" aria-label="审核队列"><div className="change-list-filters">
        <div className="directory-heading"><NavigationToggle /><h1>审核</h1><div className="flex items-center gap-1"><Button variant="ghost" size="icon-sm" aria-label="刷新审核队列" title="刷新审核队列" disabled={loading || busy} onClick={() => setRevision(value => value + 1)}><RefreshCw className={loading ? "animate-spin" : ""} /></Button><ReviewSettings /></div></div>
        {session.permissions.includes("review") && <Button asChild variant="outline" size="sm"><Link href="/changesets?view=maintenance">知识维护 · 复核与补全 →</Link></Button>}
        <div className="review-views" role="tablist" aria-label="审核视图">
          {tabs.map((item, index) => <button key={item.id} role="tab" disabled={busy} tabIndex={view === item.id ? 0 : -1}
            aria-selected={view === item.id} onClick={() => chooseView(item.id)}
            onKeyDown={event => {
              if (event.altKey || event.metaKey || event.ctrlKey) return;
              const delta = { ArrowUp: -2, ArrowDown: 2, ArrowLeft: -1, ArrowRight: 1 }[event.key];
              if (!delta) return;
              event.preventDefault();
              const target = (index + delta + tabs.length) % tabs.length;
              chooseView(tabs[target].id);
              event.currentTarget.parentElement?.querySelectorAll("button")[target]?.focus();
            }}>{item.label}<span className="review-view-count">{counts[item.id]}</span></button>)}
        </div>
        <DirectorySearch label="搜索变更" placeholder="搜索提案、作者或来源…" value={query} onChange={setQuery} navigation={nav} />
        <div className="change-list-selects">
          <select aria-label="变更类别" value={category} onChange={event => setCategory(event.target.value)}>
            <option value="">全部类别</option>{["本体与定义", "业务逻辑", "抽取配置", "专家模板", "知识变更"].map(value => <option key={value}>{value}</option>)}
          </select>
          {view === "all" || view === "submitted" ? <select aria-label="变更状态" value={status} onChange={event => setStatus(event.target.value)}>
            <option value="">全部状态</option><option value="pending">待审核</option>{Object.entries(changeStatusLabels).filter(([value]) => !["proposed", "review_required"].includes(value)).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select> : <span className="review-view-count">待审核</span>}
        </div>
        <div className="change-queue-summary">
          <p role="status">{loading ? "正在同步…" : `${visible.length} 项变更`}{records.length === 500 && " · 最近 500 项"}</p>
          {filtered && <button className="clear-filters" onClick={resetFilters}>重置<X size={12} /></button>}
          {view === "all" && <BatchReview changeSets={batchReviewRecords(visible)} records={visible} enabled={session.permissions.includes("review") && !busy && !loading && !error} onUpdated={async () => { setRevision(value => value + 1); announceReviewChange(); }} />}
        </div>
        {view === "mine" && !!queue.length && <p className="review-view-note">高风险在前，处理后自动打开下一条。</p>}
        {view === "others" && !!queue.length && <p className="review-view-note">{othersNote}</p>}
      </div>
      <div className="changeset-list" data-directory-list="">
        <ul>{visible.map(change => <li key={change.id}>{proposalCard(change)}</li>)}</ul>
        {!loading && visible.length === 0 && <div className="change-list-empty">
          <p>{filtered ? "没有匹配的变更" : view === "mine" ? "没有需要你处理的提案。" : view === "others" ? "没有需要他人批准的提案。" : view === "submitted" ? "你还没有提交过提案。" : "暂无已提交的变更"}</p>
          {filtered ? <Button size="sm" variant="outline" onClick={resetFilters}>清除筛选</Button> :
            !!records.length && <Button size="sm" variant="outline" onClick={() => chooseView("all")}>查看全部变更</Button>}
        </div>}
      </div></aside>
        {selected ? <ChangeDetail key={selected.id} change={selected} blocked={busy || loading || Boolean(error)} onAction={action} navigation={nav}
          note={notes[selected.id] ?? ""} setNote={value => setNotes(current => ({ ...current, [selected.id]: value }))} /> :
          <div className="change-empty review-overview">
            <GitPullRequestArrow size={28} strokeWidth={1.3} />
            <h2>{loading ? "正在读取审核队列…" : view === "mine" && !queue.length ? "都处理完了" : filtered && !visible.length ? "没有匹配的变更" : "选择一项变更"}</h2>
            {!!visible.length && <Button variant="outline" onClick={nav.first}>打开第一项</Button>}
            {!loading && !filtered && !queue.length && !!records.length && <section className="review-recent">
              <h3>最近变更</h3>{queueFor("all", records, session.principal).slice(0, 3).map(change => proposalCard(change, true))}
            </section>}
            <AssistantMetrics active={active} revision={revision} />
          </div>}
      </div>
  </div>;
}
