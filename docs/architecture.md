# KnowledgeOS 当前架构

基线：4.9.0 · 企业经验与上下文检索。架构复核：2026-12-27。

统一知识信封连接 Git 真源、企业来源和受治理的外部 Agent；确定性内核负责校验、编译和发布，可选模型网关支持起草和抽取试跑。各知识库独立运行，正式导入、事实确认和启用均需人员审核。离线评测只使用临时工作区。

本页由 `docs/architecture.model.json` 生成；源指纹用于检测漂移，不能替代人工架构复核。历史版本见 [architecture-v3.md](architecture-v3.md)。

## 原则

- 所有领域共用 Node + attrs + assertions + relations + logic_refs；领域包只改变行为。
- control/ 与 knowledge/ 是 Git 真源；企业运营事实经连接器摄入并保留来源，不抄回 Markdown。
- Agent 提案通过 ChangeSet 审核、应用真源和验证发布；Agent 不能批准或发布。
- index 可重建；state 与 ledger 持久、成对备份、不提交到 Git。账本由事务 outbox 在状态提交后幂等投递。
- 模型只起草；算术、单位、时态、权限和政策由确定性代码执行。引用存在不等于事实已被证明。

## 模块与实现

| 模块 | 职责 | 实现依据 |
|---|---|---|
| 知识库管理与检索 | 个人库和每个团队库、分享库各自持有真源、凭证、索引、状态与账本。请求按凭证定位，每次跨库检索先核验所选库。切换库后清空草稿并取消旧请求。 | [src/knowledge_os/libraries.py](../src/knowledge_os/libraries.py) · [prototype/ontology-studio/app/library-bar.tsx](../prototype/ontology-studio/app/library-bar.tsx) · [prototype/ontology-studio/app/workspace-session.tsx](../prototype/ontology-studio/app/workspace-session.tsx) · [docs/knowledgeos-4.7.md](../docs/knowledgeos-4.7.md) · [pytests/test_libraries.py](../pytests/test_libraries.py) |
| 企业经验 | 跨业务案例关联版本化实绩和反例。经验仅作参考，转为决策表须通过案例验证与独立专家审核。证据变化时追踪下游影响，保留历史运行。 | [control/ontology/experience.yaml](../control/ontology/experience.yaml) · [control/domains/experience/pack.yaml](../control/domains/experience/pack.yaml) · [docs/knowledgeos-4.9.md](../docs/knowledgeos-4.9.md) · [pytests/test_foundation_49.py](../pytests/test_foundation_49.py) · [src/knowledge_os/outcomes.py](../src/knowledge_os/outcomes.py) · [src/knowledge_os/experience.py](../src/knowledge_os/experience.py) · [pytests/test_experience_p1.py](../pytests/test_experience_p1.py) |
| 检索与引用 | 按领域筛选词表、身份、文字和向量候选，按业务范围、成员、方向与有效期查找路径。Agent 引用与上下文共用断言筛选规则。可选本地模型，默认离线检索。 | [src/knowledge_os/retrieval](../src/knowledge_os/retrieval) · [control/retrieval.yaml](../control/retrieval.yaml) · [src/knowledge_os/agent.py](../src/knowledge_os/agent.py) · [pytests/test_retrieval.py](../pytests/test_retrieval.py) · [docs/knowledgeos-4.8.md](../docs/knowledgeos-4.8.md) |
| 私有分享 | 目标库保存经确认的脱敏副本、来源版本与审批记录。独立人员审核后才能发布。撤回移除在线内容并保留审计。 | [src/knowledge_os/sharing.py](../src/knowledge_os/sharing.py) |
| 离线源文件同步 | 专用 Git 分支只传知识源文件和指纹清单。三方比较发现冲突时停止，兼容性校验通过后备份、预编译、重建并验账。 | [src/knowledge_os/source_sync.py](../src/knowledge_os/source_sync.py) · [src/knowledge_os/cli.py](../src/knowledge_os/cli.py) |
| Studio | 本体、规则、模板、抽取配置、实例、统一审核和 Agent 管理；个人凭证仅在页面内存中。 | [prototype/ontology-studio/app/workspace-shell.tsx](../prototype/ontology-studio/app/workspace-shell.tsx) · [prototype/ontology-studio/app/account-dialog.tsx](../prototype/ontology-studio/app/account-dialog.tsx) · [prototype/ontology-studio/app/changesets/changesets-workspace.tsx](../prototype/ontology-studio/app/changesets/changesets-workspace.tsx) · [prototype/ontology-studio/app/changesets/maintenance.tsx](../prototype/ontology-studio/app/changesets/maintenance.tsx) · [prototype/ontology-studio/app/extraction/import-panel.tsx](../prototype/ontology-studio/app/extraction/import-panel.tsx) |
| 可选编写助手网关 | knowledgeos-assistant 调用模型，转发用户身份访问公开 API 获取上下文及试运行；返回建议，不提交知识。 | [src/knowledgeos_assistant/gateway.py](../src/knowledgeos_assistant/gateway.py) · [src/knowledgeos_assistant/providers.py](../src/knowledgeos_assistant/providers.py) · [src/knowledge_os/authoring.py](../src/knowledge_os/authoring.py) · [docs/authoring-assistant.md](../docs/authoring-assistant.md) |
| 抽取 Agent 宿主 | knowledgeos-extractor 复用助手模型适配器，按需补抽标签和自由文本，执行引用检查、语义复核与纠错。显式授权的命令可提议变更。 | [src/knowledgeos_extractor/runner.py](../src/knowledgeos_extractor/runner.py) · [src/knowledgeos_extractor/client.py](../src/knowledgeos_extractor/client.py) · [src/knowledgeos_extractor/__main__.py](../src/knowledgeos_extractor/__main__.py) · [docs/extraction-agent.md](../docs/extraction-agent.md) |
| 本机 MCP 适配层 | knowledgeos-mcp 提供 HTTP/stdio、25 个工具及角色提示词；仅调用公开 API，不导入内核、不调用模型。 | [src/knowledgeos_mcp/server.py](../src/knowledgeos_mcp/server.py) · [src/knowledgeos_mcp/tools.py](../src/knowledgeos_mcp/tools.py) · [docs/agent-collaboration-mcp.md](../docs/agent-collaboration-mcp.md) |
| HTTP API 与 CLI | 认证和角色/凭证范围授权；HTTP 提案身份来自认证主体。外部 Agent、Studio 和 CLI 通过同一应用服务使用内核。 | [src/knowledge_os/api.py](../src/knowledge_os/api.py) · [src/knowledge_os/cli.py](../src/knowledge_os/cli.py) · [src/knowledge_os/service.py](../src/knowledge_os/service.py) |
| 参与者与审批 | 本地人员账号、Agent 负责人和可吊销凭证；组织模式按问责链判断独立性，个人模式支持负责人审核名下 Agent，例外自审单独记录。 | [src/knowledge_os/participants.py](../src/knowledge_os/participants.py) · [src/knowledge_os/governance.py](../src/knowledge_os/governance.py) |
| 确定性知识内核 | Registry、Compiler、语义投影、实体解析、业务规则、决策、模型、模板、检索及 C-R-L-T-P 时态上下文；所有领域共享 canonical envelope。 | [src/knowledge_os/core.py](../src/knowledge_os/core.py) · [src/knowledge_os/compiler.py](../src/knowledge_os/compiler.py) · [src/knowledge_os/models.py](../src/knowledge_os/models.py) · [src/knowledge_os/semantic_contract.py](../src/knowledge_os/semantic_contract.py) · [src/knowledge_os/business_logic.py](../src/knowledge_os/business_logic.py) · [src/knowledge_os/templates.py](../src/knowledge_os/templates.py) · [src/knowledge_os/semantic.py](../src/knowledge_os/semantic.py) |
| 抽取 v2 契约与验收 | Studio 与 Agent 可只读解析样本、生成映射并定向复检，按需复用解析并分派异常。审核反馈可生成说明卡草稿，对照历史快照并汇总运行费用。人员可核对后正式导入原件，外部 Agent 使用专属凭证登记来源。沿版本链追溯证据并生成复核任务。内核校验字段、坐标、识别质量、身份与约束，按权威策略分流，变更须经审核。 | [src/knowledge_os/extraction_v2.py](../src/knowledge_os/extraction_v2.py) · [src/knowledge_os/personal_import.py](../src/knowledge_os/personal_import.py) · [src/knowledge_os/maintenance.py](../src/knowledge_os/maintenance.py) · [src/knowledge_os/extraction_structure.py](../src/knowledge_os/extraction_structure.py) · [src/knowledge_os/extraction_runtime.py](../src/knowledge_os/extraction_runtime.py) · [src/knowledge_os/extraction_replay.py](../src/knowledge_os/extraction_replay.py) · [src/knowledge_os/extraction_samples.py](../src/knowledge_os/extraction_samples.py) · [src/knowledge_os/material_parser.py](../src/knowledge_os/material_parser.py) · [src/knowledge_os/recognize.swift](../src/knowledge_os/recognize.swift) · [prototype/ontology-studio/app/extraction/sample-panel.tsx](../prototype/ontology-studio/app/extraction/sample-panel.tsx) · [docs/extraction-samples.md](../docs/extraction-samples.md) · [src/knowledge_os/normalization.py](../src/knowledge_os/normalization.py) · [src/knowledge_os/entity_resolution.py](../src/knowledge_os/entity_resolution.py) · [src/knowledge_os/extraction_feedback.py](../src/knowledge_os/extraction_feedback.py) · [control/extraction/v2](../control/extraction/v2) · [docs/extraction-v2.md](../docs/extraction-v2.md) |
| Git 真源与企业来源 | control/ 定义契约和行为，knowledge/ 保存编写知识；企业业务系统继续维持运营事实权威，通用 NDJSON Connector 提供映射、摄入与持久重放记录。 | [control](../control) · [knowledge](../knowledge) · [connectors](../connectors) · [src/knowledge_os/connector.py](../src/knowledge_os/connector.py) |
| 三库与恢复 | knowledge.index.db 可丢弃；knowledge.state.db（schema 7）保存 ChangeSet、outbox、连接器记录、来源原件/快照、运行和参与者；knowledge.ledger.db 为追加式哈希链。个人版将真源、state 和 ledger 一起离线备份并在新目录恢复。 | [src/knowledge_os/storage.py](../src/knowledge_os/storage.py) · [src/knowledge_os/recovery.py](../src/knowledge_os/recovery.py) · [docs/knowledgeos-4.5.md](../docs/knowledgeos-4.5.md) · [docs/knowledgeos-4.6.md](../docs/knowledgeos-4.6.md) · [scripts/personal.sh](../scripts/personal.sh) · [启动KnowledgeOS个人版.command](../启动KnowledgeOS个人版.command) |
| 离线抽取评测 | 人工标注套件 + 保存的 Agent 提交 → 每案例复制 Git 基线到临时目录 → 编译/登记来源/重新预检 → 一对一匹配与八项 micro 指标 → JSON 报告和 CI 退出码。个人评测另计原件字段、引文、身份、检索名次及人工填报的时间和费用。两类评测均不调用模型或读写原 runtime。 | [src/knowledge_os/extraction_evaluation.py](../src/knowledge_os/extraction_evaluation.py) · [src/knowledge_os/personal_evaluation.py](../src/knowledge_os/personal_evaluation.py) · [pytests/test_personal.py](../pytests/test_personal.py) · [evaluation/extraction](../evaluation/extraction) · [pytests/test_extraction_evaluation.py](../pytests/test_extraction_evaluation.py) · [docs/extraction-evaluation.md](../docs/extraction-evaluation.md) · [.github/workflows/ci.yml](../.github/workflows/ci.yml) |

## 调用与数据流

- Studio → HTTP API 与 CLI：个人身份的读操作与提案
- Studio → 可选编写助手网关：模型辅助起草和样本试跑
- 可选编写助手网关 → HTTP API 与 CLI：用户身份的上下文与确定性检查
- 可选编写助手网关 → 抽取 Agent 宿主：核对负责人后只读预演
- 抽取 Agent 宿主 → 本机 MCP 适配层：Agent 专属凭证提交候选、验证和优化配置
- 本机 MCP 适配层 → HTTP API 与 CLI：Agent 本人凭证的公开 API 调用
- HTTP API 与 CLI → 知识库管理与检索：校验库与凭证并选择独立服务
- 知识库管理与检索 → 私有分享：双库授权、审核、发布与撤回
- 私有分享 → 三库与恢复：目标库持久副本与审计事件
- 离线源文件同步 → Git 真源与企业来源：单库源文件版本和冲突检测
- HTTP API 与 CLI → 参与者与审批：身份、权限与审批判定
- HTTP API 与 CLI → 确定性知识内核：统一应用服务
- 企业经验 → 检索与引用：启用案例、关联对象与反例
- 确定性知识内核 → 抽取 v2 契约与验收：抽取契约、来源登记、预检与提案
- Git 真源与企业来源 → 确定性知识内核：Git 编译和连接器摄入
- 确定性知识内核 → 三库与恢复：投影/状态事务与账本 outbox
- 离线抽取评测 → Git 真源与企业来源：仅复制 Git 基线到临时工作区
- 离线抽取评测 → 抽取 v2 契约与验收：在临时三库中重新预检，不产生线上提案

## 边界

- 多 Agent 目前只支持本机接入。任务租约、到期自动复核和公网 OAuth 尚未实现。分享库不提供匿名访问。
- 检索向量为本地确定性哈希；真实业务连接器和学习型 embedding 仍是部署扩展点。
- 离线评测仅含合成示例，按 Git 背景重放；不含生产连接器状态、关系评分、规则召回或实际模型质量承诺。
