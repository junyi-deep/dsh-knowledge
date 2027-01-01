# 隔离 DSH 主会话验收

从 DSH 主会话进入知识库，使用真实面板、选择器和会话输入框。每个脚本独立安装本地插件包，重启场景在同一临时 profile 中继续。只使用合成资料、本机环回模型和一次性工作区。可以观察界面、模型请求、网络传输和最终文件。验收脚本不加载测试探针，不直接调用宿主操作或查询数据库。

## 运行

以下命令适用于 macOS，需安装 Git、tar、zip、OpenSSL、Node 24.22.3 以上的 24.x 和 pnpm 10.32.1。升级用例需包含 v0.8.0、v0.8.2 和 v0.9.0 的 Git 历史，候选包版本需高于 0.9.0。为临时 profile、原件和索引预留空间，全新安装建议预留 3 GiB 可用空间，XERJ 写入还需满足磁盘水位限制。

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm build
npm install --prefix .cache/dsh --no-audit --no-fund --ignore-scripts "@deepseek-ai/dsh@0.4.0-rc.1" pnpm@10.32.1
export DSH_TEST_NPM="$PWD/.cache/dsh"
export DSH_TEST_VERSION=0.4.0-rc.1
export DSH_KNOWLEDGE_COMPONENTS="$PWD/.cache/components"
export DSH_TEST_SCREENSHOTS="$PWD/.cache/shots"
node scripts/dsh-components.mjs cache "$DSH_KNOWLEDGE_COMPONENTS"
pnpm test:live --list
pnpm test:live
```

- 首次准备下载 DSH、浏览器、XERJ、语义模型和 CodeGraph。组件缓存每次准备时按发行清单重新校验。DSH 安装插件依赖仍需访问 npm。测试不会使用日常 DSH 配置或模型凭据。
- 本机已有兼容的 macOS ARM64 DSH Tauri 时，可取消 `DSH_TEST_NPM`，直接使用已安装内核。可用 `DSH_TEST_CORE`、`DSH_TEST_RUNTIME` 和 `DSH_TEST_PNPM` 指定桌面内核、运行时和 pnpm。系统安装路径见 `scripts/dsh-isolated.mjs`。
- `pnpm test:live word vision-budget components` 只跑指定场景。Windows CI 跑这三项并保留媒体解码和系统可用时的 OCR 回归。macOS CI 按文件名排序，四组并行跑完全部，例如 `pnpm test:live --shard=1/4`。同一组内串行，单项失败继续其余项目，最后按失败列表返回非零状态。
- 默认从当前构建执行 `npm pack --ignore-scripts`。可用 `--package /path/to/candidate.tgz` 指定已打包候选。保留截图时请只使用合成资料，截图按用例存放。需要额外隔离卷时，`DSH_TEST_WRAPPER` 可指定本地可执行包装脚本，依次接收测试文件、首个安装包路径，负责挂载、安装和清理，再用 `node "$test" --installed "$root"` 运行。
- `pnpm test:network` 和 `pnpm test:code` 分别聚焦组件网络和代码项目。`pnpm test:core` 还包括包兼容性与媒体回归。`pnpm test` 保留演示、快照 CLI 和 MCP 回归。旧的 `test:legacy:*` 脚本保留供维护者查阅，其中部分依赖旧版服务接口、私有存储结构或未准备组件的宿主，不能用于当前版本验收。

## 覆盖与维护

`pnpm test:live --list` 展示本次实际清单和特殊条件，无需准备宿主。新增用例放入 `scripts/test-live-<名称>.mjs` 并通过 `await runSession(...)` 启动，即可加入全量运行。需要特殊安装流程时同步更新 `scripts/test-sessions.mjs`。

| 路径             | 代表性用例与环境                                                                                                                                                                                                                                |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 核心组件         | components、component-sharing、component-offline、component-download 检查未就绪限制、目录占用与自动重试、共享、离线包、代理、证书拒绝、摘要校验及中断续传                                                                                       |
| 来源、同步与偏好 | auto-sync、preferences、script-consent、intake-recovery、upstream 使用合成目录、Git 和受控脚本                                                                                                                                                  |
| 解析与处理       | word、formats、format-recovery、ocr-recovery、media-jobs、vision-budget 覆盖正文、出处、异常文件、暂停续跑和图片额度。format-upgrade 从当前源码构建两个含测试解析器的临时包                                                                     |
| 会话范围与引用   | selected、session-coverage、session-conflict、session-retention、session-upload-race、citations 通过真实会话与环回模型核对                                                                                                                      |
| 项目与索引       | projects、project-access、rebuild-recovery、index-space 检查权限、建图、重建和清理。运行器设置 `DSH_TEST_ENGINE=1`，要求本机 XERJ 真正写入并回收索引                                                                                            |
| 生命周期与迁移   | lifecycle、versions、space、migration、transfer-sources、relocation 检查原件、回收站、空间与迁移结果                                                                                                                                            |
| 带数据升级       | release-upgrade-080 / release-upgrade-090 从 v0.8.0（`6f7843a`）和 v0.9.0（`47bfec6`）安装。检查集合清退、人工标签与摘要、会话读取、暂停计划及异常退出后重启。v0.8.0 仅导出离线 JSON 快照，v0.9.0 导出并在候选版导入 `.dshkb`。逐字节核对旧文件 |
| 其他升级         | preference-upgrade、upgrade-protection 和 project-upgrade 从 v0.8.2（`bd34213`）检查来源偏好、托管原件缺失时的升级保护和旧项目读取范围                                                                                                          |

运行器从固定提交提取已发布构建和原版清单，将旧包交给 DSH 插件管理器安装，再在同一临时 profile 中升级。project-upgrade 通过 `DSH_PROJECT_UPGRADE` 接收候选包路径，上述另外四项通过 `DSH_MIGRATION_UPGRADE` 接收。可运行 `pnpm test:live release-upgrade-080 release-upgrade-090 preference-upgrade upgrade-protection project-upgrade` 单独检查这五项。
