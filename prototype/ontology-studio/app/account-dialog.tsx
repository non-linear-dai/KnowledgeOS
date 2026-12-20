"use client";

import { useState, type FormEvent } from "react";
import { KeyRound, LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { changePassword } from "./knowledgeos-api";
import { useWorkspaceSession } from "./workspace-session";

const kindLabels = { human: "人员账号", agent: "Agent" } as const;
const permissionLabels: Record<string, string> = {
  read: "查阅", agent: "执行任务", extract: "抽取", propose: "提案", review: "审核", publish: "发布",
  template_edit: "模板编写", template_review: "模板审核", template_publish: "模板发布", manage: "账号管理",
};

export function AccountDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { session, logout } = useWorkspaceSession();
  const [password, setPassword] = useState(""), [confirm, setConfirm] = useState("");
  const [current, setCurrent] = useState(""), [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");

  function reset() { setPassword(""); setConfirm(""); setCurrent(""); setError(""); setNotice(""); setChanging(false); }
  async function run(action: () => Promise<void>) {
    setBusy(true); setError(""); setNotice("");
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "操作未完成，请重试"); }
    finally { setBusy(false); }
  }
  function submitPassword(event: FormEvent) {
    event.preventDefault();
    if (password !== confirm) { setError("两次输入的新密码不一致"); return; }
    void run(async () => { await changePassword(current, password); reset(); setNotice("密码已修改"); });
  }

  return <Dialog open={open} onOpenChange={value => { if (!busy) { onOpenChange(value); if (!value) reset(); } }}><DialogContent className="sm:max-w-md">
    <DialogHeader><DialogTitle>账户与连接</DialogTitle><DialogDescription>
      所有工作区共享当前账号。退出后，未提交的草稿将被清除。
    </DialogDescription></DialogHeader>
    <div className="account-panel">
      <div className="account-identity"><strong>{session.label ?? session.principal}</strong><span>{session.principal}{session.kind ? ` · ${kindLabels[session.kind]}` : " · 开发凭证"}</span>
        <span>当前权限 · {session.permissions.map(permission => permissionLabels[permission] ?? permission).join("、")}</span>
        {session.policy && <span>审批策略：{session.policy.mode === "personal" ? "个人模式" : "组织模式"}{session.policy.self_review_high_risk ? " · 允许自审高风险变更" : ""}</span>}</div>
      {session.kind === "human" && (changing ? <form className="space-y-3" onSubmit={submitPassword}>
        <Input type="password" aria-label="当前密码" autoComplete="current-password" placeholder="当前密码" value={current} disabled={busy} onChange={event => setCurrent(event.target.value)} />
        <Input type="password" aria-label="新密码" autoComplete="new-password" placeholder="新密码（至少 8 位）" value={password} disabled={busy} onChange={event => setPassword(event.target.value)} />
        <Input type="password" aria-label="确认新密码" autoComplete="new-password" placeholder="再次输入新密码" value={confirm} disabled={busy} onChange={event => setConfirm(event.target.value)} />
        <div className="flex gap-2"><Button type="submit" disabled={busy || !current || password.length < 8}>保存新密码</Button><Button type="button" variant="ghost" onClick={() => { setChanging(false); reset(); }}>取消</Button></div>
      </form> : <Button variant="outline" onClick={() => { reset(); setChanging(true); }}><KeyRound />修改密码</Button>)}
      <Button variant="outline" disabled={busy} onClick={() => void run(logout)}><LogOut />退出登录</Button>
    </div>
    {notice && <p role="status" className="text-sm text-muted-foreground">{notice}</p>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </DialogContent></Dialog>;
}
