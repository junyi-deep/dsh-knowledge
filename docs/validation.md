# 验证记录

## 0.3.0 MCP 连接权限

用隔离的本地 DSH 安装包，在真实面板新建只读和管理连接，核对 Claude Code 和 Codex 配置。使用界面给出的启动参数分别建立 MCP SDK 会话，核对三项和六项工具。验证带目录、标签和来源的新增页立即可查、已发布页修改进入待审核、界面采纳后旧版可追溯。撤销后原进程也不能继续读写。

真实 Claude Code 与 Codex 测试使用隔离配置和本地消息，分别调用查询、读取、关联、列目录、新增和提议修改，另从 Host 和独立只读连接核对持久化结果。[宿主边界测试](../scripts/test-mcp-access.mjs)还覆盖旧版连接权限、直接调用本地接口、并发重试、跨库目录、错误引文、凭据过期、重启和备份恢复。

## 0.2.0 目录迁移与 MCP

使用两个隔离知识库，从 `v0.1.0` 归档安装后写入数据、建立连接，再用同一 DSH profile 安装本地 0.2.0 包。通过真实面板切换全局目录、设置本库目录、再次更改全局并恢复跟随，另经宿主接口迁移缓存和备份。重启两次后检查版本、全文检索、引用、待审内容、授权、备份和原 CLI 与 MCP 连接。原连接只能查询原来的库。

核心测试还覆盖旧路径别名、托管原件与链接原件、恢复迁移前备份、离线库隔离、重建缺失索引、拒绝覆盖同名文件和中断后的清理。换盘与迁移中断用临时目录和迁移记录模拟，未对真实设备拔盘或断电。Claude Code 和 Codex 客户端使用隔离配置和本地响应，分别实测发现及调用三个只读工具。

## 0.1.0 基线

在 macOS arm64 上，用 DSH Tauri 0.38.1 自带的 0.3.0-rc.4 内核启动独立 Web profile。自动化另设 HOME、DSH_HOME、端口、工作区和合成凭据，从安装包加载 Host、Worker 和 Client。临时测试插件只用于观察 DSH 调用与构造授权边界场景，未打入发布包。面板测试与生命周期最后一次启动均移除观察器。

| 范围 | 实际核对 |
| --- | --- |
| 安装与生命周期 | 插件管理器安装本地归档，侧栏、主面板和会话快捷入口，停用、重启用、重启后单一面板与持久库 |
| 资料 | Markdown、PDF、DOC、DOCX、损坏文件，复制、改名、编辑、移动、版本与跨库隔离 |
| 外部来源 | 本地 HTTP Wiki 与 Node 脚本，完整与增量批次、游标回滚、变更后重新确认。临时 Git 远端、子目录、改名、删除、改写历史与离线 |
| 调度 | 未开启知识面板时实等 Cron 触发，重启复查内容、历史和暂停状态。另以受控时间测试补跑、夏令时、取消、并发合并和去重 |
| 检索 | [XERJ 与实际神经模型](xerj.md)，32 个可答问题的前五名命中数为关键词 30、纯向量 19、混合 32。另有 4 个反例，混合检索 1 个同库误匹配，未发现跨库结果。中文规则曾据此调整，结果只代表这批回归样本。测试机磁盘超过默认写保护阈值，仅临时测试实例调整该阈值 |
| 问答和审核 | 经 DSH 当前模型链路发送脱敏的合成材料，本机测试适配器通过独立 Codex 进程生成带 [1] 的答案。面板实测录入、草稿核对、采纳、驳回、原文、标签、集合和关联。核心另测旧版本冲突、恢复草稿和不匹配引文 |
| 会话 | 授权会话真实调用搜索和读取，未授权会话无工具，子会话和越权查询被拒。提议只进入审核队列。用可阻塞的协议夹具验证在途撤权与旧工具失效 |
| 外部客户端 | [CLI、SDK、Claude Code 与 Codex](integration.md) 分别发现和调用工具，核对重启、即时撤权与离线快照 |
| 密集列表 | 独立 React 与 SQLite 夹具，1 万条计划、100 万条历史各翻 30 页。一次运行翻页 p95 分别为 83.3 和 56.4 毫秒，不含 DSH 通信。1440、1024、740 像素宽的 576 像素可用区域均显示 12 条完整任务。320 和 390 像素宽改为双行 |
| 恢复 | 两个库、断开并重新打开工作线程、重复写入请求、拒绝损坏备份、完整恢复、恢复后权限和模型关闭。首版没有旧正式版本可做跨版本回退，未覆盖所有操作系统、断电和磁盘耗尽组合 |

## 复测

先执行首页构建与常规测试。宿主测试需要已安装上述 macOS 版 DSH Tauri、其命令行依赖和 Playwright Chromium。升级回归还需要本地 Git 标签 `v0.1.0`。目录检查不通过时脚本会拒绝运行。

```sh
npm pack --ignore-scripts --pack-destination /tmp
pkg=/tmp/dsh-knowledge-0.3.0.tgz
node scripts/test-live-mcp.mjs "$pkg"
node scripts/test-live-storage.mjs "$pkg"
node scripts/test-panel.mjs "$pkg"
node scripts/test-live-sync.mjs "$pkg"
node scripts/test-live-dsh.mjs "$pkg"
DSH_TEST_GENERATOR="$PWD/scripts/dsh-generator.mjs" node scripts/test-live-dsh.mjs "$pkg"
node scripts/test-ipc.mjs --clients
node scripts/test-sync.mjs --scale --ui
```

`test-live-dsh` 默认使用本机定序响应。设置生成器的测试需要已登录 Codex CLI，会消耗模型额度，仅允许合成输入。XERJ 测试须先按[引擎说明](xerj.md)准备独立二进制和模型。CI 只运行普通构建、类型检查、许可清单、离线 UI 与本地核心测试。

## 公开安装复核

[0.1.0 发布提交](https://github.com/junyi-deep/dsh-knowledge/commit/7c9e547360472cf5789bb9e1c440d013df79ef38) 在干净本地克隆中可重复构建。普通 GitHub URL 和固定提交 Git URL 在两个新建的隔离 DSH profile 上均通过安装。锁文件指向相同提交，Host、Client、Worker 和 CLI 的字节与测试版本一致。普通 URL 复测面板交互，固定 URL 复测会话权限、停用、重启用和宿主重启。

![实装 DSH 面板与合成资料](screens/installed.png)
