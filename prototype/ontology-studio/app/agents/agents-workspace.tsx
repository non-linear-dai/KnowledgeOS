"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { Bot, Copy, KeyRound, Loader2, Plus, RefreshCw, ShieldCheck, UserRound } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useExtractorStatus } from "../assistant/extractor-status";
import { useWorkspaceSession } from "../workspace-session";
import { DirectoryCard, DirectorySearch, useDirectoryNavigation } from "../directory-navigation";
import { StepButtons } from "../step-buttons";
import { NavigationToggle } from "../workspace-navigation-context";
import { displayDate } from "../instances/instances-api";
import { activeCredentials, createAgent, issueCredential, loadDirectory, loadMcpInfo, presetFor, proposalSummary, revokeCredential, rolePresets,
  slugFromLabel, updateParticipant, type Directory, type IssuedCredential, type Participant } from "./agents-api";
import { hostConfig, hostLabels, hosts, type HostId, type McpInfo } from "./host-config";

async function copy(text: string, label: string) {
  try { await navigator.clipboard.writeText(text); toast.success(`已复制${label}`); }
  catch { toast.error("无法访问剪贴板，请手动选择复制"); }
}

function HostSetup({ agent, issued, info, infoError, initialHost }: { agent: Participant; issued: IssuedCredential; info: McpInfo | null; infoError: string; initialHost: HostId }) {
  const [host, setHost] = useState<HostId>(initialHost);
  const config = info ? hostConfig(host, agent.id, issued.token, info) : null;
  return <div className="agent-setup">
    <div className="agent-token" role="status"><KeyRound aria-hidden="true" /><div><strong>凭证已签发 · 只显示这一次</strong><code>{issued.token}</code><small>KnowledgeOS 只保存摘要。关闭后无法再次查看；遗失时吊销并重新签发。</small></div>
      <Button size="sm" variant="outline" onClick={() => void copy(issued.token, "凭证")}><Copy />复制</Button></div>
    <div className="agent-host-tabs" role="tablist" aria-label="选择接入宿主">{hosts.map(item => <button key={item.id} role="tab" aria-selected={host === item.id} onClick={() => setHost(item.id)}>{item.label}<small>{item.transport}</small></button>)}</div>
    {!info ? <p className="assistant-notice" data-tone="warning">{infoError || "正在读取 MCP 服务信息…"}</p> : config && <div className="agent-config">
      {config.file && <p className="agent-config-file">配置文件 <code>{config.file}</code></p>}
      <div className="agent-config-code"><pre aria-label={`${hostLabels[host]} 接入配置`}>{config.text}</pre><Button size="sm" variant="outline" onClick={() => void copy(config.text, `${hostLabels[host]}配置`)}><Copy />复制</Button></div>
      <ol className="agent-steps">{config.steps.map(step => <li key={step}>{step}</li>)}</ol>
      <p className="assistant-caption">接入后让 Agent 先调用 <code>whoami</code> 与 <code>ontology_catalog</code>；工作规范以提示词 <code>knowledgeos_guide</code> 下发。</p>
    </div>}
  </div>;
}

function CreateAgent({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (open: boolean) => void; onCreated: (agent: Participant, host: HostId) => void }) {
  const [label, setLabel] = useState(""), [id, setId] = useState(""), [preset, setPreset] = useState<string>(rolePresets[0].id);
  const [host, setHost] = useState<HostId>("claude-code"), [model, setModel] = useState(""), [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const suggested = id || slugFromLabel(label);
  function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError("");
    const roles = [...(rolePresets.find(item => item.id === preset)?.roles ?? ["agent"])];
    void createAgent({ id: suggested, label: label.trim(), roles, host, model: model.trim(), description: description.trim() })
      .then(agent => { onCreated(agent, host); setLabel(""); setId(""); setModel(""); setDescription(""); })
      .catch(cause => setError(cause instanceof Error ? cause.message : "登记失败"))
      .finally(() => setBusy(false));
  }
  return <Dialog open={open} onOpenChange={value => { if (!busy) onOpenChange(value); }}><DialogContent className="sm:max-w-lg">
    <DialogHeader><DialogTitle>登记 Agent</DialogTitle><DialogDescription>Agent 以自己的身份参与协作，负责人是你。权限只由角色决定；审核、批准与发布始终由人完成。</DialogDescription></DialogHeader>
    <form className="agent-form" onSubmit={submit}>
      <label>显示名称<Input value={label} maxLength={80} placeholder="例如：旋转执行器链研究员" onChange={event => setLabel(event.target.value)} /></label>
      <label>标识<Input value={id} maxLength={40} placeholder={slugFromLabel(label) || "小写字母开头，如 rotary-actuator"} onChange={event => setId(event.target.value.toLowerCase())} /><small>登记后不可修改；显示为 agent:{suggested || "…"}</small></label>
      <fieldset><legend>角色</legend>{rolePresets.map(item => <label key={item.id} className="agent-radio"><input type="radio" name="agent-role" checked={preset === item.id} onChange={() => setPreset(item.id)} /><span><strong>{item.label}</strong><small>{item.description}</small></span></label>)}</fieldset>
      <div className="agent-form-row"><label>宿主<select value={host} onChange={event => setHost(event.target.value as HostId)}>{hosts.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
        <label>模型<Input value={model} maxLength={80} placeholder="例如：claude-sonnet、kimi-k2" onChange={event => setModel(event.target.value)} /></label></div>
      <label>职责说明<Textarea rows={2} value={description} maxLength={500} placeholder="例如：负责谐波减速器、无框力矩电机等部件与供应商研究" onChange={event => setDescription(event.target.value)} /></label>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="submit" disabled={busy || !label.trim() || !suggested}>{busy ? <Loader2 className="animate-spin" /> : <Plus />}登记并签发凭证</Button>
    </form>
  </DialogContent></Dialog>;
}

function AgentDetail({ agent, info, infoError, onChanged, pendingSetup, onSetupShown }: {
  agent: Participant; info: McpInfo | null; infoError: string; onChanged: () => void;
  pendingSetup: { issued: IssuedCredential; host: HostId } | null; onSetupShown: () => void;
}) {
  const [busy, setBusy] = useState(false), [issued, setIssued] = useState<{ issued: IssuedCredential; host: HostId } | null>(pendingSetup);
  const [host, setHost] = useState<HostId>((agent.host as HostId) in hostLabels ? agent.host as HostId : "claude-code");
  // A credential issued at registration is shown once, then forgotten.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { if (pendingSetup) { setIssued(pendingSetup); onSetupShown(); } }, [pendingSetup, onSetupShown]);
  async function act(run: () => Promise<unknown>, message: string) {
    setBusy(true);
    try { await run(); toast.success(message); onChanged(); }
    catch (cause) { toast.error(cause instanceof Error ? cause.message : "操作未完成"); }
    finally { setBusy(false); }
  }
  const counts = proposalSummary(agent.changesets);
  const preset = presetFor(agent.roles);
  return <article className="agent-detail" aria-label={`${agent.label} 详情`}>
    <header><div><span className="neutral-badge">{agent.status === "active" ? "启用" : "已停用"}</span><h2>{agent.label}</h2><code>{agent.id}</code></div>
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void act(() => updateParticipant(agent.id, { status: agent.status === "active" ? "disabled" : "active" }), agent.status === "active" ? "已停用，所有凭证立即失效" : "已启用")}>{agent.status === "active" ? "停用" : "启用"}</Button></header>
    {agent.description && <p className="agent-description">{agent.description}</p>}
    <dl className="property-list"><div><dt>负责人</dt><dd>{agent.owner}</dd></div><div><dt>角色</dt><dd>
      <select aria-label="Agent 角色" disabled={busy} value={preset?.id ?? ""} onChange={event => { const next = rolePresets.find(item => item.id === event.target.value); if (next) void act(() => updateParticipant(agent.id, { roles: [...next.roles] }), "已更新角色"); }}>
        {!preset && <option value="">{agent.roles.join("、")}</option>}{rolePresets.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select>
      <small>{agent.permissions.join(" · ")}</small></dd></div>
      <div><dt>宿主 / 模型</dt><dd>{agent.host ? hostLabels[agent.host as HostId] ?? agent.host : "—"} · {agent.model || "未填写"}</dd></div>
      <div><dt>最近活动</dt><dd>{agent.last_used_at ? displayDate(agent.last_used_at) : "尚未连接"}</dd></div>
      <div><dt>提案</dt><dd>{counts.total ? `${counts.total} 项 · 待审 ${counts.pending} · 通过 ${counts.approved} · 驳回/需修改 ${counts.rejected}` : "暂无"}{counts.pending > 0 && <> · <Link href="/changesets?view=mine">去审核</Link></>}</dd></div></dl>
    <section className="agent-section"><div className="agent-section-head"><h3>凭证</h3><div className="flex items-center gap-2">
      <select aria-label="新凭证用于" value={host} onChange={event => setHost(event.target.value as HostId)}>{hosts.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select>
      <Button size="sm" disabled={busy || agent.status !== "active"} onClick={() => void act(async () => { setIssued({ issued: await issueCredential(agent.id, hostLabels[host]), host }); }, "已签发凭证")}><KeyRound />签发凭证</Button></div></div>
      {issued && <HostSetup key={issued.issued.id} agent={agent} issued={issued.issued} info={info} infoError={infoError} initialHost={issued.host} />}
      {activeCredentials(agent).length ? <ul className="agent-credentials">{activeCredentials(agent).map(item => <li key={item.id}><div><strong>{item.label}</strong><small>签发 {displayDate(item.created_at)} · {item.last_used_at ? `最近使用 ${displayDate(item.last_used_at)}` : "尚未使用"}{item.last_client ? ` · ${item.last_client}` : ""}</small></div>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act(() => revokeCredential(item.id), "凭证已吊销")}>吊销</Button></li>)}</ul> : <p className="assistant-caption">尚无有效凭证。签发后按宿主复制配置即可接入。</p>}
    </section>
  </article>;
}

export default function AgentsWorkspace({ active }: { active: boolean }) {
  const extractor = useExtractorStatus(active);
  const { session } = useWorkspaceSession();
  const [directory, setDirectory] = useState<Directory | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [query, setQuery] = useState("");
  const [info, setInfo] = useState<McpInfo | null>(null), [infoError, setInfoError] = useState("");
  const [loading, setLoading] = useState(false), [error, setError] = useState(""), [revision, setRevision] = useState(0);
  const [creating, setCreating] = useState(false), [pendingSetup, setPendingSetup] = useState<{ issued: IssuedCredential; host: HostId } | null>(null);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    // Reset feedback for this abortable request.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true); setError("");
    void loadDirectory(controller.signal).then(next => { if (!controller.signal.aborted) setDirectory(next); })
      .catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "无法加载 Agent 列表"); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    void loadMcpInfo(controller.signal).then(next => { if (!controller.signal.aborted) { setInfo(next); setInfoError(""); } })
      .catch(cause => { if (!controller.signal.aborted) setInfoError(cause instanceof Error ? cause.message : "MCP 服务不可用"); });
    return () => controller.abort();
  }, [active, revision]);
  const agents = directory?.participants.filter(item => item.kind === "agent") ?? [];
  const people = directory?.participants.filter(item => item.kind === "human") ?? [];
  const selected = agents.find(item => item.id === selectedId) ?? agents[0];
  const visible = agents.filter(item => [item.label, item.id, item.host, hostLabels[item.host as HostId], item.owner, item.model]
    .join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  function pick(id: string) {
    if (id !== selected?.id && root.current?.querySelector(".agent-token")
      && !window.confirm("离开后将无法再次查看刚签发的凭证。确认已保存并切换 Agent？")) return;
    setSelectedId(id);
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(".agent-focus")?.focus());
  }
  const { root, ...nav } = useDirectoryNavigation({
    active, current: selected?.id ?? "", items: visible,
    onPick: pick, blocked: loading,
  });
  const policy = directory?.policy;
  return <div className="agents-workspace" ref={root}>
    <header className="agents-header"><div className="directory-heading"><NavigationToggle /><h1>Agent 管理</h1>
      <Button variant="ghost" size="icon-sm" aria-label="刷新" title="刷新" disabled={loading} onClick={() => setRevision(value => value + 1)}><RefreshCw className={loading ? "animate-spin" : ""} /></Button></div>
      <p>每个 Agent 以自己的身份通过 MCP 读取知识、提交提案；所有写入都是待你审核的 ChangeSet。</p>
      <Button onClick={() => setCreating(true)}><Plus />登记 Agent</Button></header>
    {error && <div role="alert" className="instance-error"><p>{error}</p></div>}
    <details className="agents-status">
      <summary><span><Bot aria-hidden="true" size={14} />MCP 服务{info ? "可用" : infoError ? "不可用" : "检查中"}</span><span>抽取模型{extractor.ready ? "已配置" : "待配置"}</span><span><ShieldCheck aria-hidden="true" size={14} />{policy?.mode === "organization" ? "组织模式" : "个人模式"}{policy?.self_review_high_risk ? " · 允许自审" : ""}</span><span><UserRound aria-hidden="true" size={14} />{people.length} 位成员</span><small>展开详情</small></summary>
      <div className="agents-overview">
        <section className="agent-card" aria-label="MCP 服务"><h3><Bot aria-hidden="true" />MCP 服务</h3>{info ? <><p>本机 HTTP：<code>{info.http_url}</code></p><p>stdio：<code>{[info.stdio.command, ...info.stdio.args].join(" ")}</code></p></> : <p className="assistant-notice" data-tone="warning">{infoError || "正在读取…"}</p>}
          <small>只在本机可用（第一期）。ChatGPT 桌面版与 Grok Bot 需公网 HTTPS，计划第二期支持。</small></section>
        <section className="agent-card" aria-label="抽取模型"><h3><Bot aria-hidden="true" />抽取模型</h3>
          <p>{extractor.message}</p>
          <small>登记有抽取权限的 Agent 并签发凭证。模型密钥和 Agent 凭证只在服务端配置。使用负责人账号登录后可试跑样本。</small>
          <Link className="logic-link" href="/extraction?view=sample">打开样本验证</Link></section>
        <section className="agent-card" aria-label="审批策略"><h3><ShieldCheck aria-hidden="true" />审批策略 · {policy?.mode === "organization" ? "组织模式" : "个人模式"}</h3>
          <p>{policy?.mode === "organization" ? "组织模式：Agent 与其负责人视为同一责任方，高风险变更须由另一位成员批准。" : "个人模式：你审核本人名下 Agent 的提案即为独立审核；Agent 之间不相互独立，也不能批准。"}</p>
          <p>最终批准与发布须由人完成；{policy?.self_review_high_risk ? "已允许自审你本人提交的高风险变更。" : "未开启高风险自审。"}</p>
          <Link className="logic-link" href="/changesets?view=mine">在「审核 → 审核设置」中修改</Link></section>
        <section className="agent-card" aria-label="人员"><h3><UserRound aria-hidden="true" />人员</h3><ul>{people.map(item => <li key={item.id}>{item.label} <code>{item.id}</code>{item.id === session.principal && <span className="neutral-badge">当前</span>}</li>)}</ul></section>
      </div>
    </details>
    <div className="agents-layout">
      <aside className="agents-list" aria-label="Agent 列表">
        {!!agents.length && <DirectorySearch label="搜索 Agent" placeholder="查找 Agent、宿主或负责人…" navigation={nav} value={query} onChange={setQuery} />}
        {visible.length ? <ul data-directory-list="">{visible.map(item => {
          const counts = proposalSummary(item.changesets);
          const status = item.status === "active" ? (item.last_used_at ? `活跃 ${displayDate(item.last_used_at)}` : "未连接") : "已停用";
          return <li key={item.id}><DirectoryCard id={item.id} label={item.label} icon={Bot} onPick={pick} selected={selected?.id === item.id}
            tone={item.status !== "active" ? "gray" : counts.pending ? "amber" : "blue"}
            meta={`${item.host ? hostLabels[item.host as HostId] ?? item.host : "未指定宿主"} · ${status}`}
            badge={counts.pending ? `${counts.pending} 项待审` : undefined}
            foot={`${activeCredentials(item).length} 份有效凭证 · ${counts.total} 项提案`} /></li>;
        })}</ul> : <div className="change-empty"><Bot size={24} strokeWidth={1.3} /><p>{loading ? "正在加载…" : query ? "没有匹配的 Agent" : "还没有 Agent。登记后签发凭证，即可在 Claude Code、Cursor 等宿主中接入。"}</p></div>}
      </aside>
      {selected && <div className="agent-focus outline-none" tabIndex={-1}>
        <div className="directory-toolbar"><span className="directory-context">Agent 详情</span><StepButtons label="Agent" {...nav.controls} /></div>
        <AgentDetail key={selected.id} agent={selected} info={info} infoError={infoError} onChanged={() => setRevision(value => value + 1)}
          pendingSetup={pendingSetup?.issued.participant_id === selected.id ? pendingSetup : null} onSetupShown={() => setPendingSetup(null)} />
      </div>}
    </div>
    <CreateAgent open={creating} onOpenChange={setCreating} onCreated={(agent, host) => {
      setCreating(false); setQuery(""); setSelectedId(agent.id);
      void issueCredential(agent.id, hostLabels[host]).then(issued => { setPendingSetup({ issued, host }); setRevision(value => value + 1); toast.success(`已登记 ${agent.label} 并签发凭证`); })
        .catch(cause => toast.error(cause instanceof Error ? cause.message : "签发凭证失败"));
    }} />
  </div>;
}
