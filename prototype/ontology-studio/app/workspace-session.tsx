"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { libraryToken, rememberLibrary, verifyLibrary, accessChanged, ApiError, loadSession, setSessionToken, signOut, type ApprovalPolicy, type UserSession } from "./knowledgeos-api";
import { ProductLogin } from "./product-login";

type SessionContext = {
  session: UserSession;
  setPolicy: (policy: ApprovalPolicy) => void;
  logout: () => Promise<void>;
  openLibrary: (id: string) => Promise<void>;
};
const Context = createContext<SessionContext | null>(null);

/** Mount the entire workspace tree only inside a verified, in-memory session. */
export function WorkspaceSession({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<UserSession | null>(null);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!session) return;
    let controller: AbortController | undefined;
    async function refresh() {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      try {
        const next = await loadSession(AbortSignal.any([signal, AbortSignal.timeout(30_000)]));
        if (!signal.aborted && JSON.stringify(next) !== JSON.stringify(session)) setSession(next);
      } catch (cause) {
        if (signal.aborted || !(cause instanceof ApiError) || ![401, 403].includes(cause.status)) return;
        setSessionToken("");
        setNotice(cause.status === 401 ? "会话已失效，请重新登录。" : "此账号已失去访问权限，请联系管理员。");
        setSession(null);
      }
    }
    const timer = window.setInterval(refresh, 10_000);
    window.addEventListener("focus", refresh);
    accessChanged.addEventListener("recheck", refresh);
    return () => {
      controller?.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      accessChanged.removeEventListener("recheck", refresh);
    };
  }, [session]);

  async function logout() {
    try { await signOut(); setNotice(""); }
    catch { setNotice("已退出当前页面。服务器未确认注销，请稍后检查连接。"); }
    finally { setSession(null); }
  }

  async function openLibrary(id: string) {
    const next = await verifyLibrary(id);
    if (!window.confirm("切换到「" + next.library?.name + "」？当前库未提交的草稿将清除。")) return;
    // Remove links to the old record or source before mounting the new editor.
    window.history.replaceState(window.history.state, "", window.location.pathname);
    setSessionToken(libraryToken(id));
    setSession(next);
  }

  if (!session) return <ProductLogin notice={notice} onLogin={next => { rememberLibrary(next); setSession(next); }} />;
  // Remount on permission changes so drafts and open editors cannot outlive their grants.
  const key = JSON.stringify([session.library?.id, session.principal, session.permissions]);
  return <Context.Provider key={key} value={{ session, logout, openLibrary, setPolicy: policy => setSession(current => current === session ? { ...current, policy } : current) }}>
    {children}
  </Context.Provider>;
}

export function useWorkspaceSession() {
  const context = useContext(Context);
  if (!context) throw new Error("WorkspaceSession is required");
  return context;
}
