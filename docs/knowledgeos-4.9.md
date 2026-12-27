# KnowledgeOS 4.9 · 企业经验、业务实绩与规则审核

[4.9.0 正式版](https://github.com/non-linear-dai/KnowledgeOS/releases/tag/v4.9.0)。后端和 MCP 沿用 4.6 控制契约、抽取 v2、状态库 schema 7。可用现有文件导入、维护、审核、检索和 Agent 接口。样例均为合成资料。

## 先用一份复盘试跑

1. 在样本验证中打开 [客户服务复盘](examples/experience/support.txt)，也可通过 `POST /v2/extraction/samples` 提交同一文件。应得到 1 个案例、9 个字段及各自证据。预演无持久写入。
2. 若决定入库，在自己的试验库走现有导入、提交、审核、应用、验证发布流程，再从维护待办提交启用。情境或实际选择缺失的记录进入补全队列。未启用的案例不会作为检索命中返回。
3. 外部抽取 Agent 请求 `POST /v2/extraction/contract`，选择 `scope.domains=["experience"]` 和 `scope.document_type="retrospective"`。每个字段与关系单独标证据。没有事实支持的建议、未验证的效果和未知条件均应留空或保留为未映射内容。
4. 用 `experience` 域检索案例编号、名称或正文。仅在提供了对应关系后，才可从对象反查其案例。指定案例的 Agent 请求包会列出需核查的字段、证据变化及是否有反例。核实原文后由人员判断能否沿用。

## 同一种记录跨业务使用

| 场景 | 原情境与实际选择 | 应核对的边界或反例 |
|---|---|---|
| 项目交付 | 接口联调延期后拆分验收 | 合同要求整体验收时曾被拒绝 |
| 客户支持 | 同一故障多渠道报障后合并工单 | 不同客户或不同故障要分别跟进 |
| 人员入职 | 入职资料需要更新，尚无实际选择 | 保留草稿，不能生成成功经验 |
| 工艺复盘 | 发现偏差后核对首件 | 引用具体路线版本和步骤，不推定所有生产线都适用 |

[本体](../control/ontology/experience.yaml) 使用独立的经验案例节点，复用通用知识信封。案例编号用于业务身份，文档和版本用于追踪来源。每次独立事件使用独立编号。字段包括 `case_context`、`case_action`（必填），以及 `case_rationale`、`case_alternatives`、`case_outcome`、`case_result_kind`、`case_lesson`、`case_applicability`、`case_exclusions`。结果分类可取 success、failure、mixed、unverified。审批通过仅说明可以保留该记录。实际成本、订单和工单状态仍由权威业务系统维护。

- `case_about` 从案例指向对象，支持项目、任务、决策、组织、产品、市场、设备、人员角色和工艺等已登记类型。
- `counterexample_to` 从反例指向被质疑的案例。`derived_from_case` 从新案例指向曾参考的旧案例。没有验证结果也可以明确记录不确定性。
- 扩展到其他业务时，在本体中增加所需的关系端点，在领域包中声明检索范围，更新说明卡和回归题。无需为每种业务复制案例字段或增加专用数据库表。

[领域包](../control/domains/experience/pack.yaml) 的 `reference_targets` 允许案例引用已发布路线、组、步骤或标准工序。引用要给出已启用的完整版本 ID 及原文证据，只允许作为终点。缺少完整 ID 时转人工核对。受保护类型仍不可抽取为新实例或通过抽取修改。决策表仍通过原工作台维护。

## 检索与引用

在已编译的示例工作区执行。前两条依赖对应的示例数据，后两条要先审核并关联自己的案例。

```sh
bin/knowledgeos search 'ATLAS中的ATLAS-M1依赖谁？' --domain experience
bin/knowledgeos agent-request --domain cost 'PCB制造工艺中的钻孔下一步使用哪个标准工序？'
bin/knowledgeos search 'ATLAS有哪些经验？' --domain experience
bin/knowledgeos search 'PM01有哪些反例？' --domain experience
```

- [检索配置](../control/retrieval.yaml) 登记问法和上下文成员路径。支持“范围中的成员”或“范围::成员”。先用 ID、自然键、名称或别名精确定位范围，再按有效期和领域筛选成员。通过组定位步骤时保留路线、组和步骤各段引用。范围或成员重名时返回候选，路径截断时停止推断。可提供带版本的 ID 消歧。路径条数和引用预算受限。
- 项目域保持原有类型边界。跨项目、组织等类型的复用问题选择 `experience`。成本域增加路线和版本化工序。路线先后表示模板拓扑，条件展开和现场实绩应另查。静态上下文检索不执行规则。
- 案例节点证据标记 `advisory_only`。经验域的 `case_review` 包含缺失字段、无逐字段来源的字段、结果标记、证据变化和人工判断提示。当前查询还检查有效反例。历史请求不把现时字段或反例状态作为历史依据。提示不能代替对文本适用条件的判断。
- 系统只按注册的查询模式执行图遍历。其他问法使用现有文字和语义检索。对“为什么这么做”应引用案例的选择原因和备选方案，缺证则列缺项。不能依据一次成功或特批自动发布规则。

## 抽取边界

规则信号按同一条款核对原文、阈值、单位、比较符和范围。省略适用范围会得到 unknown，低置信度或伪造分量会被拒绝。未登记、类型不符、缺少范围、复杂规则和草稿不能自动免审。免复核仅限单块来源中完整匹配的显式全称、单条件、已启用阈值，使用说明卡中文首选词及“所有”或“全部”。多块材料可能增加复核工作量，以免遗漏其他段落中的例外。比对不发布规则。

按契约范围生成关系清单。供应商评审不再把“单价”作为标准成本的同义词。新增规则召回率与精确率一起监测漏抽和误抽。旧七项指标配置继承规则精确率门槛，仍需用获准材料校准。

## P1 · 把实际结果回连到案例

连接器接收业务系统导出的 NDJSON。一个来源系统、对象类型、业务记录号共同确定一条结果。客服工单、采购批次、交付验收单可以各用一份映射。只在获准的目标库导入必要字段，原行会保存到持久状态库。业务系统仍负责更正和撤回，导入不会改写案例正文。当前没有连接生产库或启动定时同步。

1. 复制[映射](examples/experience/outcome.yaml)和[示例行](examples/experience/outcome.ndjson)到试验目录。把占位符改为已启用案例的完整节点 ID。业务编号用稳定字符串，不能用客户名称模糊匹配。上游只有工单号时，先用经核对的工单与案例对照表补齐 ID。分批或多次执行要分配各自的业务记录号。
2. 配置来源系统、对象名和字段路径。键可由字母、数字、点、连字符和下划线组成。时间须含时区，修订号为正整数。结果为 success、mixed、failure 或 unverified。撤回时保留身份、版本、时间及布尔撤回标志。映射中的可选字段若没有对应列，删去该映射项。
3. 可选的 `validation_input_field` 指向专家核对过的脱敏场景输入。用于规则验证时必须与相应回归测试的完整 input 一致。不得把原始工单、客户身份和现场数据复制到 Git。可选的 `run_id_field` 指向已有运行编号。关联运行时检查运行存在、输入摘要一致且结果时间不早于运行时间。撤回保留运行编号。
4. 按批次执行以下命令。相同版本重复导入会跳过，同版冲突、跨案例改绑和新版本时间倒退会拒绝。旧版本不会覆盖新结果。每行独立提交，使用隔离选项时须逐条核对 rejected。修复后可重放。业务源接入者负责保证导出授权、真实身份和字段口径。

```sh
bin/knowledgeos ingest --mapping /path/to/outcome.yaml --input /path/to/results.ndjson --isolate-errors
bin/knowledgeos experience-impact --target "<完整案例节点 ID>"
bin/knowledgeos experience-impact
```

当前案例的 Agent 证据会标记实绩、结果冲突和撤回数量。历史查询不附带现时结果。示例 CS-001 是部分成功，只用于回查和评测，不能作为成功依据晋升。

## P1 · 将经验提交独立规则审核

使用已登记的本库参与者。编写人有 template_edit 权限，审核人有 template_review 权限，发布人有 template_publish 权限。最终审核和发布必须由人员执行，审核人须独立于编写人及其负责的 Agent，个人模式也适用。单独填写审核意见，批量审批不可用。

向 `POST /v1/logic/propose` 提交 kind 为 decision_table 的提案。definition 可参考[客服合并决策表](examples/experience/support-rule.json)，base_revision 取自 `GET /v1/logic` 的 registry_fingerprint。附上 reason 和 experience 字段，后者为“完整案例节点 ID → 测试 ID”的映射，例如 `{"<成功案例>":"same","<已验证反例>":"different"}`。此入口只生成高风险 ChangeSet。审核人通过变更详情的 proposal_metadata.experience 核查案例、依赖摘要、结果版本和测试映射。

- 正例须有已审核的情境、选择、结果、成功分类、适用条件、例外和经验教训。每个生效反例须提供情境、选择、结果、失败分类，匹配失败实绩和独立排除测试。相同输入不能重复充当独立样本。正反例的完整预期输出必须不同。所有回归测试都要通过。
- 机器核对证据、版本、分类、测试输入和期望输出。专家仍需确认实际选择与输出含义相符、适用边界充分且样本有代表性。一次成功不能证明通用有效。自由文本不会自动生成或发布生产规则。
- 按现有审核、应用、验证发布流程执行。每个阶段重查依据。证据变化后重提，已写入的版本使用新版本号。通过此流程发布的决策表按版本引用。案例本身仍为参考资料。

## P1 · 查看影响和重算历史决策

`GET /v1/experience/impact?target=<节点ID>` 与命令行查询返回同类报告。省略 target 可检查全库。按当前有效关系追溯 case_about、derived_from_case、counterexample_to，列出需核查的案例、规则版本、引用的决策模型和模板及历史运行编号。history 保留各次结果修订，feedback 列出通过运行编号回传的实绩。报告按查询时的状态计算，未建立明确关系的数据无法自动推断。

当案例、反例、适用对象、证据告警或结果版本与审核快照不符，或后续运行回传非成功结果或撤回，报告标记 requires_review。系统阻止相关规则和决策模型的新记录运行，并拦截依赖模板的预演与试算。原运行、原输入和旧输出保留。重试原幂等请求可取回原结果。规则绑定依赖当前库的持久 ChangeSet 和连接器记录，迁移时应成对备份状态库与账本。单独复制 Git 文件不能迁移审核链。

向 `POST /v1/logic/replay` 提交 `{"id":"<运行编号>","compare_ref":"decision:support_merge:2.0.0"}`，可用同一决策的已发布有效版本对原输入重算。省略 compare_ref 仅按原快照复现。比较返回状态和输出变化，不覆盖旧决策，不自动重发报价或执行业务动作。未留存运行快照的历史报价无法据此还原。

## P1 · 持续评测

```sh
bin/knowledgeos evaluate-personal --suite docs/examples/experience/gold.json --reuse-predictions docs/examples/experience/predictions.json
```

[标注集](examples/experience/gold.json)与[保存的判断](examples/experience/predictions.json)分开维护。每次调整控制定义、规则或模型后，对固定材料重新采集判断并归档报告。命令在隔离库重新抽取文件，对照标注核验字段和引用。复用判断是离线评分，示例答案为手工构造，不代表线上模型表现。试题与案例 ID 必须完整且唯一对应，须同时覆盖适用与排除场景。误用率为排除场景中建议采用的比例，漏用率为适用场景中未建议采用的比例。缺少分母时返回空值。字段、引用、检索或判断不达标时命令以非零状态退出。

真实评测在获准的私有目录使用 kind 为 real 的独立标注集，保留来源、模型版本和审核记录。每份材料可填写 review_seconds、manual_seconds、十进制字符串 model_cost，费用需统一指定 currency。未完整采集的总量保持为空，报告列出样本数。应优先补充跨业务反例、过期规则和边界条件。

## 升级与复验

先保留旧程序及各库完整备份。独立库有自己的 control，升级程序不会覆盖原定义。对照本版 core 本体中新增的岗位、场地及工序资源关系、experience 本体、9 个谓词、领域包、Skill、抽取说明卡和复盘方案，再合并检索配置、成本域、抽取说明和评测门槛。使用同一版本配置重建索引，重新获取抽取契约和 Agent 请求包。回退时使用成对的程序、控制定义和知识库快照。

```sh
python -m pytest -q pytests/test_foundation_49.py pytests/test_experience_p1.py pytests/test_extraction_evaluation.py pytests/test_retrieval.py
python scripts/generate_architecture.py --check
```

[跨业务验收](../pytests/test_foundation_49.py) 使用隔离库。尚未验证真实企业材料的命中率、人工复核时间和使用成本。现场验收仍需获准的上游数据、人工标注和计量记录。
