"use client";

import { useEffect, useState, type FormEvent } from "react";
import { ArrowRight, KeyRound, Loader2, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError, loadAuthStatus, loadSession, setSessionToken, setupOwner, signIn, type UserSession } from "./knowledgeos-api";

export function ProductLogin({ notice, onLogin }: { notice: string; onLogin: (session: UserSession) => void }) {
  const [setupRequired, setSetupRequired] = useState<boolean | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [useToken, setUseToken] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const setup = !useToken && setupRequired;

  useEffect(() => {
    const controller = new AbortController();
    void loadAuthStatus(AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)])).then(status => {
      if (!controller.signal.aborted) setSetupRequired(status.setup_required);
    }).catch(cause => {
      if (!controller.signal.aborted) setError(cause instanceof ApiError && cause.code === "BACKEND_NOT_CONFIGURED" ? cause.message : "暂时无法连接 KnowledgeOS，请检查服务后重试。");
    });
    return () => controller.abort();
  }, [attempt]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || setupRequired === null) return;
    const data = new FormData(event.currentTarget);
    const username = String(data.get("username") ?? "").trim();
    const password = String(data.get("password") ?? "");
    const token = String(data.get("token") ?? "").trim();
    if (useToken ? !token : !username) { setError(useToken ? "请输入访问凭证" : "请输入用户名"); return; }
    if (setup && password !== data.get("confirm")) { setError("两次输入的密码不一致"); return; }
    setBusy(true);
    setError("");
    try {
      if (useToken) setSessionToken(token);
      else if (setup) {
        await setupOwner(username, String(data.get("label") ?? "").trim() || username, password);
        setSetupRequired(false);
      } else await signIn(username, password, String(data.get("library") || "personal").trim());
      onLogin(await loadSession());
    } catch (cause) {
      setSessionToken("");
      if (cause instanceof ApiError && cause.status === 409 && setup) {
        setSetupRequired(false);
        setError("本机已有账号，请使用用户名和密码登录。");
      } else if (cause instanceof ApiError && cause.status === 403) setError("当前账号没有访问权限，请联系管理员。");
      else if (cause instanceof ApiError && cause.status === 401 && useToken) setError("访问凭证无效或已过期，请核对后重试。");
      else setError(cause instanceof ApiError && cause.status < 500 ? cause.message : "登录未完成，请检查服务后重试。");
    } finally { setBusy(false); }
  }

  return <main className="product-login">
    <section className="login-panel" aria-labelledby="login-heading">
      <div className="login-brand"><svg aria-hidden="true" viewBox="0 0 32 32" fill="currentColor">
        <path d="M7 6h5v8l8-8h6L16 16l10 10h-7l-7-7v7H7z" /><path d="M14 6h4l-4 4z" fill="#a6ccff" />
      </svg>KnowledgeOS</div>
      <h1 id="login-heading">{setup ? "创建本机所有者账号" : "登录知识工作台"}</h1>
      <p>{setup ? "首次使用时创建管理员账号，用于管理成员和审核变更。" : "默认打开个人库。团队库和分享库请填写管理员提供的库标识。"}</p>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      {setupRequired === null ? error
        ? <Button className="w-full" onClick={() => { setError(""); setAttempt(value => value + 1); }}>重新连接</Button>
        : <p role="status">正在连接…</p>
      : <form key={useToken ? "token" : setup ? "setup" : "login"} onSubmit={submit}>
        <fieldset disabled={busy}>
          {useToken ? <label>个人访问凭证<Input name="token" type="password" autoComplete="off" required placeholder="输入访问凭证" /></label> : <>
            {!setup && <label>知识库标识<Input name="library" autoComplete="off" placeholder="personal（个人库）" /></label>}
            <label>用户名<Input name="username" autoComplete="username" autoCapitalize="off" spellCheck={false} required placeholder={setup ? "以小写字母开头，如 ricky" : "输入用户名"} /></label>
            {setup && <label>显示名称（可选）<Input name="label" autoComplete="name" placeholder="你的姓名" /></label>}
            <label>密码<Input name="password" type="password" required minLength={setup ? 8 : undefined} autoComplete={setup ? "new-password" : "current-password"} placeholder={setup ? "至少 8 位" : "输入密码"} /></label>
            {setup && <label>确认密码<Input name="confirm" type="password" required autoComplete="new-password" placeholder="再次输入密码" /></label>}
          </>}
          <Button type="submit">{busy ? <><Loader2 className="animate-spin" />正在连接…</> : <>{setup ? "创建账号并登录" : "登录"}<ArrowRight /></>}</Button>
          <Button type="button" variant="ghost" onClick={() => { setUseToken(!useToken); setError(""); }}>
            {useToken ? <><UserRound />{setupRequired ? "创建本机所有者账号" : "使用账号密码登录"}</> : <><KeyRound />使用访问凭证</>}
          </Button>
        </fieldset>
      </form>}
    </section>
  </main>;
}
