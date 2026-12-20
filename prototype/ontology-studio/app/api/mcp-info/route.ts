import { env } from "cloudflare:workers";

export const dynamic = "force-dynamic";

function json(status: number, body: Record<string, unknown>) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/** Connection facts for agent hosts (address and stdio command); contains no credentials. */
export async function GET(request: Request) {
  const authorization = request.headers.get("authorization");
  if (!authorization?.match(/^Bearer\s+\S+$/i)) return json(401, { error: "请先登录 KnowledgeOS" });
  const apiUrl = env.KNOWLEDGEOS_API_BASE_URL?.trim();
  if (!apiUrl) return json(503, { error: "KnowledgeOS 后端尚未配置" });
  // Only the KnowledgeOS API receives the user's credential, never the MCP adapter.
  try {
    const session = await fetch(new URL("/v1/session", apiUrl), {
      headers: { Authorization: authorization, "X-KnowledgeOS-Client": "Studio" },
      cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(5_000),
    });
    if (session.status === 401 || session.status === 403) return json(session.status, { error: "无法访问 Agent 管理" });
    if (!session.ok) return json(502, { error: "无法确认账号权限" });
    const { permissions } = await session.json() as { permissions?: string[] };
    if (!Array.isArray(permissions) || !permissions.includes("manage")) return json(403, { error: "需要管理权限" });
  } catch {
    return json(502, { error: "无法确认账号权限" });
  }
  const baseUrl = env.KNOWLEDGEOS_MCP_BASE_URL?.trim();
  if (!baseUrl) return json(503, { error: "MCP 服务尚未配置（KNOWLEDGEOS_MCP_BASE_URL）。", code: "MCP_NOT_CONFIGURED" });
  try {
    const response = await fetch(new URL("/info", baseUrl), { cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(5_000) });
    if (!response.ok) return json(502, { error: `MCP 服务返回 ${response.status}`, code: "MCP_UNAVAILABLE" });
    return json(200, { data: await response.json() });
  } catch {
    return json(502, { error: "无法连接 MCP 服务，请确认它已启动。", code: "MCP_UNREACHABLE" });
  }
}
