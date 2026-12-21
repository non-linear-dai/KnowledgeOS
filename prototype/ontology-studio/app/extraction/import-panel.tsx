"use client";

import {useState} from "react";
import Link from "next/link";
import {useSearchParams} from "next/navigation";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {request,sessionSignal} from "../knowledgeos-api";
import {announceReviewChange} from "../workspace-navigation";
import {sampleBody,type SampleResult} from "./extraction-api";

type Receipt = {changesets:{id:string; local_ids?:string[]}[]; risks:number; queued?:number};

export function ImportPanel({file,result}:{file:File;result:SampleResult}) {
  const params = useSearchParams();
  const [name,setName] = useState(params.get("source") || file.name);
  const [version,setVersion] = useState("");
  const [reason,setReason] = useState("");
  const [consent,setConsent] = useState(false);
  const [busy,setBusy] = useState(false);
  const [receipt,setReceipt] = useState<Receipt>();
  const [error,setError] = useState("");
  const [excluded,setExcluded] = useState<string[]>([]);
  const reports = new Map(result.report.instances.map(r=>[r.local_id,r]));
  const eligible = result.submission.instances.filter(item=>{
    const report = reports.get(item.local_id);
    return report && ["new","matched","draft","upstream_required"].includes(report.outcome)
      && !report.fields?.some(f=>f.outcome==="rejected");
  });
  const candidates = eligible.filter(item=>!excluded.includes(item.local_id));
  async function submit(){
    setBusy(true);setError("");
    try {
      const data = await request<{data:Receipt}>("/v2/extraction/import",{ method:"POST",signal:AbortSignal.any([sessionSignal(),AbortSignal.timeout(60_000)]),body:JSON.stringify({
        ...JSON.parse(await sampleBody(file,"")), name,version,reason,confirm:consent,instances:candidates,
        hash:result.source.document.content_hash, fingerprint:result.submission.contract.registry_fingerprint, assisted:!!result.agent,
      })});
      setReceipt(data.data);announceReviewChange();
    } catch(e){setError(e instanceof Error ? e.message : "提交失败");} finally {setBusy(false);}
  }
  if(receipt) return <section className="change-section space-y-2" role="status">
    <h3>已登记原件 · {receipt.changesets.length} 张变更单</h3>
    <p>{receipt.risks} 条证据变化，{receipt.queued ?? 0} 项待核对。已有值不会重复创建提案。</p>
    {receipt.changesets.length>0 && <Link className="logic-link" href={"/changesets?id="+encodeURIComponent(receipt.changesets[0].id)}>审核并发布 →</Link>}
    {receipt.changesets.length>1 && <details><summary>查看全部变更单</summary>
      {receipt.changesets.map((c,i)=><Link key={c.id} className="block underline" href={"/changesets?id="+encodeURIComponent(c.id)}>审核 {candidates.find(item=>c.local_ids?.includes(item.local_id))?.label.raw ?? ("第 "+(i+1)+" 项")}</Link>)}
    </details>}
    <Link className="logic-link" href="/changesets?view=maintenance">查看知识维护 →</Link>
  </section>;
  return <details className="change-section">
    <summary className="cursor-pointer font-medium">正式入库 · 登记原件与 {candidates.length} 个候选</summary>
    <fieldset disabled={busy} className="mt-3 min-w-0 space-y-3 text-sm">
      <p>同一材料更新时沿用原来源名，填写新版本。原件将随当前库保存。以你本人的身份提交，发布仍需审核。</p>
      <div className="grid gap-3 sm:grid-cols-2"><label>来源名称<Input maxLength={128} value={name} onChange={e=>{setConsent(false);setName(e.target.value);}}/></label>
      <label>版本<Input maxLength={128} value={version} placeholder="例如 2026-12 或 v2" onChange={e=>{setConsent(false);setVersion(e.target.value);}}/></label></div>
      <label className="block">提交依据<Input maxLength={128} value={reason} onChange={e=>{setConsent(false);setReason(e.target.value);}} placeholder="说明材料出处和本次修改"/></label>
      <p>排除未通过或身份不明的 {result.submission.instances.length-eligible.length} 项，手动排除 {excluded.length} 项。{!candidates.length && "仅登记来源与检查版本变化，不新建知识。"}</p>
      {!!eligible.length && <details><summary>核对本次提交范围 · 已选 {candidates.length} / {eligible.length}</summary>
        <div className="max-h-64 space-y-2 overflow-auto p-2">
          {eligible.map(item=><label key={item.local_id} className="block [overflow-wrap:anywhere]">
            <input type="checkbox" disabled={busy} checked={!excluded.includes(item.local_id)}
              onChange={e=>{setConsent(false);setExcluded(e.target.checked ? excluded.filter(id=>id!==item.local_id) : [...excluded,item.local_id]);}}/>
            {" "}{item.label.raw} · {item.fields.length} 项属性
            {reports.get(item.local_id)?.outcome==="draft" && " · 待补全"}
          </label>)}
        </div>
      </details>}
      <label className="block"><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/> 我已核对原文和提交范围，同意保存原件。</label>
      <Button disabled={busy || !consent || !name.trim() || !version.trim() || !reason.trim()} onClick={()=>void submit()}>{busy?"提交中…":candidates.length?"登记原件并提交审核":"仅登记原件"}</Button>
      {error && <p role="alert">{error}</p>}
    </fieldset>
  </details>;
}
