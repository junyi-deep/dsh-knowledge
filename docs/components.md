# 知识库组件准备和发行

DSH 在打开知识库之前检查托管组件。所有库共用本配置的组件和下载任务。XERJ 使用本机 CPU 和回环地址，CodeGraph 使用发行包中的 Node 运行时。检查时，插件在临时目录启动 XERJ，创建空索引、核对版本和语义后端，退出后删除临时目录。随后按需运行，资料索引和会话授权仍受各自设置限制。

## 有网设备准备，离线设备安装

**插件安装包不包含组件。** 当前没有可供下载的公开组件 ZIP。联网时可直接在准备页点「下载并安装」。插件使用固定版本，项目镜像不可用时从 GitHub 上游发行页和 Hugging Face 获取。首次下载前合并说明本次缺少的组件大小、预留空间和自动修复授权。安装需要系统 `tar`，按待下载和替换的组件估算可用空间，已有组件通过检查后无需预留安装空间，索引和资料另占空间。发行清单含 macOS、Windows、Linux GNU 的 x64 和 ARM64，实测环境见[验证记录](validation.md)。

**从 components-v1 升级。** macOS 和 Windows 的五个文件不变，已有安装、原下载授权和有效离线包可继续使用。Linux 两种架构的 XERJ 改用同版本上游静态构建，CodeGraph 仍面向 GNU/Linux。原 GNU 构建依赖 glibc 2.43，在 Ubuntu 24.04 无法启动。已安装的原构建在兼容系统上通过原摘要、版本和语义检查后可继续使用。需要重装时优先复用有效的语义模型和 CodeGraph。下载新版 Linux 文件前请在准备页授权，也可准备新的离线包。暂停或选择离线安装的状态会保留。

Linux 新装请使用 `components-v2-linux-x64.zip` 或 `components-v2-linux-arm64.zip`。旧 Linux ZIP 改名无效，仍可把旧版五文件缓存目录交给准备脚本复用相同文件。新版本验证并启用后会清理插件内的旧归档缓存，外部缓存和用户自备 ZIP 保持原样。本版没有为 Alpine 等纯 musl 系统准备 CodeGraph。

### 使用离线组件准备工具

可从[插件发行页](https://github.com/junyi-deep/dsh-knowledge/releases)查找同版准备工具及校验文件。已有本版源码时，在仓库根目录直接运行第 2 步的命令即可，运行环境要求相同。

`dsh-knowledge-components-v2-tool.zip` 只含准备脚本、版本清单、项目许可和本说明。它仅用于生成自用组件包，不能直接导入知识库。首次安装 DSH 插件仍需取得 npm 依赖。

1. 在联网电脑上核对工具 ZIP 的同名 `.sha256` 文件，解压到空目录，在解压目录打开终端。使用 Node 24.22.3 或兼容的新版本，无需运行 `npm install`。macOS 和 Linux 需要 Info-ZIP 的 `zip` 命令，Windows 使用系统 `tar.exe`。
2. 选择离线设备的平台。例如，准备 Windows ARM64 的组件时运行以下命令。

   ```sh
   node scripts/dsh-components.mjs offline offline-packages win32-arm64
   ```

   可将最后一项换成 `win32-x64`、`darwin-arm64`、`darwin-x64`、`linux-arm64` 或 `linux-x64`。省略时按联网电脑的平台生成。Linux 目标需要 GNU/Linux。脚本从 GitHub 和 Hugging Face 下载并核对五个文件。已有同名 ZIP 或校验文件时，请换一个输出目录。

3. 从 `offline-packages` 将生成的 `components-v2-win32-arm64.zip` 和 `.zip.sha256` 校验文件复制到离线设备。在文件所在目录核对 SHA-256。macOS 和 Linux 可用 `shasum -a 256 -c components-v2-win32-arm64.zip.sha256`。Windows 可用 PowerShell 的 `Get-FileHash .\components-v2-win32-arm64.zip` 与校验文件对照。其他平台请替换文件名。
4. 在 DSH 知识库准备页选择「离线安装」，导入生成的 `components-v2-*.zip`，无需解压。

### 复用下载缓存和批量准备

使用工具包或本版项目源码均可。若只需为当前平台准备五文件目录，在工具或仓库根目录执行以下命令。

```sh
node scripts/dsh-components.mjs cache .cache/components
```

可将 `DSH_KNOWLEDGE_COMPONENTS` 指向已有缓存目录的绝对路径，再用 `offline` 命令打包，脚本会重新校验并复用匹配的文件。将平台换为 `all` 可一次为六种设备生成自用包（约 1.1 GiB，原始下载缓存另计）。

可以选择任一方式带到目标设备。

- **ZIP 文件**　将下载的 XERJ 归档、CodeGraph 归档、`config.json`、`tokenizer.json`、`model.safetensors` 直接放在 ZIP 根目录，保持文件名和内容不变。不要展开里面的归档。可直接使用上述命令生成的 ZIP。在目标设备从会话或侧栏进入知识库，选择「离线安装」或拖入 ZIP。安装不会修改原包。
- **本地目录**　将目录复制到目标设备，在启动 DSH 的环境中把 `DSH_KNOWLEDGE_COMPONENTS` 设为该目录的绝对路径。

不执行 PATH 中的同名脚本，不读取用户指定服务的凭据。已安装程序的复用方式见 [XERJ](xerj.md)。退出时未完成的在线下载会保留，重新打开 DSH 后检查并续传。下载中可直接修改网络设置，保存后按已有授权继续，失败时保留输入。手动暂停后需选择「继续安装」，改网和重启都不会解除暂停。选择离线安装后停止自动联网，离线包损坏或未接收完时请重新选包。如需改回联网，明确点击「下载并安装」。可点击「重新检测」检查新装组件与本机缓存。内置摘要和版本以[发行清单](../src/search/manifest.ts)为准，包内的说明不能修改校验规则。

## 组件来源与再分发限制

插件包不含以下独立发行物。下表列出固定版本与上游的许可信息，供核对下载来源和维护发行清单使用。

| 组件              | 上游许可与核对范围                                                                                                                                                                                                                                                                                                     |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| XERJ 1.0.0-rc.107 | 项目采用 [Apache-2.0](https://github.com/xerj-org/xerj/blob/v1.0.0-rc.107/LICENSE)。另需核查随二进制链接的依赖                                                                                                                                                                                                         |
| all-MiniLM-L6-v2  | 固定修订的[模型卡](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/blob/1110a243fdf4706b3f48f1d95db1a4f5529b4d41/README.md)标注 [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0)                                                                                                                |
| CodeGraph 1.6.0   | 项目采用 [MIT](https://github.com/colbymchenry/codegraph/blob/v1.6.0/LICENSE)。[打包脚本](https://github.com/colbymchenry/codegraph/blob/v1.6.0/scripts/build-bundle.sh)还包含 [Node 24.16.0 及其第三方声明](https://github.com/nodejs/node/blob/v24.16.0/LICENSE)、原生模块和生产依赖，需要逐项核对语言语法包等分发物 |

[本轮逐项核对记录](component-review.md)列出了输入摘要、依赖核对范围和未解决的归属与源码问题。项目尚未完成整套二进制及依赖的再分发审核。请勿将插件 [NOTICE](../NOTICE) 作为上述组件包的完整声明。

## 维护者打包

1. 变更固定版本时，同步更新发行标识、归档名、长度、压缩包和解包摘要。CodeGraph 的解包摘要是所有常规文件按相对路径排序后的 `[路径, SHA-256]` 数组的 JSON UTF-8 摘要。路径使用正斜线。只排除旧安装器写入的根目录标记 `verified.json`。引擎摘要为对应可执行文件的 SHA-256，模型逐文件校验。
2. 执行 `node scripts/dsh-components.mjs manifest > manifest.json`。在六个平台核对运行时、内核和配套模型。逐一核查 [XERJ](https://github.com/xerj-org/xerj/releases/tag/v1.0.0-rc.107)、[MiniLM](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/blob/1110a243fdf4706b3f48f1d95db1a4f5529b4d41/README.md)、[CodeGraph](https://github.com/colbymchenry/codegraph/releases/tag/v1.6.0)、其 Node 运行时、原生模块、依赖和语言语法包的再分发条件。将完整的许可、归属和第三方声明整理到独立审核目录的 `NOTICE.txt`。
3. 核查通过后，在审核目录提供 `review.json`，包含 `manifest` 和 `notice` 两个文件的 SHA-256 字符串以及 `redistribution` 对象。该对象中的 `xerj`、`all-MiniLM-L6-v2`、`codegraph`、`node` 和 `third-party` 分别记录对应审核结论。各项均为布尔值 true 才能打包。审核目录由发布人保管。脚本只核对文件与记录的一致性，不能代替许可审核。
4. 使用 Info-ZIP 和 Node 24+ 运行 `node scripts/dsh-components.mjs stage .cache/release <审核目录>`。需指定全新目录。检查单独下载资源、平台 ZIP、声明、清单和 SHA256SUMS。每个 ZIP 包含本平台的完整组件、清单和声明。同一版本的模型文件可在各平台复用。脚本只在本机组装，发布前确认每个平台的实际运行结果和离线安装。发行标签必须与内置的 `distribution` 一致，不提交二进制或模型到 Git。

## 隔离会话验证

[六平台手动工作流](../.github/workflows/components.yml)在对应架构的 [GitHub 托管环境](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)中分别核对目标平台、插件包、首次安装依赖、准备页恢复和自用 ZIP 的真实安装。仅在工作流日志保留证据，不上传第三方发行物。工作流未执行的目标不能记为实装通过。

在 macOS arm64 的隔离 DSH 环境中，将 `DSH_KNOWLEDGE_COMPONENTS` 设为上述缓存的绝对路径，并将打包的插件路径作为参数传给 `scripts/test-live-components.mjs`、`scripts/test-live-component-sharing.mjs`、`scripts/test-live-component-download.mjs` 和 `scripts/test-live-component-offline.mjs`。下载场景只使用本机测试代理和合成证书，不发送会话内容。所有检查从真实主会话及其可达面板发起。

```sh
pnpm typecheck
pnpm build
node scripts/dsh-components.mjs cache .cache/components
export DSH_KNOWLEDGE_COMPONENTS="$PWD/.cache/components"
pkg="$PWD/.cache/$(npm pack --silent --ignore-scripts --pack-destination .cache)"
for scene in components component-sharing component-download component-offline; do
  node "scripts/test-live-$scene.mjs" "$pkg" || exit 1
done
```

这些场景需要可用的 DSH 桌面内核、Chromium、Info-ZIP 和 OpenSSL。必要时通过 `DSH_TEST_PNPM` 提供可用于临时 DSH 配置的 pnpm 10.32.1。测试中的 HTTP 代理和自签名测试证书仅在隔离会话内使用。旧测试若假设默认忽略证书、按库安装引擎或空配置能直接访问知识库，需迁移到新的准备流程。旧脚本中的内部探针不用于这些验收，也没有为 CI 设置跳过检查的入口。
