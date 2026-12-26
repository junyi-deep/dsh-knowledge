# DSH Knowledge · 知识库

在 DeepSeek Harness 里把原始资料整理成可审核、可追溯的 Markdown 知识页。每个库单独管理来源、权限、目录和标签。DSH 会话、Claude Code、Codex 与终端可按授权查询同一份发布结果。

[接入 Agent](docs/integration.md) · [配置 XERJ](docs/xerj.md) · [验证记录](docs/validation.md) · [版本说明](CHANGELOG.md) · [MIT](LICENSE)

## 安装

在 DSH 的「插件 → 添加插件」粘贴下方地址，核对包名 `dsh-knowledge`，安装后选择「立即启用」。可在 [Releases](https://github.com/junyi-deep/dsh-knowledge/releases) 复制固定提交的 Git 地址，以便复现安装与后续更新。

```text
https://github.com/junyi-deep/dsh-knowledge
```

实测环境为 macOS arm64，DSH Tauri 0.38.1，内核 0.3.0-rc.4。需要内核提供 Node 24+、内置 SQLite 和工作线程。插件已包含预编译客户端和宿主入口，安装器仍需联网获取包依赖。插件面板使用中文，安装清单提供中文与英文。没有自动下载 XERJ 或模型的步骤。

## 开始使用

1. 从侧栏打开「知识库」，新建一个库。先用「录入资料」粘贴一段文字，或打开「知识源」接入目录、Wiki 脚本和 Git 仓库。首次安装不扫描磁盘。
2. 在「原始资料」打开文档，选择「整理为知识页」。核对正文与引文，提交审核，采纳后才可被 Agent 检索。可在审核时添加关联，或通过「提议修改」生成下一版。恢复历史版本同样需要审核。
3. 每项内容归入一个目录，可有多个标签。点击详情里的编辑图标维护目录、摘要和手动标签。「标签管理」支持固定、重命名、别名检索和合并。保存筛选条件可得到自动更新的智能集合。
4. 列表筛选使用关键词，`⌘ K` 或 `Ctrl K` 搜索全库。可按库启用 XERJ 混合检索，断开时回退到本地检索。图谱按当前范围分页展示，每页最多 100 个节点、200 条关系。详情可查看入边、出边和关联依据。
5. 底部输入问题可查看本地摘录。需要生成答案或整理原文时，在「库设置 → 常规」启用 DSH 默认模型。问题、规则和命中的文本将交给当前模型提供商。回答可保存为草稿，请逐条核对引文。
6. 打开「Agent 接入」或会话顶栏的知识库按钮，选中会话并授予只读或读取及提议修改权限。新会话和子会话不会继承授权。外部 Agent 通过「CLI 与 MCP」创建独立连接。应用内会显示对应命令和配置。离线快照是独立副本，撤权无法收回已导出的内容。

## 知识源与计划

| 来源 | 接入方式 | 身份与更新 |
| --- | --- | --- |
| 本地 | 选择单个文件或目录，可配置包含与排除规则，默认只读 | 分离资料 ID 与路径，结合设备、文件标识和内容摘要识别移动、复制与替换。歧义和异常批量删除需人工确认 |
| Wiki | 指定可信本地脚本、解释器、参数、工作目录、超时和凭据名称 | 用上游稳定 ID 和修订号更新。支持完整快照或带游标的增量批次。脚本或解释器变化后需要重新检查 |
| Git | 提供仓库地址、分支和可选子目录，使用系统 Git | 用独立副本拉取，追踪提交和改名。不会向仓库回写。强制改写历史后请检查差异 |

在「知识源 → 定时任务」可设固定间隔、Cron、时区、重试与补跑策略。一个来源可以挂多条计划。宿主运行时由插件调度，无需打开面板。关闭宿主或停用插件会停止执行，暂停计划不会取消正在运行的任务。用「运行记录」检查失败、查看差异或重试。

支持 Markdown、文本、HTML、CSV、RST 和有文字层的 PDF。DOC/DOCX 依赖 macOS `textutil`。不包含 OCR 或解密，扫描件和受保护文档可能无法提取。手动录入与原件分开保存。上游更新会标记引用旧版本的页面，重新核验后再发布。

### Wiki 脚本约定

脚本以当前系统用户权限执行，能够读写其可访问的文件并联网。仅运行已审核脚本。凭据填写 DSH 凭据引用或环境变量名，值经 `DSH_KNOWLEDGE_TOKEN` 注入。请勿把秘密写进路径、参数、输出或 Git URL。

标准输入为一行 JSON，包含 `schemaVersion`、`sourceId`、`mode`、`cursor`。标准输出为 UTF-8 NDJSON，下面是完整快照的最小示例。

```jsonl
{"type":"begin","schemaVersion":1,"mode":"full","batchId":"run-1"}
{"type":"upsert","externalId":"wiki-17","revision":"r3","title":"发布指南","format":"markdown","content":"每批观察 20 分钟。","tags":["交付"]}
{"type":"end","complete":true,"count":1}
```

增量模式使用 `delta`，结束行提供非空 `nextCursor`。删除记录包含 `type` 为 `delete`、`externalId` 和 `revision`。只有整个批次通过检查并提交才推进游标。[协议实现](src/sync/remote.ts)与[本地测试](scripts/test-sync.mjs)包含更多示例。

## 本机数据与卸载

- 数据位于宿主 home 下的 `knowledge/<profile>/`，常见位置是 `~/.dsh/knowledge/tauri/`。SQLite 保存身份、配置、计划、审计、授权、引用与检索队列。`libraries/` 下存放版本化 Markdown、提取文本和按配置保留的原件。请通过插件编辑，直接改内部版本文件会破坏一致性。
- `clients/` 中的本地连接文件包含访问凭据。不要分享它们。连接可随时撤销，默认 30 天过期。工具权限只限制插件接口。另有系统文件或命令权限的 Agent 仍须依靠宿主和操作系统隔离。
- 在「库设置 → 备份与恢复」对整个 profile 备份。备份含 SQLite 和对应知识文本。请另行保留原始文件、脚本和凭据。恢复会在重启时校验并替换，保留恢复前数据库，停用授权、模型、来源和索引。之后重新检查来源、授权与重建 XERJ。默认数据目录与备份均未额外加密。
- 升级前备份。通过插件管理器停用或移除插件，必要时安装此前固定版本并恢复对应备份。移除库会停用来源并保留本机历史数据。卸载不负责清理外部索引、离线快照或对话记录。旧索引需由服务管理员按留存要求清理。

## 开发与测试

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
pnpm build:demo
pnpm check:dist
pnpm exec playwright install chromium
pnpm test
pnpm test:core
```

[实现设计](docs/implementation-plan.md)与[离线交互原型](prototype/index.html)保留用于对照。原型包含合成示例和内存模拟，正式插件从空库启动。桌面宿主、真实 XERJ 与外部客户端的复测命令见[验证记录](docs/validation.md)。

原创代码采用 MIT 许可证。第三方组件及许可原文见 [NOTICE](NOTICE)。
