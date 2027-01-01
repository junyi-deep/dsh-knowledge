# 验证记录

## 0.10.1 · 标签验证

2027-01-02 03:23（北京时间），[标签 v0.10.1 的 CI](https://github.com/junyi-deep/dsh-knowledge/actions/runs/53177634433) 经三轮执行，**12 个任务全部通过**。标签提交 `7f65b18` 相比候选提交仅更新规模记录和组件测试脚本。两次构建的插件包逐字节一致，SHA-256 均为下文的 `d1ec2627…`。从 Git 安装标签提交并重启也通过。

- [第一轮](https://github.com/junyi-deep/dsh-knowledge/actions/runs/53177634433/attempts/1)的构建检查未分配到 macOS ARM64 运行器，排队 15 分钟后取消，后续任务跳过。
- [第二轮](https://github.com/junyi-deep/dsh-knowledge/actions/runs/53177634433/attempts/2)通过 9 个任务。macOS ARM64 第 2、3 组同样因容量不足取消。[第 4 组](https://github.com/junyi-deep/dsh-knowledge/actions/runs/53177634433/job/164683631798)仅 `session-sparse` 失败。五页 PDF 的首页证据、1/5 覆盖率和缺页页码核对通过，截图已显示回答，但 02:45:20 的断言报告了 4 次未捕获的页面异常 `Unexpected identifier 'e'`。原日志缺少异常位置，根因未确认。
- 第三轮用原包和标签原脚本重跑第 2、3、[4 组](https://github.com/junyi-deep/dsh-knowledge/actions/runs/53177634433/job/164695482247)，共 71 项全部通过，含 03:09:35 通过的 `session-sparse`。合计 macOS ARM64 主会话 95/95、Windows x64 专项 3/3、组件实装 6/6。

**同包独立复测**　`session-sparse` 在 Node 26.11.1 下 6 次、24.24.0 下 2 次均通过，未复现异常。后续测试修订 `2c7c169` 增加[回答可见性检查和脱敏诊断](session-tests.md#会话范围与子会话)，记录异常阶段、相对时间、类别及浏览器提供的脚本类别和行列号。页面异常仍会使测试失败。修订未用于标签 CI，也未打入插件包。

## 0.10.1 · 候选包验证

2027-01-02，[候选 CI · d087f647](https://github.com/junyi-deep/dsh-knowledge/actions/runs/53167358051) 经两次局部重跑，**12 个任务全部通过**。构建检查和独立打包比对通过。四组 macOS ARM64 主会话共 **95/95** 项，Windows x64 专项 **3/3** 项（Word、图片额度、组件准备），另通过媒体测试。macOS、Windows、Ubuntu 24.04 的 x64 和 ARM64 共 **6/6** 个平台均通过组件准备、恢复和自制 ZIP 离线安装。

**安装与版本**　`dsh-knowledge-0.10.1.tgz` 的 SHA-256 为 `d1ec262717a32fb10d6babc18ddc4f1be20c29d5bd33d8edf6fe720f69347938`。[插件索引](https://github.com/junyi-deep/dsh-knowledge/blob/d087f647f0234de7eda4b2e79bb9553921900a3b/index.json)指向 `9f2a35a`，与 CI 提交仅差索引文件。除直接装包外，CI 从 Git 安装 `d087f647`，本机另从 Git 安装 `9f2a35a`。三种安装在重启前后均显示插件已安装并运行 `0.10.1`、DSH 内核 `0.4.0-rc.1`、XERJ `1.0.0-rc.107`、MiniLM `1110a243…`、CodeGraph `1.6.0`。固定 Git 安装单独计数，未经过插件发现页或发行页。

### 重跑与组件诊断

- [首次执行](https://github.com/junyi-deep/dsh-knowledge/actions/runs/53167358051/attempts/1)通过 9 个任务。macOS ARM64 第 2、3 组共 48 项通过，第 1、4 组因 GitHub 托管运行器容量不足未获分配而取消。[Intel Mac](https://github.com/junyi-deep/dsh-knowledge/actions/runs/53167358051/job/164641967811) 重启后等待会话搜索框 30 秒超时，同一任务的离线安装通过。日志未记录当时的组件状态，超时原因未确定。
- [第二次执行](https://github.com/junyi-deep/dsh-knowledge/actions/runs/53167358051/attempts/2)沿用原提交、原包和原脚本。[Intel Mac](https://github.com/junyi-deep/dsh-knowledge/actions/runs/53167358051/job/164656596444) 两项均通过，第 4 组通过 23 项，第 1 组再次因容量不足取消。第三次仅重跑[第 1 组](https://github.com/junyi-deep/dsh-knowledge/actions/runs/53167358051/job/164664502894)，24 项和固定 Git 安装均通过。
- **本机独立复测**　macOS ARM64 上原脚本两项均通过，未复现 Intel Mac 超时。后续[诊断脚本](../scripts/test-live-components.mjs)记录可见进度，连续 30 秒无活动或总时长达 120 秒即失败。同包重启后 3.163 秒显示搜索框，移走再放回模型并重新检测后 6.089 秒恢复搜索框，草稿保留。另一次故意不放回模型，重新检测回到需下载 86.7 MiB 的准备页，脚本按预期报错。该修订未用于上述 CI。

### 主会话与兼容性

按[隔离主会话验收说明](session-tests.md)使用临时 Web profile、合成资料和环回模型。macOS ARM64 的 95 项覆盖以下场景。

- **升级**　从 0.8.0 和 0.9.0 带数据升级、异常退出后重启、导入 0.9.0 迁移文件，以及 0.8.2 的偏好、项目读取范围和升级保护均通过。
- **模型切换**　换用另一提供商的同名模型后，搜索、打开原文均未触发模型请求。从 Pro 切回已授权的 Flash，面板仍显示暂停时立即搜索、问本文，均未发出请求。恢复费用提示后，重排和回答各请求一次。另一窗口自动更新授权状态并保留额度草稿，无效的候选数量也未阻止撤权。
- **双窗口核对引用**　多次检索后仍可按回答引用打开首次命中的原文。另一窗口的「从未使用」列表自动移除该行，按旧选择移除资料被拒，清除筛选后资料仍在。
- **外部连接**　在 DSH 内置终端按面板配置运行 CLI 和 MCP，核对搜索、读取和调用时间。仅初始化并列出工具不计为调用。在重排途中分别替换和撤销连接后，原 MCP 进程的在途查询、后续查询及凭旧命中读取均被拒，后续请求未再次触发重排。

**同包独立复测**　旧内核 `0.3.0-rc.4` 通过安装重启、会话选择和引用 **3/3** 项。在 `0.4.0-rc.1` 上先安装 0.10.0、启用问答和重排，再由插件管理器在同一临时环境升级到 0.10.1。旧授权未记录模型，重新确认前无模型请求，分别确认后恢复。另在 macOS 沙箱中以 Agent Bridge 0.5.0 和合成 ACP 验证同一会话，环回模型先收到两份摘录，移出一份后只收到保留项，清空后未收到摘录或知识搜索、读取工具。

**范围与限制**　[同包规模复核](session-scale.md#0101-候选包复核)覆盖 10 万份资料、10 万条有向关系和 52 次同步。图谱专项首屏曾显示 270 条关系，超过建议上限 200 条。未验证本版百万条运行历史、跨内核升级、Tauri 外壳、真实第三方客户端或远端模型。默认模型读取失败、保存重排设置时的瞬时网络故障、模型请求发出前一刻库序号变化，仅做静态审查。

## 0.10.0 · 第六轮候选验证

2027-01-01，[第六轮 CI](https://github.com/junyi-deep/dsh-knowledge/actions/runs/53137767274) 在复测后 **12 个任务全部通过**。macOS ARM64 四组[首次执行](https://github.com/junyi-deep/dsh-knowledge/actions/runs/53137767274/attempts/1)通过 **86/87** 项，仅离线库重连后的清理超时。使用原提交、原包和原脚本[重跑第 2 组](https://github.com/junyi-deep/dsh-knowledge/actions/runs/53137767274/job/164556120428)，**22/22** 通过，至此 87 项均有通过记录。其余三组未重跑。Windows x64 会话专项首次通过 **3/3**，独立媒体测试通过。组件准备与离线安装首次通过 **6/6** 个平台。

测试按[隔离主会话验收说明](session-tests.md)使用 npm 版 DSH 内核 `0.4.0-rc.1`、临时 Web profile、合成资料和环回模型。

**离线库清理**　[第 2 组首次运行](https://github.com/junyi-deep/dsh-knowledge/actions/runs/53137767274/job/164548758650)中，排除 130 份同步资料后移走测试目录模拟离线，另一库仍能清理已永久删除的资料。接回原目录并重启后，`offline-cleanup` 等待 30 秒，未观察到被排除的正文文件全部清退。没有记录剩余数量，后续抽查外部原件的断言未执行。

**同包独立复测**　原脚本在本机通过。为观察失败后的重试，另在隔离目录临时为合成正文建立硬链接，触发待重试状态。重连前在线库余 0 份正文，离线库余 130 份。重连、移除临时硬链接并重启后，从知识库设置入口可用开始计时，第 30 秒和第 60 秒都余 128 份，60.932 秒余 54 份，61.034 秒归零。全程未手动清理，抽查外部原件 `129.txt` 内容未变。

清理失败会[保留下一次重试时间](https://github.com/junyi-deep/dsh-knowledge/blob/f04f5ec2dff4debfd4e1f5c5bfbcb533a0ae5544/src/core/reclaim.ts#L295-L297)，间隔 60 秒，长于原测试的 30 秒等待时间。上述计数仅来自受控复测，首次 CI 的具体原因仍无法确定。[后续测试修订 aa200e4](https://github.com/junyi-deep/dsh-knowledge/commit/aa200e4d3150c73f57012555b3755f9212f24ade)只将这一项的观察时间延长到 90 秒并记录剩余数量。用同一插件包按修订脚本另测，重启后首次观察余 2 份，1.433 秒归零。插件未改动。

**安装与版本**　[提交 f04f5ec](https://github.com/junyi-deep/dsh-knowledge/commit/f04f5ec2dff4debfd4e1f5c5bfbcb533a0ae5544)的构建检查和重新打包比对通过。`dsh-knowledge-0.10.0.tgz` 的 SHA-256 为 `90d79c1d62ade681255c83325e48e1a6c221bff8a4aaad828c30d2c54efe3639`。[插件索引](https://github.com/junyi-deep/dsh-knowledge/blob/f04f5ec2dff4debfd4e1f5c5bfbcb533a0ae5544/index.json)指向第四轮提交 `406283a`，两者仅测试、文档和索引不同，插件包逐字节一致。macOS 直接安装本轮包和固定 Git 提交 `f04f5ec`，重启前后「关于」均显示插件已安装并运行 `0.10.0`、内核 `0.4.0-rc.1`、XERJ `1.0.0-rc.107`、MiniLM `1110a243…`、CodeGraph `1.6.0`。固定 Git 安装单独计数。本轮 CI 未经插件发现页或发行页安装。

**实测范围**　长文阅读和 200% 缩放检查在本轮首次执行时均通过。0.8.0 和 0.9.0 带数据升级、异常退出后重启、0.9.0 迁移文件导入及 0.8.2 专项均通过。Windows 只跑 Word、图片额度和组件准备三项主会话用例。macOS、Windows、Ubuntu 24.04 各自的 x64 与 ARM64 均验证组件准备、恢复与自用 ZIP 离线安装。全量主会话只在 macOS ARM64 上运行。未覆盖 Tauri 外壳、DSH 0.3 实机、跨内核升级、独立 CLI 和 MCP 客户端或真实远端模型。另见[同包大库实测](session-scale.md#0100-候选包独立复测)和[组件再分发限制](component-review.md)。

## 0.10.0 · 第五轮候选验证

[第五轮 CI · 431c3ce](https://github.com/junyi-deep/dsh-knowledge/actions/runs/53135759256)（2027-01-01）在 macOS ARM64 上通过 **86/87** 项主会话测试，唯一失败是 200% 缩放时的导航检查。Windows x64 三项主会话专项和独立媒体测试均通过。macOS、Windows 和 Ubuntu 24.04 的 x64、ARM64 共六个平台均通过组件准备与恢复、自用 ZIP 离线安装。沿用下文第四轮的隔离环境和实测范围。

- **安装与索引**　构建检查通过。候选包 `dsh-knowledge-0.10.0.tgz` 的 SHA-256 为 `90d79c1d62ade681255c83325e48e1a6c221bff8a4aaad828c30d2c54efe3639`，与第四轮包逐字节一致。[第五轮提交的索引](https://github.com/junyi-deep/dsh-knowledge/blob/431c3ce48838bff3efa956d3f1f8aef543e76b50/index.json)将 0.10.0 指向第四轮提交 `406283a`。两次提交之间只改了测试、文档和索引。CI 分别安装本地包和本轮固定 Git 提交 `431c3ce`，安装和重启后均显示已安装、运行插件 `0.10.0` 和内核 `0.4.0-rc.1`。未通过插件发现页或发行页安装。
- **通过范围**　`reader` 通过长文粘贴、逐字核对、标题跳转、文内查找和重启恢复。0.8.0、0.8.2、0.9.0 的升级回归均通过。[大库专项](session-scale.md#0100-候选包独立复测)沿用同一安装包的第四轮实测，未计入 87 项。
- **缩放失败**　[layout 日志](https://github.com/junyi-deep/dsh-knowledge/actions/runs/53135759256/job/164542552861)显示，深浅主题和五种宽度的选择器及设置检查通过。切换至 320 × 680 窗口并模拟 200% 捏合缩放时，导航按钮未完全落在可见区域。后续打开导航和模拟触屏操作未执行。
- **独立复测**　本机按原条件逐帧观察 24 次，其中 8 次首次测量时宿主侧栏仍占 280 px，面板仅宽 40 px，导航按钮横坐标为 286～318 px。下一帧面板恢复到 320 px，按钮移至 6～38 px。[测试修订 a5190b9](https://github.com/junyi-deep/dsh-knowledge/commit/a5190b962848d698486c9bc982fbb340de8041a5)在缩放前等待面板达到 320 px 并检查按钮位置，保留原缩放断言。使用同一插件包，开启与关闭截图各跑一次完整布局用例，均通过。两次复测单列，未改写第五轮 CI 结果。

## 0.10.0 · 第三、四轮候选验证

2027-01-01，按[隔离主会话验收说明](session-tests.md)使用 npm 版 DSH 内核 `0.4.0-rc.1`、临时 Web profile、合成资料和本机环回模型。两轮均未启动 Tauri 外壳。**两轮 CI 都只有 `reader` 超时，本机独立复测通过。** 表中只计各轮首次执行的通过数。

| 运行与提交                                                                               | macOS ARM64 主会话 | Windows x64 专项 | 组件实装 | 插件包 SHA-256                                                     |
| ---------------------------------------------------------------------------------------- | ------------------ | ---------------- | -------- | ------------------------------------------------------------------ |
| [第三轮 · a9d81ad](https://github.com/junyi-deep/dsh-knowledge/actions/runs/53130247596) | 86/87              | 3/3              | 6/6      | `597c776dc1fc26735eaf2cb599c12fce1fc4587ef108fdda6a9d540447f680f5` |
| [第四轮 · 406283a](https://github.com/junyi-deep/dsh-knowledge/actions/runs/53132579096) | 86/87              | 3/3              | 6/6      | `90d79c1d62ade681255c83325e48e1a6c221bff8a4aaad828c30d2c54efe3639` |

**安装与版本**　两轮构建检查均通过。从各自提交重新打包的摘要与当轮构建一致。macOS 每轮分四组安装当轮的 `dsh-knowledge-0.10.0.tgz`，固定 Git 提交安装另行验证。安装和重启后「关于」均显示已安装及运行插件 `0.10.0`、XERJ `1.0.0-rc.107`、MiniLM `1110a243…`、CodeGraph `1.6.0`。

两个候选提交中的插件索引都指向 0.9.0。[后续索引提交 8077b3b](https://github.com/junyi-deep/dsh-knowledge/blob/8077b3b35b9bbaa37e52a69d9d1ed341a43ae14c/index.json)新增了 0.10.0，目标为[第四轮提交 406283a](https://github.com/junyi-deep/dsh-knowledge/commit/406283a4560017fc50781409feec77c75403ac62)。[提交 431c3ce](https://github.com/junyi-deep/dsh-knowledge/commit/431c3ce48838bff3efa956d3f1f8aef543e76b50)沿用该索引。与第四轮相比，只有测试、文档和索引发生变化，插件文件一致。第三、四轮 CI 直接安装候选包和指定提交，未验证通过发现页查找与安装或从发行页下载。

### 主会话与组件

- **第三轮**　第二轮未通过的 `format-recovery` 和 `component-download` 均通过。新增四项均通过，覆盖停止批量添加、跨页全选后排除新增计划、禁止外发与检索筛选、多次检索后保留已标注引用。唯一失败为 [reader](https://github.com/junyi-deep/dsh-knowledge/actions/runs/53130247596/job/164525420693)。向「正文」填入含 700 个台站小节的 Markdown 时超过 12 秒，尚未保存或打开阅读器。
- **第四轮**　四组执行相同的 87 个用例，仍只有 [reader](https://github.com/junyi-deep/dsh-knowledge/actions/runs/53132579096/job/164535889787) 在相同的长文录入步骤超时。两轮均通过从 0.8.0、0.9.0 带数据升级及异常退出后重启，0.9.0 迁移文件导入，以及 0.8.2 的偏好、项目权限和升级保护回归。
- **阅读器独立复测**　第三轮原包在本机按原脚本通过。随后[改用浏览器粘贴](https://github.com/junyi-deep/dsh-knowledge/blob/19914e842f683ca285a0d5324fcefdc8a8bf5d48/scripts/test-live-reader.mjs#L20-L26)同一篇长文，逐字核对输入后再保存。第三、四轮原包均在隔离环境中验证了标题跳转、文内查找和重启后恢复阅读位置与布局。两轮 CI 均用原脚本。
- **平台范围**　Windows x64 会话专项仅测 Word、图片额度和组件准备，另行执行的媒体测试两轮均通过。[六平台矩阵](../.github/workflows/components.yml)分别在 macOS、Windows 和 Ubuntu 24.04 的 x64 与 ARM64 上验证组件准备与恢复，以及自制 `components-v2` ZIP 的离线安装。首次安装插件仍需获取 npm 依赖，离线 ZIP 不含这些依赖。第三方组件的[再分发核对](component-review.md)仍未完成。
- **未覆盖**　没有在 Windows、Linux 或 Intel Mac 运行全部主会话用例。未验证 DSH 0.3 内核、跨内核升级、独立 CLI 与 MCP 客户端或真实远端模型。

### 大库与持续运行复核

[第三轮包](session-scale.md#0100-rc3-候选包复核)在 Apple M1、16 GiB、macOS ARM64 上两次未达标。首次资料翻页 p95 为 744 ms，复测计划筛选 p95 为 501 ms，等待图谱末句关系证据超时。另行完成 52 次同步，6 次在途重复点击未新增执行。

调整资料状态统计、图谱查询和计划筛选后，用[第四轮 CI 下载包](session-scale.md#0100-候选包独立复测)导入 10 万份资料、2 万个标签、2 千个来源和 1 万条计划用时 71.28 秒，开库后首屏 50 行就绪用时 1.90 秒。每项热态采样 30 次，资料、标签、来源、计划翻页 p95 分别为 97、99、127、143 ms，计划筛选 207 ms，键入反馈 50 ms。图谱首尾关系证据可读，后台仍在索引。

[修正后的持续运行检查](session-scale.md#rc3-后本地修正包)用第四轮同提交的本地包完成 52 次同步，6 次在途重复点击均未新增执行。该包与 CI 下载包的压缩文件摘要不同，解压后的 17 个文件逐项一致。修正后测试时整机负载较低，未验证高负载下的稳定性、百万条运行记录、10 万条实际图谱关系、全量索引耗时或多日资源变化。

## 0.10.0 · 前两轮候选验证

2027-01-01，前两轮 CI **均有失败**。两个候选提交的[插件索引](https://github.com/junyi-deep/dsh-knowledge/blob/af80d50d86f0b796acbfd7b8bfc32e5faf96f06a/index.json)都指向 `0.9.0`（`47bfec6`）。下表按各自的测试清单统计通过数，未验证从索引安装 0.10.0。

| 运行与提交                                                                               | macOS ARM64 主会话 | Windows x64 专项 | 组件实装 | 插件包 SHA-256                                                     |
| ---------------------------------------------------------------------------------------- | ------------------ | ---------------- | -------- | ------------------------------------------------------------------ |
| [首轮 · 4ee0fdf](https://github.com/junyi-deep/dsh-knowledge/actions/runs/53125869603)   | 74/82              | 2/3              | 1/6      | `74ecc460f2ac1fedda24838da6911169e16449cae3107cce7a5c4c5547c78ccb` |
| [第二轮 · af80d50](https://github.com/junyi-deep/dsh-knowledge/actions/runs/53128220895) | 81/83              | 3/3              | 4/6      | `5c58ed533ff57c6e260edbd43f41a9676f2acbf63357a6d72ebff3f9bda3f24f` |

**构建与安装**　两轮类型检查、构建和常规测试通过，从各自提交重新打包的摘要与当轮构建一致。每轮各平台复用同一个 `dsh-knowledge-0.10.0.tgz`。macOS 另从固定 Git 提交安装并重启，两轮「关于」均显示已安装及运行插件 `0.10.0`、DSH 内核 `0.4.0-rc.1`、XERJ `1.0.0-rc.107`、MiniLM `1110a243…`、CodeGraph `1.6.0`。固定提交安装、Windows 媒体测试和组件矩阵单独统计。

### 主会话与升级

按[主会话验收说明](session-tests.md)使用 npm 版 DSH、临时 Web profile、合成资料和环回模型，未启动 Tauri 外壳。Windows 专项限于 `word`、`vision-budget`、`components`，另行执行的媒体测试两轮均通过。

- **首轮**　macOS 有 8 项失败。`index-space` 等待隐藏的索引状态，`session-range` 未恢复滚动位置，`transfer-sources` 未找到标签，`offline-cleanup` 未确认目录迁移。`format-recovery`、`versions`、`more-formats`、`word` 在等待或点击资料时超时。Windows 的 `word` 同样被已打开的阅读器挡住。
- **第二轮**　首轮 8 个失败项中 7 项复测通过。`format-recovery` 再次超时，阅读器挡住了打开 HTML 的按钮。新增失败为 `component-download`，重试时首个请求未匹配脚本预期的镜像路径，后续代理切换和断点续传未在此项中跑完。Windows 三项均通过。
- **连续操作**　两轮均验证首次添加时取消不留空库，同类来源复用偏好，跨页同步不额外运行脚本。逐字输入下一条搜索词后打开上次命中，返回时草稿仍在。另一个窗口撤权后，过期选择未生效，草稿保留且未发送。连续改选后立即发送，环回模型仅收到最后选中的资料，未重复发送。
- **交互回归**　两轮都通过了 0.9.0 曾经失败的两条路径，分别为取消归档后标记过期、查看引用后按两次 Esc 再发送。第二轮新增的[布局测试](session-tests.md#主题布局与交互)通过，覆盖选择器和使用权限页的五种宽度、深浅主题，另测键盘、200% 捏合缩放和模拟触屏。未验证物理触屏或首次使用者能否自行找到入口。
- **带数据升级**　两轮均通过从 [0.8.0 和 0.9.0 升级](../scripts/fixtures/release-upgrade.mjs)及异常退出后重启。原集合入口消失，人工标签与摘要、会话读取范围和暂停计划保留。外部原件和旧导出文件内容不变。0.8.0 仅导出 JSON 快照，0.9.0 的 `.dshkb` 在候选版中重新导入并核对副本。两轮还通过了 0.8.2 的偏好、项目权限及升级保护三项。

### 六平台组件实装

[组件矩阵](../.github/workflows/components.yml)在每个平台分别执行准备与恢复（`components`）和离线安装（`component-offline`）。仅两项均通过才计入表中。

- **首轮 components-v1**　macOS ARM64 两项通过。macOS x64 离线安装通过，等待权限或占用提示超时。Ubuntu 24.04 两种架构均无法启动 XERJ。Windows 两种架构的准备与恢复通过，离线用例在等待平台不匹配提示时超时，未走到正确包安装。
- **第二轮 components-v2**　Linux 改用上游静态 musl 构建后，Ubuntu 24.04 与 macOS 的 x64、ARM64 均通过两项。Windows 两种架构的准备与恢复通过，但系统 tar 在含中文的路径下创建 ZIP 失败，未验证正确包安装。

组件测试使用各平台自行生成的 ZIP。插件安装依赖仍需联网。[组件来源核对](component-review.md)列有再分发所缺的许可与构建证据，本轮未发布第三方组件包。

### 大库与持续运行

[本机专项](session-scale.md)使用开发提交 `e238664`（版本字段 0.9.0），与上表两个包分开。Apple M1、16 GiB、macOS ARM64 上，早期测量曾遇到导入超时、标签翻页重复和列表延迟超标。修复后导入 10 万份资料、2 万个标签、2 千个来源和 1 万条计划用时 91.8 秒，开库后首屏就绪用时 2.07 秒。各取 30 个热态样本，资料、标签、来源、计划翻页 p95 依次为 193、118、196、202 ms，计划筛选 324 ms，键入反馈 47 ms。热态列表与筛选均达到 500 ms 目标，键入反馈达到 100 ms 目标。

另一个小库完成 52 次同步，6 次在途重复触发未增加执行次数。空闲 15 秒后暂存文件为零，目录较首次接入后净增 4440 KiB。未覆盖百万条运行记录、10 万条已提取关系、全量索引完成耗时、长期资源变化或真实远程模型推理。

## 0.9.0 · 隔离 DSH 主会话验收

2027-01-01 在 macOS ARM64 的 DSH Tauri 内核 `0.4.0-rc.1` 上，按[主会话验收说明](session-tests.md)分两组运行，每组 26 项。**首轮通过 50 项，另 2 项独立复测通过。** 本地指定 `dsh-knowledge-0.9.0.tgz`，SHA-256 为 `a9b1a2fb6aa7a946096c695bdfb1e217fb56dce693ffeef3ac1c4904071a305b`。从提交 `805ab2d` 的独立工作树重新构建、打包，归档逐字节一致。

首轮 `lifecycle` 在取消归档后等待「标记过期」菜单项时超时。`session-coverage` 在查看引用后连续两次按 Escape，会话知识库弹窗仍打开，等待发送按钮时超时。两项都用原脚本和同一安装包在新环境中复测通过。

每项使用独立的临时 HOME、Web profile 和 APFS 卷，经插件管理器安装，从真实会话进入知识库。使用合成资料和本机环回模型，检查界面、模型收到的内容、网络请求及最终文件，未读取数据库或调用插件内部操作。安装依赖时有三次 npm 请求连接中断，pnpm 自动重试成功。

- **构建与安装包**　`pnpm typecheck`、`pnpm build`、`pnpm build:demo` 和 `pnpm check:dist` 通过，生成文件与提交一致。`npm pack --ignore-scripts` 生成的归档共 17 个文件，含解析工作线程，仅 CLI 入口可执行。
- **组件与检索**　验证组件缺失、安装中断与恢复、证书和摘要检查、离线安装及重启后保留选择器草稿。收回测试目录写权限时，知识库保持关闭，界面说明失败步骤和重试状态，恢复权限后自动启用。使用 XERJ `1.0.0-rc.107`、MiniLM 和 CodeGraph `1.6.0` 检查项目建图、语义索引写入、重建切换和移除后释放空间。两个库共用 XERJ 时，停用一个库的语义检索后，另一个库的索引仍保留。关闭最后一个库的语义检索后，新库仍能立即建立索引。所有库都关闭语义检索后，索引和服务临时配置均已清理。
- **接入与恢复**　覆盖首次添加、同类来源复用偏好、自动同步、手动暂停、脚本审批、原件接收中断、格式解析、OCR 与图片调用额度。验证新版不可用时仍可读取已有内容，以及上游删除、托管资料恢复与 CHM 托管原件的导出、导入。
- **会话与交互**　验证仅参考所选、并发撤权、历史引用和上传期间其他会话开启共享时的读取范围。用五页中只有一页可读的 PDF 检查部分可用提示。桌面和窄屏均验证「保存当前筛选为集合」气泡显示时仍可点击「添加资料」，另测键盘聚焦和触屏操作。
- **升级**　从已发布的 `0.8.2` 升级至本版，分别检查偏好、代码项目和升级保护。`project-upgrade` 为旧版单独提供经校验的 CodeGraph，避免依赖开发机的全局安装。`format-upgrade` 使用同一源码加测试解析器生成两个临时版本，核对升级后出处更新。

**持续集成**　[GitHub Actions 第 36 次运行](https://github.com/junyi-deep/dsh-knowledge/actions/runs/53039864756)使用 npm 版 DSH `0.4.0-rc.1`。已确认通过的任务包括 macOS 构建与常规检查、macOS 主会话第 1、2 组，以及 Windows 的 `word`、`vision-budget`、`components` 三项主会话测试和单独的媒体测试。上述 52 项结果来自本机。

**上次验证**　[第 35 次运行](https://github.com/junyi-deep/dsh-knowledge/actions/runs/53036500350)对应提交 `28b6b4b`（本地包 SHA-256 以 `d82fc616` 开头）。此前 Windows 曾遇到组件启用权限问题。第 35 次运行中 Windows 通过上述三项主会话测试和媒体测试，验证了目标目录被占用时显示原因、保持限制，解除占用后自动恢复。macOS 构建与常规检查通过，主会话任务未全部通过。

**早期候选包**　修订前的包（SHA-256 以 `46efdbb8` 开头）曾在本机通过当时的 52 项，随后补充了上述权限、气泡和升级回归。另在 macOS ARM64 使用官方 npm DSH `0.3.0-rc.4` 和 Node.js `24.24.0`，用修复提示气泡前的候选包（源码 `f264962`）通过 `components`、`selected`、`markdown` 三项。0.3 系列的结果仅针对该候选包和这三条路径。

**未覆盖范围**　本轮主会话验收未覆盖 Windows 全量、Linux、跨内核升级、真实远端模型或独立 CLI 和 MCP 客户端。六种平台的组件发行清单已核对上游归档元数据，只有 macOS ARM64 实测离线安装。第三方二进制再分发审核尚未完成，本版仅提供插件和校验文件，离线组件可按[组件准备说明](components.md)自行取得。

## 0.8.2 · 代码高亮、图片处理与知识来源

在 Windows x64 上使用安装到 DSH Tauri 的插件、临时知识库和合成资料验证。图片识别使用本机 OCR，视觉模型使用模拟响应。

- 用 Edge 加载已安装的客户端和宿主，临时来源同步后查询 TypeScript 函数名，核对文档和源码命中、语法颜色、行号和原文定位。[搜索界面测试](../scripts/test-search-ui.mjs)另覆盖跨语法标记的查询、重试、窄窗口、跨页查找、选行复制和取消额度上限。
- 用 DSH Tauri 运行时执行[图片处理测试](../scripts/test-processing.mjs)，33 页扫描 PDF 分两批完成本机 OCR。额度用尽后调整为不限次数，手动继续时只处理剩余页面。[来源测试](../scripts/test-source-media.mjs)覆盖本地与 Git 来源的嵌套忽略规则、构建目录过滤、待识别图片重试和 Git 提交号。
- [实时连接测试](../scripts/test-ipc.mjs)通过 CLI 和 MCP SDK 查询并阅读手动资料，验证 Windows 命名管道、跨库拒绝与撤权。[授权范围测试](../scripts/test-scope.mjs)核对来源名称、相对路径和离线快照。

## 0.8.1 · Windows 组件安装、索引与大文件

在 Windows x64、DSH Tauri 打包内核 `0.4.0-rc.1` 上验证。桌面端使用本地安装包，检索和导入使用隔离的测试库与合成资料。

- 在桌面端切换 XERJ 和 CodeGraph 设置页，重新启用插件后仍能识别两个已安装组件。用模拟下载进度测试安装期间切页，返回后进度继续更新，每个组件只发起一次安装。
- 实际运行 XERJ `1.0.0-rc.107` 和 MiniLM。重建时观察到已索引 0、排队 18，日志记录了连接、写入 36 个分块、校验和切换。完成后已索引 18、排队 0，检索命中目标资料。使用 CodeGraph `1.6.0` 验证建图、调用关系和增量更新。
- [导入回归](../scripts/test-imports.mjs)检查超过 400 万字符的 Markdown、跨段 Unicode 字符、原行号、末尾检索和重复导入。[同步回归](../scripts/test-sync.mjs)覆盖 Git 文件移动、删除和跨盘存储。

## 0.8.0 · DSH 0.4 兼容与跨内核升级

在 macOS arm64 使用 DSH Tauri 的打包内核和临时 Web profile。测试使用合成资料、隔离的 HOME 与本机模型响应服务。每次直接运行待测内核，启动前检查版本和 DSH 的兼容性判断。0.4 系列的实机目标为 `0.4.0-rc.1`，其他补丁版本只核对兼容范围。

- [原生会话](../scripts/test-live-dsh.mjs)在 0.3.0-rc.4 和 0.4.0-rc.1 均验证工具调用、授权会话命中、未授权会话与子代理隔离、请求中撤权、停用再启用和重启。0.4 的插件开关位于已安装插件的详情页。
- [跨内核升级](../scripts/test-live-storage.mjs)先在 0.3.0-rc.4 安装正式版 0.7.0，再用同一份配置和资料切到 0.4.0-rc.1 安装 0.8.0。检查 142 份资料、其中 19 份提取失败的记录、123 份可用资料的图谱，以及标签、来源、旧权限、备份与迁移。外置目录离线时不会在空挂载点另建库。重连、继承全局目录和两次重启后，CLI 与 MCP 仍可按范围读取。
- [授权界面](../scripts/test-live-grants.mjs)与[检索设置](../scripts/test-live-retrieval.mjs)覆盖多库选择、来源搜索、标签授权、草稿、撤权、窄屏提示、参数保存和还原。检索「灰度 发布 回滚 预案」时，宽松返回 3 条，均衡过滤了只含「灰度」的设计文档，严格仅保留同时包含回滚预案的检查清单。
- [独立 MCP](../scripts/test-live-mcp.mjs)在 0.4.0-rc.1 内核用正式包验证只读与管理连接、写入去重、来源和标签范围、按章节读取、CLI 引用、即时撤权与跨客户端隔离。
- [版本边界](../scripts/test-dsh-compatibility.mjs)分别检查内核声明与工具依赖，接受约定的 0.3 和 0.4 范围，拒绝 0.4 早期 alpha 及 0.5 预发布。下载测试模拟低空间与正常空间，实际安装器保留磁盘保护。

在装有 DSH Tauri 的 Mac 上，`DSH_TEST_CORE` 指向目标的 `core.asar`，`DSH_TEST_VERSION` 用来防止误测其他版本。跨内核升级还需指定 `DSH_TEST_LEGACY_CORE`。仅在隔离测试中使用这些变量。

```sh
export DSH_TEST_CORE=/path/to/0.4.0-rc.1/core.asar
export DSH_TEST_VERSION=0.4.0-rc.1
export DSH_TEST_LEGACY_CORE=/path/to/0.3.0-rc.4/core.asar
node scripts/test-live-dsh.mjs ./dsh-knowledge-0.8.0.tgz
node scripts/test-live-storage.mjs ./dsh-knowledge-0.8.0.tgz 0.7.0
```

## 0.8.0-dev.1 · 同一来源的文档与代码

macOS ARM64，隔离 DSH Tauri 内核 0.3.0-rc.4。以下测试只使用合成仓库和临时 profile。每个脚本的打包测试可将本地插件 tgz 路径作为首个参数。

- [端到端](../scripts/test-live-codegraph.mjs)实际安装 CodeGraph 1.6.0 和托管 XERJ，验证纯文档 2 份、纯源码 4 份、混合 1 份文档与 4 份源码。问题「订单取消后如何释放库存」在本地和开启神经索引时均命中说明文档及两个英文函数。另测调用者、登录令牌、删除、改名、换分支、不变文件复用、新出现源码的确认，以及 Git 与未提交文件的隔离。真实 MCP 进程验证旧权限、限定来源、续读与撤权。
- [原生会话](../scripts/test-live-code-chat.mjs)使用真实 DSH 输入框和本地定序响应，中文问题返回授权 TypeScript 的相对路径与行号。此项验证工具执行和返回值，不评估线上模型自主调用的概率。
- [界面](../scripts/test-live-code-ui.mjs)验证预览、确认、文档和源码筛选、按行及符号阅读、联合图谱、增量更新、390px 窄屏、组件下载入口、会话与 MCP 授权。
- [索引边界](../scripts/test-code-boundary.mjs)记录本机 HTTP 测试服务收到的请求。允许的文档能写入，源码正文、文件路径和跨库代码问题未发给外部检索接口。[图谱测试](../scripts/test-code-graph.mjs)验证增量校验、旧索引恢复和未支持语言的降级。[安装测试](../scripts/test-codegraph-tool.mjs)验证取消、摘要异常、受管目录和本机检测。
- 中文到英文依靠术语扩展、标识符拆词和可选本机语义排序。这里列的是具体样例，不代表任意项目的准确率。隔离测试曾因同盘临时数据触发 XERJ 写保护，释放测试占用后重试通过。插件仍保留磁盘写保护，低于门槛时本地全文检索可用。

## 0.8.0-dev.0 · 原文、权限与检索

在 macOS arm64 的 DSH Tauri 内核 0.3.0-rc.4 上使用临时 HOME、独立 profile 和合成资料验证。通过后使用同一归档在本机 Tauri 从 0.7.0 升级。在启用新版本前保留旧配置、插件和资料备份。升级后核对已启用的插件、其余插件的依赖声明、已装入口文件、SQLite 完整性、旧表数据和正文版本文件，均与预期一致。图谱可正常打开，原有可读和提取失败数量未变。

| 范围 | 已验证结果 |
| --- | --- |
| 原生 DSH | [会话](../scripts/test-live-dsh.mjs)独立安装知识库，无需 Agent Bridge、Claude Code 或 XERJ。通过本机定序响应验证主会话工具、PDF 第 2 页引文、子会话隔离、在途撤权、停用与重启。 |
| 真实模型 | [Claude Code 经 Bridge](../scripts/test-claude-auto.mjs)只用自然问题询问一份 8 页的合成 PDF，问题未指定工具名。观察到 1 次检索、4 次阅读，返回的片段覆盖第 1 至 7 页。回答包含第 1、2、6 页的全部 3 个随机标记，未返回未授权资料的干扰值。客户端有 6 次单次审批。撤权后知识库工具消失。这是一个真实样例，不能保证任意提问都触发工具。 |
| 客户端 | [Bridge 定序回归](../scripts/test-live-bridge.mjs)另测按章节定位、继续向后读、无关问题跳过、越权拒绝和撤销。独立 [MCP 与 CLI](../scripts/test-live-mcp.mjs)验证两类连接、管理写入、连续阅读、跨连接拒绝与即时撤权。 |
| 范围控制 | [会话选择](../scripts/test-live-grants.mjs)、[范围校验](../scripts/test-scope.mjs)和[阅读](../scripts/test-deep-read.mjs)覆盖来源和标签动态更新、旧单篇授权、跨会话和跨库拒绝、同一资料的页码、章节、上下文和顺序续读，以及撤权或换版导致旧命中失效。 |
| 大量数据 | [实际 DSH 面板](../scripts/test-live-bulk.mjs)累计创建 59 个库、56 个源、54 份带标签的资料和 13 个连接。核对跨页全选、过滤后取消选择、整库含后续新建源、来源选择不含新源、滚动和翻页，覆盖 360 × 500 和 390 × 635 小窗口。另测快照预览、空间占用、日志、定时任务。 |
| 标签与样式 | [标签建议](../scripts/test-tags.mjs)验证长文取样、按需采纳、改名与并发冲突、整批回滚和来源标签同步。[面板](../scripts/test-panel.mjs)覆盖取消、手动录入、搜索、窄屏、鼠标和键盘气泡。[单行控件](../scripts/test-live-inputs.mjs)检查 15 处控件的高度、边框与焦点。 |
| 同步与图谱 | [性能对照](performance.md)包含三源同步、全文索引和 10 万条图谱关系的耗时，也列出首次构建与冷查询的额外开销。Word、PDF、macOS 文字识别、图片授权和原文图谱通过。 |
| 下载网络 | [真实面板](../scripts/test-live-network.mjs)验证开关、键盘操作、跨库共享、HTTP 代理失败时停止下载、返回安装入口和窄屏。[本地 HTTPS 测试](../scripts/test-download-network.mjs)通过自签发证书测试直连、代理隧道、跨站重定向、校验开关和文件摘要。macOS 使用实机系统代理，Windows 和 Linux 使用[解析样例](../scripts/test-system-proxy.mjs)。 |
| 可选 XERJ | [本机安装](../scripts/test-live-xerj-install.mjs)验证引导、取消、重试、启用、检索、停用和进程退出。[检索对照](xerj.md)中，32 个可答问题的关键词、语义和混合检索分别有 30、31 和 32 个在前五名命中正确原文及出处。增加具体对象与编号核对后，3 种模式对 4 个反例都返回空结果。 |
| 升级 | [迁移测试](../scripts/test-upgrade.mjs)验证旧记录留存、旧任务停止、接口停用、原文检索和快照。[两次隔离升级](../scripts/test-live-storage.mjs)从 0.7.0 迁移 142 份合成资料，其中 123 份可读、19 份保留失败记录。目录迁移、磁盘离线后恢复、两次重启、旧权限、CLI 和 MCP 均通过。 |

**安装器兼容性**　隔离环境中，DSH 自带的 pnpm 11.7.0 在第二次 `plugin add` 已写入新版文件后 240 秒未退出。更换 Node 后仍复现。[隔离脚本](../scripts/dsh-pnpm.mjs)检测到此版本时优先使用已安装的兼容版本，也可以用 `DSH_TEST_PNPM` 指定可执行文件。本机升级使用官方 DSH 插件管理器和 pnpm 12.6.0。未替换 DSH 自带工具，单独使用原版 11.7.0 仍可能遇到该问题。

[多库选择](screens/grants-many-libraries.png) · [来源搜索](screens/grants-sources.png) · [小窗口](screens/grants-many-short.png) · [切换知识库](screens/grants-many-switcher.png) · [按标签授权](screens/grants-tags.png) · [标签建议](screens/tags-analyze.png) · [一键安装](screens/xerj-initial.png)

以下记录按当时的版本保留，已下线能力以历史版本为准。

## 0.7.0 图片出处、长文与授权

- [PDF 与图片](../scripts/test-media.mjs)使用合成 PDF 验证字体映射产生的空字符、缺字页、传真图形解码、预览和尺寸限制。[导入](../scripts/test-imports.mjs)覆盖保留原件、重复上传和本机识别。
- [处理队列](../scripts/test-processing.mjs)验证旧版检查和恢复、未授权拒绝、模型结果分段与出处、自动处理、暂停、重启、重试和撤权。在 macOS 另加 `--ocr` 参数，用 33 页合成扫描 PDF 检查实际分两批识别，逐页核对编号。Windows OCR 的运行依赖系统识别语言包，环境探测不可用时仅执行文件提取与预览检查。
- [图片端到端](../scripts/test-live-vision.mjs)在独立的 DSH 中加载测试模型，用 PNG 验证模型过滤、授权、真实 JPEG 附件的传送、检索、图谱和原图定位。测试模型只返回预先设计的结果，不衡量外部模型的识别准确度。
- [图谱](../scripts/test-concepts.mjs)覆盖超长文本及末页关系、分段边界、进度、停止恢复、版本替换和旧段复用。建图覆盖率指已经处理的正文比例，不表示每一条关系都能被识别。
- [连续阅读](../scripts/test-deep-read.mjs)验证同文多片段、页码、章节、上下文、原文更新和跨授权隔离。[真实 DSH 与 MCP](../scripts/test-live-mcp.mjs)检验只读、管理、原文范围与连续阅读分别授权，运行中可撤权。
- [升级](../scripts/test-live-storage.mjs)使用 0.6.0 的独立测试库核对资料、历史、存储目录、旧授权和 MCP 角色。继续使用下列会话、同步、发布、CLI 和 Agent 场景验证兼容性。

## 0.6.0 自动检索、图谱与知识主题

- [真实模型检索](../scripts/test-claude-auto.mjs)在独立的本机 DSH 配置中安装知识库和 dsh-agent-bridge，以 Claude Code 作为内核。测试临时生成一个随机验收编号，只授权包含该编号的一份原文。另一份同名项目的资料包含错误编号。测试直接问「AuroraPier 项目的验收编号是多少？」，检查本机匹配、模型实际检索、命中文档 ID 和最终编号。随后用一条算术题检查工具没有被调用，最后撤权。允许本轮合成资料的知识库工具通过正常审批，不变更权限策略。测试结论只覆盖本次模型、问题和配置。
- [可重复的 Bridge 测试](../scripts/test-live-bridge.mjs)采用相同的真实宿主、Bridge 和 Claude Code，但由本机响应服务控制每步推理。验证三种模式、按需发现工具、未命中、越权、命中、保存本轮问答到待审核、追问、明确要求跳过及撤销。[预检测试](../scripts/test-retrieval.mjs)验证单份文档授权和会话持久化，检查仅本地可见的回看凭据不能用于外部读取。
- [原文图谱](../scripts/test-concepts.mjs)覆盖中英文、原文引句、模型补充、同义关系、反向关系拒绝、版本变化、跨库隔离、冲突、恢复和两跳检索。[图谱面板](../scripts/test-live-relations.mjs)检查零主题时的图谱、交互、冲突对照、出处、增量、文档与来源视图和窄屏布局。
- 原 0.6.0 主题维护测试验证同句多来源、同文多主题、冲突、人工编辑保护、分段与失败重试。旧版 DSH 发布测试另用两个文件和独立只读 MCP 客户端验证跨资料合并及更新后清除旧引文。主题生成使用固定格式的合成模型结果，测试不衡量开放文本的主题判断质量。
- [升级](../scripts/test-live-storage.mjs)用独立的 0.5.1 资料库升级，等候 123 份成功原文在本机补建图谱，并检查失败的 19 份资料、原有会话权限及 MCP 角色。

## 0.5.1 Windows Word、会话权限与工具反馈

- [Word 专项](../scripts/test-word.mjs)在清空 PATH 的工作线程读取合成 DOC 和 DOCX，验证中文、表格、段落、修订与错误诊断。用打包后的服务验证手动导入、本地知识源、旧错误提示、重试、重复上传恢复、原编号与检索结果。Windows 工作流覆盖构建和这些测试，未启动 Windows 桌面应用。
- [当前会话](../scripts/session-documents.mjs)验证导入 DOCX 后按段落查表格、只授权知识页时提示选原文、撤销和切换知识库。[输入框](../scripts/test-live-inputs.mjs)检查真实 DSH 面板、会话和弹窗的边框与焦点。
- [Claude Code 联调](../scripts/test-live-bridge.mjs)使用 DSH 0.3.0-rc.4、dsh-agent-bridge 0.1.0 和 Claude Code。隔离会话通过 ToolSearch 加载工具，依次检查未命中、越权拒绝、命中和撤权。模型回复由本地测试服务提供，未测试外部模型自主选择工具的概率。复测需要 Claude Code 和本地 Bridge 安装包，可执行 `node scripts/test-live-bridge.mjs "$pkg" /path/to/dsh-agent-bridge.tgz`。

## 0.5.0 导入即用与按来源发布

按[产品验收清单](knowledge-acceptance.md)运行。使用 macOS arm64 上已有 DSH Tauri 的 0.3.0-rc.4 内核，给每组测试安装打包后的插件，分别使用临时 HOME、独立 profile、合成文件和会话。Playwright 操作真实 DSH Web 面板与输入区。涉及并发和越权时，补充通过独立测试插件调用宿主远程接口。测试插件不随产品分发。

| 场景 | 测试入口和核对内容 |
| --- | --- |
| 01、24、25 | [当前会话](../scripts/session-documents.mjs)检查未发送的问题、授权确认与取消、工具返回、页码定位、同源其他文件、按来源扩展和撤销 |
| 01–03、05–09、22 | [资料页与检索](../scripts/test-live-owner.mjs)覆盖托管导入、重启、重复添加、编辑保护、12 万字以上 PDF 第 121 页、搜索返回、证据不足及服务中断。两库共用测试端点，故意混入另一索引的候选结果，核对标题、正文、引文和计数 |
| 04、10–14 | [同步与恢复](../scripts/test-live-sync.mjs)涵盖 390 × 660 面板、跨页检索、失败与跳过、扫描件、身份歧义、增量失败与游标。macOS Vision 在本机执行。自动化捕获系统打开请求，对比原件路径并验证移走和替换后拒绝打开。另用合成文本实测 macOS 已接受后台打开请求 |
| 15–21 | 旧版整理与发布测试通过另一个只读 MCP 进程核对发布前后可见性、重复同步、20 与 35 分钟的冲突、过期引文、两个窗口的版本冲突及历史恢复。额外验证手动来源、试跑、补处理与撤回 |
| 23、26 | [会话隔离](../scripts/test-live-dsh.mjs)验证其他主会话与子会话无权，在检索响应前撤销访问并再次调用旧工具 |
| 27–30 | [MCP 与 CLI](../scripts/test-live-mcp.mjs)验证两种角色和原文范围独立、跨库拒绝、管理新增与提议修改、进程存活及重新启动后的撤权。[实际客户端](../scripts/test-ipc.mjs)使用隔离的 Claude Code 和 Codex 配置验证工具调用 |
| 31–33 | [升级与存储](../scripts/test-live-storage.mjs)从旧标签构建 0.3.0 和 0.4.0，核对既有权限、撤销记录、旧同步明细、历史和独立库离线恢复。磁盘断连通过移走临时目录模拟 |

模型调用使用本机可控响应，以重复验证模型收到哪些内容、工具调用、引文匹配、冲突分流和失败恢复。09、22、26 使用可暂停的 XERJ 协议测试服务。本组不测外部大模型自行选工具的质量、XERJ 排序精度或任意语义冲突的识别率。真实 XERJ 的独立测试见[引擎说明](xerj.md)。复测时可在同步明细测试命令后追加 `--verify-default-app`，由 macOS 默认应用在后台打开合成的文本文件。

## 0.4.0 知识源与长期连接

- [文件与运行明细](../scripts/test-sync-details.mjs)覆盖 106 份文件、6 种跳过原因、跨页搜索、未变化的失败项、显式重试、旧版记录与当前目录分离、明细轮转和跨库隔离。测试通过替身接收系统打开请求，并验证拒绝替换件、符号链接和越权路径。
- [同步回归](../scripts/test-sync.mjs)验证按行导入超过旧配置限制的脚本输出，检查协议错误、取消和超时后游标及暂存文件。浏览器模式覆盖页内下钻、筛选及窄屏布局。
- [本地 DSH 集成](../scripts/test-live-sync.mjs)在独立的测试目录写入 PDF、Word、Markdown、损坏文件和排除项，核对新旧两轮统计、重试与同一资料身份。
- [授权升级](../scripts/test-mcp-access.mjs)区分仍有效、已过期和已撤销的连接。升级和重启后保留有效授权的权限，授权恢复测试独立执行。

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

先执行首页构建与常规测试。宿主测试需要 macOS 版 DSH Tauri、其命令行依赖和 Playwright Chromium。升级回归还需要本地 Git 标签 `v0.7.0`。脚本为每次测试创建隔离的 HOME、DSH_HOME、工作区与测试资料。

```sh
npm pack --ignore-scripts --pack-destination /tmp
pkg="/tmp/dsh-knowledge-$(node -p 'require("./package.json").version').tgz"
pnpm test:performance
pnpm test:network  # 本地自签发证书测试需安装 openssl
node scripts/test-live-network.mjs "$pkg"
node scripts/test-live-storage.mjs "$pkg" 0.7.0
node scripts/test-live-grants.mjs "$pkg"
node scripts/test-live-bulk.mjs "$pkg"
node scripts/test-live-vision.mjs "$pkg"
node scripts/test-live-relations.mjs "$pkg"
node scripts/test-live-bridge.mjs "$pkg" /path/to/dsh-agent-bridge.tgz
node scripts/test-live-dsh.mjs "$pkg" --documents
node scripts/test-live-owner.mjs "$pkg"
node scripts/test-live-mcp.mjs "$pkg"
node scripts/test-panel.mjs "$pkg"
node scripts/test-live-sync.mjs "$pkg"
node scripts/test-live-sync.mjs "$pkg" --details
node scripts/test-live-dsh.mjs "$pkg"
node scripts/test-ipc.mjs --clients
node scripts/test-live-inputs.mjs "$pkg"
node scripts/test-word.mjs
node scripts/test-sync-ocr.mjs
node scripts/test-sync.mjs --scale --ui
```

真实模型复测可单独执行 `node scripts/test-claude-auto.mjs "$pkg" /path/to/dsh-agent-bridge.tgz --live`。需要 macOS 本机 Claude Code 的模型环境已在 `~/.claude/settings.json` 配置。仅测试进程读取模型路由和认证配置，合成问题与命中的合成资料会发送给已配置的提供方，可能消耗额度。测试不会向真实知识库写入合成资料。

`test-live-dsh` 默认使用本机定序响应。设置生成器的测试需要已登录 Codex CLI，会消耗模型额度，仅允许合成输入。本机安装验证可另行执行 `node scripts/test-live-xerj-install.mjs "$pkg"`，向临时目录下载约 125 MB。独立的检索对照须先按[引擎说明](xerj.md)准备二进制和模型。CI 在 macOS 运行构建、类型检查、许可清单、离线 UI、本地核心测试和 Word 测试，在 Windows 独立构建并执行 Word 专项测试。

## 公开安装复核

[0.1.0 发布提交](https://github.com/junyi-deep/dsh-knowledge/commit/7c9e547360472cf5789bb9e1c440d013df79ef38) 在干净本地克隆中可重复构建。普通 GitHub URL 和固定提交 Git URL 在两个新建的隔离 DSH profile 上均通过安装。锁文件指向相同提交，Host、Client、Worker 和 CLI 的字节与测试版本一致。普通 URL 复测面板交互，固定 URL 复测会话权限、停用、重启用和宿主重启。

![实装 DSH 面板与合成资料](screens/installed.png)
