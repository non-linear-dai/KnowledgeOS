"use client";

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { BarChart3, ChevronDown, CircleAlert, FileText, FlaskConical, Loader2, Plus, RefreshCw, Settings2, Files, Send, ShieldCheck, Sparkles, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useWorkspaceSession } from "../workspace-session";
import { RunReport, ReplayReport } from "./optimization-report";
import { SamplePanel } from "./sample-panel";
import { CardAssistant, type CardAssistTarget } from "./card-assistant";
import { InstructionPanel, type Instruction, type InstructionGroup } from "./instruction-panel";
import type { Assistance } from "../assistant/assistant-api";
import { RecordValue } from "../instances/record-value";
import { DetailToolbar, DirectoryCard, DirectorySearch, useDirectoryNavigation } from "../directory-navigation";
import { assetDirectory, filterAssets, selectionKey, type AssetGroup, type Selection } from "./asset-directory";
import { NavigationToggle } from "../workspace-navigation-context";
import {
  applicable, applySuggestion, assetVersion, bumpVersion, cleanDraft, loadFeedback, percent, suggestionKinds, suggestionStatus, compareVersions, cueSegments, cueTypes, isStableId, lines, loadExtractionAssets, mapping,
  mappingRoles, newCard, newRecipe, object, pairs, pendingFor, previewAsset, proposeAsset, routeLabels, selectorKinds, strings,
  type AssetKind, type AssetPreview, type ExtractionFeedback, type Suggestion, type ConceptInfo, type ExtractionAssets, type JsonRecord, type PropertyInfo, type ValueSample,
} from "./extraction-api";

type Draft = JsonRecord;
type Update = (updater: (draft: Draft) => Draft) => void;

function setIn(value: unknown, path: (string | number)[], next: unknown): Draft {
  const [head, ...rest] = path;
  const base: JsonRecord | unknown[] = Array.isArray(value) ? [...value] : { ...object(value) };
  const current = Array.isArray(base) ? base[head as number] : (base as JsonRecord)[head as string];
  const replaced = rest.length ? setIn(current, rest, next) : next;
  if (Array.isArray(base)) base[head as number] = replaced; else (base as JsonRecord)[head as string] = replaced;
  return base as Draft;
}
function rows(value: unknown): JsonRecord[] { return Array.isArray(value) ? value.map(item => object(item)) : []; }

// ---------------------------------------------------------------------------
// Small controlled fields. Text areas keep their own text so blank lines survive typing.

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <label className="extraction-field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}

function LinesField({ label, hint, value, onChange, disabled, placeholder }: { label: string; hint?: string; value: string[]; onChange: (value: string[]) => void; disabled?: boolean; placeholder?: string }) {
  const [text, setText] = useState(() => value.join("\n"));
  return <Field label={label} hint={hint ?? "每行一项"}><Textarea rows={Math.min(Math.max(value.length + 1, 2), 8)} value={text} disabled={disabled} placeholder={placeholder}
    onChange={event => { setText(event.target.value); onChange(lines(event.target.value)); }} /></Field>;
}

function PairsField({ label, hint, value, options, keyLabel, valueLabel, onChange, disabled }: {
  label: string; hint?: string; value: Record<string, string>; options?: { value: string; label: string }[]; keyLabel: string; valueLabel: string;
  onChange: (value: Record<string, string>) => void; disabled?: boolean;
}) {
  const [entries, setEntries] = useState<[string, string][]>(() => pairs(value));
  function change(next: [string, string][]) { setEntries(next); onChange(mapping(next)); }
  return <div className="extraction-field"><span>{label}</span>
    <div className="extraction-rows">
      {entries.map(([key, target], index) => <div className="extraction-row" key={index}>
        <Input aria-label={`${label}：${keyLabel}`} placeholder={keyLabel} value={key} disabled={disabled} onChange={event => change(entries.map((entry, position) => position === index ? [event.target.value, entry[1]] : entry))} />
        <span aria-hidden="true">→</span>
        {options ? <select aria-label={`${label}：${valueLabel}`} value={target} disabled={disabled} onChange={event => change(entries.map((entry, position) => position === index ? [entry[0], event.target.value] : entry))}>
          <option value="">选择{valueLabel}</option>{options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select> : <Input aria-label={`${label}：${valueLabel}`} placeholder={valueLabel} value={target} disabled={disabled} onChange={event => change(entries.map((entry, position) => position === index ? [entry[0], event.target.value] : entry))} />}
        <Button type="button" variant="ghost" size="icon-sm" aria-label="删除此行" disabled={disabled} onClick={() => change(entries.filter((_, position) => position !== index))}><Trash2 /></Button>
      </div>)}
      <Button type="button" variant="outline" size="xs" disabled={disabled} onClick={() => change([...entries, ["", options?.length === 1 ? options[0].value : ""]])}><Plus />添加一行</Button>
    </div>{hint && <small>{hint}</small>}</div>;
}

function PatternRows({ label, value, onChange, disabled }: { label: string; value: JsonRecord[]; onChange: (value: JsonRecord[]) => void; disabled?: boolean }) {
  return <div className="extraction-field"><span>{label}</span><div className="extraction-rows">
    {value.map((pattern, index) => <div className="extraction-row extraction-row-wide" key={index}>
      <Input aria-label="模式标识" placeholder="标识，如 material_code" value={String(pattern.id ?? "")} disabled={disabled} onChange={event => onChange(value.map((item, position) => position === index ? { ...item, id: event.target.value } : item))} />
      <Input aria-label="正则表达式" placeholder="正则，如 ^[A-Z0-9-]{3,}$" value={String(pattern.pattern ?? "")} disabled={disabled} onChange={event => onChange(value.map((item, position) => position === index ? { ...item, pattern: event.target.value } : item))} />
      <Input aria-label="模式说明" placeholder="说明（可选）" value={String(pattern.description ?? "")} disabled={disabled} onChange={event => onChange(value.map((item, position) => position === index ? { ...item, description: event.target.value } : item))} />
      <Button type="button" variant="ghost" size="icon-sm" aria-label="删除模式" disabled={disabled} onClick={() => onChange(value.filter((_, position) => position !== index))}><Trash2 /></Button>
    </div>)}
    <Button type="button" variant="outline" size="xs" disabled={disabled} onClick={() => onChange([...value, { id: "", pattern: "" }])}><Plus />添加模式</Button>
  </div><small>用于定位编码或取值的线索；标识用小写字母、数字和下划线。</small></div>;
}

function ExampleRows({ label, value, onChange, disabled }: { label: string; value: JsonRecord[]; onChange: (value: JsonRecord[]) => void; disabled?: boolean }) {
  return <div className="extraction-field"><span>{label}</span><div className="extraction-rows">
    {value.map((example, index) => <div className="extraction-row extraction-row-example" key={index}>
      <Textarea aria-label={`${label}原文`} rows={2} placeholder="原文片段" value={String(example.text ?? "")} disabled={disabled} onChange={event => onChange(value.map((item, position) => position === index ? { ...item, text: event.target.value } : item))} />
      <Input aria-label={`${label}说明`} placeholder="为什么算或不算" value={String(example.note ?? "")} disabled={disabled} onChange={event => onChange(value.map((item, position) => position === index ? { ...item, note: event.target.value } : item))} />
      <Button type="button" variant="ghost" size="icon-sm" aria-label="删除示例" disabled={disabled} onClick={() => onChange(value.filter((_, position) => position !== index))}><Trash2 /></Button>
    </div>)}
    <Button type="button" variant="outline" size="xs" disabled={disabled} onClick={() => onChange([...value, { text: "" }])}><Plus />添加示例</Button>
  </div></div>;
}

function Tabs<T extends string>({ id, value, options, onChange }: { id: string; value: T; options: Record<T, string>; onChange: (value: T) => void }) {
  const keys = Object.keys(options) as T[];
  return <div className="extraction-tabs" role="tablist" aria-label="说明卡内容">{keys.map((key, index) => <button key={key} id={`${id}-${key}-tab`} type="button" role="tab" aria-selected={value === key} aria-controls={`${id}-${key}-panel`} tabIndex={value === key ? 0 : -1}
    onKeyDown={event => {
      const target = event.key === "ArrowRight" ? (index + 1) % keys.length : event.key === "ArrowLeft" ? (index - 1 + keys.length) % keys.length : event.key === "Home" ? 0 : event.key === "End" ? keys.length - 1 : null;
      if (target === null) return;
      event.preventDefault(); onChange(keys[target]);
      event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("[role=tab]")[target]?.focus();
    }} onClick={() => onChange(key)}>{options[key]}</button>)}</div>;
}

// ---------------------------------------------------------------------------
// Editors

function unitOptions(property: PropertyInfo, assets: ExtractionAssets) {
  const ids = property.units.length ? property.units : property.default_unit ? [property.default_unit] :
    property.dimension ? assets.units.filter(unit => unit.dimension === property.dimension).map(unit => unit.id) : [];
  return ids.length ? ids.map(id => ({ value: id, label: assets.units.find(unit => unit.id === id)?.label ? `${id} · ${assets.units.find(unit => unit.id === id)?.label}` : id })) : undefined;
}

type FieldUpdate = (path: (string | number)[], value: unknown) => void;

function instruction(draft: Draft, update: FieldUpdate, path: string[], info: Omit<Instruction, "id" | "value" | "onSave" | "configured">): Instruction {
  const value = path.reduce<unknown>((current, key) => object(current)[key], draft);
  return { ...info, id: path.join("."), value, configured: Boolean(info.summary), summary: info.summary || "暂未补充，按需要填写", onSave: next => update(path, next) };
}
function listSummary(value: unknown) { return strings(value).join("、"); }
function exampleSummary(value: unknown) { return rows(value).map(item => String(item.text ?? "")).filter(Boolean).join("；"); }
function pairSummary(value: unknown) { return pairs(value).map(([source, target]) => `${source} → ${target}`).join("；"); }
function propertyLabel(property: PropertyInfo, entry: unknown) { return String(object(object(object(entry).terms).pref).zh || property.label); }

function PropertyEditor({ property, entry, assets, update, disabled }: { property: PropertyInfo; entry: JsonRecord; assets: ExtractionAssets; update: FieldUpdate; disabled: boolean }) {
  const card = object(entry.card), terms = object(entry.terms);
  const field = (path: string[], info: Omit<Instruction, "id" | "value" | "onSave" | "configured">) => instruction(entry, update, path, info);
  const names: Instruction[] = [
    field(["terms", "pref", "zh"], { title: "中文首选名称", purpose: "让抽取说明使用统一、易懂的属性名称。", guidance: "填写业务人员最常使用的正式名称。其他缩写和口语叫法放在「其他叫法」中。", summary: String(object(terms.pref).zh ?? ""),
      render: (value, change) => <Field label="中文首选名称"><Input value={String(value ?? "")} disabled={disabled} placeholder={property.label} onChange={event => change(event.target.value)} /></Field> }),
    field(["terms", "alt"], { title: "其他叫法", purpose: "帮助识别文档中不同的字段名、表头和口语说法。", guidance: "每行填写一种与该属性含义相同的叫法；无需列出属性的具体取值。", example: "额定功率的其他叫法可以是「铭牌功率」「设备功率」。", summary: listSummary(terms.alt),
      render: (value, change) => <LinesField label="其他叫法" value={strings(value)} disabled={disabled} onChange={change} /> }),
  ];
  if (property.type === "quantity") names.push(field(["unit_aliases"], { title: "单位写法", purpose: "把原文中的单位别称对应到该属性允许的标准单位。", guidance: "左侧填写文档里的单位写法，右侧选择对应单位；这里只维护名称对应，不设置换算公式。", example: "原文写法「千瓦」对应标准单位「kW」。", summary: pairSummary(entry.unit_aliases),
    render: (value, change) => <PairsField label="单位写法" keyLabel="原文写法，如 千瓦" valueLabel="注册单位" value={object(value) as Record<string, string>} options={unitOptions(property, assets)} disabled={disabled} onChange={change} /> }));
  if (property.type === "enum") names.push(field(["enum_map"], { title: "枚举写法", purpose: "把文档中的不同表述归入属性允许的选项。", guidance: "每行填写一种原文说法，并选择对应的标准选项。只填写含义确定的对应关系。", summary: pairSummary(entry.enum_map),
    render: (value, change) => <PairsField label="枚举写法" keyLabel="原文说法" valueLabel="可选值" value={object(value) as Record<string, string>} options={property.allowed.map(value => ({ value, label: value }))} disabled={disabled} onChange={change} /> }));
  const groups: InstructionGroup[] = [
    { id: "names", title: "识别名称与写法", purpose: "文档里怎么称呼它，取值写法如何统一", items: names },
    { id: "meaning", title: "明确属性含义", purpose: "区分相近的数值或描述，减少取错值", items: [
      field(["card", "definition", "zh"], { title: "属性说明", purpose: "告诉抽取助手什么内容才算这个属性的值。", guidance: "说明数值或描述的业务含义；容易混淆时，写清应排除的取值。", example: "额定功率指铭牌标注的设计功率，不能用某次实测功率代替。", summary: String(object(card.definition).zh ?? ""),
        render: (value, change) => <Field label="属性说明"><Textarea rows={5} value={String(value ?? "")} disabled={disabled} onChange={event => change(event.target.value)} /></Field> }),
      field(["card", "recognition_cues"], { title: "识别线索", purpose: "提示哪些上下文值得检查是否包含这个属性。", guidance: "每行填写一个提示词或上下文特征。线索只帮助定位，最终取值仍需原文证据。", summary: listSummary(card.recognition_cues),
        render: (value, change) => <LinesField label="识别线索" value={strings(value)} disabled={disabled} onChange={change} /> }),
    ] },
    { id: "patterns", title: "补充值模式（进阶）", purpose: "仅在取值有稳定格式时补充", items: [
      field(["value_patterns"], { title: "值模式", purpose: "用固定格式帮助定位可能的属性取值。", guidance: "适合编码等格式稳定的内容。使用正则表达式描述格式；普通文字或数值无需为了填满而设置模式。", summary: rows(entry.value_patterns).length ? `${rows(entry.value_patterns).length} 个值模式` : "",
        render: (value, change) => <PatternRows label="值模式" value={rows(value)} disabled={disabled} onChange={change} /> }),
    ] },
  ];
  return <div className="extraction-property-body">
    {property.description && <p className="instruction-intro">{property.description}</p>}
    <InstructionPanel groups={groups} context={propertyLabel(property, entry)} disabled={disabled} />
  </div>;
}

type CardTab = "overview" | "properties" | "identity" | "trial";

function CardEditor({ concept, draft, onChange, assets, disabled, tab, onTab, initialProperty }: { concept: ConceptInfo; draft: Draft; onChange: Update; assets: ExtractionAssets; disabled: boolean; tab: CardTab; onTab: (tab: CardTab) => void; initialProperty: string }) {
  const propertyId = useId();
  const [expandedProperty, setExpandedProperty] = useState(initialProperty);
  const [propertyQuery, setPropertyQuery] = useState("");
  const update = (path: (string | number)[], value: unknown) => onChange(current => setIn(current, path, value));
  const card = object(draft.card), identity = object(draft.identity), properties = object(draft.properties);
  const keys = rows(identity.keys);
  const field = (path: string[], info: Omit<Instruction, "id" | "value" | "onSave" | "configured">) => instruction(draft, update, path, info);
  const overviewGroups: InstructionGroup[] = [
    { id: "definition", title: "说清概念是什么", purpose: "先用定义与正例建立共同理解", items: [
      field(["card", "definition", "zh"], { title: "中文定义", purpose: "说明这个概念在业务中具体指什么。", guidance: "用一两句话说明它是什么、有哪些关键特征。先说清概念含义，再在其他项补充识别方法。", example: "设备：具有可计量参数的具体设备、测试台或机台。", summary: String(object(card.definition).zh ?? ""),
        render: (value, change) => <Field label="中文定义"><Textarea rows={5} value={String(value ?? "")} disabled={disabled} placeholder="这个概念在文档里指什么？" onChange={event => change(event.target.value)} /></Field> }),
      field(["card", "positive_examples"], { title: "正例", purpose: "用具体原文展示哪些内容应被识别为这个概念。", guidance: "填写一段有代表性的原文，并说明为什么算。优先选择能体现概念关键特征的例子。", example: "原文：3号测试台（设备编号 EQ-TB-03）额定功率 7.5kW。说明：有名称和编号的具体设备。", summary: exampleSummary(card.positive_examples),
        render: (value, change) => <ExampleRows label="正例" value={rows(value)} disabled={disabled} onChange={change} /> }),
      field(["card", "definition", "en"], { title: "英文定义（可选）", purpose: "为英文材料补充概念的英文解释。", guidance: "有英文材料时再补充，保持与中文定义的含义一致。", summary: String(object(card.definition).en ?? ""),
        render: (value, change) => <Field label="英文定义"><Textarea rows={5} value={String(value ?? "")} disabled={disabled} onChange={event => change(event.target.value)} /></Field> }),
    ] },
    { id: "recognition", title: "帮助找到相关内容", purpose: "补充叫法、上下文线索和常见文档位置", items: [
      field(["terms", "alt"], { title: "其他叫法", purpose: "让文档中的简称、别称也能关联到这个概念。", guidance: "每行填写一种含义相同的叫法，补充业务术语表之外的名称；容易混淆的近义概念放在边界说明中。", example: "设备的其他叫法：测试台、机台。", summary: listSummary(object(draft.terms).alt),
        render: (value, change) => <><LinesField label="其他叫法" value={strings(value)} disabled={disabled} onChange={change} /><p className="instruction-intro">业务术语表：{Object.values(concept.terms.pref).join(" / ") || concept.label}{concept.terms.alt.length > 0 && `；其他叫法 ${concept.terms.alt.join("、")}`}</p></> }),
      field(["card", "recognition_cues"], { title: "识别线索", purpose: "提示看到哪些字眼或上下文时，应考虑这个概念。", guidance: "每行填写一个提示词或上下文特征。线索可以是相关词，不必是概念的同义词，也不能代替原文证据。", example: "看到「设备编号」「铭牌」时，检查附近是否提到具体设备。", summary: listSummary(card.recognition_cues),
        render: (value, change) => <LinesField label="识别线索" value={strings(value)} disabled={disabled} onChange={change} /> }),
      field(["card", "typical_locations"], { title: "常见位置", purpose: "提示应优先查看哪些文档或章节。", guidance: "每行填写一种常见文档、章节或表格名称。这是阅读提示；需要精确映射时使用文档抽取方案。", example: "设备台账、验收报告、技术协议中的设备要求章节。", summary: listSummary(card.typical_locations),
        render: (value, change) => <LinesField label="常见位置" value={strings(value)} disabled={disabled} onChange={change} /> }),
    ] },
    { id: "boundary", title: "减少误识别", purpose: "用反例与边界说明排除容易混淆的内容", items: [
      field(["card", "negative_examples"], { title: "反例", purpose: "展示看起来相关、但不应识别为这个概念的原文。", guidance: "选择容易误判的内容，并说明为什么不算。正例回答「什么算」，反例回答「什么不算」。", example: "原文：测试台额定功率不得低于5kW。说明：这是对一类设备的要求，并未指出具体设备。", summary: exampleSummary(card.negative_examples),
        render: (value, change) => <ExampleRows label="反例" value={rows(value)} disabled={disabled} onChange={change} /> }),
      field(["card", "boundary_notes"], { title: "边界说明", purpose: "把反例背后的判断原则写清，帮助处理未见过的表述。", guidance: "每行说明一种容易混淆的情况，以及遇到时应如何区分或处理。", example: "「不得低于」「必须」等规范性表述应作为规则线索，不据此新建设备实例。", summary: listSummary(card.boundary_notes),
        render: (value, change) => <LinesField label="边界说明" value={strings(value)} disabled={disabled} onChange={change} /> }),
    ] },
  ];
  const propertyText = propertyQuery.trim().toLowerCase();
  const visibleProperties = concept.properties.filter(property => `${propertyLabel(property, properties[property.predicate])} ${property.label} ${property.predicate} ${listSummary(object(object(properties[property.predicate]).terms).alt)}`.toLowerCase().includes(propertyText));
  return <>
    <Tabs id={propertyId} value={tab} onChange={onTab} options={{ overview: "识别说明", properties: `属性写法 · ${concept.properties.length}`, identity: "身份规则", trial: "试算与预览" }} />
    {tab === "overview" && <section id={`${propertyId}-overview-panel`} role="tabpanel" aria-labelledby={`${propertyId}-overview-tab`} className="change-section extraction-section">
      <p className="instruction-intro">展开一组说明，选择要编辑的内容。每项可单独保留到草稿。</p>
      <InstructionPanel groups={overviewGroups} context={concept.terms.pref.zh || concept.label} disabled={disabled} />
    </section>}
    {tab === "properties" && <section id={`${propertyId}-properties-panel`} role="tabpanel" aria-labelledby={`${propertyId}-properties-tab`} className="change-section extraction-section">
      <p className="instruction-intro">先选择一个属性，再补充它的写法或含义。“业务系统维护”的属性只登记为待核对事项。</p>
      {concept.properties.length > 0 && <Input className="instruction-property-search" aria-label="查找要维护的属性" placeholder="查找要维护的属性…" value={propertyQuery} onChange={event => setPropertyQuery(event.target.value)} />}
      {visibleProperties.map(property => {
        const open = expandedProperty === property.predicate;
        const headingId = `${propertyId}-${property.predicate}-heading`, bodyId = `${propertyId}-${property.predicate}-body`;
        return <section className="extraction-property instruction-property" key={property.predicate}>
          <h3><button type="button" id={headingId} aria-expanded={open} aria-controls={bodyId} onClick={() => setExpandedProperty(open ? "" : property.predicate)}>
            <strong>{propertyLabel(property, properties[property.predicate])}</strong><span className="extraction-route" data-route={property.publication_route}>{routeLabels[property.publication_route]}</span>{property.required && <span className="neutral-badge">发布必填</span>}<ChevronDown size={18} aria-hidden="true" />
          </button></h3>
          <div id={bodyId} role="region" aria-labelledby={headingId} hidden={!open}>{open && <PropertyEditor property={property} entry={object(properties[property.predicate])} assets={assets} disabled={disabled} update={(path, value) => update(["properties", property.predicate, ...path], value)} />}</div>
        </section>;
      })}
      {concept.properties.length > 0 && visibleProperties.length === 0 && <p className="instruction-intro" role="status">没有匹配的属性，请换一个关键词。</p>}
      {concept.properties.length === 0 && <p className="change-section-note">该概念尚未绑定属性，请先在本体白板绑定。</p>}
    </section>}
    {tab === "identity" && <section id={`${propertyId}-identity-panel`} role="tabpanel" aria-labelledby={`${propertyId}-identity-tab`} className="change-section extraction-section">
      <p className="instruction-intro">先明确如何辨认同一实例，再决定新建实例需要哪些信息。最终是否为同一实例由服务端依据证据判定。</p>
      <InstructionPanel context={concept.terms.pref.zh || concept.label} disabled={disabled} groups={[{ id: "identity", title: "确认身份与建档条件", purpose: "避免重复建档，也避免信息不足时误建实例", items: [
        field(["identity", "keys"], { title: "身份键", purpose: "说明用哪种业务编码或属性取值辨认同一实例。", guidance: "只选择能稳定标识实例的编码或属性，必要时补充编码格式。名称相近不代表是同一个实例。", summary: keys.map(key => key.source === "predicate" ? concept.properties.find(property => property.predicate === key.predicate)?.label || "待选择属性" : "业务编码").join("、"),
          render: (value, change) => <IdentityKeys value={rows(value)} concept={concept} disabled={disabled} onChange={change} /> }),
        field(["identity", "minimum_fields"], { title: "建档最少字段", purpose: "明确新实例缺少哪些信息时应直接拒绝建档。", guidance: "仅勾选建档不可缺少的字段。留空表示不额外设置门槛；这与发布前需要补全的必填字段不同。", summary: strings(identity.minimum_fields).map(predicate => concept.properties.find(property => property.predicate === predicate)?.label || predicate).join("、"),
          render: (value, change) => <div className="extraction-field"><span>建档最少字段</span><div className="extraction-checks">{concept.properties.map(property => <label key={property.predicate}><input type="checkbox" checked={strings(value).includes(property.predicate)} disabled={disabled} onChange={event => change(event.target.checked ? [...strings(value), property.predicate] : strings(value).filter(item => item !== property.predicate))} />{property.label}</label>)}</div>{concept.properties.length === 0 && <small>该概念尚未绑定属性。</small>}<small>缺少选中字段的新实例会被直接拒绝；缺少发布必填字段的实例只进入补全队列。</small></div> }),
      ] }]} />
    </section>}
    {tab === "trial" && <div id={`${propertyId}-trial-panel`} role="tabpanel" aria-labelledby={`${propertyId}-trial-tab`}><TrialPanel kind="card" properties={concept.properties} conceptId={concept.id} draft={draft} canPreview={!disabled} /></div>}
  </>;
}

function IdentityKeys({ value, concept, disabled, onChange }: { value: JsonRecord[]; concept: ConceptInfo; disabled: boolean; onChange: (value: JsonRecord[]) => void }) {
  const id = useId();
  const [expanded, setExpanded] = useState<number | null>(value.length ? 0 : null);
  const update = (index: number, path: (string | number)[], next: unknown) => onChange(value.map((key, position) => position === index ? setIn(key, path, next) : key));
  return <div className="instruction-keys">
    {value.map((key, index) => <section className="extraction-card-block" key={index}>
      <h3><button type="button" aria-expanded={expanded === index} aria-controls={`${id}-${index}`} onClick={() => setExpanded(expanded === index ? null : index)}>身份键 {index + 1} · {key.source === "predicate" ? concept.properties.find(property => property.predicate === key.predicate)?.label || "属性取值" : "业务编码"}<ChevronDown size={16} aria-hidden="true" /></button></h3>
      <div id={`${id}-${index}`} hidden={expanded !== index}>
        <Field label="来源"><select value={String(key.source ?? "natural_key")} disabled={disabled} onChange={event => onChange(value.map((item, position) => position === index ? { ...item, source: event.target.value, ...(event.target.value === "natural_key" ? { predicate: undefined } : {}) } : item))}>
          <option value="natural_key">业务编码（实例编码）</option><option value="predicate">属性取值</option></select></Field>
        {key.source === "predicate" ? <Field label="属性"><select value={String(key.predicate ?? "")} disabled={disabled} onChange={event => update(index, ["predicate"], event.target.value)}><option value="">选择属性</option>{concept.properties.map(property => <option key={property.predicate} value={property.predicate}>{property.label}</option>)}</select></Field>
          : <Field label="编码命名空间" hint="用于区分不同编码体系；留空使用默认命名空间"><Input value={String(key.namespace ?? "")} disabled={disabled} onChange={event => update(index, ["namespace"], event.target.value)} /></Field>}
        <PatternRows label="编码模式" value={rows(key.patterns)} disabled={disabled} onChange={next => update(index, ["patterns"], next)} />
        <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => { onChange(value.filter((_, position) => position !== index)); setExpanded(null); }}><Trash2 />删除身份键</Button>
      </div>
    </section>)}
    <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => { onChange([...value, { source: "natural_key" }]); setExpanded(value.length); }}><Plus />添加身份键</Button>
  </div>;
}

function RecipeEditor({ draft, onChange, assets, disabled, isNew }: { draft: Draft; onChange: Update; assets: ExtractionAssets; disabled: boolean; isNew: boolean }) {
  const update = (path: (string | number)[], value: unknown) => onChange(current => setIn(current, path, value));
  const match = object(draft.match), mappings = rows(draft.mappings);
  const concepts = assets.concepts.filter(concept => !concept.excluded);
  return <section className="change-section extraction-section">
    <div className="extraction-grid">
      <Field label="方案标识" hint="小写字母、数字和下划线；创建后不可修改"><Input value={String(draft.id ?? "")} disabled={disabled || !isNew} onChange={event => update(["id"], event.target.value)} /></Field>
      <LinesField label="适用文档类型" value={strings(draft.document_types)} disabled={disabled} onChange={value => update(["document_types"], value)} placeholder="supplier_review_minutes" />
    </div>
    <div className="extraction-grid">
      <LinesField label="标题匹配（正则）" value={strings(match.title_patterns)} disabled={disabled} onChange={value => update(["match", "title_patterns"], value)} />
      <LinesField label="来源类型" value={strings(match.source_kinds)} disabled={disabled} onChange={value => update(["match", "source_kinds"], value)} placeholder="meeting_minutes" />
    </div>
    <div className="extraction-field"><span>映射：文档位置 → 概念与属性</span><div className="extraction-mappings">
      {mappings.map((item, index) => {
        const selector = object(item.selector), concept = concepts.find(value => value.id === item.concept);
        return <div className="extraction-mapping" key={index}>
          <select aria-label="位置类型" value={String(selector.kind ?? "heading")} disabled={disabled} onChange={event => update(["mappings", index, "selector", "kind"], event.target.value)}>{Object.entries(selectorKinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
          <Input aria-label="匹配正则" placeholder="正则，如 ^(标准)?交期$" value={String(selector.pattern ?? "")} disabled={disabled} onChange={event => update(["mappings", index, "selector", "pattern"], event.target.value)} />
          <select aria-label="概念" value={String(item.concept ?? "")} disabled={disabled} onChange={event => update(["mappings", index], { ...item, concept: event.target.value, predicate: undefined })}><option value="">选择概念</option>{concepts.map(value => <option key={value.id} value={value.id}>{value.label}</option>)}</select>
          <select aria-label="作用" value={String(item.role ?? "field")} disabled={disabled} onChange={event => update(["mappings", index, "role"], event.target.value)}>{Object.entries(mappingRoles).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
          {item.role === "relation" ? <select aria-label="关系" value={String(item.relation ?? "")} disabled={disabled} onChange={event => update(["mappings", index, "relation"], event.target.value)}><option value="">选择关系</option>{assets.relations.map(relation => <option key={relation.id} value={relation.id}>{relation.label}</option>)}</select>
            : item.role === "field" ? <select aria-label="属性" value={String(item.predicate ?? "")} disabled={disabled || !concept} onChange={event => update(["mappings", index, "predicate"], event.target.value)}><option value="">选择属性</option>{(concept?.properties ?? []).map(property => <option key={property.predicate} value={property.predicate}>{property.label}</option>)}</select> : <span />}
          <Button type="button" variant="ghost" size="icon-sm" aria-label="删除映射" disabled={disabled} onClick={() => update(["mappings"], mappings.filter((_, position) => position !== index))}><Trash2 /></Button>
        </div>;
      })}
      <Button type="button" variant="outline" size="xs" disabled={disabled} onClick={() => update(["mappings"], [...mappings, { selector: { kind: "table_header", pattern: "" }, concept: "", role: "field" }])}><Plus />添加映射</Button>
    </div><small>“表头或行标签”匹配表头单元格和首列；“键值标签”匹配“标签：值”中冒号前的文字。</small></div>
  </section>;
}

function ProfileEditor({ draft, onChange, assets, disabled }: { draft: Draft; onChange: Update; assets: ExtractionAssets; disabled: boolean }) {
  const update = (path: (string | number)[], value: unknown) => onChange(current => setIn(current, path, value));
  const limits = object(draft.limits), acceptance = object(draft.acceptance), authority = object(draft.source_authority);
  const excluded = strings(draft.excluded_concepts);
  const limitLabels: Record<string, string> = { max_blocks: "最大块数", max_instances: "最大实例数", max_fields_per_instance: "每实例最大字段数", max_anchors_per_field: "每字段最大锚点数", max_quote_chars: "最大引文长度" };
  return <section className="change-section extraction-section">
    <div className="extraction-grid">
      <Field label="默认时区偏移" hint="只有日期的原文按此解释，如 +08:00"><Input value={String(draft.default_utc_offset ?? "")} disabled={disabled} onChange={event => update(["default_utc_offset"], event.target.value)} /></Field>
      <Field label="引文匹配"><select value={String(acceptance.quote_match ?? "exact")} disabled={disabled} onChange={event => update(["acceptance", "quote_match"], event.target.value)}><option value="exact">精确匹配</option><option value="normalized_exact">允许全角与空白差异</option></select></Field>
      <Field label="最低置信度" hint="0 到 1；低于此值的项不进入提案"><Input type="number" min={0} max={1} step={0.05} value={String(acceptance.min_confidence ?? 0)} disabled={disabled} onChange={event => update(["acceptance", "min_confidence"], Number(event.target.value))} /></Field>
    </div>
    <div className="extraction-checks">
      <label><input type="checkbox" checked={acceptance.draft_instances === true} disabled={disabled} onChange={event => update(["acceptance", "draft_instances"], event.target.checked)} />缺少必填字段时建草稿实例</label>
      <label><input type="checkbox" checked={acceptance.relations_between_new_instances === true} disabled={disabled} onChange={event => update(["acceptance", "relations_between_new_instances"], event.target.checked)} />允许新实例之间建立关系</label>
    </div>
    <div className="extraction-grid extraction-grid-five">{Object.entries(limitLabels).map(([key, label]) => <Field key={key} label={label}><Input type="number" min={1} value={String(limits[key] ?? "")} disabled={disabled} onChange={event => update(["limits", key], Number(event.target.value))} /></Field>)}</div>
    <div className="extraction-field"><span>不开放抽取的概念</span><div className="extraction-checks">{assets.concepts.map(concept => <label key={concept.id}><input type="checkbox" checked={excluded.includes(concept.id)} disabled={disabled} onChange={() => update(["excluded_concepts"], excluded.includes(concept.id) ? excluded.filter(item => item !== concept.id) : [...excluded, concept.id])} />{concept.label}</label>)}</div></div>
    <div className="extraction-grid">
      <PairsField label="新实例 ID 前缀" keyLabel="概念" valueLabel="前缀" value={object(draft.identity_prefixes) as Record<string, string>} disabled={disabled} onChange={value => update(["identity_prefixes"], value)} />
      <div>
        <Field label="默认来源等级"><Input value={String(authority.default ?? "")} disabled={disabled} onChange={event => update(["source_authority", "default"], event.target.value)} /></Field>
        <PairsField label="来源系统 → 权威等级" keyLabel="来源系统，如 dms" valueLabel="等级，如 research" value={object(authority.systems) as Record<string, string>} disabled={disabled} onChange={value => update(["source_authority", "systems"], value)} />
      </div>
    </div>
    <div className="extraction-grid">
      <PairsField label="全局单位写法" keyLabel="原文写法" valueLabel="注册单位" value={object(draft.unit_aliases) as Record<string, string>} options={assets.units.map(unit => ({ value: unit.id, label: `${unit.id} · ${unit.label}` }))} disabled={disabled} onChange={value => update(["unit_aliases"], value)} />
      <PairsField label="币种写法" keyLabel="原文写法" valueLabel="币种" value={object(draft.currency_aliases) as Record<string, string>} options={assets.currencies.map(code => ({ value: code, label: code }))} disabled={disabled} onChange={value => update(["currency_aliases"], value)} />
    </div>
  </section>;
}

function TrialPanel({ kind, properties, conceptId, draft, canPreview }: { kind: AssetKind; properties: PropertyInfo[]; conceptId?: string; draft: Draft; canPreview: boolean }) {
  const [text, setText] = useState("");
  const [samples, setSamples] = useState<ValueSample[]>([]);
  const [result, setResult] = useState<AssetPreview | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  async function run() {
    setBusy(true); setError("");
    try { setResult(await previewAsset(kind, cleanDraft(kind, draft), { sampleText: text, samples: samples.filter(sample => sample.predicate && sample.raw.trim()).map(sample => ({ ...sample, concept: conceptId })) })); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "试算失败"); }
    finally { setBusy(false); }
  }
  return <section className="change-section extraction-section">
    <p className="change-section-note">用当前草稿试算：粘贴一段材料查看会命中的线索；填写原文取值查看服务端规范化结果；同时生成外部 Agent 将收到的标准说明。试算不写入任何数据。</p>
    <Field label="样例材料" hint="每行作为一个文本块；以“一、”或 # 开头的行视为标题"><Textarea rows={6} value={text} onChange={event => setText(event.target.value)} placeholder={"一、设备要求\n3号测试台（设备编号 EQ-TB-03）额定功率 7.5kW"} /></Field>
    {properties.length > 0 && <div className="extraction-field"><span>取值试算</span><div className="extraction-rows">
      {samples.map((sample, index) => <div className="extraction-row" key={index}>
        <select aria-label="试算属性" value={sample.predicate} onChange={event => setSamples(samples.map((item, position) => position === index ? { ...item, predicate: event.target.value } : item))}><option value="">选择属性</option>{properties.map(property => <option key={property.predicate} value={property.predicate}>{property.label}</option>)}</select>
        <Input aria-label="原文取值" placeholder="原文，如 约30天、5万元、高风险" value={sample.raw} onChange={event => setSamples(samples.map((item, position) => position === index ? { ...item, raw: event.target.value } : item))} />
        <Button type="button" variant="ghost" size="icon-sm" aria-label="删除试算" onClick={() => setSamples(samples.filter((_, position) => position !== index))}><Trash2 /></Button>
      </div>)}
      <Button type="button" variant="outline" size="xs" onClick={() => setSamples([...samples, { predicate: properties[0]?.predicate ?? "", raw: "" }])}><Plus />添加取值</Button>
    </div></div>}
    <div className="change-actions"><Button type="button" variant="outline" disabled={busy || !canPreview} onClick={() => void run()}>{busy ? <Loader2 className="animate-spin" /> : <FlaskConical />}运行试算</Button></div>
    {!canPreview && <p className="change-section-note">需要提案权限才能试算。</p>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {result && <div role="status" className="extraction-trial">
      {result.errors.length > 0 && <ul className="extraction-errors">{result.errors.map(item => <li key={item}>{item}</li>)}</ul>}
      {(result.trials ?? []).length > 0 && <table className="extraction-table"><thead><tr><th>属性</th><th>原文</th><th>规范化结果</th></tr></thead><tbody>{(result.trials ?? []).map((trial, index) => <tr key={index}><td>{trial.predicate}</td><td>{trial.raw}</td><td>{trial.error ? <span className="text-destructive">{trial.code ? `${trial.code}：` : ""}{trial.error}</span> : <RecordValue value={trial.normalized} />}{trial.notes?.map(note => <small key={note}>{note}</small>)}</td></tr>)}</tbody></table>}
      {(result.cue_preview ?? []).length > 0 && <div className="extraction-cues">{(result.cue_preview ?? []).map(block => <p key={block.block_id}>{cueSegments(block.text, block.cues).map((segment, index) => segment.cue ? <mark key={index} title={`${cueTypes[segment.cue.type] ?? segment.cue.type}${segment.cue.predicate ? ` · ${segment.cue.predicate}` : segment.cue.concept ? ` · ${segment.cue.concept}` : ""}`} data-cue={segment.cue.type}>{segment.text}</mark> : <span key={index}>{segment.text}</span>)}</p>)}
        <div className="extraction-legend">{Object.entries(cueTypes).map(([type, label]) => <span key={type}><mark data-cue={type}>{label}</mark></span>)}</div></div>}
      {result.instructions && <details className="change-json extraction-instructions" open><summary>Agent 将看到的说明 <span>标准提示词 · {result.instructions.renderer_version} · {result.instructions.content_hash.slice(0, 12)}</span></summary>
        <pre>{conceptId && result.instructions.concepts?.[conceptId] ? [result.instructions.concepts[conceptId].mentions, result.instructions.concepts[conceptId].consolidate, result.instructions.concepts[conceptId].fill_fields].join("\n\n") : result.instructions.markdown}</pre></details>}
      {result.contract && <details className="change-json"><summary>草稿生效后的契约片段</summary><pre>{JSON.stringify(result.contract, null, 2)}</pre></details>}
    </div>}
  </section>;
}

function SubmitBar({ kind, draft, original, revision, canPropose, onSubmitted, onVersion, assistance, reason, setReason, onDiscard }: {
  reason: string; setReason: (value: string) => void; onDiscard?: () => void; kind: AssetKind; draft: Draft; original: Draft | null; revision: string; canPropose: boolean; onSubmitted: (id: string) => void; onVersion: (version: string) => void; assistance?: Assistance }) {
  const [expanded, setExpanded] = useState(Boolean(reason));
  const [discardTarget, setDiscardTarget] = useState<Draft | null>(null);
  const confirmDiscard = discardTarget === draft;
  const [busy, setBusy] = useState(false);
  const [validation, setValidation] = useState<{ draft: Draft; errors: string[]; checked: boolean; replay?: AssetPreview["replay"] } | null>(null);
  const errors = validation?.draft === draft ? validation.errors : [];
  const checked = validation?.draft === draft && validation.checked;
  const replay = checked ? validation?.replay : undefined;
  const version = assetVersion(kind, draft), previous = original ? assetVersion(kind, original) : "";
  const versionOk = !previous || /^\d+\.\d+\.\d+$/.test(version) && compareVersions(version, previous) > 0;
  async function check() {
    setBusy(true); setValidation(null);
    try { const preview = await previewAsset(kind, cleanDraft(kind, draft), { replay: true }); setValidation({ draft, errors: preview.errors, checked: preview.valid, replay: preview.replay }); }
    catch (cause) { setValidation({ draft, errors: [cause instanceof Error ? cause.message : "检查失败"], checked: false }); }
    finally { setBusy(false); }
  }
  async function submit() {
    setBusy(true); setValidation(null);
    try {
      const preview = await previewAsset(kind, cleanDraft(kind, draft), { replay: true });
      if (!preview.valid || (preview.replay?.status === "review" && JSON.stringify(preview.replay) !== JSON.stringify(replay))) {
        setValidation({ draft, errors: preview.errors, checked: preview.valid, replay: preview.replay });
        return;
      }
      const created = await proposeAsset(kind, cleanDraft(kind, draft), reason.trim(), revision, assistance); setReason(""); onSubmitted(created.id); }
    catch (cause) { setValidation({ draft, errors: [cause instanceof Error ? cause.message : "提交失败"], checked: false }); }
    finally { setBusy(false); }
  }
  return <footer className="change-decision-bar asset-actions" aria-label="提交审核">
    {expanded && <div className="extraction-submit-fields">
      <Field label="版本" hint={previous ? `当前 ${previous}，须更高` : "新建"}><Input value={version} disabled={busy} aria-invalid={!versionOk} onChange={event => onVersion(event.target.value)} /></Field>
      <Field label="修改原因"><Textarea rows={2} value={reason} disabled={busy} placeholder="说明为什么调整，便于审核" onChange={event => setReason(event.target.value)} /></Field>
    </div>}
    {errors.length > 0 && <ul className="extraction-errors" role="alert">{errors.map(item => <li key={item}>{item}</li>)}</ul>}
    {replay && <ReplayReport replay={replay} />}
    {checked && replay?.status !== "review" && <p role="status" className="extraction-ok"><ShieldCheck size={14} />配置格式通过检查。</p>}
    <div className="asset-action-row">
      {onDiscard && (confirmDiscard ? <>
        <Button variant="outline" size="sm" onClick={() => setDiscardTarget(null)}>取消</Button>
        <Button variant="destructive" size="sm" onClick={onDiscard}>确认放弃修改</Button>
      </> : <Button variant="ghost" size="sm" disabled={busy} onClick={() => setDiscardTarget(draft)}>放弃修改</Button>)}
      {!confirmDiscard && <>
        <span className="asset-draft-version">草稿 · v{version}</span>
        <Button type="button" size="sm" variant="outline" disabled={busy || !canPropose} onClick={() => void check()}>{busy ? <Loader2 className="animate-spin" /> : <ShieldCheck />}检查草稿</Button>
        <Button size="sm" variant={expanded ? "ghost" : "default"} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? "收起" : "填写提交信息"}</Button>
        {expanded && <Button type="button" size="sm" disabled={busy || !canPropose || !reason.trim() || !versionOk} onClick={() => void submit()}><Send />{replay?.status === "review" ? "已核对差异，提交审核" : "提交审核"}</Button>}
      </>}
    </div>
    {!canPropose && <p className="change-section-note">当前账户没有提案权限，只能查看。</p>}
  </footer>;
}

function FeedbackView({ feedback, assets, loading, error, concept, onConcept, onRefresh, onApply, onOpen, onAssist }: {
  feedback: ExtractionFeedback | null; assets: ExtractionAssets; loading: boolean; error: string; concept: string; onConcept: (value: string) => void;
  onRefresh: () => void; onApply?: (suggestion: Suggestion, choice: string) => void; onOpen: (suggestion: Suggestion) => void; onAssist?: (concept: string, suggestionIds: string[]) => void;
}) {
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [showClosed, setShowClosed] = useState(false);
  const label = (conceptId: string | null) => assets.concepts.find(item => item.id === conceptId)?.label ?? conceptId ?? "—";
  const suggestions = (feedback?.suggestions ?? []).filter(item => showClosed || item.status === "open");
  return <div className="change-detail-content">
    <div className="change-title"><h2>抽取反馈</h2><p>汇总外部 Agent 已提案的抽取结果：哪些写法没能规范化、哪些线索反复漏抽、哪些事实找不到对应属性，并按配置版本比较效果。建议只会加入说明卡草稿，仍需检查并提交审核。预检不计入统计。</p></div>
    <div className="extraction-feedback-filters">
      <select aria-label="按概念筛选" value={concept} onChange={event => onConcept(event.target.value)}><option value="">全部概念</option>{assets.concepts.filter(item => !item.excluded).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select>
      <label className="extraction-checks"><span><input type="checkbox" checked={showClosed} onChange={event => setShowClosed(event.target.checked)} />显示已解决和已失效</span></label>
      <Button variant="outline" size="sm" disabled={loading} onClick={onRefresh}><RefreshCw className={loading ? "animate-spin" : ""} />刷新</Button>
    </div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {!feedback ? <p className="change-section-note">{loading ? "正在汇总…" : ""}</p> : feedback.totals.submissions === 0 ? <div className="extraction-pending"><p>还没有已提案的抽取提交。外部 Agent 以 propose 模式提交后，这里会出现统计与建议。</p></div> : <>
      <div className="extraction-stats" role="status">
        <div><strong>{feedback.totals.submissions}</strong><span>提案提交</span></div>
        <div><strong>{feedback.totals.documents}</strong><span>文档</span></div>
        <div><strong>{feedback.totals.open_suggestions}</strong><span>待处理建议</span></div>
      </div>
      <RunReport feedback={feedback} />
      <section className="change-section"><h3>按配置版本比较</h3><p className="change-section-note">每次发布本体或抽取配置都会形成新的配置版本。字段通过率 = 被接受、已存在、冲突待审或转业务系统的字段占比。</p>
        <table className="extraction-table"><thead><tr><th>版本</th><th>时间</th><th>提交</th><th>字段通过率</th><th>规范化失败</th><th>未覆盖线索</th><th>未映射事实</th><th>身份待确认</th></tr></thead>
          <tbody>{feedback.versions.map(version => <tr key={version.registry_fingerprint}><td>{version.label}{version.current ? " · 当前" : ""}<small><code>{version.registry_fingerprint.slice(0, 10)}</code></small></td><td>{version.first_seen.slice(0, 10)}{version.last_seen.slice(0, 10) !== version.first_seen.slice(0, 10) ? ` 至 ${version.last_seen.slice(0, 10)}` : ""}</td><td>{version.submissions}</td><td>{percent(version.field_acceptance_rate)}</td><td>{version.normalization_failures}</td><td>{version.uncovered_cues}</td><td>{version.unmapped_facts}</td><td>{version.needs_resolution}</td></tr>)}</tbody></table>
      </section>
      <section className="change-section"><h3>按概念</h3>
        <table className="extraction-table"><thead><tr><th>概念</th><th>实例（匹配/新建/草稿/待确认/拒绝）</th><th>字段（通过/拒绝）</th><th>常见问题</th>{onAssist && <th><span className="sr-only">助手</span></th>}</tr></thead>
          <tbody>{feedback.concepts.map(item => {
            const ok = ["accepted", "already_present", "conflict", "upstream_required"].reduce((sum, key) => sum + (item.fields[key] ?? 0), 0);
            const issues = Object.entries(item.issues).sort((a, b) => b[1] - a[1]).slice(0, 3);
            return <tr key={item.concept}><td>{item.label}</td><td>{["matched", "new", "draft", "needs_resolution", "rejected"].map(key => item.instances[key] ?? 0).join(" / ")}</td><td>{ok} / {item.fields.rejected ?? 0}</td><td>{issues.map(([code, count]) => <small key={code}>{code} × {count}</small>)}</td>{onAssist && <td>{(feedback.suggestions ?? []).some(entry => entry.status === "open" && entry.concept === item.concept && entry.kind !== "currency_alias") && <Button size="sm" variant="outline" onClick={() => onAssist(item.concept, [])}><Sparkles />助手起草</Button>}</td>}</tr>;
          })}</tbody></table>
      </section>
      <section className="change-section"><h3>改进建议 <span>{suggestions.length} 项</span></h3>
        {suggestions.length === 0 && <p className="change-section-note">暂无待处理建议。</p>}
        <ul className="extraction-suggestions">{suggestions.map(item => {
          const choice = choices[item.id] ?? (item.action?.choices?.length === 1 ? item.action.choices[0] : "");
          const property = item.concept ? assets.concepts.find(value => value.id === item.concept)?.properties : undefined;
          const choiceLabel = (value: string) => item.kind === "property_term" ? `${property?.find(entry => entry.predicate === value)?.label ?? value}（${value}）` : value;
          return <li key={item.id} data-status={item.status}>
            <div className="extraction-suggestion-head"><span className="neutral-badge">{suggestionKinds[item.kind]}</span><strong>{item.text || "（空）"}</strong><span>{label(item.concept)}{item.predicate ? ` · ${item.predicate_label ?? item.predicate}` : ""}</span><span className="extraction-suggestion-count">{item.count} 次 · {item.documents} 份文档 · {suggestionStatus[item.status]}</span></div>
            <p>{item.advice}</p>
            {item.facts && item.facts.length > 0 && <p className="change-section-note">事实：{item.facts.join("；")}</p>}
            {item.samples.length > 0 && <details><summary>原文样例 {item.samples.length} 条</summary><ul className="extraction-samples">{item.samples.map((sample, index) => <li key={index}><span>{sample.document_id} · {sample.document_version}{sample.block_id ? ` · ${sample.block_id}` : ""}</span><p>{sample.text}</p>{sample.changeset_id && <Link href={`/changesets?id=${encodeURIComponent(sample.changeset_id)}`}>查看审核记录</Link>}</li>)}</ul></details>}
            {item.status === "open" && <div className="change-actions">
              {onApply && item.kind === "review_boundary" && <Button size="sm" onClick={() => onApply(item, "")}><Plus />加入说明卡草稿</Button>}
              {onApply && applicable(item) && <><select aria-label="选择对应项" value={choice} onChange={event => setChoices(current => ({ ...current, [item.id]: event.target.value }))}><option value="">{item.kind === "property_term" ? "加入哪个属性的叫法" : item.kind === "enum_alias" ? "对应的可选值" : item.kind === "currency_alias" ? "对应的币种" : "对应的注册单位"}</option>{item.action?.choices?.map(value => <option key={value} value={value}>{choiceLabel(value)}</option>)}</select>
                <Button size="sm" disabled={!choice} onClick={() => onApply(item, choice)}><Plus />加入草稿</Button></>}
              {item.concept && <Button size="sm" variant="outline" onClick={() => onOpen(item)}>打开说明卡</Button>}
              {item.concept && onAssist && item.kind !== "currency_alias" && <Button size="sm" variant="ghost" onClick={() => onAssist(item.concept!, [item.id])}><Sparkles />让助手处理</Button>}
            </div>}
          </li>;
        })}</ul>
      </section>
    </>}
  </div>;
}

// ---------------------------------------------------------------------------
// Workspace

function initialDraft(selection: Selection, assets: ExtractionAssets): Draft {
  if (selection.kind === "profile") return structuredClone(assets.profile.document ?? object(assets.effective_profile));
  if (selection.kind === "recipe") {
    const file = assets.recipes.find(item => item.id === selection.id);
    return file?.document ? { ...structuredClone(file.document), version: bumpVersion(file.document.version) } : newRecipe(selection.id);
  }
  const concept = assets.concepts.find(item => item.id === selection.id);
  if (!concept) return {};
  return concept.card.document ? { ...structuredClone(concept.card.document), card_version: bumpVersion(concept.card.document.card_version) } : newCard(concept);
}

export default function ExtractionWorkspace({ active }: { active: boolean }) {
  const params = useSearchParams();
  const { session } = useWorkspaceSession();
  const [assets, setAssets] = useState<ExtractionAssets | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [editorEpoch, setEditorEpoch] = useState(0);
  const [tab, setTab] = useState<CardTab>("overview");
  const [focusedPredicate, setFocusedPredicate] = useState("");
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<AssetGroup>("all");
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [creating, setCreating] = useState(false);
  const opened = useRef<string | null>(null);
  const [loading, setLoading] = useState(false), [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [submitted, setSubmitted] = useState<{ key: string; id: string } | null>(null);
  const [newRecipeId, setNewRecipeId] = useState("");
  const [view, setView] = useState<"assets" | "feedback" | "sample">("assets");
  const [feedback, setFeedback] = useState<ExtractionFeedback | null>(null);
  const [feedbackConcept, setFeedbackConcept] = useState("");
  const [feedbackLoading, setFeedbackLoading] = useState(false), [feedbackError, setFeedbackError] = useState("");
  const [feedbackRevision, setFeedbackRevision] = useState(0);
  const [assistTarget, setAssistTarget] = useState<CardAssistTarget | null>(null);
  const [assisted, setAssisted] = useState<Record<string, Assistance>>({});
  const detailRef = useRef<HTMLElement>(null);
  const permissions = session.permissions;
  const canPropose = permissions.includes("propose");

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    // Reset feedback at the start of this abortable request.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true); setError("");
    void loadExtractionAssets(controller.signal).then(next => { if (!controller.signal.aborted) setAssets(next); })
      .catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "无法加载抽取配置"); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [active, session, revision]);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    // Reset feedback state at the start of this abortable request.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setFeedbackLoading(true); setFeedbackError("");
    void loadFeedback({ concept: feedbackConcept }, controller.signal).then(next => { if (!controller.signal.aborted) setFeedback(next); })
      .catch(cause => { if (!controller.signal.aborted) setFeedbackError(cause instanceof Error ? cause.message : "无法加载抽取反馈"); })
      .finally(() => { if (!controller.signal.aborted) setFeedbackLoading(false); });
    return () => controller.abort();
  }, [active, session, revision, feedbackRevision, feedbackConcept]);
  const sampleParam = params.get("view") === "sample" && canPropose;
  const conceptParam = params.get("concept") ?? "", predicateParam = params.get("predicate") ?? "", recipeParam = params.get("recipe") ?? "";
  useEffect(() => {
    if (!active) { opened.current = null; return; }
    if (!assets) return;
    const link = JSON.stringify([conceptParam, predicateParam, recipeParam, sampleParam]);
    if (opened.current === link) return;
    opened.current = link;
    if (sampleParam) {
      // Follow the direct link from Agent management.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setView("sample");
      return;
    }
    const concept = conceptParam ? assets.concepts.find(item => item.id === conceptParam)
      : predicateParam ? assets.concepts.find(item => !item.excluded && item.properties.some(property => property.predicate === predicateParam)) : undefined;
    const target: Selection | null = concept ? { kind: "card", id: concept.id } : recipeParam && assets.recipes.some(item => item.id === recipeParam) ? { kind: "recipe", id: recipeParam } : null;
    if (!target) {
      if (!selection && view === "assets" && matchMedia("(min-width: 680px)").matches) {
        const first = assets.concepts.find(item => item.card.exists && !item.excluded);
        if (first) setSelection({ kind: "card", id: first.id });
      }
      return;
    }
    // Follow links from the ontology whiteboard and the review queue.
    setSelection(target); setView("assets"); setQuery(""); setGroup("all");
    setTab(concept && predicateParam ? "properties" : "overview");
    setFocusedPredicate(predicateParam);
  }, [active, assets, conceptParam, predicateParam, recipeParam, sampleParam, selection, view]);

  const key = selection ? selectionKey(selection) : "";
  const baseDraft = useMemo(() => selection && assets ? initialDraft(selection, assets) : null, [selection, assets]);
  const draft = drafts[key] ?? baseDraft;
  const concept = selection?.kind === "card" ? assets?.concepts.find(item => item.id === selection.id) : undefined;
  const file = !selection || !assets ? undefined : selection.kind === "profile" ? assets.profile : selection.kind === "recipe" ? assets.recipes.find(item => item.id === selection.id) : concept?.card;
  const sourcePath = selection?.kind === "profile" ? "control/extraction/v2/profile.yaml" : selection?.kind === "recipe" ? `control/extraction/v2/recipes/${selection.id}.yaml` : selection ? `control/extraction/v2/cards/${selection.id}.yaml` : "";
  const pending = pendingFor(assets, sourcePath);
  const dirty = Boolean(key && drafts[key]);
  const change: Update = updater => { if (!selection || !assets) return; setDrafts(current => ({ ...current, [key]: updater(current[key] ?? initialDraft(selection, assets)) })); setSubmitted(null); };
  function select(next: Selection, nextTab: CardTab = "overview", predicate = "") { setView("assets"); setSelection(next); setSubmitted(null); setTab(nextTab); setFocusedPredicate(predicate); requestAnimationFrame(() => detailRef.current?.focus({ preventScroll: true })); }
  function openFeedback() {
    setView("feedback"); setFeedbackRevision(value => value + 1);
    requestAnimationFrame(() => detailRef.current?.focus({ preventScroll: true }));
  }
  function suggestionTab(suggestion: Suggestion): CardTab {
    return suggestion.action?.tab === "identity" ? "identity" : suggestion.predicate || suggestion.kind === "property_term" ? "properties" : "overview";
  }
  function applyFeedback(suggestion: Suggestion, choice: string) {
    if (!assets) return;
    const target: Selection = suggestion.kind === "currency_alias" ? { kind: "profile", id: "profile" } : { kind: "card", id: suggestion.concept ?? "" };
    if (target.kind === "card" && !assets.concepts.some(item => item.id === target.id)) return;
    const targetKey = selectionKey(target);
    setDrafts(current => ({ ...current, [targetKey]: applySuggestion(current[targetKey] ?? initialDraft(target, assets), suggestion, choice) }));
    setEditorEpoch(value => value + 1);
    select(target, target.kind === "card" ? suggestionTab(suggestion) : "overview", suggestion.predicate ?? (suggestion.kind === "property_term" ? choice : ""));
    toast.success(`已加入${target.kind === "card" ? "说明卡" : "全局配置"}草稿；检查后提交审核`);
  }
  function openSuggestion(suggestion: Suggestion) {
    if (suggestion.kind === "currency_alias") select({ kind: "profile", id: "profile" });
    else if (suggestion.concept) select({ kind: "card", id: suggestion.concept }, suggestionTab(suggestion), suggestion.predicate ?? "");
  }
  function forgetAssistance(itemKey: string) { setAssisted(current => { const next = { ...current }; delete next[itemKey]; return next; }); }
  function setReason(reason: string) { setReasons(current => ({ ...current, [key]: reason })); }
  function discard() { setReason(""); if (selection?.isNew) setSelection(null); setDrafts(current => { const next = { ...current }; delete next[key]; return next; }); forgetAssistance(key); setEditorEpoch(value => value + 1); }
  function assist(conceptId: string, suggestionIds: string[]) { setAssistTarget({ concept: conceptId, label: assets?.concepts.find(item => item.id === conceptId)?.label ?? conceptId, suggestionIds }); }
  function adoptCard(conceptId: string, card: JsonRecord, assistance: Assistance) {
    const target: Selection = { kind: "card", id: conceptId }, targetKey = selectionKey(target);
    setDrafts(current => ({ ...current, [targetKey]: structuredClone(card) })); setAssisted(current => ({ ...current, [targetKey]: assistance }));
    setEditorEpoch(value => value + 1); select(target, "properties");
    toast.success("已采纳助手草稿到说明卡；核对后检查并提交审核");
  }
  function submittedProposal(id: string) {
    setSubmitted({ key, id }); setDrafts(current => { const next = { ...current }; delete next[key]; return next; }); forgetAssistance(key); setEditorEpoch(value => value + 1); setRevision(value => value + 1);
    toast.success("已提交审核，等待独立审核人处理");
  }
  const entries = useMemo(() => assetDirectory(assets, drafts), [assets, drafts]);
  const visible = filterAssets(entries, group, query);
  const groups = [
    ["all", "全部"], ["card", "说明卡"], ["recipe", "方案"], ["drafts", "草稿"],
  ] as const;
  function filterGroup(next: AssetGroup) {
    setGroup(next);
    const list = filterAssets(entries, next, query);
    if (matchMedia("(min-width: 680px)").matches && list.length && !list.some(item => item.id === key)) pick(list[0].id);
  }
  function pick(id: string) {
    const entry = entries.find(item => item.id === id);
    if (entry) select(entry.selection, entry.selection.kind === "card" && selection?.kind === "card" ? tab : "overview");
  }
  function close() { setView("assets"); setSelection(null); }
  const { root, ...nav } = useDirectoryNavigation({
    active, items: visible, current: view !== "assets" ? view : key,
    onClose: close, onPick: pick, blocked: loading,
  });
  const newId = newRecipeId.trim();
  const duplicate = entries.some(entry => entry.id === `recipe:${newId}` || entry.selection.kind === "recipe" && entry.label === newId);
  function adoptRecipe(recipe: Draft) {
    if (!canPropose) return;
    const base = String(recipe.id);
    let id = base;
    let i = 1;
    while (entries.some(entry => entry.id === "recipe:" + id)) id = base + "_" + i++;
    setDrafts(current => ({ ...current, ["recipe:" + id]: { ...recipe, id } }));
    select({ kind: "recipe", id, isNew: true });
    setGroup("recipe"); setQuery(""); setCreating(false);
  }
  function createRecipe() {
    if (!canPropose || !isStableId(newId) || duplicate) return;
    setDrafts(current => ({ ...current, [`recipe:${newId}`]: newRecipe(newId) }));
    select({ kind: "recipe", id: newId, isNew: true });
    setGroup("recipe"); setQuery(""); setCreating(false); setNewRecipeId("");
  }

  return <div ref={root} className="changesets-workspace extraction-workspace">
      {error && <div role="alert" className="instance-error"><p>{error}</p><Button variant="outline" size="sm" disabled={loading} onClick={() => setRevision(value => value + 1)}>重试</Button></div>}
      <div className="changesets-layout" data-detail-open={Boolean(selection) || view !== "assets"}>
        <aside className="changeset-directory" aria-label="抽取配置目录">
          <div className="change-list-filters">
            <div className="directory-heading"><NavigationToggle /><h1>抽取配置</h1><Button variant="ghost" size="icon-sm" aria-label="刷新抽取配置" title="刷新抽取配置" disabled={loading} onClick={() => setRevision(value => value + 1)}><RefreshCw className={loading ? "animate-spin" : ""} /></Button></div>
            <DirectorySearch navigation={nav} label="搜索概念或方案" placeholder="查找概念、属性或方案…" value={query} onChange={setQuery} />
            <div className="asset-groups" role="group" aria-label="配置类别">
              {groups.map(([id, label]) => <button key={id} aria-pressed={group === id} onClick={() => filterGroup(id)}>
                {label}<span>{filterAssets(entries, id, query).length}</span>
              </button>)}
            </div>
            <div className="asset-shortcuts">
              {canPropose && <Button variant="ghost" size="sm" disabled={!assets} aria-pressed={view === "sample"} onClick={() => { setView("sample"); requestAnimationFrame(() => detailRef.current?.focus()); }}><FlaskConical />样本验证</Button>}
              <Button variant="ghost" size="sm" disabled={!assets} aria-pressed={view === "feedback"} onClick={openFeedback}><BarChart3 />反馈{feedback?.totals.open_suggestions ? ` · ${feedback.totals.open_suggestions}` : ""}</Button>
              <Button variant="ghost" size="sm" disabled={!assets} aria-pressed={view === "assets" && key === "profile:profile"} onClick={() => pick("profile:profile")}><Settings2 />全局</Button>
              {canPropose && <Button variant="outline" size="sm" disabled={!assets} aria-expanded={creating} onClick={() => setCreating(!creating)}><Plus />新建方案</Button>}
            </div>
            {creating && <form className="extraction-new-recipe" onSubmit={event => { event.preventDefault(); createRecipe(); }}>
              <Input autoFocus aria-label="新方案标识" placeholder="小写字母开头，如 equipment_ledger" value={newRecipeId} onChange={event => setNewRecipeId(event.target.value)} />
              <Button type="submit" size="sm" disabled={!isStableId(newId) || duplicate}>新建</Button>
            </form>}
            {creating && duplicate && <p role="alert">该标识已有方案或草稿。</p>}
            {assets && assets.warnings.length > 0 && <details className="extraction-warnings"><summary><CircleAlert size={14} />{assets.warnings.length} 条配置已随本体变化失效</summary><ul>{assets.warnings.map(item => <li key={item}>{item}</li>)}</ul></details>}
          </div>
          <div className="changeset-list" data-directory-list="">
            {loading && !assets ? <p className="change-list-empty" role="status">正在读取配置…</p> :
              <ul>{visible.map(item => <li key={item.id}>
                <DirectoryCard id={item.id} selected={view === "assets" && key === item.id} onPick={pick} label={item.label}
                  icon={item.selection.kind === "recipe" ? Files : item.selection.kind === "profile" ? Settings2 : FileText}
                  tone={item.dirty || item.badge === "待处理" ? "amber" : item.excluded ? "gray" : item.selection.kind === "recipe" ? "violet" : item.selection.kind === "profile" ? "teal" : "blue"}
                  status={item.dirty || item.badge === "待处理" ? "warning" : item.badge === "已配置" ? "ok" : "neutral"}
                  meta={item.meta} badge={item.badge} title={[item.label, item.meta].join(" · ")} />
              </li>)}</ul>}
            {!loading && !visible.length && <div className="change-list-empty"><p>{group === "drafts" && !query ? "还没有未提交的草稿。" : "没有匹配的配置。"}</p>
              <Button size="sm" variant="outline" onClick={() => { setGroup("all"); setQuery(""); }}>显示全部配置</Button></div>}
          </div>
        </aside>
        {view === "sample" && assets && canPropose ? <article ref={detailRef} tabIndex={-1} className="change-detail outline-none" aria-label="样本验证">
          <DetailToolbar label="样本验证" navigation={nav} title="样本验证" onBack={() => setView("assets")} />
          <SamplePanel key={session.principal} assets={assets} onDraft={adoptRecipe} />
        </article> : view === "feedback" && assets ? <article ref={detailRef} className="change-detail outline-none" aria-label="抽取反馈" tabIndex={-1}>
          <DetailToolbar label="抽取反馈" navigation={nav} title="抽取反馈" onBack={selection ? () => setView("assets") : undefined} />
          <FeedbackView feedback={feedback} assets={assets} loading={feedbackLoading} error={feedbackError} concept={feedbackConcept} onConcept={setFeedbackConcept}
            onRefresh={() => setFeedbackRevision(value => value + 1)} onApply={canPropose ? applyFeedback : undefined} onOpen={openSuggestion} onAssist={canPropose ? assist : undefined} />
        </article> :
        selection && assets && draft ? <article ref={detailRef} tabIndex={-1} className="change-detail outline-none" aria-label="抽取配置详情">
          <DetailToolbar label="配置" navigation={nav} title={selection.kind === "card" ? `抽取说明卡 · ${concept?.terms.pref.zh || concept?.label || selection.id}` : selection.kind === "recipe" ? `文档抽取方案 · ${selection.id}` : "全局配置"} />
          <div key={key} className="change-detail-content">
            <div className="change-title">
              <div className="asset-title-line">
                <h2>{selection.kind === "card" ? concept?.terms.pref.zh || concept?.label : selection.kind === "recipe" ? String(draft.id || selection.id) : "抽取协议 v2 全局配置"}</h2>
                <span className="neutral-badge">{file?.exists ? `当前 v${assetVersion(selection.kind, file.document)}` : "尚未创建"}</span>{dirty && <span className="neutral-badge">有未提交修改</span>}{assisted[key] && <span className="neutral-badge">助手起草</span>}{concept?.excluded && <span className="neutral-badge">该概念不开放抽取</span>}</div>
              <p>{selection.kind === "card" ? concept?.description || "维护 AI 识别这个概念时使用的说明、叫法、单位写法与身份规则。" : selection.kind === "recipe" ? "声明某类文档中哪些章节、表头或标签对应哪个概念与属性；不绑定具体解析器。" : "契约上限、验收口径、默认时区、新实例 ID 前缀、来源权威等级以及全局单位与币种写法。"}</p>
              {selection.kind === "card" && <span className="flex flex-wrap gap-3"><Link className="logic-link" href={`/?${new URLSearchParams({ definition: selection.id })}`}>在本体白板查看该概念</Link>{canPropose && <button type="button" className="logic-link" onClick={() => assist(selection.id, [])}><Sparkles size={13} aria-hidden="true" />让助手按抽取反馈起草</button>}</span>}
            </div>
            {pending.length > 0 && <div className="extraction-pending" role="note">{pending.map(item => <p key={item.id}>该文件有待处理的提案：<Link href={`/changesets?id=${encodeURIComponent(item.id)}`}>{item.title}</Link>（{item.status === "approved" ? "已批准，待发布" : "待审核"}）</p>)}</div>}
            {submitted?.key === key && <div className="extraction-pending" role="status"><p>已提交审核：<Link href={`/changesets?id=${encodeURIComponent(submitted.id)}`}>前往变更审核查看</Link>。批准、应用真源并验证发布后生效。</p></div>}
            <div key={`${key}:${editorEpoch}`}>
              {selection.kind === "card" && concept && <CardEditor key={focusedPredicate} concept={concept} draft={draft} onChange={change} assets={assets} disabled={!canPropose} tab={tab} onTab={setTab} initialProperty={focusedPredicate} />}
              {selection.kind === "recipe" && <><RecipeEditor draft={draft} onChange={change} assets={assets} disabled={!canPropose} isNew={!file?.exists} /><TrialPanel kind="recipe" properties={[]} draft={draft} canPreview={canPropose} /></>}
              {selection.kind === "profile" && <><ProfileEditor draft={draft} onChange={change} assets={assets} disabled={!canPropose} /><TrialPanel kind="profile" properties={assets.concepts.flatMap(item => item.properties).filter((property, index, all) => all.findIndex(other => other.predicate === property.predicate) === index)} draft={draft} canPreview={canPropose} /></>}
              <details className="change-json"><summary>原始配置（提交内容预览）</summary><p>{sourcePath}</p><pre>{JSON.stringify(cleanDraft(selection.kind, draft), null, 2)}</pre></details>
            </div>
          </div>
          {/* The submit bar appears once there is something to submit: an edit, or a file that does not exist yet. */}
          {(dirty || !file?.exists) && <SubmitBar key={`${key}:${editorEpoch}`} reason={reasons[key] ?? ""} setReason={setReason} onDiscard={dirty ? discard : undefined} kind={selection.kind} draft={draft} original={file?.exists ? file.document : null} revision={file?.revision ?? ""} canPropose={canPropose}
                onVersion={version => change(current => ({ ...current, [selection.kind === "card" ? "card_version" : "version"]: version }))} onSubmitted={submittedProposal} assistance={assisted[key]} />}
        </article> : <div className="change-empty"><FileText size={28} strokeWidth={1.3} /><h2>{loading ? "正在读取抽取配置…" : "选择说明卡或方案"}</h2><p>抽取说明卡告诉外部 Agent 如何在文档中识别概念与属性；方案声明文档位置与概念的对应关系。修改先检查、再提交审核，发布后进入抽取契约。</p></div>}
      </div>
      <CardAssistant target={assistTarget} onClose={() => setAssistTarget(null)} canPropose={canPropose} onAdopt={adoptCard} />
  </div>;
}

