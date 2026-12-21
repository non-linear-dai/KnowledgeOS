# KnowledgeOS 4.8.0 · 知识检索与关系路径

本版修复历史断言可见却无法引用的问题，新增按方向查找关系和按业务时点检索事实，并包含 [4.7 多知识库功能](knowledgeos-4.7.md)。控制与 API 契约保持 4.6，持久库 schema 仍为 7。旧版程序不识别新增的多库边界。

## 安装与升级

1. 新用户可下载 [v4.8.0 源码包](https://github.com/non-linear-dai/KnowledgeOS/releases/tag/v4.8.0)，按[个人版指南](knowledgeos-4.6.md)启动空白库。
2. 升级前停用所有写入方，分别备份每个库的真源、原件与配对的状态库和账本。保留旧版程序，回退时恢复同一版本的完整快照。
3. 在新源码和已激活的虚拟环境中执行 `python -m pip install -e .`。手动管理 Studio 时，在 `prototype/ontology-studio` 执行 `npm run install:ci`。核对各库的 `control/retrieval.yaml` 与自定义本体后再引入规则，同步设备需使用相同的控制定义。
4. 在每个已有工作区执行 `knowledgeos rebuild` 和 `knowledgeos verify-ledger`，再启动服务。重新获取升级前生成的 Agent 请求包与抽取契约。

## 试用

在已编译的样例库根目录试用。以下命令仅查询本库。

```bash
bin/knowledgeos search '中档伺服组件'
bin/knowledgeos search '伺服模块由谁供应？' --domain cost --type organization
bin/knowledgeos search '哪些项目依赖伺服模块的供应商？'
bin/knowledgeos search '伺服模块的单位成本是多少？' --as-of 2026-09-10T00:00:00Z
bin/knowledgeos agent-request --domain cost '2026年9月10日伺服模块的单位成本是多少？'
```

## 如何读结果

- `GET /v1/search` 与 MCP 的 `search_knowledge` 接收 `query`、`mode`、`domain`、`type` 和 `as_of`。领域限定起点、经过的实体类型、可用关系和最大深度，类型参数仅限制结果。跨库时向 `POST /v1/libraries/search` 另传原有 `scope`。全部凭证通过后逐库搜索，按分数排序，同分保留库顺序。实体身份由库和实体标识共同确定。分享摘录只支持当前、无领域的文本查找，不能拼接成跨库路径。
- `source_status.plan` 记录查询策略。每个命中的 `score` 用于比较同次检索的结果，不能当作事实置信度。`reasons` 表示标识、术语、文字、向量或路径等匹配依据。`broader_term` 表示仅匹配到上位类别，如能找到伺服模块但无法证实其档次。放宽修饰词的候选不能直接用作关系查询的起点。
- 查询供应商时，`anchor` 为产品，`steps` 为 `["-supplies"]`。负号表示逆着边查询。`path` 按遍历顺序保留原始边的方向、来源与有效期，`evidence_refs` 给出每条边的引用。Agent 只能引用自己请求包内的证据。缺少供应关系时，即使两个节点之间有 `uses`，也不会拿它回答供应商问题。
- 识别到关系意图后，起点有歧义会返回 `ambiguous_anchor` 和候选标识。起点未知、路径不存在、领域不允许、没有有效断言分别返回 `anchor_not_found`、`no_matching_path`、`path_outside_domain`、`no_effective_assertion`。同一终点保留一条路径。每步每个起点最多读取 500 条边，每层保留 100 个节点，最终最多返回 50 个节点。遇到路径截断时检查 `source_status.truncated`。
- 带时区的 `as_of` 表示业务时点。也支持问句开头的 `2026-09-10` 或 `2026年9月10日`，按 UTC 零点处理。相对时间和期间统计需调用方先明确时间口径。时态检索用当前标识、名称、别名定位对象，跳过含当前内容的全文和向量索引，按有效期读取关系。断言和上下文共用观测时间、生效时间、失效时间和替代规则。历史名称、全库历史原文搜索及跨版本身份还原不在此范围内。

## 模式与配置

| 模式 | 行为 |
|---|---|
| hybrid | 默认。综合精确身份、文字、词表和向量，识别注册的关系与事实问法。 |
| structured_first | 提高文字权重。精确命中身份后只保留精确候选。 |
| hybrid_research | 降低向量阈值，补充高匹配起点的一跳邻居。邻居标为 related。 |
| temporal_graph_first | 在路径有效期过滤之外，依据该时点的有效断言、来源等级和领域优先谓词调整排序。 |
| keyword / vector | 分别只用文字或向量，便于对照。 |

[检索规则](../control/retrieval.yaml) 管理类型内别称、修饰词及中英文问句模板。另读取业务词表中的首选词和别称。描述类问法如“哪个产品属于中端定位”会先按词表确定概念类型，再查找已索引的描述。模板用一个 `{}` 表示对象，路径由 1 到 3 个带方向的已注册关系构成。录入新问法时同步补充评测。已有独立库需将审核后的规则放入各自的 control 目录并重新加载服务。没有配置文件的库仍支持文本、词表和向量检索。此处的规则不会自动写入已有个人库或团队库。

默认离线运行，使用内置哈希向量。仅由哈希向量命中的候选需共享实际索引词或相邻汉字，减少哈希碰撞造成的误召回。可在独立环境安装 `pip install -e '.[retrieval]'`，并在启动服务前按需设置 `KNOWLEDGEOS_EMBEDDING_DIR` 或 `KNOWLEDGEOS_RERANKER_DIR`。两者均要求本机可信模型目录的绝对路径，分别对应 SentenceTransformer 和单分值 CrossEncoder。模型权重由部署者提供。服务只加载本地文件，禁用远程模型代码。向量按库在内存缓存，内容变化后重新编码。重排最多处理前 20 条非精确候选。加载或推理异常时查看 `source_status.fallback`，系统保留离线检索能力。当前仍为线性向量扫描，部署到大库前需实测内存、耗时及匹配阈值。

## 复验

在仓库根目录运行 `python scripts/evaluate_retrieval.py`。可用 `--mode structured_first` 切换模式或用 `--suite 文件路径` 提供同结构的 YAML 题集。脚本将知识源和配置复制到临时目录编译，不打开个人运行库。输出包括首位和前五命中数、路径方向、正确留空数、平均延时及失败项。任一预期不符时退出码为 1。

[样例题集](../evaluation/retrieval/seed.yaml) 针对仓库中的五个核心实体，包含 27 道有答案题和 3 道应留空题，其中 11 道要求路径。题集用于回归，命中数不能外推到真实材料。应另用未参与规则编写的业务问题和经审核的答案验证泛化效果。
