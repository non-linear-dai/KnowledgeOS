import { displayValue } from "./instances-api";

const names: Record<string, string> = {
  ref: "引用", source: "来源", source_id: "来源", source_ref: "来源引用", locator: "位置",
  path: "路径", uri: "地址", quote: "原文", text: "内容", document_id: "文档", page: "页码",
  block_id: "文本块", value: "取值", unit: "单位", amount: "金额", currency: "币种",
  type: "类型", literal: "取值", output: "输出", version: "版本", observed_at: "观测时间",
};

/** Keep compound evidence, qualifiers and model outputs readable without hiding fields. */
export function RecordValue({ value }: { value: unknown }) {
  if (Array.isArray(value)) return value.length ? <ul className="record-values">{value.map((item, index) =>
    <li key={index}><RecordValue value={item} /></li>)}</ul> : <>—</>;
  if (!value || typeof value !== "object") return <>{displayValue(value)}</>;
  const fields = Object.entries(value);
  if (!fields.length) return <>—</>;
  if ("literal" in value && fields.every(([key, item]) => ["literal", "unit", "type"].includes(key) && typeof item !== "object")) return <>{displayValue(value)}</>;
  return <dl className="record-values">{fields.map(([key, item]) =>
    <div key={key}><dt>{names[key] ?? key}</dt><dd><RecordValue value={item} /></dd></div>)}</dl>;
}
