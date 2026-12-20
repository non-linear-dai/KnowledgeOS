"""Small loopback JSON-RPC client for the KnowledgeOS MCP adapter."""
import json
import urllib.error
import urllib.request
import uuid
from urllib.parse import urlsplit

from knowledgeos_assistant.providers import _NoRedirect


class ExtractionError(Exception):
    def __init__(self, message, status=422):
        super().__init__(message)
        self.status = status


class MCP:
    def __init__(self, base, token):
        url = urlsplit(base)
        if (url.hostname not in ("localhost", "127.0.0.1", "::1") or url.scheme not in ("http", "https")
                or url.username or url.password or url.query or url.fragment):
            raise ExtractionError("请使用本机 KnowledgeOS MCP 地址")
        if not token:
            raise ExtractionError("请在服务端配置 Agent 专用凭证", 503)
        self.url = base.rstrip("/")
        if not self.url.endswith("/mcp"):
            self.url += "/mcp"
        self.token = token

    def call(self, name, **arguments):
        msg = {"jsonrpc": "2.0", "id": uuid.uuid4().hex, "method": "tools/call",
               "params": {"name": name, "arguments": arguments}}
        data = json.dumps(msg, ensure_ascii=False, separators=(",", ":")).encode()
        if len(data) > 8 * 1024**2:
            raise ExtractionError("解析后的请求超过 8 MiB，请按完整章节或工作表拆分")
        request = urllib.request.Request(self.url, data, headers={"Content-Type": "application/json",
            "Accept": "application/json, text/event-stream", "Authorization": "Bearer " + self.token})
        try:
            with urllib.request.build_opener(_NoRedirect).open(request, timeout=90) as response:
                payload = json.load(response)
        except urllib.error.HTTPError as exc:
            raise ExtractionError(f"MCP 请求失败（HTTP {exc.code}），请检查服务和访问凭证",
                                  exc.code if exc.code in (401, 403, 413) else 502) from exc
        except (OSError, ValueError) as exc:
            raise ExtractionError("请检查本机 MCP 服务和地址", 502) from exc
        result = payload.get("result") or {}
        if payload.get("id") != msg["id"] or result.get("isError") or "structuredContent" not in result:
            # Never relay arbitrary error payloads, document fragments or credentials.
            raise ExtractionError(f"MCP 工具 {name} 未通过检查，请核对权限、输入格式和版本")
        return result["structuredContent"]["data"]
