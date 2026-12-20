import { useEffect, useState } from "react";
import { loadAssistantStatus, type AssistantStatus } from "./assistant-api";

export function useExtractorStatus(active = true) {
  const [info, setInfo] = useState<AssistantStatus | null>();
  useEffect(() => {
    if (!active) return;
    const request = new AbortController();
    void loadAssistantStatus(request.signal).then(value => {
      if (!request.signal.aborted) setInfo(value);
    }).catch(() => { if (!request.signal.aborted) setInfo(null); });
    return () => request.abort();
  }, [active]);
  const ready = info?.extraction?.configured === true;
  const message = info === undefined ? "正在读取抽取模型设置…" :
    !info ? "助手网关未连接。请启动网关并配置模型。" :
    !info.configured || info.demo ? "尚未连接真实模型。支持 OpenAI 兼容接口和 Anthropic。" :
    !info.send_document_samples ? "当前禁止将文档片段发给模型。" :
    !ready ? "请为有抽取权限的 Agent 签发专用凭证，并在网关配置该凭证。" :
    `推理模型 ${info.model} · 轻量模型 ${info.extraction?.light_model} · 单次试跑最多调用 ${info.extraction?.max_calls} 次`;
  return { ready, message, model: info?.model };
}
