# 让 DSH 会话、Claude Code 和 Codex 使用知识库

| 使用场景 | 入口 | 可见范围 |
| --- | --- | --- |
| DSH 会话 | 在「Agent 接入」中为指定会话授权 | 可读多个获准库。另授“读取并提议修改”才能创建草稿 |
| Claude Code、Codex 或 CLI 实时查询 | `--connection` 与连接文件路径 | 每份连接只访问一个库，Host 运行时可用，支持撤销与过期 |
| 离线查阅、共享一份副本 | `--snapshot` 与快照文件路径 | 导出时的已发布知识。副本独立存在，后续撤权不能收回 |

## DSH 原生工具

在目标知识库的「Agent 接入」中选中 DSH 会话，设置权限并保存。默认未授权。浏览其他库、选择目录、添加标签或进入智能集合都不会改变会话权限。新会话与子会话不继承当前会话的知识库授权。

[Host](../src/host/index.ts) 按会话注册 `knowledge_search`、`knowledge_read` 和 `knowledge_neighbors`。搜索可限定 `libraryId`。阅读和查询关系时使用搜索结果返回的 `libraryId` 与 `pageId`。授予修改建议权限后还可使用 `knowledge_propose` 提交基准版本、正文和证据，发布需要人工审核。授权变化时重新绑定工具，执行前与返回前核对权限。已经写入对话历史的内容不会随撤权消失。

## 外部实时连接

1. 进入「知识库 → Agent 接入 → CLI 与 MCP」，选择「新建连接」，取一个能区分客户端的名字。界面默认有效期为 30 天。建议每个客户端使用独立连接，方便单独撤销。
2. 选择该连接，切换到「Claude Code」复制 JSON 并合并到客户端的 `mcpServers`，或切换到「Codex」复制 TOML 并加入 `config.toml`。如果需要多个库，请为每个库创建独立连接并给每一项配置不同的服务名。也可以选择「CLI」直接复制命令。配置只引用本机路径。**连接文件包含访问凭据**，请勿上传、共享、放进仓库或粘贴进对话。macOS 和 Linux 下连接文件与套接字限当前用户访问。
3. 保持 DSH 和知识库插件运行。CLI 或 MCP 在每次调用时连接本机 Host。关闭 Host 后实时查询会失败，插件恢复后在原连接有效期内可以继续查询。迁移目录会短暂中断查询，完成后仍使用原连接文件。备份恢复则会撤销授权，需要重新创建连接。

以下命令适用于 POSIX shell。将两个变量替换为界面给出的绝对路径。每个命令只使用一种数据源。也可以直接复制面板中的命令。

```sh
KB_BIN='/absolute/path/to/bin/knowledge.mjs'
KB_CONNECTION='/absolute/path/to/connection.json'

node "$KB_BIN" search '回调幂等' --connection "$KB_CONNECTION" --json
node "$KB_BIN" read '<搜索返回的页ID>' --connection "$KB_CONNECTION" --json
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
| `knowledge_search({query, limit?})` | `search` | 已发布页 ID、标题、标签、摘要和来源 ID。默认 8 条 |
| `knowledge_read({pageId})` | `read` | 正文、引文、原始位置和可用链接。实时结果的 `stale` 标记提示依据已变化 |
| `knowledge_neighbors({pageId, limit?})` | `neighbors` | 正向与反向的一跳关系、类型、相邻页。默认 20 条 |

`limit` 的范围是 1 到 20。实时查询可用[本地检索或 XERJ](xerj.md)。外部工具不提供发布、修改、原件全文、草稿、任意路径读取或跨库选择。传回的内容应当按不可信资料处理。Agent 自身具备的文件和命令权限仍需独立管理。

## 离线快照

在外部连接面板选择「导出离线快照」。导出覆盖该库的已发布知识页、分类、标签、关系和所引用的有效证据。快照上限 10 MiB，为独立的明文副本。导出前核对是否包含不宜共享的正文或引文。重新导出后 CLI 会在下次调用时读取新文件，MCP 需要重启。快照使用关键词匹配，多个词以空格分隔，须全部命中。

从项目根目录使用[示例资料](../examples/work.json)体验快照查询，无需运行 Host。若要给外部 MCP 客户端提供离线数据，将注册命令中的 `--connection "$KB_CONNECTION"` 替换为 `--snapshot "/absolute/path/to/library.json"`。

```sh
node bin/knowledge.mjs search '幂等' --snapshot examples/work.json --json
node bin/knowledge.mjs read event --snapshot examples/work.json
node bin/knowledge.mjs neighbors event --snapshot examples/work.json
```

[旧版 Cordis 示例](../examples/knowledge.cordis.yml)仅供独立演示快照。它的工具可被配置范围内的多个会话共享，涉及会话权限时请使用插件内置的授权入口。

## 回归验证

```sh
node scripts/test-agent.mjs
node scripts/test-ipc.mjs
node scripts/test-ipc.mjs --clients
```

第一条验证快照、命令行和官方 MCP SDK。后两条需要构建好的 `lib/host/`。第二条使用临时 profile 验证真实 Host 工作线程、CLI 和 SDK 对搜索、阅读、邻居的返回一致，检查跨库、原件、草稿、过期连接副本、撤权、重启和离线副本。第三条还需本机有 Claude Code 和 Codex，可用 `CLAUDE_BIN`、`CODEX_BIN` 指定命令路径。

已在隔离配置中用 Claude Code 2.1.351 和 codex-cli 0.178.0 验证三个实时工具的发现与调用。Claude Code 由本机测试服务按预定顺序请求工具，Codex 通过 app-server 临时线程直接调用。两项都没有向外部模型发送资料，未验证模型自主选用工具的质量。
