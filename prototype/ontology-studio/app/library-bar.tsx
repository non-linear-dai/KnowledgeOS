"use client";

import { useEffect, useState, type FormEvent } from "react";
import { BookOpen, ChevronDown, LibraryBig, LockKeyhole, Search, Send, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { connectLibrary, connectedLibraries, libraryToken, request, type Library } from "./knowledgeos-api";
import { useWorkspaceSession } from "./workspace-session";
import { loadDirectory, updateParticipant } from "./agents/agents-api";

const titles = { switch: "连接与切换", search: "跨库检索", shares: "分享记录", people: "本库成员" };
type Panel = keyof typeof titles;
type Content = { label: string; body: string; references: string[]; attachments: string[] };
type Result = Partial<Content> & { label: string; id: string; library: Library; version: string; source_version?: string; references: string[] };
type Entry = { id: string; content: Content | null; status: keyof typeof states; source_version: string;
  target_version: string; submitted_by: string; reviewed_by?: string; published_by?: string };
const states = { pending: "待审核", approved: "已批准，待发布", published: "仅本库可见", withdrawn: "已撤回", rejected: "已驳回" };
const kinds = { personal: "个人库", shared: "分享库", team: "团队库" };
const icons = { personal: BookOpen, shared: LockKeyhole, team: Users };
const message = (cause: unknown) => cause instanceof Error ? cause.message : "操作未完成，请重试";
async function data<T>(path: string, body?: object, signal?: AbortSignal) {
  return (await request<{ data: T }>("/v1/" + path, { signal, ...(body && { method: "POST", body: JSON.stringify(body) }) })).data;
}

// No shared result cache. Drop visible data on blur and on any failed revalidation.
function useLive<T>(load: (signal: AbortSignal) => Promise<T>) {
  const [value, setValue] = useState<T>();
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active: AbortController | undefined;
    function clear() { active?.abort(); active = undefined; setValue(undefined); }
    async function refresh() {
      if (active || document.hidden || !document.hasFocus()) return;
      active = new AbortController();
      const signal = active.signal;
      try {
        const next = await load(AbortSignal.any([signal, AbortSignal.timeout(10000)]));
        if (!signal.aborted) { setValue(next); setError(""); }
      } catch (cause) {
        if (!signal.aborted) { setValue(undefined); setError(message(cause)); }
      } finally { if (!signal.aborted) active = undefined; }
    }
    void refresh();
    const timer = window.setInterval(refresh, 5000);
    window.addEventListener("blur", clear);
    window.addEventListener("focus", refresh);
    return () => {
      active?.abort(); window.clearInterval(timer);
      window.removeEventListener("blur", clear);
      window.removeEventListener("focus", refresh);
    };
  }, [load, reload]);
  return { value, error, refresh: () => setReload(n => n + 1) };
}

function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError("");
    try { await action(); } catch (cause) { setError(message(cause)); } finally { setBusy(false); }
  }
  return { run, busy, error };
}

function Credentials({ create = false }: { create?: boolean }) {
  return <>
    <label>用户名<Input name="username" autoComplete="off" required pattern="[a-z][a-z0-9_-]{1,39}" placeholder="字母开头，至少 2 位" /></label>
    <label>密码<Input name="password" type="password" autoComplete={create ? "new-password" : "current-password"} required minLength={8} placeholder="至少 8 位" /></label>
  </>;
}

function Connections({ current }: { current: Library }) {
  const { session, openLibrary } = useWorkspaceSession();
  const [load] = useState(() => (signal: AbortSignal) => data<Library[]>("libraries", undefined, signal));
  const catalog = useLive(load);
  const [create, setCreate] = useState(false);
  const [id, setId] = useState("");
  const [notice, setNotice] = useState("");
  const { busy, error, run } = useAction();
  const connected = connectedLibraries();
  const libraries = new Map([...(catalog.value ?? []), ...connected].map(item => [item.id, item]));
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const input = Object.fromEntries(new FormData(form)) as Record<string, string>;
    void run(async () => {
      if (id === current.id) throw new Error("如需更换当前库账号，请先退出登录。");
      if (create) await data("libraries/register", input);
      const next = await connectLibrary(id, input.username, input.password);
      setNotice("已连接「" + next.library?.name + "」，可在上方打开或直接跨库检索。");
      setId(""); setCreate(false); form.reset(); catalog.refresh();
    });
  }
  return <>
    <div className="lib-list">{Array.from(libraries.values(), item => {
      const account = connected.find(c => c.id === item.id);
      const Icon = icons[item.kind];
      return <div key={item.id} className="lib-row">
        <Icon size={19} /><div><strong>{item.name}</strong><small>{kinds[item.kind]} · {item.id} {account && " · " + account.principal}</small></div>
        {item.id === current.id ? <strong>当前库</strong> : account ?
          <Button variant="outline" disabled={busy} onClick={() => void run(() => openLibrary(item.id))}>打开</Button> :
          <Button variant="outline" onClick={() => { setCreate(false); setId(item.id); }}>连接</Button>}
      </div>;
    })}</div>
    <div className="lib-actions">
      <Button variant={create ? "ghost" : "secondary"} onClick={() => { setCreate(false); setId(""); }}>连接已有库</Button>
      {current.kind === "personal" && session.permissions.includes("manage") && session.credential_kind === "session" &&
        <Button variant={create ? "secondary" : "ghost"} onClick={() => { setCreate(true); setId(""); }}>注册新库</Button>}
    </div>
    <form onSubmit={submit} key={String(create)}>
      {create && <p>新库从空白开始。下面的账号将成为该库管理员，分享库默认私有。</p>}
      <div className="lib-fields">
        {create && <><label>类型<select name="kind"><option value="team">团队库</option><option value="shared">分享库</option></select></label>
          <label>库名<Input name="name" required maxLength={60} /></label></>}
        <label>库标识<Input value={id} name="id" onChange={e => setId(e.target.value)} required pattern="[a-z][a-z0-9_-]{1,39}" placeholder="如 design-team" /></label>
        <Credentials create={create} />
      </div>
      <Button disabled={busy}>{create ? "注册并连接" : "验证账号并连接"}</Button>
    </form>
    {notice && <p role="status">{notice}</p>}{(error || catalog.error) && <p role="alert">{error || catalog.error}</p>}
  </>;
}

function Members() {
  const { session } = useWorkspaceSession();
  const directory = useLive(loadDirectory);
  const { run, error, busy } = useAction();
  return <>
    <div className="lib-list">{directory.value?.participants.filter(p => p.kind === "human").map(p =>
      <div className="lib-row" key={p.id}><div><strong>{p.label}</strong><small>{p.id} · {p.status === "active" ? "已启用" : "已停用"}</small></div>
        {p.id !== session.principal && <Button disabled={busy} variant="outline" onClick={() => void run(async () => {
          await updateParticipant(p.id, { status: p.status === "active" ? "disabled" : "active" }); directory.refresh();
        })}>{p.status === "active" ? "停用" : "启用"}</Button>}</div>)}</div>
    <form onSubmit={event => {
      event.preventDefault();
      const form = event.currentTarget;
      const fields = Object.fromEntries(new FormData(form)) as Record<string, string>;
      void run(async () => {
        await data("participants/humans", { ...fields, roles: fields.roles.split(",") });
        form.reset(); directory.refresh();
      });
    }}>
      <div className="lib-fields"><Credentials create /><label>本库角色<select name="roles">
        <option value="reader">只读</option><option value="agent">录入与提案</option><option value="reviewer">审核</option>
        <option value="publisher">发布</option><option value="reviewer,publisher">审核与发布</option>
      </select></label></div>
      <Button disabled={busy}>添加人员</Button>
    </form>
    {(error || directory.error) && <p role="alert">{error || directory.error}</p>}
  </>;
}

function Excerpt({ content }: { content: Content }) {
  return <div className="lib-excerpt"><strong>{content.label}</strong><p>{content.body}</p>
    <small>文本附件 · {content.attachments.length}</small>{content.attachments.map((file, i) => <p key={i}>{file}</p>)}
    <small>引用 · {content.references.length}</small>{content.references.map(ref => <p key={ref}>{ref}</p>)}
  </div>;
}

function Compose({ item, back }: { item: Result; back: () => void }) {
  const targets = connectedLibraries().filter(c => c.kind !== "personal");
  const [target, setTarget] = useState(targets[0]?.id ?? "");
  const [source, setSource] = useState<Content & { source_version: string }>();
  const [preview, setPreview] = useState<{ target_version: string; content: Content; target: Library }>();
  const [sent, setSent] = useState(false);
  const { busy, error, run } = useAction();
  const intent = () => ({ target, target_token: libraryToken(target), id: item.id });
  return <>
    <div className="lib-actions"><Button variant="ghost" onClick={back}>返回检索</Button><strong>{item.label}</strong></div>
    {sent ? <p role="status">已送交目标库，等待另一位有审核权限的人员核对。请在目标库打开「分享记录」。</p> :
      !source ? <div className="lib-fields"><label>目标库<select value={target} onChange={e => setTarget(e.target.value)}>
        {targets.map(t => <option key={t.id} value={t.id}>{t.name} · {t.id}</option>)}</select></label>
        <Button disabled={!target || busy} onClick={() => void run(async () => setSource(await data("shares/preview", intent())))}>整理分享内容</Button>
        {!target && <p>请先连接团队库或分享库。</p>}</div> :
      <><form hidden={!!preview} onSubmit={event => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const attachment = String(fields.get("attachment")).trim();
        const content = { label: fields.get("label"), body: fields.get("body"), attachments: attachment ? [attachment] : [], references: fields.getAll("refs") };
        void run(async () => setPreview(await data("shares/preview", { ...intent(), source_version: source.source_version, content })));
      }}>
        <p>移除人名、客户信息及敏感数值。原件不会发送，附件只发送下方填写的文字。</p>
        <label>标题<Input name="label" required maxLength={160} defaultValue={source.label} /></label>
        <label>正文<textarea name="body" required rows={5} defaultValue={source.body} /></label>
        <label>文本附件（可选）<textarea name="attachment" rows={2} placeholder="粘贴已脱敏的摘录" /></label>
        {source.references.map(ref => <label className="lib-check" key={ref}><input type="checkbox" name="refs" value={ref} />{ref}</label>)}
        <Button disabled={busy}>预览目标库可见内容</Button>
      </form>
      {preview && <form onSubmit={event => {
        event.preventDefault();
        void run(async () => {
          await data("shares/submit", { ...intent(), source_version: source.source_version, content: preview.content,
            target_version: preview.target_version, redacted: true }); setSent(true);
        });
      }}>
        <strong>分享给「{preview.target.name}」 · 仅授权成员可见</strong>
        <Excerpt content={preview.content} />
        <label className="lib-check"><input type="checkbox" required />已核对正文、附件和引用，并完成脱敏</label>
        <div className="lib-actions"><Button type="button" variant="outline" disabled={busy} onClick={() => setPreview(undefined)}>继续编辑</Button>
          <Button disabled={busy}>提交审核</Button></div>
      </form>}</>}
    {error && <p role="alert">{error}</p>}
  </>;
}

function Hits({ query, ids, choose }: { query: string; ids: string[]; choose: (item: Result) => void }) {
  const { session } = useWorkspaceSession();
  const [load] = useState(() => (signal: AbortSignal) => data<Result[]>("libraries/search", {
    query, scope: Object.fromEntries(ids.map(id => [id, libraryToken(id)])),
  }, signal));
  const { value, error } = useLive(load);
  if (error) return <p role="alert">检索范围无法验证，结果已清空。请重新连接或缩小范围。{error}</p>;
  if (!value) return <p role="status">正在核对各库权限…</p>;
  return <div className="lib-list">
    {!value.length && <p>没有找到匹配条目。试试名称、别名或编号。</p>}
    {value.map(item => <article key={item.library.id + "/" + item.id}>
      <div className="lib-row"><div><small>{item.library.name} · {item.library.id}</small><strong>{item.label}</strong>
        <small>{item.id} · 版本 {item.version.slice(0, 12)}</small></div>
        {session.library?.kind === "personal" && item.library.kind === "personal" && session.permissions.includes("propose") &&
          session.credential_kind === "session" && <Button variant="outline" onClick={() => choose(item)}>分享条目</Button>}</div>
      {item.body && <p>{item.body}</p>}
      {item.attachments?.map((file, i) => <p key={i}>文本附件 · {file}</p>)}
      {item.references.map(ref => <small key={ref}>证据 · {ref}</small>)}
      {item.source_version && <small>来源版本 · {item.source_version.slice(0, 12)}</small>}
    </article>)}
  </div>;
}

function LibrarySearch({ current }: { current: Library }) {
  const [ids, setIds] = useState([current.id]);
  const [query, setQuery] = useState("");
  const [item, setItem] = useState<Result>();
  if (item) return <Compose item={item} back={() => setItem(undefined)} />;
  return <>
    <form onSubmit={event => {
      event.preventDefault(); setQuery(String(new FormData(event.currentTarget).get("query")).trim());
    }}>
      <div className="lib-actions">{connectedLibraries().map(c => <label key={c.id} className="lib-check">
        <input type="checkbox" checked={ids.includes(c.id)} onChange={event => {
          setIds(event.target.checked ? [...ids, c.id] : ids.filter(id => id !== c.id)); setQuery("");
        }} />{c.name} · {c.id}</label>)}</div>
      <div className="lib-actions"><Input name="query" aria-label="检索词" autoComplete="off" required maxLength={256} defaultValue={query}
        onChange={() => setQuery("")} placeholder="名称、别名、编号或正文" /><Button disabled={!ids.length}><Search />检索</Button></div>
    </form>
    {query ? <Hits key={JSON.stringify([ids, query])} ids={ids} query={query} choose={setItem} /> :
      <p>仅检索勾选的知识库。同名条目按来源分别显示。可在个人库结果中选择条目分享。</p>}
  </>;
}

function Records() {
  const { session } = useWorkspaceSession();
  const [load] = useState(() => (signal: AbortSignal) => data<Entry[]>("shares", undefined, signal));
  const records = useLive(load);
  const { busy, error, run } = useAction();
  const can = (permission: string) => session.credential_kind === "session" && session.permissions.includes(permission);
  return <>
    {(error || records.error) && <p role="alert">{error || records.error}</p>}
    {records.value?.length === 0 && <p>尚未收到分享。请在个人库的「跨库检索」中选择条目，脱敏后提交。</p>}
    <div className="lib-list">{records.value?.map(item => {
      const own = item.submitted_by === session.principal;
      const review = item.status === "pending" && !own && can("review");
      const publish = item.status === "approved" && can("publish");
      const withdraw = !["withdrawn", "rejected"].includes(item.status) && (can("publish") || (own && can("read")));
      return <article key={item.id}>
        <strong>{states[item.status]}</strong>
        {item.content && <Excerpt content={item.content} />}
        <small>来源版本 {item.source_version.slice(0, 12)} · 目标版本 {item.target_version.slice(0, 12)}</small>
        <small>提交 {item.submitted_by} · 审核 {item.reviewed_by ?? "待审核"} · 发布 {item.published_by ?? "未发布"}</small>
        {own && item.status === "pending" && <p>请另一位审核人登录本库核对内容。</p>}
        {(review || publish || withdraw) && <form onSubmit={event => {
          event.preventDefault();
          const form = event.currentTarget;
          const action = ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement)?.value;
          if (!action) return;
          const note = new FormData(form).get("note");
          void run(async () => {
            await data("shares/decide", { id: item.id, target_version: item.target_version, note, action });
            form.reset(); records.refresh();
          });
        }}>
          <Input name="note" aria-label="处理依据" required placeholder="填写处理依据" maxLength={500} />
          <div className="lib-actions">
            {review && <><Button disabled={busy} value="approve">批准</Button><Button variant="outline" disabled={busy} value="reject">驳回</Button></>}
            {publish && <Button disabled={busy} value="publish">发布到本库</Button>}
            {withdraw && <Button disabled={busy} variant="outline" value="withdraw">撤回</Button>}
          </div>
        </form>}
      </article>;
    })}</div>
  </>;
}

export function LibraryBar() {
  const { session } = useWorkspaceSession();
  const [panel, setPanel] = useState<Panel>();
  const current = session.library;
  if (!current) return null;
  const Icon = icons[current.kind];
  return <div className="lib-bar">
    <button className="lib-current" onClick={() => setPanel("switch")} title="连接与切换知识库">
      <Icon size={16} /><strong>{current.name}</strong><span>{current.id}</span><ChevronDown size={14} />
    </button>
    <button onClick={() => setPanel("search")}><Search size={15} />跨库检索</button>
    {current.kind !== "personal" && <button onClick={() => setPanel("shares")}><Send size={15} />分享记录</button>}
    {session.permissions.includes("manage") && session.credential_kind === "session" &&
      <button onClick={() => setPanel("people")}><Users size={15} />本库成员</button>}
    <Dialog open={!!panel} onOpenChange={open => { if (!open) setPanel(undefined); }}>
      <DialogContent className="lib-dialog sm:max-w-2xl">
        <DialogHeader><DialogTitle><LibraryBig size={19} />{panel && titles[panel]}</DialogTitle>
          <DialogDescription>当前库 · {current.name}（{current.id}） · {session.principal}</DialogDescription></DialogHeader>
        {panel === "switch" && <Connections current={current} />}
        {panel === "people" && <Members />}
        {panel === "search" && <LibrarySearch current={current} />}
        {panel === "shares" && <Records />}
      </DialogContent>
    </Dialog>
  </div>;
}
