# 接入真实模型执行抽取

`knowledgeos-extractor` 是本机 Agent 宿主。它复用编写助手的模型适配器，使用专属凭证访问本机 MCP。KnowledgeOS 内核负责解析、证据定位检查、单位规范化、身份匹配、业务约束和回放。模型无法选择工具、调用地址、凭证、提案原因或审批动作。

## 首次配置

1. 以本机负责人账号登录 Studio，在「Agent 管理」登记一个有抽取和提案权限的 Agent，签发专属凭证。需要 read、extract、propose 权限。使用实际人员账号登录，开发预览用的固定管理员凭证无法替代负责人。
2. 在仓库根目录安装项目并创建服务端配置。已有配置请直接编辑，保留原值。文件应仅允许当前用户读写。

```sh
.venv/bin/python -m pip install -e .
mkdir -p runtime
test -e runtime/assistant.env || install -m 600 docs/examples/extractor.env.example runtime/assistant.env
```

3. 在本地编辑 `runtime/assistant.env`。填入 `KNOWLEDGEOS_EXTRACTOR_TOKEN` 和模型服务的 `KNOWLEDGEOS_ASSISTANT_API_KEY`。两个值分别用于 MCP 和模型服务，禁止写入前端环境、聊天、日志或 Git。网关与编写助手共用模型服务，页面只展示模型名和是否配置。仅在允许发出原文片段时开启样本处理。配置文件由本地 shell 加载，使用可信内容。

| 设置 | OpenAI 兼容服务 | Anthropic |
|---|---|---|
| KNOWLEDGEOS_ASSISTANT_PROVIDER | openai_compatible | anthropic |
| KNOWLEDGEOS_ASSISTANT_BASE_URL | 填启用聊天补全的 API 根地址，按部署要求包含版本前缀，程序追加 /chat/completions | 留空使用内置地址，程序追加 /v1/messages |
| KNOWLEDGEOS_ASSISTANT_MODEL | 已开通的推理模型名 | 已开通的推理模型名 |
| KNOWLEDGEOS_EXTRACTOR_LIGHT_MODEL | 可选的同服务轻量模型，未填则沿用推理模型 | 同左 |
| KNOWLEDGEOS_ASSISTANT_JSON_MODE | 若部署不支持 JSON 模式可设为 false，仍须返回合法 JSON | 无需设置 |

4. 重新启动本地预览脚本 `bash scripts/preview.sh`，或按已有部署重启加载该文件的助手网关。独立启动时，确保 Studio 的 KNOWLEDGEOS_ASSISTANT_BASE_URL 指向网关，网关的 KNOWLEDGEOS_API_BASE_URL 与 MCP 指向同一个知识库。以下命令在另一个终端运行，默认 MCP 端口 8791。自检向每个不同模型发送一次合成请求，可能计费，不包含业务材料。

```sh
set -a
. runtime/assistant.env
set +a
.venv/bin/knowledgeos-extractor check
```

## 在页面上试跑

在「抽取配置 → 样本验证」选择「试用自由文本示例」，先查看本地规则结果。点击「用模型试跑当前文件」才会触发模型处理。整个文件先在本机解析，外发内容限于概念和属性定义、需补抽的标签或段落、待复核候选和纠错上下文。页面展示调用次数、重试次数、前后字段数、候选与证据位置。预演不登记来源、不写入变更单。关闭开关 `KNOWLEDGEOS_ASSISTANT_SEND_DOCUMENT_SAMPLES=false` 可禁用执行层。无模型时仍支持[本地样本验证](extraction-samples.md)。

浏览器访问助手网关时仅能只读预演。4.6 另提供[人员正式导入](knowledgeos-4.6.md)，本人核对并选取本地文件候选后由内核重新解析验收，标注模型辅助阶段，仍需逐单审核。网关核对当前登录者是该 Agent 的负责人且有提案权限，再由 Agent 使用自己的 MCP 凭证。模型请求使用 HTTPS，部署在本机回环地址时也支持 HTTP。使用前确认提供方可接收该材料。

## 作为批处理步骤运行

```sh
.venv/bin/knowledgeos-extractor extract ledger.xlsx --concept equipment
.venv/bin/knowledgeos-extractor recipe ledger.xlsx second.csv --concept equipment
.venv/bin/knowledgeos-extractor optimize --concept equipment
```

- extract 接收单个[受支持的文件](extraction-samples.md)，或带原件 URI 的 v2 source_document JSON。单个输入文件最多 5 MiB，MCP 请求最多 8 MiB。标准输出含候选、引用和运行用量，应按原材料密级处理。命令退出码 0 表示完成，2 表示配置、输入、调用或权限异常，3 表示仍需处理或本次未生成所请求的提案。
- recipe 由第一份样本起草映射，把同一组修正应用于另一份材料，校验内容哈希互异、映射一致、字段有效，并回放历史样本。只适用可复用的结构化表头和键值标签。需确保标签中不包含个人信息或实例值。
- optimize 汇总指定概念的审核反馈，复用固定边界说明并回放。没有可应用的反馈时返回现有建议，含义不明确的枚举、单位等可交给说明卡助手起草。不会擅自发布变更。

三个命令只有显式附加 `--propose '提案原因'` 才进入正式流程。实例提案需真实来源。原始文件另传 `--metadata document.json`，内容为 v2 document 对象，至少含 id、version、kind、locator、captured_at 和 origin.system，内容哈希由原件计算。使用 v2 source_document 时直接读取其中的来源。登记来源后重新预检和核对，未通过则保留来源登记但不提案。正式提交记录各轮模型、提示词摘要与实际返回的词元，费用未上报时保持未知。业务系统维护的字段转上游核对。配置变更和知识提案走独立审核，Agent 没有批准或发布动作。

## 自动处理的边界

- 规则命中且无模型任务时不调用模型。默认先分派至多 128 个异常块，每批最多 8 块。轻量模型建议未知标签映射，推理模型从同一段原文补抽并另行复核。每批最多重试两次，每次运行默认不超过 8 次调用，含复核。可设置 KNOWLEDGEOS_EXTRACTOR_MAX_CALLS 为 1 至 30。
- 只有引文唯一、概念属性已绑定、现有有效字段没有丢失或改值、增加了有效字段且语义复核通过才采用。语义复核是另一轮推理，不能替代人工审核或独立评测。未解决、预算耗尽、歧义或冲突会保留，阻止直接提案。
- 扫描件沿用本地 OCR，音视频先转写。低质量识别、跨段归属、复杂关系、图纸几何及规则信号不由此执行器自动补写。此版本没有后台轮询任务，命令可由现有作业调度器调用。企业精度与成本需在配置真实模型和[代表性评测集](extraction-evaluation.md)后测量。
