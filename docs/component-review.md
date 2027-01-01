# components-v2 组件来源核对

本轮只核对下载输入和本机安装，未发布组件包。可使用[离线准备命令](components.md)在联网设备直接从固定上游取得组件并生成自用包。公开镜像及公开 ZIP 暂不放行。

## 输入及校验结果

`node scripts/dsh-components.mjs manifest` 输出的 SHA-256 为 `cfa9299c1ec6a0d29707a134a6d538b13350ddf46aabc4adb0e02d4e69af4669`。本轮直接取得[发行清单](../src/search/manifest.ts)中 15 个不同的上游文件，长度与 SHA-256 均匹配。

- 对照 [XERJ 发行记录](https://api.github.com/repos/xerj-org/xerj/releases/tags/v1.0.0-rc.107)及 [CodeGraph 发行记录](https://api.github.com/repos/colbymchenry/codegraph/releases/tags/v1.6.0)，逐一核对 12 个归档的下载地址、大小及摘要，并检查展开后的 XERJ 可执行文件和 CodeGraph 各 940 个文件组成的摘要。XERJ 归档中的 LICENSE 与源码一致，比较时忽略换行符差异。
- 核对 [MiniLM 固定修订](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/tree/1110a243fdf4706b3f48f1d95db1a4f5529b4d41)的 config.json、tokenizer.json、model.safetensors。三个文件在各平台共用。[模型卡](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/blob/1110a243fdf4706b3f48f1d95db1a4f5529b4d41/README.md)标注 Apache-2.0。
- 按 [CodeGraph 打包脚本](https://github.com/colbymchenry/codegraph/blob/v1.6.0/scripts/build-bundle.sh)取 [Node 24.16.0 官方包](https://nodejs.org/dist/v24.16.0/)，核对 [SHASUMS256.txt](https://nodejs.org/dist/v24.16.0/SHASUMS256.txt)。将其中的 node 或 node.exe 与对应平台 CodeGraph 内的运行时比对，六份均逐字节一致。下表为内置运行时的 SHA-256。

| 平台         | Node 运行时 SHA-256                                                |
| ------------ | ------------------------------------------------------------------ |
| darwin-arm64 | `1ee75375e33b94fc34b3b19aede049e11dae90efb63b374dc96d6bdace70c4b8` |
| darwin-x64   | `47483a524a057d93e246bb0e63867e2b4d189810aef53a6978d9e708a3d0f453` |
| win32-x64    | `b3094d0b49f9ad602262a9921551737bb97637c05dd357a06ae98188d7290aa3` |
| win32-arm64  | `6694c2553f41d6b7cd6e396536e9ad5a9f4e1b898d59e4e0ec5de127096eb6db` |
| linux-arm64  | `3a988781edde7f1c76751f771cf402e0866fb4a81fbcd0852a2ce2f5bd2ccd37` |
| linux-x64    | `b2959781cc5a74c357ffa02367efa8a0330cbb1c9cb347732fdfaaaca381cbcd` |

## Linux 构建变更

[首轮安装](https://github.com/junyi-deep/dsh-knowledge/actions/runs/53125869603)中，Ubuntu 24.04 两种架构均在 XERJ 启动时失败。检查原 GNU 归档的 ELF 符号版本表，x86_64 和 aarch64 都引用 `atan2f@GLIBC_2.43`。上游同版本的 DEB 复用相同二进制。保留 Ubuntu 24.04 验证环境，改用 [XERJ 1.0.0-rc.107 官方发行](https://github.com/xerj-org/xerj/releases/tag/v1.0.0-rc.107)的静态 musl 构建。两个新归档都与发行记录及 SHA256SUMS 一致，归档内 LICENSE 均与上游标签一致。已在 macOS 交叉生成并校验两份自用离线包，实装结果另见[验证记录](validation.md)。

| Linux 目标 | 上游归档 SHA-256                                                   | 解包后 XERJ SHA-256                                                |
| ---------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| arm64      | `fef722bb02a0b7a847a1ff60500a122080cc184e6855294bc7a32845f0f3bcb7` | `71426300e75e15ff9bf700cb747a03325b4fa6ad15c8a0c871c3e5ac03bed8c4` |
| x64        | `9db2b69303c52b6a08475633fefa42b286f311280fd3a45c0e7aef91dd840c02` | `a70c68625f774b4cb52f0237b2c5f05b08fa9c9b72e15f31cc80639155d12bc9` |

公开分发前还需核对静态链接的 musl、工具链运行库及其他目标依赖的实际版本和声明。原清单的审核材料不能用于放行新归档。

## 公开分发仍需补齐的证据

- XERJ 的 [Apache-2.0 许可](https://github.com/xerj-org/xerj/blob/v1.0.0-rc.107/LICENSE)随归档提供，但未带[源码 NOTICE](https://github.com/xerj-org/xerj/blob/v1.0.0-rc.107/NOTICE)。应补入其中的项目及 Unicode 归属。按[构建工作流](https://github.com/xerj-org/xerj/blob/v1.0.0-rc.107/.github/workflows/release.yml)及 [engine/Cargo.lock](https://github.com/xerj-org/xerj/blob/v1.0.0-rc.107/engine/Cargo.lock)核对 740 个外部 crate。锁文件包括多平台、可选及开发依赖，尚需确定六种目标实际链接的库及随库嵌入的第三方代码。特别是 MPL-2.0 候选项 colored、option-ext、base64urlsafedata、webauthn-attestation-ca、webauthn-rs、webauthn-rs-core、webauthn-rs-proto，需按[许可第 3 节](https://www.mozilla.org/en-US/MPL/2.0/)核对源代码取得方式和发行说明。
- CodeGraph 需另附[项目许可](https://github.com/colbymchenry/codegraph/blob/v1.6.0/LICENSE)与 [Node 全部第三方声明](https://github.com/nodejs/node/blob/v24.16.0/LICENSE)。已比对 [npm 锁文件](https://github.com/colbymchenry/codegraph/blob/v1.6.0/package-lock.json)和各平台包内生产依赖。12 项均有许可文件，11 项标 MIT，tree-sitter-wasms 0.1.13 标 Unlicense。已检查[原生内核锁文件](https://github.com/colbymchenry/codegraph/blob/v1.6.0/codegraph-kernel/Cargo.lock)的 73 个外部 crate，还需核实[直接编入的语法源码](https://github.com/colbymchenry/codegraph/tree/v1.6.0/codegraph-kernel/grammars)，其中 Kotlin 目录未附许可。
- 各平台有 68 个 WebAssembly 文件，包括 web-tree-sitter 的 3 个运行时文件、36 个 [tree-sitter-wasms](https://www.npmjs.com/package/tree-sitter-wasms/v/0.1.13) 语法和 29 个[直接附带的语法](https://github.com/colbymchenry/codegraph/tree/v1.6.0/src/extraction/wasm)。后 29 个与标签源码的二进制一致。聚合包标注的许可不能直接当成每种语法的归属证明。部分版本只给出范围，另有未固定修订的 Git 引用，需按[上游语法来源说明](https://github.com/colbymchenry/codegraph/blob/v1.6.0/src/extraction/grammars.ts)及构建记录补齐对应源码、作者和声明，包括 Pascal、CFML、CFQuery、CFScript。
- 两份 Rust 锁文件去重后共 772 个外部 crate，已将下载的 .crate 文件逐一与锁文件校验和比对，并读取包内 Cargo.toml 的许可字段。对包内缺声明的条目再按 .cargo_vcs_info.json 指向的源码提交查找。当前仅收集到 766 项候选声明，尚缺 r-efi 5.3.0 和 6.0.0、symbolic-common 12.18.3、tree-sitter-groovy 0.1.2、winapi-i686-pc-windows-gnu 和 winapi-x86_64-pc-windows-gnu 0.4.0 的对应声明或未参与发行的依据。收集到的文件仍需复核是否完整，未生成发行用 review.json。

本机实装验证仅覆盖 macOS ARM64 的隔离 DSH 主会话。其余平台的文件检查不能证明执行、系统依赖、运行权限或安装路径正确。发布前应分别保留各目标机器的安装结果和实际运行版本。
