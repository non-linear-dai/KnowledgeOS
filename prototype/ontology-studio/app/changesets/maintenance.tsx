"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { request } from "../knowledgeos-api";
import { NavigationToggle } from "../workspace-navigation-context";
import { announceReviewChange } from "../workspace-navigation";

type Task = {
  id: string; kind: string; priority: string; title: string; document?: string; version?: string;
  before?: string; after?: string; value?: string | number; unit?: string; predicate?: string;
  personal?: boolean; observed?: string; missing?: string[]; pending?: string; revision?: number; reason?: string;
};
const labels: Record<string,string> = {
  extraction_fact_at_risk:"来源变化", claim:"待确认事实", activation:"待启用实例", extraction_draft_instance:"待补全",
  extraction_upstream_required:"上游核对", extraction_unmapped_fact:"未映射内容", extraction_rule_signal:"规则差异",
  stale_assertion:"事实过期", deprecated_predicate:"属性已弃用", provenance:"证据不足", broken_relation:"关系缺失",
  authority_conflict:"来源冲突", assertion_externalization:"历史归档",
};
const decisions: Record<string,string> = {
  confirm:"提议确认", reject:"提议驳回", activate:"提议启用", resolved:"核实并办结", dismissed:"无需处理", referred:"记录已转交",
};

function TaskCard({task, propose, refresh}: {task: Task; propose: boolean; refresh: (message:string) => void}) {
  const [note,setNote] = useState("");
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [pending,setPending] = useState(task.pending);
  const promotion = ["claim","activation"].includes(task.kind);
  const actions = task.kind === "claim" ? ["confirm","reject"] : promotion ? ["activate"] : ["resolved","referred","dismissed"];
  async function decide(action:string) {
    setBusy(true); setError("");
    try {
      const result = await request<{data:{id?:string}}>("/v1/maintenance/decide", {
        method:"POST", body:JSON.stringify({ id:task.id, revision:task.revision, action, note:note.trim() }),
      });
      announceReviewChange();
      if (result.data.id) setPending(result.data.id);
      else refresh("已记录处理决定，原知识值保持不变。");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "处理失败，请刷新后重试"); }
    finally { setBusy(false); }
  }
  return <article className="space-y-3 rounded-xl border bg-card p-4 text-sm [overflow-wrap:anywhere] sm:p-5">
    <div className="flex flex-wrap items-center gap-2"><span className="neutral-badge">{labels[task.kind] ?? "待复核"}</span>
      <h2 className="text-base font-semibold">{task.title}</h2>{task.predicate && <span>{task.predicate}</span>}</div>
    {task.value != null && <p className="font-medium">{String(task.value)} {task.unit}</p>}
    {task.document && <p className="text-muted-foreground">来源　{task.document}　{task.version}</p>}
    {!!task.missing?.length && <p>还需补充 {task.missing.join("、")}。上传补齐后的新版本，审核发布后将核对并关闭原待办。</p>}
    {task.observed && <p>记录时间　{task.observed.slice(0,10)}</p>}
    {task.kind === "stale_assertion" && <p>已超过该属性的复核周期，请查阅近期材料，核实是否仍然有效。</p>}
    {task.reason && !task.before && !task.missing?.length && /[\u4e00-\u9fff]/.test(task.reason) && <p>{task.reason}</p>}
    {!task.personal && task.document && !promotion && <p>请通过原接入渠道提交同一来源的新版本。</p>}
    {task.before && task.before===task.after && <p>引文文字未变，所在行、表头或上下文有变化。请核对它是否仍指向同一对象、属性和单位。</p>}
    {(task.before || task.after) && <div className={task.before ? "grid gap-3 sm:grid-cols-2" : ""}>
      {task.before && <blockquote className="rounded-lg bg-muted p-3"><strong>原证据</strong><p>{task.before}</p></blockquote>}
      <blockquote className="rounded-lg border-l-4 border-primary bg-muted/50 p-3"><strong>{task.before ? "最新材料" : "证据摘录"}</strong><p>{task.after || "原文已删除"}</p></blockquote>
    </div>}
    {pending ? <Link className="inline-block font-medium text-primary underline" href={"/changesets?id="+encodeURIComponent(pending)}>查看提案并完成审批发布 →</Link> :
      promotion && !propose ? <p>请由有提案权限的人员处理。</p> : <>
        <p className="text-muted-foreground">{promotion ? "提交后仍需审核、应用和验证发布。" : "办结仅关闭提醒。若原值有误，请先提交修订。转交须自行联系上游，系统只记录结果。"}</p>
        <Input aria-label={task.title+"的核对依据"} value={note} maxLength={1000} onChange={e=>setNote(e.target.value)} placeholder="填写证据、判断依据或接收方" />
        <div className="flex flex-wrap gap-2">{actions.map((a,i)=><Button key={a} size="sm" variant={i ? "outline":"default"} disabled={!note.trim() || busy} onClick={()=>void decide(a)}>{decisions[a]}</Button>)}
        {propose && !promotion && (!task.document || task.personal) && <Button asChild variant="outline" size="sm"><Link href={"/extraction?view=sample&source="+encodeURIComponent(task.document ?? "")}>导入修订材料</Link></Button>}</div>
      </>}
    {error && <p className="text-destructive" role="alert">{error}</p>}
  </article>;
}

export function Maintenance({propose}:{propose:boolean}) {
  const [revision,setRevision] = useState(0);
  const [items,setItems] = useState<Task[]>();
  const [kind,setKind] = useState("");
  const [query,setQuery] = useState("");
  const [message,setMessage] = useState("");
  function refresh(text:string) { setMessage(text); setRevision(n=>n+1); }
  useEffect(()=>{
    const controller = new AbortController();
    void request<{data:{items:Task[]}}>("/v1/maintenance",{signal:controller.signal}).then(response=>{
      if (!controller.signal.aborted) setItems(response.data.items);
    }).catch(e=>{ if (!controller.signal.aborted) setMessage(e.message); });
    return ()=>controller.abort();
  },[revision]);
  const visible = items?.filter(t=>(!kind || kind===t.kind) && [t.title,t.document,t.value,t.predicate].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  return <div className="h-full min-w-0 overflow-auto bg-muted/30">
    <div className="mx-auto max-w-4xl space-y-4 p-4 sm:p-7">
      <div className="flex items-center gap-2"><NavigationToggle /><Button asChild variant="ghost" size="sm"><Link href="/changesets"><ArrowLeft />变更审核</Link></Button>
        <Button className="ml-auto" size="sm" variant="outline" onClick={()=>refresh("")}><RefreshCw/>刷新</Button></div>
      <h1 className="text-xl font-semibold">知识维护 <span className="text-muted-foreground">{items?.length}</span></h1>
      <p className="text-sm text-muted-foreground">先核实来源变化，再确认事实和启用实例。已提交的修订在变更审核中发布。</p>
      <div className="flex flex-wrap gap-2">
        <select className="rounded-md border bg-background px-3 py-2 text-sm" aria-label="待办类型" value={kind} onChange={e=>setKind(e.target.value)}>
          <option value="">全部类型</option>{Object.entries(labels).map(([k,v])=><option key={k} value={k}>{v} · {items?.filter(t=>t.kind===k).length ?? 0}</option>)}
        </select><Input className="min-w-36 flex-1 bg-background" placeholder="搜索实例、属性或来源" aria-label="搜索维护事项" value={query} onChange={e=>setQuery(e.target.value)}/>
      </div>
      <p role="status" className="text-sm">{message || (visible ? (visible.length ? "共 "+visible.length+" 项" : "当前没有匹配的待办") : "正在读取维护事项…")}</p>
      {visible?.map(t=><TaskCard key={t.id+":"+t.revision+":"+t.pending} task={t} propose={propose} refresh={refresh}/>)}
    </div>
  </div>;
}
