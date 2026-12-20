# KnowledgeOS 4.6.0 发布说明与个人使用指南

2026-12-20 · [版本差异](https://github.com/non-linear-dai/KnowledgeOS/compare/v4.5.0...v4.6.0) · [路线图](../ROADMAP.md)

## 版本变化

- 个人版启动器隔离账号、工作区和端口，支持空白初始化、自动备份及跨目录恢复。
- Studio 支持从本地文件选择候选并正式提交。知识维护页集中处理待补全实例、待确认事实、证据变更和过期提醒。
- 检索支持别名、自然键和允许索引的属性。来源更新会沿连续等价的证据块追溯先前版本，提醒审核人和 Agent。
- 新增文件与检索评测命令，继续支持外部 Agent 保存输出的离线评分。

## 兼容性与升级

4.6.0 的控制与 API 契约为 4.6，持久库 schema 保持 7。适用于在同一台电脑上由人审核、自行备份并管理 Agent 的工作方式。初次使用请保留原件和独立副本。仓库样例均为合成材料，真实准确率、耗时与模型费用需要用个人认可的标准答案测量。

从 4.5 升级时，停用写入方，保留原版代码、匹配的真源和成对的 state、ledger 备份，再切换到 v4.6.0。已有 Python 环境执行 `python -m pip install -e .`，Studio 目录执行 `npm run install:ci`。在原工作区运行 `knowledgeos rebuild` 和 `knowledgeos verify-ledger`，让旧数据也能使用更新后的检索索引。新增追溯在登记新版本时生效，历史漏报不会自动补发。

需要回退时，在另一目录使用升级前的代码、真源和配套双库备份恢复，重建索引并验账。保留 4.6 工作区供核对升级后新增的资料和处理记录。不要混用不同时点的状态库和账本。

## 启动独立的个人库

在 macOS 上双击根目录的 [启动KnowledgeOS个人版.command](../启动KnowledgeOS个人版.command)，或在项目目录运行 `bash scripts/personal.sh`。需要 Python 3.10+、Node.js 22.13+ 与 npm，首次缺依赖时需要联网安装。保留终端窗口。

- 打开 [Studio](http://127.0.0.1:5273)，首次由本人设置所有者账号和密码。以后用此账号登录。个人服务不接受预览开发令牌。请在本人控制的电脑上及时完成初始化。
- [API 健康检查](http://127.0.0.1:8887/health)、[MCP 信息](http://127.0.0.1:8891/info) 和 [助手状态](http://127.0.0.1:8890/health) 仅面向本机。为每个外部 Agent 单独创建凭证，连接 `http://127.0.0.1:8891/mcp`。助手默认 demo，不调用付费模型。可选配置保存在个人目录的 `assistant.env`，它会作为本机 shell 配置加载，请只使用自己信任的内容。
- 默认根目录是项目下的 `.personal`，也可设置绝对路径 `KNOWLEDGEOS_PERSONAL_HOME`。首次只复制控制定义，排除示例决策模型，实例、连接器数据、账号和历史为空。之后原地使用自己的 workspace，不覆盖已有定义。原有开发库和预览脚本仍独立。需要带入旧库时，请先停服，用下文的完整备份和恢复流程，旧库中的演示内容也会一起带入。
- 启动会重建索引并验账，失败时查看个人目录的 logs。端口占用时不会停止其他服务。同一工作区只启动一个服务。升级前先停用旧服务，留存一份完整备份。4.5 旧命令生成的双库备份仍需配套同版真源，先按 [4.5 指南](knowledgeos-4.5.md) 恢复，再制作完整备份。

## 从原件到正式使用

1. 在[样本验证](http://127.0.0.1:5273/extraction?view=sample)选择本地文件。单文件上限 5 MiB，原件与候选合计请求上限 8 MiB。先核对解析的原文、单位、身份和异常。内置示例只用于预演。可选模型试跑需另行配置和授权。
2. 展开「正式入库」，核对提交范围，可逐项取消。填写稳定的来源名、新版本与依据，勾选同意保存原件后再提交。不同材料使用不同来源名。原件随个人库保存。同一来源同一版本不可更换内容。完全相同的重试返回原回执。取消全部候选可只登记新版本，检查删除等证据变化。登记成功后若预检失败，原件和复核提醒保留，修订后重试。
3. 在[审核](http://127.0.0.1:5273/changesets)逐张核对变更，填写审核意见，依次批准、应用更改、验证发布。应用会写入真源文件，验证发布会核对版本和内容并更新索引。请完成两步再切换工作区。高风险变更默认要求独立审核，个人模式可在「审核设置」显式允许本人自审并留下记录。Agent 不能批准或发布。
4. 在[知识维护](http://127.0.0.1:5273/changesets?view=maintenance)按类型筛选。补全队列中缺必填属性的实例还没有正式变更单。补齐后沿用来源和实例名称更新材料，匹配同一目标的补全内容发布后自动办结。已发布的草稿实例可提议启用。待确认事实可提议确认或驳回，替代已确认事实走高风险审核。以上更改都需再审核发布。
5. 在[实例浏览](http://127.0.0.1:5273/instances)核实实例状态、属性和证据。Agent 可按编号、名称、别名及允许索引的属性和描述检索。已确认且当前有效的断言才进入当前事实视图。登记更新后，系统沿连续等价的证据块向前追溯，显示受影响的实例和变更前后原文。即使中间版本没有新提案，旧版关联也参与复核。查看实体卡和 Agent 上下文的 `evidence_alerts`，有风险的值应先人工核实。
6. 来源变化、过期、缺证据、规则差异与上游异常可记录依据并办结、忽略或记录已转交。办结只关闭提醒，不改值、延长有效期或发送消息。需要更新时先提交修订。企业运营事实由权威连接器处理。外部 Agent 提交的来源由原渠道沿用文档 ID 改版。

人员上传使用 `POST /v2/extraction/import`，需 extract 和 propose 权限，重新解析文件、核验摘要、定义指纹和证据。维护列表与决定使用 `GET /v1/maintenance` 和 `POST /v1/maintenance/decide`，需 review 权限，提案另需 propose。外部 Agent 仍经 [MCP](agent-collaboration-mcp.md) 走自己的授权通道。

## 自动备份和换机恢复

每次启动已有个人库之前、正常按 Ctrl+C 停止之后，脚本在个人目录的 backups 下各保留一份快照。没有定时后台快照，也不会自动清理。异常断电时可能没有关停快照。注意磁盘空间，定期把完整目录复制到另一台设备，妥善保护其中的原件、账号、凭证记录和审计信息。本机快照与工作区在同一磁盘。备份不包括程序、Git 历史、隐藏文件、外部 URI 指向的原件或助手密钥。

在项目目录中执行下列示例，所有目标必须是尚不存在的新目录。备份前先停服务，目标机器安装兼容版本的 KnowledgeOS。

```bash
.venv/bin/knowledgeos --root "$PWD/.personal/workspace" backup-full "$HOME/KnowledgeOS-snapshot"
.venv/bin/knowledgeos --root "$HOME/KnowledgeOS-snapshot" restore-full "$HOME/KnowledgeOS-restored/workspace"
KNOWLEDGEOS_PERSONAL_HOME="$HOME/KnowledgeOS-restored" bash scripts/personal.sh
```

完整备份同时包含 knowledge、control、connectors、state、ledger 和 manifest。恢复在临时目录校验文件指纹和账本，重建可丢弃的 index，成功后整体移入目标目录。登录原账号，核对实例、待办、变更单及一处可追溯证据，再切换日常目录。旧目录留作回退，避免两套库同时写入。

## 可复现评测

```bash
.venv/bin/knowledgeos evaluate-personal --suite evaluation/extraction/personal-suite.json
```

[内置清单](../evaluation/extraction/personal-suite.json)覆盖六种合成文件格式和六条检索问题。评测复制指定根目录的真源到临时目录，使用确定性预演，不读写原运行库，不调用模型。检索针对复制的既有知识，预演候选不会自动进入检索库。正式入库、确认、更新和恢复另由 [个人验收测试](../pytests/test_personal.py) 覆盖。

真实材料放在版本库外的私有目录，清单与原件同目录。用 `--root` 指向待检索的工作区。以下为填写格式示例，其中耗时和费用只是示例值。使用实测值替换或删除相应字段，核实后再把 kind 改为 real。

```json
{
  "kind": "synthetic",
  "currency": "CNY",
  "materials": [{
    "file": "ledger.csv",
    "concept": "equipment",
    "expected": [{"key":"EQ-701","predicate":"rated_power","literal":"7.5","unit":"kW","quote":"7.5","node_id":"equipment:eq-701"}],
    "review_seconds": 30,
    "manual_seconds": 90,
    "model_cost": "0.02"
  }],
  "queries": [{"query":"伺服模块","expected_id":"product:servo-module"}],
  "top_k": 5
}
```

按文件写全目标字段，key 为原文编号，缺编号时用原文名称。字段按编号、属性、规范值字符串和单位一对一匹配。误抽为 predicted 减 correct，漏抽为 expected 减 correct。可选 quote 对照精确原文切片，node_id 检查解析目标，wrong_links 统计值正确但目标错误的次数。检索按清单顺序返回名次、首位命中和前 K 命中率。时间为每份材料的辅助复核和纯人工秒数，费用按同一币种十进制汇总，未完整上报则总额为 null。没有观测的指标也显示 null。

命令的严格回归标准要求至少一项预期字段、字段全部匹配、已标注引文与目标全部正确、已给出的检索目标均排第一。未满足返回非零退出码。真实使用另需评估代表性、人工成本和可接受的错误风险。外部模型保存输出的七项指标参见[离线抽取评测](extraction-evaluation.md)。
