# 抽取协议 v2：KnowledgeOS 与抽取 Agent 的对接基线

状态：服务端已实现（契约生成、来源登记、规范化、验收、提案与待办队列），与 v1 并行，不替换现有 `/v1/extraction/*`。

- Schema：[`control/schemas/extraction-v2.schema.json`](../control/schemas/extraction-v2.schema.json)
- 参考 Skill：[`control/skills/document-instance-extraction/`](../control/skills/document-instance-extraction/)
- 示例：[`docs/examples/extraction-v2/`](examples/extraction-v2/)
- 服务端控制资产：[`control/extraction/v2/`](../control/extraction/v2/)（配置、抽取说明卡、抽取方案）
- 实现：`src/knowledge_os/extraction_v2.py`（契约、来源、验收、提案）、`src/knowledge_os/normalization.py`（规范化）

## 1. 定位

KnowledgeOS 负责**契约、验收、沉淀**，Agent 负责编排解析与抽取。Studio 与 MCP 可选用[内置样本验证](extraction-samples.md)做只读解析、生成方案和定向修复。凡是迁移后必须保持一致的东西（本体、说明卡、术语、值模式、身份规则、规范化、权威策略、验收规则、证据、评测集），都留在 KnowledgeOS；外部 Agent 可自行选择专业解析器、识别模型和编排策略。

验收只在 KnowledgeOS 服务端执行。Agent 的自检和核验结论只作参考，不能作为放行依据。

## 2. 消息与流程

```text
Agent                                         KnowledgeOS
  │ contract_request ───────────────────────────▶ │  按领域/概念/文档类型生成契约子集
  │ ◀─────────────────────────── extraction_contract │  含 registry_fingerprint
  │ （解析材料，生成块结构）                          │
  │ source_document ────────────────────────────▶ │  校验块结构，原件与快照按哈希入证据库
  │ ◀─────────────────────────────── source_receipt │  含与上一版本的块级差异
  │ （锚点预抽取 → 提及 → 合并 → 字段 → 关系 → 规则信号）│
  │ extraction_submission(mode=precheck) ───────▶ │  全量验收，不写入
  │ ◀──────────────────────────── validation_report │  逐字段结果 + 覆盖率
  │ （按报告修复、补抽，最多数轮）                     │
  │ extraction_submission(mode=propose) ────────▶ │  同一规则验收，生成 ChangeSet
  │ ◀──────────────────────────── validation_report │  附 changesets
```

一次提交只对应一份来源文档的一个版本。

## 3. 端点与权限

| 端点 | 请求 → 响应 | 权限 |
|---|---|---|
| `POST /v2/extraction/samples` | 文件或已解析来源 → 方案草稿、候选、校验与异常分组，8 MiB | propose |
| `POST /v2/extraction/repair` | 已登记来源的预检提交 → 定向修复和重新验收，8 MiB | extract |
| `POST /v2/extraction/contract` | `contract_request` → `extraction_contract` | read |
| `POST /v2/extraction/sources` | `source_document` → `source_receipt` | extract |
| `POST /v2/extraction/precheck` | `extraction_submission`（precheck）→ `validation_report` | extract |
| `POST /v2/extraction/submissions` | `extraction_submission`（propose）→ `validation_report` | propose |
| `GET /v2/extraction/queue?kind=&status=` | 待核对、草稿、规则差异、未映射事实队列 | read |
| `GET /v2/extraction/source?id=&version=` | 已登记的来源快照、回执与版本列表 | read |
| `GET /v2/extraction/feedback?concept=&since=&until=` | 抽取反馈：统计、配置版本对比与改进建议（见第 12 节） | read |

响应沿用 KnowledgeOS 的统一信封，`data` 就是协议消息本身。`sources` 请求体上限 16 MiB（含内联原件），`samples`、`repair`、`precheck` 与 `submissions` 上限 8 MiB，其余 1 MiB。生成 ChangeSet 的 `submissions` 返回 201。

CLI 对应命令：`extract-v2-contract --request`、`extract-v2-instructions --request [--stage]`、`extract-v2-feedback [--concept --since --until]`、`extract-v2-register --source-document --actor`、`extract-v2-precheck --submission`、`extract-v2-submit --submission --actor`、`extract-v2-queue`。

提案人身份取自 HTTP 认证主体，不取自消息内容（沿用现有约定）。

## 4. 服务端验收规则（Schema 之外）

JSON Schema 只约束结构。以下语义规则由 KnowledgeOS 执行，并以 `Issue.code` 报告。

**契约与来源**

1. `registry_fingerprint` 必须等于当前注册表指纹，否则整份拒绝（`CONTRACT_STALE`）。
2. 提交引用的来源必须已登记，`content_hash` 一致（`SOURCE_UNKNOWN`、`SOURCE_HASH_MISMATCH`）。
3. 块 ID 唯一；`parent_id` 存在；`table_cell` 的 `table.table_id` 指向一个 `table` 块；`order` 不重复（`BLOCK_INVALID`）。超过契约 `limits` 时报 `LIMIT_EXCEEDED`。

**锚点与证据**

4. 锚点的块存在，`0 ≤ start < end ≤ len(text)`，并且 `quote == text[start:end]`，偏移按 Unicode 码点计算（`ANCHOR_BLOCK_UNKNOWN`、`ANCHOR_OUT_OF_RANGE`、`QUOTE_MISMATCH`）。契约 `acceptance.quote_match` 为 `normalized_exact` 时，NFKC 加空白折叠后能匹配、且匹配位置与声明的 `[start, end)` 有重叠的锚点也可接受，报 `QUOTE_NORMALIZED_MATCH` 警告，并以服务端重算的偏移保存；规范化只修正偏移，不会把锚点挪到块内其他位置。
5. 每个字段、关系、规则信号都必须有自己的证据。`value.raw` 必须包含在某个 `role=value` 的引文中；没有标注角色的锚点视为 `value`（`VALUE_NOT_IN_EVIDENCE`）。

表格证据需满足单元格坐标、行标签或表头与实例归属，错位报 `TABLE_EVIDENCE_MISMATCH`。来源块已提供的识别置信度低于 `acceptance.min_confidence` 时，该锚点报 `RECOGNITION_UNRELIABLE`，模型自报分数不能覆盖。

**结构与引用**

6. `local_id` 在一次提交内唯一（`DUPLICATE_LOCAL_ID`）；`EntityRef.local_id` 必须指向本次提交中的实例（`UNKNOWN_LOCAL_REF`）。
7. 概念存在、属性绑定到该概念（`CONCEPT_UNKNOWN`、`PREDICATE_NOT_BOUND`）。关系端点按身份解析后的实际类型校验（`RELATION_ENDPOINT_INVALID`）；两端都是新实例时，关系随实例一起进入提案。

**取值规范化（只由 KnowledgeOS 完成）**

8. 按属性定义规范化 `raw`：单位经 `unit_aliases` 映射到注册单位后换算；处理中文数量表达（万、亿、约、不低于、区间、±公差、百分比）；“约”“上限”“下限”等写入 `qualifiers`。失败时报 `VALUE_UNPARSEABLE`、`UNIT_NOT_ALLOWED`、`ENUM_NOT_ALLOWED`。`agent_hint` 与服务端结果不一致时只报 `AGENT_HINT_MISMATCH` 警告。
9. 时间原文按 `document_dates` 换算相对日期（参考日依次取生效日期、发布日期、`captured_at`）；没有时间原文时，`observed_at` 依次用文档生效日期、发布日期、`captured_at` 补齐。只有日期的原文按配置 `default_utc_offset` 解释；`valid_to` 取所写期间的结束（不含），如“2026年三季度”到 2026-10-01。

**身份、完整性与权威**

10. 身份沿用现有的证据约束解析器（`entity_resolution.py`），并增加契约中的身份键和编码模式。`node_hint` 必须出现在候选中才生效，否则报 `IDENTITY_NOT_IN_EVIDENCE` 警告。存在歧义时结果为 `needs_resolution`（`IDENTITY_AMBIGUOUS`）。任何情况下都不自动合并。
11. 缺少发布必填字段时：契约允许草稿则结果为 `draft`，报 `REQUIRED_MISSING` 警告并进入补全队列（`extraction_queue_item` 的 `draft_instance`），不生成 ChangeSet；否则拒绝。说明卡 `identity.minimum_fields` 缺失的新实例直接拒绝。
12. `publication_route: upstream_source_system` 的字段结果为 `upstream_required`，登记到待核对队列，不写入 Git 真源（`CONNECTOR_AUTHORITY_REQUIRED`）。由连接器维护的已有实例整体为 `upstream_required`。来源的权威等级只由 `document.origin.system` 经配置 `source_authority` 映射得到；缺少 `origin` 时报 `AUTHORITY_UNVERIFIED` 警告，Tier A 属性的来源等级不在其权威策略中时报 `AUTHORITY_UNVERIFIED` 提示。Agent 声明的 `document_type`、`issuer` 不会提升权威等级。
13. 单值属性（或 `cardinality: one` 的断言）与现有值不同时，结果为 `conflict`（`VALUE_CONFLICT`）。冲突策略为 `prefer_primary` 时不进入提案；其他策略进入提案，所在 ChangeSet 升为高风险，须由独立审核人确认替换。可多值、有时态的断言与现有值不同时直接作为新断言提案；值与限定条件都相同则为 `already_present`。
14. 合并后的候选要执行已启用的业务约束（`CONSTRAINT_VIOLATION`）：先以抽取值试算约束，`invalid` 的字段被拒绝；再按发布时相同的编译校验检查整份候选文档，约束结果为 `unknown`（缺少所需事实）的新实例同样不能建立。
15. 低于 `acceptance.min_confidence` 的项报 `CONFIDENCE_BELOW_THRESHOLD`，不进入提案。

**整体状态**：契约过期、来源不符或没有任何可接受项时为 `rejected`；全部项无错误时为 `accepted`（警告与提示不影响）；其余为 `partially_accepted`。`precheck` 与 `propose` 使用完全相同的规则，包括对候选文档执行与发布时相同的编译校验；`precheck` 不写入任何状态。

## 5. 覆盖率口径

线索包括：契约术语、值模式、单位写法（紧跟数字的非 ASCII 单位）、实体词典、抽取方案选择器在块文本中的命中。实例、字段、关系锚点与线索位置有重叠，即视为“已覆盖”；概念名称线索在同一块中已有该概念实例的锚点、属性术语线索在同一块中已有该属性字段的锚点，也视为已覆盖。规则信号、未映射事实的锚点不计入覆盖，但计入 `blocks_with_evidence`。被更长术语包含的术语线索不重复列出。`title`、`heading` 块中的概念名称默认不作为线索。抽取方案选择器中，`table_header` 匹配表头单元格和首列行标签，`key_value_label` 匹配“标签：值”中冒号前的标签。未覆盖的线索按块列在 `coverage.uncovered_cue_blocks`。

## 6. 规则信号比对口径

先按 `logic_ref_hint`，否则按（主体概念，属性）查找业务约束与匹配规则（启用版本优先，其次草稿），比对规范化后的算子、阈值（按注册单位换算到同一基准比较）、单位和适用范围，结果为 `matches_existing`、`differs_from_existing` 或 `no_existing_logic`。算子来自 `operator_raw`，缺省时取取值中的上下限表达（如“不低于”）。比对不会修改任何逻辑资产。存在差异或尚无逻辑时生成维护项（`rule_signal` 队列项与复核项），由规则与决策工作台按现有版本流程处理。

## 7. 来源版本与增量

新版本登记时，KnowledgeOS 按文本、标题路径、类型、空间和时间定位、识别质量及表格上下文与上一版本（`previous_version`，省略时取最近登记的版本）对齐，得出新增、删除、修改的块；修改块先按相同 ID、再按相同标题路径、父块和表格位置配对。块 ID 不要求跨版本稳定。单元格按表格、行列、合并跨度及所在行摘要比较。表头变化会使表内数据重新参与抽取。证据锚点落在被删除或修改块上、且经 `propose` 进入提案的事实，列入 `facts_at_risk`，并进入复核队列（`extraction_fact_at_risk`）。同一版本重复登记相同内容是幂等的；内容不同则拒绝，须登记新版本。

## 8. 与 v1 的关系

| v1 | v2 |
|---|---|
| 按 4,000 字固定切分的 `segments` | Agent 提交的结构化 `blocks`（含页码、坐标、表格单元格、时间） |
| 证据 `{segment_id, quote}`，以子串判定 | 锚点 `{block_id, start, end, quote, role}`，精确比对 |
| 实体级证据 | 字段级证据 |
| `attrs` 与 `assertions` 由 Agent 区分 | 统一为 `fields`，存储方式由 KnowledgeOS 按属性定义决定 |
| Agent 提交规范化后的值 | Agent 只提交原文，规范化由 KnowledgeOS 完成 |
| 关系目标必须是已有实体 | 两端都可以是新实例（`local_id`） |
| `existing_id` | `node_hint`（仅为建议） |
| 无运行清单 | `run`：Agent、Skill、解析器、各阶段模型与提示词版本 |
| 无 | `rule_signals`、覆盖率报告、来源版本差异 |

v1 端点保持可用。待现有 Agent 迁移完成后，再评估是否弃用 v1。

## 9. 服务端实现

**控制资产**（`control/extraction/v2/`，全部属于 Git 真源，计入注册表指纹）：

| 文件 | 格式 | 内容 |
|---|---|---|
| `profile.yaml` | `knowledgeos.extraction-v2-profile.v1` | 默认时区偏移、不开放抽取的概念、上限、验收口径、新实例 ID 前缀、来源系统 → 权威等级、全局单位与币种写法 |
| `cards/<concept>.yaml` | `knowledgeos.extraction-card.v1` | 概念说明卡、其他叫法、身份键与编码模式、建档最少字段；按属性给出术语、单位写法、枚举写法、值模式和说明卡 |
| `recipes/<id>.yaml` | `knowledgeos.extraction-recipe.v1` | 文档类型抽取方案，结构同协议中的 `Recipe` |

结构错误（格式、Schema、正则无效）会让注册表加载失败；本体、单位或币种变化导致的引用失效（属性解绑、概念删除、单位收窄）不会阻塞控制面修改，失效条目被忽略，并在 `GET /v1/control` 的 `extraction_v2.warnings` 中列出。契约中的概念术语合并自业务术语表（SKOS 词表）与说明卡。Studio 的 `/extraction`「抽取配置」工作台用表单维护这三类文件（本体白板中概念和属性的详情面板提供跳转入口）：

- 说明卡：识别说明、正反例、其他叫法；按属性维护首选名称、叫法、单位写法（只能选该属性允许的单位）、枚举写法、值模式；身份键与建档最少字段。
- 抽取方案：文档类型、标题与来源匹配，以及“文档位置 → 概念/属性/关系”的映射。
- 全局配置：上限、验收口径、默认时区、ID 前缀、来源权威等级、全局单位与币种写法。

草稿只保存在页面内存中。“试算”用当前草稿对样例材料显示命中的线索，并对原文取值给出服务端规范化结果，不写入任何数据。提交前“检查草稿”执行与提案相同的严格校验：结构错误和失效引用都会被拒绝，更新须提高版本号。提交生成 `extraction_asset` 高风险 ChangeSet，须由另一位审核人批准，再在变更审核中“应用到真源”“验证发布”后进入抽取契约。

接口：`GET /v2/extraction/assets`（read）返回可编辑的原始文件、版本修订、概念属性与待处理提案；`POST /v2/extraction/assets/preview`（propose）执行严格校验、契约片段预览、取值试算和线索试算；`POST /v2/extraction/assets/propose`（propose）创建 ChangeSet。

**持久化**（`knowledge.state.db`，durable schema 6，与 ledger 一起备份）：

- `extraction_contract`：已签发契约及其范围，提交时据此判定概念是否在契约内；
- `extraction_source`：来源版本、哈希、块快照与回执；`extraction_original`：内联提交的原件字节，按 SHA-256 存储；
- `extraction_submission`：提案提交、运行清单与验收报告，以（主体，`submission_id`）幂等；
- `extraction_fact_evidence`：提案事实到证据块的索引，用于新版本的 `facts_at_risk`；
- `extraction_queue_item`：`upstream_required`、`draft_instance`、`rule_signal`、`unmapped_fact` 四类待办，同时生成对应的复核项。

**提案**：每个目标实例一个 ChangeSet（新实例创建 `knowledge/entities/<id>.md`，已有实例增量修改），提案身份取自认证主体，幂等键为 `extraction-v2:<submission_id>:<node_id>`。发布时沿用 v1 的来源提及绑定（`source_entity_binding`），后续版本可复用身份。新实例之间的关系随起点实例一起提案；关系目标实例未通过校验时，关系一并拒绝。

## 10. 示例

`docs/examples/extraction-v2/` 中是同一份“供应商季度评审纪要”的完整往返示例：契约请求、契约、文档中间表示、登记回执、预检提交、验收报告。所有锚点偏移都按块文本计算，可直接作为两边的联调样例。契约、回执和验收报告由服务端实际生成（`registry_fingerprint`、`contract_id` 与时间戳替换为示例值），`pytests/test_extraction_v2_service.py` 校验它们与实现保持一致。报告中只有警告与提示，没有错误，因此整体状态为 `accepted`。示例演示了以下结果：

- 已有实例匹配；
- 字段与现有值一致（`already_present`）；
- 单值属性冲突（`conflict`）；
- 交期由 ERP 维护（`upstream_required`）；
- 规则阈值与现有约束不一致（`differs_from_existing`）；
- 未映射事实；
- 覆盖率线索。

## 11. 标准提示词渲染

契约请求的 `include` 带上 `instructions` 时，契约额外返回 `instructions`（格式 `knowledgeos.extraction-instructions.v1`）：KnowledgeOS 按抽取 Skill 的阶段，把本次契约中的本体、说明卡、术语、单位与枚举写法、身份规则、抽取方案、关系、规则槽位和验收口径渲染成中文 Markdown。

- `sections[]`：每段带 `stage`，取值为 `all`、`route`、`mentions`、`consolidate`、`fill_fields`、`relations`、`rule_signals`、`precheck_and_repair`，与 Skill 的阶段一一对应。Agent 在每个阶段放入 `all` 与该阶段的段落。
- `concepts.<概念>.mentions / consolidate / fill_fields`：按概念拆分的片段，供分批抽取时只放入本批涉及的概念。
- `markdown`：全文；`content_hash` 为全文 SHA-256，`renderer_version` 为渲染器版本。Agent 把二者记入运行清单即可复现当次提示词。

渲染器只读取契约本身，因此说明与结构化契约逐字一致；相同契约总是得到相同文本。说明卡、术语或本体变化后指纹改变，Agent 重新获取契约时自动拿到新说明。需要确定性处理的内容（锚点匹配、值模式、单位写法）仍应读取结构化字段，不要从 Markdown 中解析。CLI `knowledgeos extract-v2-instructions --request <contract_request.json> [--stage fill_fields]` 可直接打印说明。Studio「抽取配置」的试算会用未提交的草稿渲染同样的说明，业务人员在提交前就能看到 Agent 将收到的内容。

## 12. 反馈闭环

`GET /v2/extraction/feedback` 汇总已提案（`mode=propose`）的抽取提交，预检不写入、不计入。结果包括：

- `totals`：提交数、文档数、待处理建议数；
- `versions[]`：按注册表指纹（即配置版本）分组的提交数、字段通过率（被接受、已存在、冲突待审、转业务系统的字段占比）、规范化失败、未覆盖线索、未映射事实与身份待确认数量，用来比较每次修改说明卡后的效果；
- `concepts[]`：按概念统计实例结果、字段结果与常见问题代码；
- `suggestions[]`：可执行的改进建议，按出现次数排序，附原文样例（文档、版本、块与块文本）。

| 建议类型 | 来源 | 建议的处理 |
|---|---|---|
| `unit_alias` / `currency_alias` | `UNIT_NOT_ALLOWED` 的字段，取原文单位或金额写法 | 在说明卡加入单位写法，或在全局配置加入币种写法 |
| `enum_alias` | `ENUM_NOT_ALLOWED` 的字段 | 在说明卡加入枚举写法 |
| `value_format` | `VALUE_UNPARSEABLE` 的字段 | 调整属性说明与值模式 |
| `property_term` | 未映射事实中带 `suggested_property_label` 且原因为 `no_matching_predicate` | 加入已有属性的叫法，或在本体白板注册新属性 |
| `identity_rule` | 身份待确认的实例 | 配置身份键与编码模式 |
| `uncovered_cue` | 验收报告中未被覆盖的术语、方案、值模式与单位线索 | 补充反例或边界说明、收窄叫法，或补充识别说明 |
| `unmapped_fact` | 其他未映射事实 | 反复出现时考虑扩展本体 |

建议每次按当前配置重新计算：当前说明卡已能规范化该写法、或叫法已存在时标为 `resolved`；属性已解绑时标为 `obsolete`。因此无需额外状态。Studio「抽取配置」的“抽取反馈与改进建议”页面展示上述内容，“加入草稿”把单位、枚举、币种写法或属性叫法写入对应说明卡或全局配置的草稿，之后仍需检查草稿、提交审核、应用真源并验证发布；发布后形成新的配置版本，其效果在版本对比中体现。

## 13. 个人维护与待定事项

4.6 将缺少必填属性的候选放入待补全队列。原来源补全并发布后核对同名同目标的缺失字段，已发布的草稿节点另走启用提案。连续版本间未变的证据块会沿历史追溯，后续修改和删除均进入知识维护。操作见[个人指南](knowledgeos-4.6.md)。

后续事项包括以下几项。

- 证据库的存储后端：当前原件字节存于 state 库（随成对备份），大文件和对象存储尚未支持。
- 实体词典较大时的增量同步方式（当前为按 ID 排序的偏移分页）。
- 是否允许 KnowledgeOS 基于原件独立重新解析，以抽查 Agent 提交的块结构。
- 离线标注集与评分执行已提供，见 [抽取离线评测](extraction-evaluation.md)；企业代表性标注集、关系/规则召回评分与在线门禁仍待后续迭代。

### 审核反馈、回放和运行成本

在「抽取配置 → 反馈」中查看审核结果、建议与用量。系统按提交主体、提交摘要、实例局部编号和关联变更单匹配当前审核状态。只有退回或拒绝且备注明确指向一种已知原因时，才建议加入固定边界说明。审核文本不直接进入说明卡，不据此改写字段映射。多种原因或无法归类的退回单独计数。说明卡已有相同提示时建议标为已解决，效果仍需新候选确认。

- `POST /v2/extraction/assets/preview` 增加 `replay: true`。草稿通过结构校验后，在最近 120 次提交中按契约范围找至多 12 个不同的文档版本，每个版本取最近可用提交。超出 200 万字符的块快照、摘要异常或无法兼容当前配置的记录跳过。两轮都用当前知识库，仅替换草稿配置。以相同的实例、属性和字段序号比较通过、丢失、改值、身份和待核对项，并重新匹配表格和键值对。新增待核对项单列。结果为 `no_samples`、`compared` 或 `review`。不调用外部模型，不更新提案和队列。回放不能度量提示词改进或充当人工标注，真实准确率请用[离线评测](extraction-evaluation.md)。
- MCP 的 `extraction_feedback` 支持 concept、since、until。`extraction_optimize` 按 concept 合并已发布说明卡的改进建议，自动递增修订版本并预览回放。默认只读，授权后带 dry_run=false、base_revision、reason 可提交高风险 ChangeSet。缺少对照样本时不会自动提交边界修改。自动提案遇到丢失、改值、既有待核对项或身份变化时中止。审核和发布权限不变。
- `POST /v2/extraction/samples` 与 MCP 的 `extraction_sample` 可选 `reuse_parse: true`。文件解析结果按账号、扩展名、内容哈希和解析器版本隔离，服务内存最多 16 MiB，5 分钟内复用。默认关闭，不缓存原件、外部来源或审核决定，每次按当前定义重新匹配与验证。可选 models 对象按 light、reasoning、vision、speech 传宿主模型名。model_block_budget 默认 128，可设置 0 至 1000。execution_plan 给出非重叠的异常块分工，缺能力和超预算的块列在 deferred 中。宿主负责实际调度。
- `POST /v2/extraction/reuse` 需 extract 权限。按提交格式提供 source、contract、run。只查本账号同一来源版本最近一次已通过预检的提案。契约、内容、当前指纹、Agent、Skill 包、解析设置、模型版本、提示词和参数均须匹配。版本缺失、含人工阶段、提案退回、当前预检失败或存在冲突时不复用。命中只返回候选与新预检结果，并列出已有提案，避免重复推理和提交。
- run.stages 可选 tier、usage。例 `{"input_tokens":1400,"cached_input_tokens":400,"output_tokens":300,"cost":"0.0065","currency":"CNY"}`。费用为阶段总额，缓存词元已计入输入。按主体、文档版本和 run_id 去重，按阶段类别、层级、模型及版本汇总，自报费用按币种用十进制独立累计。没有上报的费用单独统计覆盖率。概念筛选保留相关运行的全部费用，不能累加跨概念报表。
