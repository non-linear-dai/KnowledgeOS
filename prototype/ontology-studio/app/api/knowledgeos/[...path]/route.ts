import type { NextRequest } from "next/server";
import { env } from "cloudflare:workers";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ path?: string[] }> };

const allowedRoutes: Record<string, Set<string>> = {
  GET: new Set(["/v1/libraries", "/v1/shares", "/v1/maintenance", "/v1/logic", "/v1/logic/runs", "/v1/instances/get", "/v1/instances", "/v1/get", "/v1/history", "/v1/neighbors", "/v1/semantics", "/v1/semantics/export", "/v1/semantics/evaluate", "/v1/semantics/history", "/health", "/v1/session", "/v1/studio", "/v1/changesets", "/v1/models/history", "/v1/templates", "/v1/templates/get", "/v2/extraction/assets", "/v2/extraction/feedback", "/v1/authoring/tasks", "/v1/authoring/feedback", "/v1/auth/status", "/v1/events", "/v1/inbox", "/v1/participants", "/v1/participants/policy"]),
  POST: new Set(["/v1/libraries/register", "/v1/libraries/search", "/v1/shares/preview", "/v1/shares/submit", "/v1/shares/decide", "/v1/participants/humans", "/v1/maintenance/decide", "/v2/extraction/import", "/v1/logic/preview", "/v1/logic/propose", "/v1/logic/run", "/v1/logic/replay", "/v1/ontology/request", "/v1/ontology/preview", "/v1/ontology/propose", "/v1/semantics/impact", "/v1/semantics/vocabulary/propose", "/v1/changesets/review-batch/preview", "/v1/changesets/review-batch", "/v1/propose", "/v1/changesets/review", "/v1/changesets/apply", "/v1/changesets/publish", "/v1/models/preview", "/v1/business/preview", "/v1/business/impact", "/v1/business/evaluate", "/v1/templates/preview", "/v1/templates/calculate", "/v1/templates/propose", "/v2/extraction/samples", "/v2/extraction/assets/preview", "/v2/extraction/assets/propose", "/v1/authoring/context", "/v1/authoring/check", "/v1/auth/login", "/v1/auth/setup", "/v1/auth/logout", "/v1/auth/password", "/v1/participants/agents", "/v1/participants/update", "/v1/participants/credentials", "/v1/participants/credentials/revoke", "/v1/participants/policy"]),
};

// Sign-in endpoints are reached before a session token exists.
const publicRoutes = new Set(["/health", "/v1/auth/status", "/v1/auth/login", "/v1/auth/setup"]);

function json(status: number, body: Record<string, unknown>) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

async function forward(request: NextRequest, context: RouteContext) {
  const segments = (await context.params).path ?? [];
  const path = `/${segments.map(encodeURIComponent).join("/")}`;
  if (!allowedRoutes[request.method]?.has(path)) return json(404, { error: "KnowledgeOS API route is not exposed by the Studio proxy" });

  const baseUrl = env.KNOWLEDGEOS_API_BASE_URL?.trim();
  if (!baseUrl) return json(503, { error: "KnowledgeOS 后端尚未配置，请联系管理员。", code: "BACKEND_NOT_CONFIGURED" });

  let target: URL;
  try {
    target = new URL(path, baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
  } catch {
    return json(500, { error: "KNOWLEDGEOS_API_BASE_URL 配置无效" });
  }
  target.search = request.nextUrl.search;
  const authorization = request.headers.get("authorization");
  if (!publicRoutes.has(path) && !authorization?.match(/^Bearer\s+\S+$/i)) return json(401, { error: "请使用个人访问凭证登录", code: "AUTHENTICATION_REQUIRED" });
  if (request.method === "POST") {
    const origin = request.headers.get("origin");
    if (origin && origin !== request.nextUrl.origin) return json(403, { error: "不允许跨站写入" });
    if (!request.headers.get("content-type")?.startsWith("application/json")) return json(415, { error: "需要 JSON 请求" });
  }

  try {
    const body = request.method === "GET" ? undefined : await request.text();
    const limit = ["/v2/extraction/samples", "/v2/extraction/import"].includes(path) ? 8 : 1;
    if (body && new TextEncoder().encode(body).byteLength > limit * 1_048_576) return json(413, { error: `请求超过 ${limit} MiB` });
    const upstream = await fetch(target, {
      method: request.method,
      headers: { Accept: "application/json", "X-KnowledgeOS-Client": "Studio",
        ...(request.headers.has("x-knowledgeos-library") ? { "X-KnowledgeOS-Library": request.headers.get("x-knowledgeos-library")! } : {}),
        ...(authorization ? { Authorization: authorization } : {}),
        ...(request.headers.get("content-type") ? { "Content-Type": request.headers.get("content-type")! } : {}) },
      body,
      signal: AbortSignal.timeout(["/v2/extraction/samples", "/v2/extraction/import"].includes(path) ? 55_000 : 30_000),
      redirect: "manual",
      cache: "no-store",
    });
    if (upstream.status >= 300 && upstream.status < 400) {
      return json(502, { error: "KnowledgeOS 后端返回了意外跳转", code: "BACKEND_REDIRECT" });
    }
    return new Response(upstream.body, {
      status: upstream.status,
      headers: { "Content-Type": upstream.headers.get("content-type") ?? "application/json; charset=utf-8", "Cache-Control": "no-store" },
    });
  } catch (error) {
    console.error("KnowledgeOS upstream request failed:", error);
    return json(502, { error: "无法连接 KnowledgeOS 后端", code: "BACKEND_UNREACHABLE" });
  }
}

export { forward as GET, forward as POST };
