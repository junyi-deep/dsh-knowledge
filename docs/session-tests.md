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

[大库与持续运行验收](session-scale.md)另行执行，包含十万份资料的热态翻页、键入反馈和同步期间切会话、撤权及空间回收的实测。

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

## 重新收录和同名重建

运行 `pnpm test:live reinclude-sync reinclude identity-access`，从隔离 DSH 主会话核对三种情形。

- `reinclude-sync` 关闭目录自动更新。手动同步开始提取 60 份附录后，从另一个窗口批量重收已排除的两份资料。运行记录应同时出现手动同步运行中、重新收录排队中。核对仅有一次接续，打开两份资料检查新版。再次排除后，移走合成目录模拟离线，提交重收并重启。两份资料应保留等待原因，目录恢复后自动收录离线期间的修改。
- `reinclude` 批量重收两份脚本资料并重启。通过合成脚本的执行记录核对，首次接入后，只有点名同步该脚本才会再执行一次。
- `identity-access` 在会话中单独选择两份资料。删除其中一份，等同步确认移除后再同名重建。核对资料库可见新版，原会话的环回模型只能检索到另一份。重新选择同名资料后，模型才收到新版正文。

## Agent Bridge 主会话（选装）

在 macOS 上按上文准备独立的 npm 版 DSH、组件目录和已构建的知识库包，另备可信的 Agent Bridge 0.5.0 本地包。只用专门的测试目录设置 `DSH_TEST_NPM` 和 `DSH_KNOWLEDGE_COMPONENTS`。该用例不加入 `pnpm test:live` 或默认 CI。

```sh
node scripts/test-session-bridge.mjs /path/to/dsh-knowledge.tgz /path/to/dsh-agent-bridge-0.5.0.tgz
```

安装公共依赖后，运行器用 macOS `sandbox-exec` 启动临时 Web 宿主。宿主只能访问本机环回网络及临时目录中的套接字，无法读取日常客户端配置或钥匙串。沙箱不可用时停止。脚本从「设置 → Agent 内核」添加合成 ACP，重启该临时宿主，在模型菜单选中 Orbit。合成 ACP 只使用 Bridge 为当前会话提供的 MCP 和本机环回模型。它不恢复历史，遇到新线程确认时选择不带历史继续。

从同一主会话上传两份含相同关键词的资料，核对模型本轮收到两份摘录。移出其中一份后应只收到保留项，清空选择后应看不到知识搜索和读取工具。此项不覆盖真实第三方内核、历史恢复或在途工具撤权。

## 会话范围与子会话

`pnpm test:live session-paged session-child` 从会话输入框发起检索，用本机环回模型接收的当轮工具结果核对读取范围。

- `session-paged` 批量选择 42 个来源，再新增一个来源，对照整库与指定来源能读取的资料。两个窗口从同一份整库授权取消不同来源，检查旧窗口的修改被拒绝。缩小后再次新增来源，核对未加载的来源和独立单份仍可读，手动资料、仅随整库授权的已取消资料、源码及后加来源均未返回。
- `session-child` 由隔离主会话通过 DSH 内置的 `subagent` 发起一次合成任务，检查子会话收到的工具列表和主会话后续检索。此用例只核对内置子会话。Agent Bridge 需要额外插件，未在此覆盖。

`pnpm test:live citation-window` 在一个窗口筛选「从未使用」并勾选资料，再从另一个窗口核对该资料的回答引用。核对原列表自动更新，按旧选择移除时会提示使用时间已变化。清除筛选后原件仍可打开。

`pnpm test:live session-sparse` 从主会话上传仅首页含文字的五页 PDF。检查读取范围标明部分可用，检索和读取都带有首页证据、1/5 覆盖率和缺页页码，并等到主会话显示环回模型的回答。设置 `DSH_TEST_SCREENSHOTS` 可保留 `session-sparse/sparse-answer.png`。

主页面出现未捕获异常时，即使回答已显示，用例仍失败。日志记录异常发生阶段、相对导航开始的毫秒数、错误类别和浏览器提供的脚本类别与行列号。浏览器没有提供位置时标记为 `unknown`。同一脚本包可能包含多个插件，仅凭包名不能判断出错的模块。异常诊断省略原始消息、网址和堆栈。

## 禁止外发与会话选择

`pnpm test:live search-flow search-related search-restrictions` 使用隔离主会话和环回服务核对以下路径。

- `search-related` 启用模型回答与重排后，从禁止外发的搜索进入关联原文、问本文、回看依据和再次提问。搜索结果取消会话授权、关联原文确认授权时，都要先说明会话另有外发范围，且没有模型请求。
- 从全部资料独立进入图谱后，首次提交概念问题让环回模型返回错误。开启本次禁止外发后，检查重试入口消失，回看证据、返回和再次提交只显示本机摘录。重新从图谱发起提问，核对原有模型授权仍有效。
- `search-flow` 验证允许外发时重试沿用原问题。环回模型收到重试后暂缓回答，在另一个窗口添加同库其他资料，再恢复响应，核对没有重复请求。禁止外发时资料换版后手动重查不调用模型。`search-restrictions` 另用环回 XERJ 核对禁止外发时搜索和独立保存正文没有外部索引请求。

## 默认模型切换与授权

`pnpm test:live model-change` 从隔离主会话切换 Flash 和 Pro，通过环回请求中的模型编号和合成资料核对问答、重排各自的收据。模型不匹配时，搜索结果可直接打开原文。切回已授权模型，在面板仍显示暂停时立即搜索、问本文，核对两次都没有模型请求。待费用提示恢复后，核对搜索和回答各产生一次请求。

在另一个窗口保持「模型与外发」打开，修改图片额度但不保存。分别确认新模型的问答、重排授权后，核对汇总状态自动更新且额度草稿仍在。重启后，两个窗口分别替换授权和关闭重排，核对无效的候选数量草稿不会阻止撤销。

另从主会话的模型设置添加自定义提供商，使用第二个本机环回地址、合成密钥和相同的 `deepseek-flash` 编号。切换后核对搜索和打开原文时两个地址均未收到模型请求。再发送普通对话，核对新地址实际收到对话且没有知识库原文。切回原提供商后，搜索和回答无需重新授权。

如需验收升级，准备一个仅保存开关的旧版插件包和版本更高的候选包。运行 `DSH_MODEL_UPGRADE=/absolute/new.tgz node scripts/test-sessions.mjs --package /absolute/old.tgz model-change`，脚本会在保存旧设置后通过 DSH 插件管理器升级，检查重新确认前没有模型请求。

## 外部连接与撤权

在 macOS 上运行 `pnpm test:live external-settings connection-call`。前者从知识库面板核对只读默认值、重启后保留的配置格式、重新配置、撤销和离线快照提示。后者需要隔离 DSH 主会话右侧栏提供内置 Bash 终端。它用面板给出的 CLI 命令和 MCP 启动参数查询合成资料，检查终端输出和面板的调用时间。仅初始化和列出工具时，面板应仍显示“尚未收到调用”。

用例在本机环回模型收到重排请求后暂缓响应，分别从面板替换连接和撤销连接。恢复响应后，原 MCP 进程的在途查询、后续查询及凭原命中读取正文都应失败，后续请求不会再次触发重排。两轮均由隔离终端运行，测试脚本只核对临时目录中的标准输出，不读取连接文件，也不启动 Claude Code 或 Codex。调用记录只能证明该连接收到调用，无法标识使用这份配置的客户端。

## 主题、布局与交互

`node scripts/test-sessions.mjs --package /path/to/candidate.tgz layout` 运行[跨设备用例](../scripts/test-live-layout.mjs)。从主会话上传合成 Markdown，核对环回模型收到的原文，再通过面板新建八个库，连同个人资料库产生九行选项。设置 `DSH_TEST_SCREENSHOTS` 可保留各宽度的截图。

| 路径                     | 检查范围                                                                                                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 会话选择器、使用权限设置 | 浅色和深色分别覆盖 320、390、740、1024、1440 px。选择器使用窗口宽度，设置使用扣除 DSH 侧栏后的面板净宽。检查横向溢出、最多八行、滚到第九行、导航和返回入口。             |
| 320 px 深色会话          | 悬停相邻操作、Tab 聚焦齿轮、Esc 关闭并恢复草稿和光标。核对 Markdown 引用、复制引用按钮位置和逐层返回焦点。                                                               |
| 缩放和触屏               | Chromium 视觉视口放大至 200% 后打开窄屏导航。另在 320 × 400 CSS 像素、两倍设备像素比的触屏上下文中单次点击会话入口和齿轮，检查相邻按钮命中区至少为 44 × 44 px 且不重叠。 |

缩放使用 Chromium 捏合缩放模拟，触屏使用 Playwright 模拟。未覆盖物理设备、桌面浏览器菜单缩放或首次使用者能否自行发现各入口。

2027-01-01 在 macOS ARM64、DSH 内核 `0.4.0-rc.1`、Playwright Chromium、隔离 Web profile 中验证 `0.10.0`。原包 `cce2b795…` 复现深色会话中的白底选择器和 320 px 引用弹窗横向溢出 80 px。修复后加测触屏，发现相邻操作仍为 32 × 32 px。基于 `4ee0fdf` 修复三项后重新构建，工作树安装包 SHA-256 为 `4abbe21f53c5a946bc716a55dfd237948cca7d8af35a500bf19d34edba51ab89`，`layout` 完整用例复测通过。

## 候选包、固定提交和重启

在 macOS 或 Linux 上从同一提交构建并提交应随 Git 安装的产物后，按上文准备宿主和组件。运行下列命令会分别打包工作树和提交归档。脚本核对文件清单、可执行位和两次打包的 SHA-256，输出位于 `.cache/candidate/`。

```sh
node scripts/package-candidate.mjs
pkg="dsh-knowledge-$(node -p 'require("./package.json").version').tgz"
(cd .cache/candidate && shasum -a 256 -c "$pkg.sha256")
node scripts/test-sessions.mjs --package ".cache/candidate/$pkg" release
node scripts/test-sessions.mjs --package ".cache/candidate/$pkg"
```

`release` 会在安装及重启后从主会话进入「知识库设置 → 高级 → 关于」，核对运行插件和内核版本，记录宿主报告的安装版本及组件版本。此项已在全量中，单独执行可提前检查。需要核对来自另一环境的归档时，运行前把 `DSH_TEST_SHA256` 设为可信构建给出的摘要。摘要不符时在安装前停止。

当候选提交已在公开仓库可读时，可用 `node scripts/test-sessions.mjs --commit "$(git rev-parse HEAD)" release` 单独验证固定 Git 安装。若已切换到索引提交，请将参数换成索引中对应版本的完整 40 位发布提交。运行器会先检查本地插件文件与该提交一致，再让独立 DSH 从固定 Git URL 安装。仅支持本地 tgz 的包装脚本不能用于这一步，请使用上文的隔离 npm DSH 环境。

[Verify plugin](../.github/workflows/verify.yml) 将同一个候选包和校验文件传给四组 macOS 会话及 Windows 专项会话。集成分支 `feat/dsh-product-ux` 和版本标签推送时还验证固定 Git 安装，并调用[六平台离线安装矩阵](../.github/workflows/components.yml)。组件只在各自的验证环境下载、核对并实装，不上传到发行页。手动单独启动组件矩阵时会在各平台本地构建测试包，请按实际摘要分别记录。

记录每次运行的提交、索引版本及目标提交、包摘要、平台和架构、宿主内核、运行插件及组件清单。使用桌面内核时另记 Tauri 外壳版本或注明未启动外壳。首轮失败与后续复测分列，未运行、跳过和中止不计入通过。构建检查、插件安装、组件准备和产品验收分别记录。
