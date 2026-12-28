# 让 DSH 会话、Claude Code 和 Codex 使用知识库

| 使用场景 | 入口 | 可见范围 |
| --- | --- | --- |
| DSH 会话 | 在「使用权限」中为指定会话授权 | 可读多个获准库。另授“读取并提议修改”才能创建草稿 |
| Claude Code、Codex 或 CLI 实时查询 | `--connection` 与连接文件路径 | 每份连接只访问一个库。MCP 可选只读或管理知识，CLI 仅查询。Host 运行时可用，连接长期有效，可随时撤销 |
| 离线查阅、共享一份副本 | `--snapshot` 与快照文件路径 | 导出时的已发布知识。副本独立存在，后续撤权不能收回 |

## 从原文直接提问

在主会话输入框旁打开知识库，选择「添加文件并在本次会话使用」或「从库中选取」。首次确认默认仅授权这份资料。另选「按知识源选择」时，该来源后续新增的可用文档也在读取范围内。可单独撤销原文权限。知识主题权限独立保留。主会话不会自动授权子会话。选择「只加入本库」不会新增授权。

外部 MCP 的原文范围也与读写角色分开。默认只读连接与管理连接都不会获得整库原文读取权。明确选中文件或知识源后，`knowledge_search` 可返回 `kind: "doc"` 的命中、引用、版本和定位。使用该命中的 `pageId` 可通过 `knowledge_read` 回看已获准的片段。此临时标识绑定连接或会话、授权版本和资料版本。与已发布页一同公开的引文和独立授权的原文片段都可能进入客户端模型。

### 0.7.0 连续阅读

只问一个事实时，选中资料即可。查阅一整章、对照多页或追问上下文时，在选好资料或知识源后勾选 **允许按页、章节连续阅读**。例如直接问「请对比《交付手册》第三章与第 48 页的要求，分别列出出处」。此时允许模型通过多次调用读取所选范围内的全部已提取文字。图片转写和视觉解析也属于这些文字，请根据定位标签区分机器解读与原文。

- **已有授权** 升级后保留原有范围。要开启连续阅读，请在 DSH「使用权限」中编辑会话的原文范围并保存。外部 Agent 需要新建一份勾选该选项的连接并更新对应配置。只读和管理连接均可选择。
- **调整范围** 在权限选择器里增减资料或来源后，需重新确认连续阅读。按来源授权包含后续新增的资料。撤销授权停止新的读取，已写入工具历史或对话的文字仍然保留。
- **检索与引用** 同一文档一次可返回最多 3 处不同片段。检索结合本地文字、可选的 XERJ 结果和授权图谱关系排序。引用均从本地相同版本的正文截取。请核对命中的标题、版本和定位，例如「第 8 页 · 视觉解析」或「图片 1 · 文字识别」。没有提取出正文的页面无法按页回读，需先补充文字识别。

Agent 先用 `knowledge_search` 取得原文命中的 `pageId`。只有 `deepRead` 为 `true` 时，才能用以下参数扩展 `knowledge_read`。DSH 工具同时传入该条命中的 `libraryId`。MCP 和 CLI 自动使用连接绑定的库。

| 目标 | MCP / DSH 参数 | 实时 CLI 选项 |
| --- | --- | --- |
| PDF 的物理页码，从 1 起，可能与印刷页码不同 | `page: 48` | `--page 48` |
| 指定分段，从 0 起，可使用上次返回的 `previousSegment` 或 `nextSegment` | `segment: 7` | `--segment 7` |
| 在命中处或指定页、段的前后各取 0 至 3 段。0 只读当前位置 | `context: 2` | `--context 2` |
| 按 Markdown 标题、中英文章号或对应标题读到下一个同级或更高层标题 | `chapter: "第三章"` | `--chapter '第三章'` |
| 继续尚未读完的同一范围，保留原 `pageId` | `cursor: "<nextCursor>"` | `--cursor '<nextCursor>'` |

页和段二选一，可附带 `context`。章节或续读标识单独使用。章节识别依赖已提取的独立标题行，缺少标题时请改用页码或上下文。一次最多返回 8,000 个正文字符和 16 条定位引文，每条引文最多 1,000 字符。返回 `nextCursor` 表示还有内容。连续阅读以 `sources` 中的版本、位置和引文为准。原文件、路径和图像二进制内容不会经这些工具传出。文档更新、授权变更、宿主重启或临时凭据被清理后，应重新检索取得有效标识。

## DSH 原生工具

在目标知识库的「使用权限」中选中 DSH 会话，设置权限并保存。默认未授权。浏览其他库、选择目录、添加标签或进入智能集合都不会改变会话权限。新会话与子会话不继承当前会话的知识库授权。

[Host](../src/host/index.ts) 按会话注册 `knowledge_search`、`knowledge_read` 和 `knowledge_neighbors`。搜索可限定 `libraryId`。阅读和查询关系时使用搜索结果返回的 `libraryId` 与 `pageId`。授予修改建议权限后还可使用 `knowledge_propose` 提交基准版本、正文和证据，发布需要人工审核。授权变化时重新绑定工具，执行前与返回前核对权限。已经写入对话历史的内容不会随撤权消失。

### 使用 dsh-agent-bridge 的 Claude Code 内核

在 DSH 主会话按上面的步骤授权即可。Agent Bridge 按当前会话可见的工具建立临时桥接，通常无需再创建长期 MCP 连接。独立运行 Claude Code 或 Codex 时，请使用下方的外部实时连接。

- 授权后在输入框旁点知识库图标，展开内核与工具状态。已注册表示宿主提供了相应工具。Claude Code 可以先通过 `ToolSearch` 查找按需加载的 `knowledge_search`。具体名称会带上当前连接的前缀。
- 直接问业务问题，例如「支付网关的验收编号是多少？」。在输入框旁点知识库图标，选择智能、优先或按需检索。智能模式先在本机检查已授权的文档和主题，优先模式提示每轮先查，按需模式关闭预检。模型的工具审批设置不变。这里的检索模式只用于 DSH 会话，独立 MCP 客户端仍自行选择工具。
- 本地预检只用本轮用户文本和简短追问的上轮关键词，在模型请求发出前按范围匹配。只将固定的查证提示写入当前授权会话。自动匹配的出处仅在本地可见，模型实际调用工具并通过权限检查后才能拿到证据。插件区分「本机匹配」和模型检索状态。重启或撤权会清掉临时状态，模式按会话保存。
- 真实命中后，点击保存问答按钮可以主动选取本轮问答，编辑并存入待审主题。原文依据会重新检查。工具参数、推理块和其他轮次不随草稿写入。已进入聊天历史的内容仍受会话本身的保留规则约束。

## 外部实时连接

1. 进入「知识库 → 使用权限 → CLI 与 MCP」，选择「新建连接」，取一个能区分客户端的名字。默认「只读」。在需要直接新增知识时选择「管理知识」，核对库名后选择「创建管理连接」。连接不会自动到期，建议每个客户端使用独立连接，方便单独撤销。
2. 选择该连接，切换到「Claude Code」复制 JSON 并合并到客户端的 `mcpServers`，或切换到「Codex」复制 TOML 并加入 `config.toml`。新建的只读配置使用 `knowledge_<连接标识>`，管理配置使用 `knowledge_manage_<连接标识>`，后缀为去掉连字符的连接 ID 前 12 位。两者可并存。如果需要多个库，请为每个库创建独立连接并给每一项配置不同的服务名。也可以选择「CLI」直接复制命令。配置只引用本机路径。**连接文件包含访问凭据**，请勿上传、共享、放进仓库或粘贴进对话。macOS 和 Linux 下连接文件与套接字限当前用户访问。
3. 保持 DSH 和知识库插件运行。CLI 或 MCP 在每次调用时连接本机 Host。关闭 Host 或迁移目录会中断查询，恢复运行后可沿用原连接文件。恢复备份会撤销所有授权，需要重新创建连接。

**从旧版升级**时，插件保留当时仍有效的连接及原有权限，自动将其改为长期有效。已经过期的连接显示为「已失效」，可移除记录。继续使用需新建连接并更新客户端配置。已撤销的连接不会恢复。

以下命令适用于 POSIX shell。将两个变量替换为界面给出的绝对路径。每个命令只使用一种数据源。也可以直接复制面板中的命令。

```sh
KB_BIN='/absolute/path/to/bin/knowledge.mjs'
KB_CONNECTION='/absolute/path/to/connection.json'

node "$KB_BIN" search '回调幂等' --connection "$KB_CONNECTION" --json
node "$KB_BIN" read '<搜索返回的页ID>' --connection "$KB_CONNECTION" --json
node "$KB_BIN" read '<允许连续阅读的原文命中pageId>' --page 48 --context 1 --connection "$KB_CONNECTION" --json
node "$KB_BIN" neighbors '<搜索返回的页ID>' --connection "$KB_CONNECTION" --limit 5
```

选择下列客户端之一注册 [stdio MCP 服务](https://modelcontextprotocol.io/specification/latest/basic/transports)。注册命令会写入对应客户端配置，客户端所在环境应能运行兼容版本的 Node。

```sh
claude mcp add --transport stdio --scope local knowledge -- node "$KB_BIN" mcp --connection "$KB_CONNECTION"
codex mcp add knowledge -- node "$KB_BIN" mcp --connection "$KB_CONNECTION"
```

[Claude Code 的 local 作用域](https://code.claude.com/docs/en/mcp)只供当前用户在当前项目使用。[Codex 的 MCP 配置](https://developers.openai.com/codex/mcp/)默认按用户生效，需要项目范围时请使用受信任项目的配置。客户端能否看到 MCP 服务与 Host 是否允许读取知识库分别受这两层配置约束。撤销连接后，已启动的 MCP 进程和此前复制的连接文件都会失去后续访问权限。

| MCP 工具 | CLI | 返回内容 |
| --- | --- | --- |
| `knowledge_search({query, limit?})` | `search` | 已发布页和授权原文的命中、标题、定位和引文。默认 8 条 |
| `knowledge_read({pageId, ...})` | `read` | 知识主题正文、证据或获准的原文片段。可选参数见[连续阅读](#070-连续阅读) |
| `knowledge_neighbors({pageId, limit?})` | `neighbors` | 正向与反向的一跳关系、类型、相邻页。默认 20 条 |

`limit` 的范围是 1 到 20。实时查询可用[本地检索或 XERJ](xerj.md)。只读连接仅提供上表三个工具。任何外部连接均不允许指定其他库、读取本地任意路径、下载原文件或列出待审核草稿。传回的内容应当按不可信资料处理。Agent 自身具备的文件和命令权限仍需独立管理。

## 管理知识

管理连接在三个查询工具之外增加下列工具。工具列表由 DSH 根据实际授权生成，每次调用都会校验当前权限。服务名仅用于区分客户端配置，改名不会改变权限。请只将管理连接提供给可以在目标库发布新内容的 Agent。

| 工具 | 作用 |
| --- | --- |
| `knowledge_folders({query?, limit?, cursor?})` | 返回本库的 `folders`，每项含 `id`、`name`、`path` 和 `parentId`。每次 1 至 100 项，后续请求可传入 `nextCursor` |
| `knowledge_add({title, body, ...})` | 直接发布新知识主题，返回 `state: "published"`、`pageId`、`version`、`revision`。同名页不会被覆盖 |
| `knowledge_propose({pageId, baseVersion, body, requestId?})` | 将已有页的修改提交到 DSH，返回 `state: "pending"` 和 `draftId`。采纳前原文保持不变 |

例如，在 Claude Code 或 Codex 中要求“把这次复盘的结论整理成新知识主题，标签用发布流程，保存到知识库后回读核对”。Agent 可调用 `knowledge_add` 并传入以下内容。

```json
{
  "title": "发布观察窗口",
  "body": "每批发布完成后，观察 20 分钟再开始下一批。",
  "tags": ["发布流程"],
  "source": {
    "title": "发布复盘纪要",
    "text": "会议决定每批观察 20 分钟，负责人记录异常。",
    "quote": "每批观察 20 分钟"
  },
  "requestId": "release-notes-014"
}
```

只有 `title`（上限 256 字符）和 `body`（最多 100,000 字符）必填。若要归类，先用 `knowledge_folders` 取得 `folderId`，省略时归入未分类。可附 `links` 数组，每项用 `target` 指向同库已有知识主题，`type` 描述关系，`evidence` 可提供依据。标签按名称或别名匹配，未匹配的标签会自动创建。

`source` 可省略。提供时会将标题和原文保存为一份原始资料并引用，可选用 `url` 记录 HTTP 或 HTTPS 链接。插件不访问网址。引文必须来自所提供的原文，省略时取原文开头。原文由调用方提供，插件仅检查引文匹配，不核实事实。采纳记录会显示 MCP 连接名称。

修改已有页时，先用 `knowledge_read` 读取全文和 `page.version`，把版本号作为 `baseVersion`，提交完整 Markdown 正文。版本已变化时需重新核对，引用过期时需先在 DSH 复核。原有来源、关联和标签保留。MCP 不提供直接覆盖、删除、采纳、管理授权或配置知识源的工具。

同一连接内，写入重试时请复用 `requestId`。参数相同会返回首次结果并标记 `replayed: true`，同一标识对应不同内容时拒绝写入。省略标识时按工具和参数去重。如确实需要再发布一份相同内容，请指定新的标识。撤销连接不会删除已经发布的知识或已经提交的草稿。

## 离线快照

在外部连接面板选择「导出离线快照」。导出不包含待核对或撤回的页面，也不包含额外授权的原文。导出覆盖该库的其他已发布知识主题、分类、标签、关系和所引用的有效证据。快照上限 10 MiB，为独立的明文副本。导出前核对是否包含不宜共享的正文或引文。重新导出后 CLI 会在下次调用时读取新文件，MCP 需要重启。快照使用关键词匹配，多个词以空格分隔，须全部命中。

从项目根目录使用[示例资料](../examples/work.json)体验快照查询，无需运行 Host。若要给外部 MCP 客户端提供离线数据，将注册命令中的 `--connection "$KB_CONNECTION"` 替换为 `--snapshot "/absolute/path/to/library.json"`。

```sh
node bin/knowledge.mjs search '幂等' --snapshot examples/work.json --json
node bin/knowledge.mjs read event --snapshot examples/work.json
node bin/knowledge.mjs neighbors event --snapshot examples/work.json
```

[旧版 Cordis 示例](../examples/knowledge.cordis.yml)仅供独立演示快照。它的工具可被配置范围内的多个会话共享，涉及会话权限时请使用插件内置的授权入口。

## 回归验证

运行 `node scripts/test-deep-read.mjs` 可独立验证多片段排序、PDF 页码、图片定位、章节边界、跨调用续读、授权和版本失效。临时库只含合成资料。

```sh
node scripts/test-agent.mjs
node scripts/test-ipc.mjs
node scripts/test-mcp-access.mjs
node scripts/test-ipc.mjs --clients
```

第一条验证快照、命令行和官方 MCP SDK。其余三条需要构建好的 `lib/host/`。第二条使用临时 profile 验证真实 Host 工作线程、CLI 和 SDK 对搜索、阅读、邻居的返回一致，检查跨库、原件、草稿、撤权、重启和离线副本。第三条模拟数据库 v2 和 v3 升级，验证权限保留、失效连接拒绝访问，以及恢复旧版和新版备份时撤销授权。最后一条还需本机有 Claude Code 和 Codex，可用 `CLAUDE_BIN`、`CODEX_BIN` 指定命令路径。

已在隔离配置中用 Claude Code 2.1.351 和 codex-cli 0.178.0 验证三个只读工具和三个管理工具的发现与调用。Claude Code 由本机测试服务按预定顺序请求工具，Codex 通过 app-server 临时线程直接调用。两项都没有向外部模型发送资料，未验证模型自主选用工具的质量。
