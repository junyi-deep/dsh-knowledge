# 知识库组件准备和发行

DSH 在打开知识库之前检查托管组件。所有库共用本配置的组件和下载任务。XERJ 使用本机 CPU 和回环地址，CodeGraph 使用发行包中的 Node 运行时。检查时，插件在临时目录启动 XERJ，创建空索引、核对版本和语义后端，退出后删除临时目录。随后按需运行，资料索引和会话授权仍受各自设置限制。

## 有网设备准备，离线设备安装

从本项目对应的组件发行页选择平台 ZIP 包。文件名为 `components-v1-<平台>.zip`。macOS 使用 `darwin`，Windows 使用 `win32`，Linux GNU 使用 `linux`。平台名末尾为 `-arm64` 或 `-x64`。需要系统 `tar` 和至少 3 GiB 可用空间。打开侧栏「知识库」或点 DSH 会话中的知识库按钮，选择「离线安装」或拖入 ZIP 包。安装不会修改原包。

没有已发布的离线包时，可在同平台联网设备上使用 Node 24+ 和项目源码运行以下命令。它只从固定的官方来源下载这一平台的引擎、模型文件和 CodeGraph 运行包，逐个核对内置摘要。将该目录复制到目标设备，将启动 DSH 的环境变量 `DSH_KNOWLEDGE_COMPONENTS` 指向该目录的绝对路径。也可以把这五个文件直接放在同一个 ZIP 的根目录，然后在准备页选择该文件。

```sh
node scripts/dsh-components.mjs cache .cache/components
```

不执行 PATH 中的同名脚本，不读取用户指定服务的凭据。已安装程序的复用方式见 [XERJ](xerj.md)。退出时未完成的在线下载会保留，重新打开 DSH 后检查并续传。手动取消后需选择「继续安装」。离线包接收未完成时退出 DSH，需重新选择原包。内置摘要和版本以[发行清单](../src/search/manifest.ts)为准，包内的说明不能修改校验规则。

## 维护者打包

1. 变更固定版本时，同步更新发行标识、归档名、长度、压缩包和解包摘要。CodeGraph 的解包摘要是所有常规文件按相对路径排序后的 `[路径, SHA-256]` 数组的 JSON UTF-8 摘要。路径使用正斜线。只排除旧安装器写入的根目录标记 `verified.json`。引擎摘要为对应可执行文件的 SHA-256，模型逐文件校验。
2. 执行 `node scripts/dsh-components.mjs manifest > manifest.json`。在六个平台核对运行时、内核和配套模型。逐一核查 [XERJ](https://github.com/xerj-org/xerj/releases/tag/v1.0.0-rc.107)、[MiniLM](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/blob/1110a243fdf4706b3f48f1d95db1a4f5529b4d41/README.md)、[CodeGraph](https://github.com/colbymchenry/codegraph/releases/tag/v1.6.0)、其 Node 运行时、原生模块、依赖和语言语法包的再分发条件。将完整的许可、归属和第三方声明整理到独立审核目录的 `NOTICE.txt`。
3. 核查通过后，在审核目录提供 `review.json`，包含 `manifest` 和 `notice` 两个文件的 SHA-256 字符串以及 `redistribution` 对象。该对象中的 `xerj`、`all-MiniLM-L6-v2`、`codegraph`、`node` 和 `third-party` 分别记录对应审核结论。各项均为布尔值 true 才能打包。审核目录由发布人保管。脚本只核对文件与记录的一致性，不能代替许可审核。
4. 使用 Info-ZIP 和 Node 24+ 运行 `node scripts/dsh-components.mjs stage .cache/release <审核目录>`。需指定全新目录。检查单独下载资源、平台 ZIP、声明、清单和 SHA256SUMS。每个 ZIP 包含本平台的完整组件、清单和声明。同一版本的模型文件可在各平台复用。脚本只在本机组装，发布前确认每个平台的实际运行结果和离线安装。发行标签必须与内置的 `distribution` 一致，不提交二进制或模型到 Git。

## 隔离会话验证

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
