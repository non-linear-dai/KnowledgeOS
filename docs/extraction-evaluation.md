# 抽取离线评测

4.6 提供两条评测路径。评估本地原始文件、检索名次、耗时和费用时请使用 [evaluate-personal](knowledgeos-4.6.md#可复现评测)。下文介绍如何复验外部 Agent 已保存的提交。

`extract-v2-evaluate` 对人工标注与已保存的外部 Agent 提交进行确定性评分。它不调用模型；每个案例从当前 `control/`、`knowledge/` 和连接器映射创建独立的临时工作区，编译 Git 真源、登记样例来源并执行 v2 预检。全部临时数据库随评测结束清理，不读取、迁移或写入原工作区的 runtime，也不创建业务提案或发布知识。没有新增 HTTP/MCP 接口。

```bash
knowledgeos extract-v2-evaluate \
  --suite evaluation/extraction/demo-suite.json \
  --predictions evaluation/extraction/demo-predictions.json
```

标准输出是 JSON，`data.passed` 为总体结果；通过返回 0，门槛未通过或输入错误返回 1。可将标准输出重定向保存为 CI 产物。命令不会将一次通过保存为 Agent 的写入权限，也不会绕过人工审核。

## 标注和预测

套件格式为 `knowledgeos.extraction-evaluation.v1`，包含 `id`、非空 `cases` 和可选 `metrics`。每个案例包含唯一 `id`、相对套件目录的 `source_document` JSON 文件、v2 `contract_request` 与 `expected`。来源文件不能越出套件目录；其内容须为完整 v2 `source_document`。每个案例独立运行，不继承其他案例状态。

`expected.instances` 是人工标注的实体：`id` 是标注内部身份；`concept` 是已注册概念；`evidence` 是实例名称的允许锚点；可选 `node_id` 是应解析到的已有 Git 实体。`fields` 的每项包含已绑定的 `predicate`、人工标注的 `normalized` 完整规范值和 `evidence`。需要评测时态时另给出完整 `temporal`（`observed_at`、`valid_from`、`valid_to`，允许 null）。`expected.rule_signals` 包含 `subject_concept`、`predicate`、规范化的 `extracted`（算子、阈值、可选单位、适用范围）及条款锚点。无此类标注时数组为空。

预测格式为 `knowledgeos.extraction-predictions.v1`，包含对应的 `suite_id` 和 `cases: [{id, submission}]`。`submission` 是实际保存的 v2 Agent 输出，保留运行清单；不得用评分结果反向生成标注。缺失案例按漏抽计分并使整体不通过；重复案例、未知案例及与样例来源 ID/版本/哈希不符的预测直接报错。

评测只替换提交的 `mode` 和契约引用：固定为 `precheck`，重新签发当前 Git 注册表的契约，以便相同历史输出能对比不同控制版本。它不会修改原始文件，或修复预测的取值、身份和锚点。报告同时保留原始和重放提交哈希。因此这是“当前 Git 基线下重放保存输出”，不是重现原 Agent 当时的运行环境。

指标门槛默认来自抽取 Skill 的 `evaluation.metrics`。套件可用相同结构的 `metrics` 覆盖全部八项（每项 `{min: 0..1}`）；旧套件缺少规则信号召回率时沿用其规则信号精确率门槛。报告逐项记录实际门槛。默认值为示例，企业须自行校准。空分母返回 `score: null` 和 `not_evaluated`，不会被当成满分；所有八项都须有覆盖并通过。

## 评分口径

先按概念和原文名称锚点做一对一实体匹配，不使用 Agent 分配的 `local_id` 或置信度作为正确性依据。同一个名称锚点不能在同概念的不同标注实体间复用。字段在已匹配实体内按谓词与完整规范值匹配；标注了时态时还须完全一致。重复预测始终保留在预测分母中，一个标注只能获得一次得分。跨案例累加计数后统一计算指标（micro），不平均案例分数。

| 指标 | 分子 / 分母 |
|---|---|
| instance_precision | 匹配实体数 / 预测实体数 |
| instance_recall | 匹配实体数 / 标注实体数 |
| field_precision | 正确字段数 / 所有预测字段数（包括被预检拒绝的字段） |
| field_recall | 正确字段数 / 标注字段数 |
| entity_link_accuracy | 预检解析 ID 与标注一致数 / 所有标注了已有 node_id 的实体数；漏抽同样失分 |
| evidence_localization_accuracy | 值正确且字段证据完全一致数 / 正确字段数；须与字段召回率一起看 |
| rule_signal_precision | 概念、谓词、规范阈值、范围及条款证据全部一致的规则信号数 / 预测规则信号数 |
| rule_signal_recall | 同一口径的正确规则信号数 / 人工标注规则信号数 |

字段规范值以服务端预检为准。`conflict` 或 `upstream_required` 的正确取值可以得分，计分不意味着允许发布。证据按块 ID、Unicode 码点偏移、引文、角色逐项精确比对，忽略排列顺序，保留重复次数；未写角色按协议视为 `value`。预检虽能修正 `normalized_exact` 偏移，评分仍使用 Agent 原始偏移，以暴露定位误差。规则信号当前只计精度，不能表示规则召回率；关系抽取尚未评分。

报告包含逐案例匹配、漏抽与多抽实体、正确字段数、预检状态、Agent 运行清单，以及套件、预测、来源、完整 Git 基线、注册表和评分器版本指纹。不输出临时路径和易变时间，输入及 Git 基线相同则报告一致。

## 当前边界

- 此离线套件只有一个人工标注的合成联调案例，另有[文件解析回归样本](extraction-samples.md)；示例通过仅证明评分流程可用，不能推断实际 Agent 的抽取质量。
- 原工作区的连接器记录、来源绑定和历史快照不参与重放；需要这些背景时，应另建包含所需 Git 测试实体的评测基线。评测器不会将企业运营事实抄回 Markdown。
- 原文和锚点一致性不等于语义蕴涵证明。人工标注必须另经业务审核；可通过替代套件评估不同可接受的证据窗口。
- 当前只提供本地离线评分，不包含在线门禁、自动模型调用、运行结果持久化、草稿补全或协作任务。将报告持久化到 KnowledgeOS 业务状态仍须遵循 ChangeSet 治理。
