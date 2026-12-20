/** Turns proposal payloads into rows a reviewer can read: which object, what kind of change, and field by field before → after. */

export type DiffRow = { field: string; before: string; after: string; changed: boolean };
export type PatchRow = { op: string; path: string; value: string };

const kindLabels: Record<string, string> = {
  schema: "核心契约", domain: "工作领域", concept: "概念类型", relation: "关系类型", predicate: "判断类型", model: "确定性模型",
  business_constraint: "业务约束", business_rule: "业务规则", unit: "物理单位", currency: "货币", policy: "治理策略", connector: "连接器映射",
  decision_table: "决策表", decision_model: "决策模型",
};
const typeLabels: Record<string, string> = { create: "新增", update: "修改", deprecate: "弃用", delete: "删除", replace: "修改", add: "添加", remove: "移除", move: "移动", copy: "复制", test: "校验" };
const fieldLabels: Record<string, string> = {
  base: "基本信息", schema: "契约", ckm: "知识格式", node: "实例", key: "编号", classification: "分类", tags: "标签",
  entity_revision: "实例版本", state: "状态", legal_name: "法定名称", assertions: "事实", relations: "关系", logic_refs: "逻辑引用",
  external: "外部数据", assertions_ref: "外部事实", epistemic: "核对情况", finding: "研究发现", rated_power: "额定功率",
  id: "标识", kind: "类型", label: "名称", description: "说明", lifecycle: "生命周期", source_path: "文件", sourcePath: "文件",
  bindings: "属性绑定", endpoints: "关系端点", aliases: "别名", version: "版本",
  config: "配置", status: "状态", value_type: "取值类型", allowed: "可选值", minimum: "最小值", maximum: "最大值",
  required: "必填", optional: "可选", default: "默认值", default_unit: "默认单位", units: "可用单位", unit: "单位", currency: "货币",
  inputs: "输入", outputs: "输出", output: "输出", output_unit: "输出单位", precision: "小数位数", formula: "计算公式",
  scope: "适用范围", subject_concept: "主体类型", candidate_concept: "候选类型", context_concepts: "上下文类型",
  checks: "校验条件", left: "比较项", right: "比较值", operator: "比较方式", op: "运算方式", value: "值", literal: "数值",
  source: "来源", ref: "引用", predicate: "判断类型", role: "角色", field: "字段", input: "输入", model_ref: "模型引用",
  rules: "规则", when: "适用条件", then: "执行结果", all: "全部满足", any: "任一满足", hit_policy: "命中策略", default_output: "默认输出",
  test_cases: "验证案例", cases: "验证案例", expected: "预期结果", actual: "实际结果", passed: "是否通过", result: "结果",
  facts: "已知事实", item: "当前对象", subject: "主体", candidates: "候选对象", contexts: "上下文", nodes: "决策节点", path: "取值位置",
  format: "格式版本", terms: "术语", pref_labels: "首选名称", alt_labels: "其他名称", definition: "定义", concept_ref: "概念引用",
  broader: "上位术语", scope_note: "适用说明", close_matches: "近似术语", zh: "中文", en: "英文",
  concept: "概念", card_version: "说明卡版本", profile: "抽取配置", document: "文档", recipes: "抽取方案", attributes: "属性",
  identity: "对象识别", evidence: "依据", source_refs: "来源引用", evidence_refs: "证据引用", locator: "来源位置",
  steps: "工序", groups: "工序组", edges: "前置关系", operations: "工序定义", family: "产品族", summary: "摘要",
  from: "起点", to: "终点", parent: "所属工序组", operation_ref: "工序引用", cost_basis: "计价基准", output_basis: "产出基准",
  resources: "资源需求", processing: "加工参数", method: "加工方法", duration: "加工时长", setup: "准备时长", batch_size: "批量",
  amount: "用量", basis: "计算基准", author: "作者", sets: "对象集合", expected_operations: "预期工序数",
  iteration_set: "循环对象", join_policy: "汇合条件", execution_mode: "执行方式", group_mode: "工序组类型", decision_binding: "决策绑定",
  time_model_ref: "工时模型", quantity_model_ref: "用量模型", time_inputs: "工时输入", quantity_inputs: "用量输入", enabled: "启用",
  pattern: "匹配规则", examples: "示例", hints: "识别提示", extraction: "抽取要求", properties: "属性", name: "名称",
  constraints: "约束", confidence: "置信度", normalization: "规范化", aliases_zh: "中文别名", aliases_en: "英文别名",
  type: "数据类型", attrs: "属性", knowledge: "知识内容", card: "说明卡", recognition_cues: "识别线索", positive_examples: "正面示例",
  negative_examples: "反面示例", boundary_notes: "边界说明", typical_locations: "常见位置", text: "内容", note: "说明", pref: "首选名称", alt: "其他名称",
  keys: "识别依据", patterns: "识别模式", minimum_fields: "最少必需属性", protocol_version: "协议版本", default_utc_offset: "默认时区偏移",
  excluded_concepts: "不参与抽取的概念", limits: "数量限制", max_blocks: "最多文本块", max_instances: "最多实例", max_fields_per_instance: "每个实例最多属性",
  max_anchors_per_field: "每项属性最多证据位置", max_quote_chars: "最多引用字符", acceptance: "验收要求", quote_match: "引文匹配方式",
  evidence_level: "证据粒度", draft_instances: "允许草稿实例", relations_between_new_instances: "允许新实例间关系", min_confidence: "最低置信度",
  lexicon: "术语范围", default_limit: "默认数量上限", max_limit: "最大数量上限", identity_prefixes: "实例标识前缀", source_authority: "来源权威等级",
  systems: "来源系统", unit_aliases: "单位写法", currency_aliases: "货币写法", document_types: "文档类型", match: "匹配条件",
  title_patterns: "标题匹配模式", source_kinds: "来源类型", mappings: "字段映射", selector: "识别位置", purpose: "用途", equals: "匹配值",
  operation_count: "展开工序数", matches_expected: "是否符合预期", operation_counts: "各工序数量", instances: "工序实例", decisions: "决策记录",
  matched_rules: "命中规则", used_default: "使用默认结果", skipped: "跳过的工序", route_key: "路线位置", item_id: "对象标识", template_id: "模板标识", case_id: "案例标识",
  refs: "引用数量", files: "关联文件", read_only: "只读", binding_usage: "属性使用情况", predicate_id: "判断类型", cardinality: "数量要求", group: "分组",
};

const valueLabels: Record<string, Record<string, string>> = {
  lifecycle: { draft: "草稿", active: "已启用", deprecated: "已弃用", merged: "已合并", retired: "已退役" },
  value_type: { string: "文本", number: "数字", decimal: "精确小数", boolean: "是 / 否", enum: "枚举选项", quantity: "带单位的数值", date: "日期", reference: "对象引用" },
  operator: { eq: "等于", ne: "不等于", gt: "大于", gte: "大于或等于", lt: "小于", lte: "小于或等于", in: "属于", between: "介于" },
  op: { eq: "等于", ne: "不等于", gt: "大于", gte: "大于或等于", lt: "小于", lte: "小于或等于", in: "属于", between: "介于", add: "求和", subtract: "相减", multiply: "相乘", divide: "相除", input: "读取输入", literal: "固定值" },
  hit_policy: { UNIQUE: "仅允许一条命中", FIRST: "采用首条命中", COLLECT: "收集所有命中" },
  execution_mode: { parallel: "并行", sequential: "依次执行" }, group_mode: { repeat: "循环执行", conditional: "按条件执行" },
  source: { facts: "已知事实", item: "当前对象", node: "决策节点", literal: "固定值" },
  role: { subject: "主体", candidate: "候选对象" },
  type: { string: "文本", number: "数字", decimal: "精确小数", boolean: "是 / 否", date: "日期" },
  kind: kindLabels,
  quote_match: { normalized_exact: "规范化后精确匹配" }, evidence_level: { field: "每项属性独立提供证据" },
  cardinality: { inherit: "沿用默认要求", one: "单个值", many: "多个值" }, group: { measurement: "测量参数", identity: "识别信息" },
};

export function kindLabel(kind: unknown) { return kindLabels[String(kind ?? "")] ?? String(kind ?? "—"); }
export function changeTypeLabel(type: unknown) { return typeLabels[String(type ?? "")] ?? String(type ?? "修改"); }

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Preserve literal values and units; render structures as readable text, never serialized code. */
export function displayValue(value: unknown, field = ""): string {
  if (value === undefined) return "未设置";
  if (value === null) return "空值";
  if (value === "") return "空文本";
  if (typeof value === "boolean") return value ? "是" : "否";
  if (typeof value === "string") return valueLabels[field]?.[value] ?? value;
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.length ? value.map(item => displayValue(item, field)).join(value.some(item => typeof item === "object" && item !== null) ? "\n" : "、") : "无项目";
  const entries = Object.entries(record(value));
  if (entries.length && entries.every(([key]) => ["literal", "value", "unit"].includes(key)) && ("literal" in record(value) || "value" in record(value))) {
    const quantity = record(value);
    return `${displayValue(Object.hasOwn(quantity, "literal") ? quantity.literal : quantity.value)}${quantity.unit ? ` ${quantity.unit}` : ""}`;
  }
  return entries.length ? entries.map(([key, item]) => `${fieldLabel(key)}：${displayValue(item, key)}`).join("\n") : "无内容";
}

/** Compare typed values rather than display text (e.g. false, "false", null, and absence differ). */
function equal(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object" || Array.isArray(left) !== Array.isArray(right)) return false;
  if (Array.isArray(left) && Array.isArray(right)) return left.length === right.length && left.every((item, index) => equal(item, right[index]));
  const a = record(left), b = record(right), keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && equal(a[key], b[key]));
}

export function fieldLabel(path: string) {
  return path.split(".").filter(Boolean).map(part => fieldLabels[part] ?? (/^\d+$/.test(part) ? `第 ${Number(part) + 1} 项` : part)).join(" · ");
}

export function valueRows(before: unknown, after: unknown, options: { created?: boolean; beforeKnown?: boolean } = {}): DiffRow[] {
  const rows: DiffRow[] = [];
  // Preserve nested business order and keep technical identifiers available at the end.
  const priority = (key: string) => {
    if (key === "label") return -2;
    if (key === "description") return -1;
    return ["id", "format", "source_path", "sourcePath"].includes(key) ? 1 : 0;
  };
  function visit(left: unknown, right: unknown, path: string[], field: string) {
    const a = record(left), b = record(right), keys = [...new Set([...Object.keys(b), ...Object.keys(a)])];
    const isObject = (value: unknown) => value !== null && typeof value === "object" && !Array.isArray(value);
    const isQuantity = (value: unknown) => {
      const item = record(value), names = Object.keys(item);
      return names.includes("unit") && (names.includes("literal") || names.includes("value")) && names.every(key => ["literal", "value", "unit"].includes(key));
    };
    const quantity = (isQuantity(left) || left === undefined) && (isQuantity(right) || right === undefined);
    if (!quantity && keys.length && (left === undefined || isObject(left)) && (right === undefined || isObject(right))) {
      if (!path.length) keys.sort((a, b) => priority(a) - priority(b));
      for (const key of keys) visit(Object.hasOwn(a, key) ? a[key] : undefined, Object.hasOwn(b, key) ? b[key] : undefined, [...path, fieldLabel(key)], key);
      return;
    }
    if (Array.isArray(left) || Array.isArray(right)) {
      const oldItems = Array.isArray(left) ? left : [], newItems = Array.isArray(right) ? right : [];
      const items = [...oldItems, ...newItems];
      // Stable IDs prevent an inserted row from making every subsequent item look modified.
      const keyed = items.length > 0 && items.every(item => typeof record(item).id === "string")
        && [oldItems, newItems].every(list => new Set(list.map(item => record(item).id)).size === list.length);
      if (keyed && (left === undefined || Array.isArray(left)) && (right === undefined || Array.isArray(right))) {
        const oldMap = new Map(oldItems.map(item => [String(record(item).id), item]));
        const newMap = new Map(newItems.map(item => [String(record(item).id), item]));
        for (const id of new Set([...newMap.keys(), ...oldMap.keys()])) {
          const item = record(newMap.get(id) ?? oldMap.get(id));
          visit(oldMap.get(id), newMap.get(id), [...path, String(item.label ? `${item.label}（${id}）` : id)], "");
        }
        const oldOrder = oldItems.map(item => String(record(item).id)), newOrder = newItems.map(item => String(record(item).id));
        if (!equal(oldOrder.filter(id => newMap.has(id)), newOrder.filter(id => oldMap.has(id)))) {
          rows.push({ field: [...path, "排列顺序"].join(" · "), before: oldOrder.join("、"), after: newOrder.join("、"), changed: true });
        }
        return;
      }
      if (items.length && items.every(isObject) && (left === undefined || Array.isArray(left)) && (right === undefined || Array.isArray(right))) {
        for (let index = 0; index < Math.max(oldItems.length, newItems.length); index++) visit(oldItems[index], newItems[index], [...path, `第 ${index + 1} 项`], "");
        return;
      }
    }
    if (options.created && (right === undefined || right === null || right === "" || (Array.isArray(right) && !right.length) || (isObject(right) && !Object.keys(record(right)).length))) return;
    const changed = !equal(left, right);
    let previous = displayValue(left, field), next = displayValue(right, field);
    // Keep type-only edits visible even when their formatted values coincide.
    if (changed && previous === next) {
      const typed = (value: unknown): string => {
        if (Array.isArray(value)) return value.length ? value.map((item, index) => `第 ${index + 1} 项：${typed(item)}`).join("\n") : "空列表";
        if (isObject(value)) return Object.entries(record(value)).map(([key, item]) => `${fieldLabel(key)}：${typed(item)}`).join("\n") || "空内容";
        const type = typeof value === "string" ? "文本" : typeof value === "number" ? "数字" : typeof value === "boolean" ? "是 / 否" : value === null ? "空值" : "未设置";
        return `${displayValue(value, field)}（${type}）`;
      };
      previous = typed(left); next = typed(right);
    }
    rows.push({ field: path.join(" · ") || "内容", before: options.beforeKnown === false ? "未记录原内容" : previous, after: right === undefined && left !== undefined ? "已移除" : next, changed });
  }
  visit(before, after, [], "");
  return rows.sort((a, b) => Number(b.changed) - Number(a.changed));
}

/** Full comparison for a recorded operation; the UI chooses whether to reveal unchanged rows. */
export function operationRows(operation: Record<string, unknown>): DiffRow[] {
  return valueRows(operation.before ?? undefined, operation.after, { created: operation.type === "create", beforeKnown: operation.type === "create" || operation.before != null });
}

export function operationTarget(operation: Record<string, unknown>) {
  const after = record(operation.after), before = record(operation.before);
  return {
    id: String(operation.targetId ?? operation.target_id ?? operation.target ?? after.id ?? before.id ?? ""),
    label: String(after.label ?? before.label ?? ""),
    kind: kindLabel(operation.targetKind ?? operation.target_kind ?? after.kind ?? before.kind),
    type: changeTypeLabel(operation.type),
  };
}

/** JSON-patch style knowledge changes ([{op, path, value}] or {ops: [...]}) as rows. */
export function patchRows(patch: unknown): PatchRow[] {
  const ops = Array.isArray(patch) ? patch : Array.isArray(record(patch).ops) ? record(patch).ops as unknown[] : [];
  return ops.map(item => record(item)).filter(item => typeof item.path === "string")
    .map(item => ({ op: changeTypeLabel(item.op), path: String(item.path), value: displayValue(item.value) }));
}

export type ProposalSection = {
  id: string; label: string; kind: string; type: string; rows: DiffRow[];
  created: boolean; beforeKnown: boolean;
};

/** Only proposal-time snapshots are compared. A live definition is never presented as the original. */
export function proposalSections(change: { operations: Record<string, unknown>[]; patch: unknown }): ProposalSection[] {
  if (change.operations.length) return change.operations.map((operation, index) => {
    const target = operationTarget(operation);
    return { ...target, id: `${index}:${target.id}`, label: target.label || target.id || `变更对象 ${index + 1}`,
      rows: operationRows(operation), created: operation.type === "create", beforeKnown: operation.type === "create" || operation.before != null };
  });
  const patch = record(change.patch);
  const ops = Array.isArray(change.patch) ? change.patch : Array.isArray(patch.ops) ? patch.ops : typeof patch.path === "string" ? [patch] : [];
  if (ops.length) return ops.map((raw, index) => {
    const item = record(raw), beforeKnown = Object.hasOwn(item, "before") || Object.hasOwn(item, "old_value");
    const previous = Object.hasOwn(item, "before") ? item.before : item.old_value;
    const statusLabel = (v:unknown) => ({draft:"草稿",active:"已启用",proposed:"待确认",confirmed:"已确认",rejected:"已驳回",superseded:"已被新事实替代"} as Record<string,string>)[String(v)] ?? displayValue(v);
    if (item.path === "" && item.op === "add" && record(item.value).knowledge) {
      const entity = record(item.value), base = record(entity.base), identity = record(base.node), knowledge = record(entity.knowledge);
      const info: Record<string, unknown> = {label:identity.label, key:identity.key, state:statusLabel(record(base.lifecycle).state)};
      if (Array.isArray(identity.aliases) && identity.aliases.length) info.aliases = identity.aliases;
      info.attrs = knowledge.attrs;
      for (const name of ["assertions","relations"]) {
        const entries = knowledge[name];
        if (Array.isArray(entries) && entries.length) info[name] = entries.map(entry => {
          const item = record(entry), value = record(item.value);
          return fieldLabel(String(item.predicate)) + "　" + displayValue(value.literal ?? item.target ?? item.value)
            + (value.unit ? " "+value.unit : "") + (item.epistemic ? "　"+statusLabel(record(item.epistemic).status) : "");
        });
      }
      return {id:"new:"+index,label:String(identity.label ?? "新实例"),kind:"知识实例",type:"新增",created:true,beforeKnown:true,
        rows:valueRows(undefined,info,{created:true})};
    }
    if (item.path === "/base/lifecycle/state" || /^\/knowledge\/assertions\/\d+\/epistemic\/status$/.test(String(item.path))) {
      const label = item.path === "/base/lifecycle/state" ? "实例状态" : item.value==="superseded" ? "原事实状态" : "事实状态";
      return {id:"status:"+index,label,kind:"知识维护",type:"修改",created:false,beforeKnown,
        rows:[{field:label,before:beforeKnown ? statusLabel(previous) : "未记录",after:statusLabel(item.value),changed:true}]};
    }
    const label = typeof item.path === "string" ? item.path.split("/").filter(Boolean).map(part => fieldLabel(part.replace(/~1/g, "/").replace(/~0/g, "~"))).join(" · ") : `变更内容 ${index + 1}`;
    const rows = valueRows(previous, item.op === "remove" ? undefined : item.value, { beforeKnown });
    if (item.op === "remove") rows[0] = { field: "内容", before: beforeKnown ? displayValue(previous) : "未记录原内容", after: "已移除", changed: true };
    if (item.from != null) rows.push({ field: "来源位置", before: "未记录原内容", after: String(item.from).split("/").filter(Boolean).map(part => fieldLabel(part.replace(/~1/g, "/").replace(/~0/g, "~"))).join(" · "), changed: true });
    return { id: `patch:${index}`, label, kind: "知识内容", type: changeTypeLabel(item.op), rows, created: false, beforeKnown };
  });
  const content = patch.after ?? patch.template ?? patch.document ?? patch.definition ?? patch.vocabulary ?? Object.fromEntries(Object.entries(patch).filter(([key]) => !["op", "before"].includes(key)));
  const document = record(content);
  const beforeKnown = Object.hasOwn(patch, "before");
  return [{ id: "content", label: String(document.label ?? document.concept ?? document.id ?? "提交内容"),
    kind: patch.op === "extraction_asset" ? "抽取配置" : patch.op === "template_package" ? "专家模板" : patch.op === "semantic_control" ? "术语定义" : kindLabel(patch.kind ?? "知识内容"),
    type: beforeKnown ? "修改" : "提交内容", rows: valueRows(patch.before, content, { beforeKnown }), created: false, beforeKnown }];
}

/** Where a reviewer can see the proposal's object in its own workspace, when that object already exists there. */
export function workspaceLink(category: string, change: { operations: Record<string, unknown>[]; patch?: Record<string, unknown> | null }): { href: string; label: string } | null {
  const operation = change.operations[0];
  if (category === "本体与定义" && operation) {
    const id = operationTarget(operation).id;
    return id && operation.type !== "create" ? { href: `/?${new URLSearchParams({ definition: id })}`, label: "在白板中打开" } : null;
  }
  if (category === "业务逻辑" && operation && operation.type !== "create") {
    const after = record(operation.after), before = record(operation.before);
    const id = String(after.id ?? before.id ?? "");
    const kind = String(operation.targetKind ?? operation.target_kind ?? change.patch?.kind ?? "");
    const definition = id.includes(":") ? id : kind && id ? `${kind}:${id}` : "";
    return definition ? { href: `/rules?${new URLSearchParams({ definition })}`, label: "在规则与决策中打开" } : null;
  }
  if (category === "专家模板") {
    const id = String(record(change.patch?.template).id ?? "");
    return id ? { href: `/templates?${new URLSearchParams({ template: id })}`, label: "在工艺模板中打开" } : null;
  }
  return null;
}
