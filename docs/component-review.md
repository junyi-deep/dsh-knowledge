# components-v2 组件来源核对

本轮核对了六个平台的自用组件包和上游来源，未发布组件包。可使用[离线准备命令](components.md)在联网设备直接从固定上游取得组件并生成自用包。组件镜像及包含第三方组件的公开 ZIP 暂不放行。

## 输入及校验结果

`node scripts/dsh-components.mjs manifest` 输出的 SHA-256 为 `cfa9299c1ec6a0d29707a134a6d538b13350ddf46aabc4adb0e02d4e69af4669`。核对[发行清单](../src/search/manifest.ts)中 15 个不同的上游文件，长度与 SHA-256 均匹配。

在 macOS ARM64 上将[准备工具](components.md)解压到含中文和空格的空目录，用 Node 26.11.1 从缓存生成六种目标的自用 ZIP。六份同名校验文件均通过，逐包检查根目录的五个文件，30 项名称、长度及 SHA-256 均匹配。另按工具说明不使用缓存，直接从上游下载并生成 Windows ARM64 自用 ZIP，校验通过。

- 对照 [XERJ 发行记录](https://api.github.com/repos/xerj-org/xerj/releases/tags/v1.0.0-rc.107)及 [CodeGraph 发行记录](https://api.github.com/repos/colbymchenry/codegraph/releases/tags/v1.6.0)，逐一核对 12 个归档的下载地址、大小及摘要，并检查展开后的 XERJ 可执行文件和 CodeGraph 各 940 个文件组成的摘要。六个 XERJ 归档中的 README.md 和 LICENSE 均与公开标签一致，比较时忽略换行符差异。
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

[首轮安装](https://github.com/junyi-deep/dsh-knowledge/actions/runs/53125869603)中，Ubuntu 24.04 两种架构均在 XERJ 启动时失败。检查原 GNU 归档的 ELF 符号版本表，x86_64 和 aarch64 都引用 `atan2f@GLIBC_2.43`。上游同版本的 DEB 复用相同二进制。保留 Ubuntu 24.04 验证环境，改用 [XERJ 1.0.0-rc.107 官方发行](https://github.com/xerj-org/xerj/releases/tag/v1.0.0-rc.107)的静态 musl 构建。两个新归档都与发行记录及 SHA256SUMS 一致，归档内 LICENSE 均与上游标签一致。

| Linux 目标 | 上游归档 SHA-256                                                   | 解包后 XERJ SHA-256                                                |
| ---------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| arm64      | `fef722bb02a0b7a847a1ff60500a122080cc184e6855294bc7a32845f0f3bcb7` | `71426300e75e15ff9bf700cb747a03325b4fa6ad15c8a0c871c3e5ac03bed8c4` |
| x64        | `9db2b69303c52b6a08475633fefa42b286f311280fd3a45c0e7aef91dd840c02` | `a70c68625f774b4cb52f0237b2c5f05b08fa9c9b72e15f31cc80639155d12bc9` |

公开分发前还需核对静态链接的 musl、工具链运行库及其他目标依赖的实际版本和声明。原清单的审核材料不能用于放行新归档。

## XERJ 发行构建与再分发范围

**六个目标均含专有代码。** [随包 README](https://github.com/xerj-org/xerj/blob/aaaebb6d45e61eed8086aac099945d7e6f276c65/README.md#L188-L190)区分了采用 Apache-2.0 的公开引擎源码与发行二进制中的专有模型代码。[上游 API 文档](https://github.com/xerj-org/xerj/blob/aaaebb6d45e61eed8086aac099945d7e6f276c65/docs/FACTS_API.md#L3-L9)列出 `xerj-infer`、`xerj-serve` 和 `xerj-exec`。[rc.107 发行说明](https://github.com/xerj-org/xerj/blob/aaaebb6d45e61eed8086aac099945d7e6f276c65/CHANGELOG.md#L37)确认本版仍包含 `/_facts`。即使 DSH 只配套 MiniLM、不下载 XERJ Query 权重，镜像原归档或将其装入 ZIP 也会分发这些代码。尚未找到明确允许第三方再分发这部分代码的条款。

**如何复核。** 按[发行清单](../src/search/manifest.ts)核对归档及解包后的 `xerj` 或 `xerj.exe` 摘要。将可执行文件按字节读取，把路径分隔符统一为 `/`。六份均可找到 `xerj-infer/src/codec.rs`、`xerj-serve/src/engine.rs`、`xerj-exec/src/episode.rs` 和 `xerj-facts/src/lib.rs`，而[公开 Cargo.lock](https://github.com/xerj-org/xerj/blob/aaaebb6d45e61eed8086aac099945d7e6f276c65/engine/Cargo.lock)没有这四个包。这些路径只能佐证源码差异，无法列全链接依赖。

**发行记录与构建记录。** 用 `gh release verify-asset` 验证六个归档，均绑定到[标签提交](https://github.com/xerj-org/xerj/commit/aaaebb6d45e61eed8086aac099945d7e6f276c65)。在 `xerj-org/xerj` 仓库按六个归档的 SHA-256 分别查询 `attestations/sha256:<摘要>`，每份只返回一条 `release/v0.2` 发行证明。未找到对应的构建证明或软件物料清单。

[上游发行流程](https://github.com/xerj-org/xerj/blob/aaaebb6d45e61eed8086aac099945d7e6f276c65/docs/RELEASING.md#L3-L25)指定 macOS 和 Windows 在 `xerj-team/xerj-release` 构建，Linux 在另行安排的 Linux 主机或 CI 构建。查询该镜像、同名标签和 Actions 时均返回 404。公开仓库[该提交的工作流](https://api.github.com/repos/xerj-org/xerj/actions/runs?head_sha=aaaebb6d45e61eed8086aac099945d7e6f276c65)中，两次 Release 均已取消且晚于[六个归档的上传时间](https://api.github.com/repos/xerj-org/xerj/releases/tags/v1.0.0-rc.107)。仍需取得能对应到这些归档的实际链接清单、构建来源、适用的再分发条款和声明。

### 公开源码与索引格式复核

2027-01-02 核对 [rc.107 公开提交](https://github.com/xerj-org/xerj/tree/aaaebb6d45e61eed8086aac099945d7e6f276c65)的 engine、xerj-ux 及发行说明、许可和工作流等 1,427 个文件，均与对应的 Git blob 一致。20 个工作区成员的 63 条本地普通依赖路径和包名均匹配。公开的 `xerj-query` 是查询解析器，专有的 XERJ Query 模型另有实现。

对照 [0.10.1 宿主调用](https://github.com/junyi-deep/dsh-knowledge/blob/v0.10.1/src/search/xerj.ts#L97-L236)，公开源码中可找到[密钥初始化](https://github.com/xerj-org/xerj/blob/aaaebb6d45e61eed8086aac099945d7e6f276c65/engine/crates/xerj-server/src/main.rs#L1206-L1251)、[节点版本](https://github.com/xerj-org/xerj/blob/aaaebb6d45e61eed8086aac099945d7e6f276c65/engine/crates/xerj-api/src/es_compat.rs#L45987-L46016)、[索引建删、批量写入与查询接口](https://github.com/xerj-org/xerj/blob/aaaebb6d45e61eed8086aac099945d7e6f276c65/engine/crates/xerj-api/src/router.rs#L312-L446)、[本地模型加载](https://github.com/xerj-org/xerj/blob/aaaebb6d45e61eed8086aac099945d7e6f276c65/engine/crates/xerj-ai/src/neural.rs#L330-L346)及[语义过滤、混合检索权重](https://github.com/xerj-org/xerj/blob/aaaebb6d45e61eed8086aac099945d7e6f276c65/engine/crates/xerj-query/src/parser.rs#L3657-L3724)的实现。本机加载 MiniLM 需要[默认启用的 neural 特性](https://github.com/xerj-org/xerj/blob/aaaebb6d45e61eed8086aac099945d7e6f276c65/engine/crates/xerj-server/Cargo.toml#L68-L93)。本轮未编译公开引擎，未验证自建版的实际排序、读取范围过滤或重启恢复。

**磁盘格式。** 公开引擎在[打开索引时](https://github.com/xerj-org/xerj/blob/aaaebb6d45e61eed8086aac099945d7e6f276c65/engine/crates/xerj-storage/src/index_store.rs#L959-L967)检查各索引目录的 `xerj_meta.json`。[新目录的 format_version 为 1，最高支持 3](https://github.com/xerj-org/xerj/blob/aaaebb6d45e61eed8086aac099945d7e6f276c65/engine/crates/xerj-storage/src/index_store.rs#L39-L73)，[超过即拒绝](https://github.com/xerj-org/xerj/blob/aaaebb6d45e61eed8086aac099945d7e6f276c65/engine/crates/xerj-storage/src/index_store.rs#L5084-L5123)。[rc.106 说明](https://github.com/xerj-org/xerj/blob/aaaebb6d45e61eed8086aac099945d7e6f276c65/CHANGELOG.md#L301-L314)曾记录发行版可写 4 或 5。

**实测使用官方 rc.107。** 同日在 macOS 27.0.1 ARM64、Node 26.11.1、DSH 0.4.0-rc.1 的[隔离 Web 会话](session-tests.md)中安装 [0.10.1 发行包](https://github.com/junyi-deep/dsh-knowledge/releases/tag/v0.10.1)，包的 SHA-256 为 `d1ec262717a32fb10d6babc18ddc4f1be20c29d5bd33d8edf6fe720f69347938`。五个组件输入均与清单一致。经面板新建库并接入合成资料，待神经索引完成、排队为零后，只读检查存储位置下 `local-search/data` 和唯一的 `dshkb-…-doc` 索引目录。仅索引目录有标记。

| 样本        | 观察时点                                                                                | format_version |
| ----------- | --------------------------------------------------------------------------------------- | -------------- |
| 粘贴 1 份   | 索引完成、宿主退出 10 秒后、重启回到原库                                                | 3 次均为 1     |
| 目录 300 份 | 索引完成，空闲 60、120、180、240、300、330、360、390 秒，宿主退出 10 秒后、重启回到原库 | 11 次均为 1    |

首轮单份测试在重启后误等初次建库入口而超时。表中记录的是改为等待原库显示后的复测结果。批量观测跨过[默认空闲期](https://github.com/xerj-org/xerj/blob/aaaebb6d45e61eed8086aac099945d7e6f276c65/engine/crates/xerj-common/src/config.rs#L994-L1003)，标记不能证明已刷盘、索引段编码兼容或重启后查询命中。

**自行构建的边界。** 公开源码缺少专有部件，无法复现六个官方可执行文件或通过 [0.10.0](https://github.com/junyi-deep/dsh-knowledge/blob/v0.10.0/src/search/managed.ts#L49-L55) 和 [0.10.1 的固定摘要校验](https://github.com/junyi-deep/dsh-knowledge/blob/v0.10.1/src/search/managed.ts#L47-L55)。如另行构建，需固定[工作流](https://github.com/xerj-org/xerj/blob/aaaebb6d45e61eed8086aac099945d7e6f276c65/.github/workflows/release.yml#L57-L214)使用的工具链和环境，更新构建标识、来源、长度与摘要，重新审核实际链接依赖及声明。在六平台分别验证安装、检索和迁移。新旧目录隔离，在原索引范围内重建并核对分块数、资料版本、范围过滤、样例检索和重启结果，通过后再切换。

## 公开源码的 Rust 依赖

在 macOS ARM64 上使用 Cargo 1.99.0，分别从 [XERJ 的 engine](https://github.com/xerj-org/xerj/tree/v1.0.0-rc.107/engine) 和 [CodeGraph 的原生内核](https://github.com/colbymchenry/codegraph/tree/v1.6.0/codegraph-kernel)按默认特性解析。以下以 Linux ARM64 的 XERJ 为例，两个项目的包名分别为 `xerj-server` 和 `codegraph-kernel`。目标使用 `aarch64`、`x86_64`，平台后缀为 `apple-darwin`、`pc-windows-msvc`、`unknown-linux-musl`（XERJ）或 `unknown-linux-gnu`（CodeGraph）。

```sh
cargo tree --locked -p xerj-server --target aarch64-unknown-linux-musl --edges normal,build --prefix none --format '{p}'
```

按外部包名与版本去重，包括构建依赖，排除工作区包和开发依赖。表中三个系统的数字均为单个架构的数量，两个架构相同。

| 组件                                                                                           | 锁文件 | macOS | Windows | Linux | 六平台并集 |
| ---------------------------------------------------------------------------------------------- | -----: | ----: | ------: | ----: | ---------: |
| [XERJ](https://github.com/xerj-org/xerj/blob/v1.0.0-rc.107/engine/Cargo.lock)                  |    740 |   587 |     579 |   574 |        608 |
| [CodeGraph](https://github.com/colbymchenry/codegraph/blob/v1.6.0/codegraph-kernel/Cargo.lock) |     73 |    70 |      70 |    70 |         71 |

两份锁文件共 772 个不同的外部 crate。此前已核对全部归档 SHA-256，收集到 766 份候选声明。本轮重新核对六平台选中的 640 个归档，均与锁文件一致。此前缺声明的六项分为两组。

- 六平台均未选中 r-efi 5.3.0 和 6.0.0、symbolic-common 12.18.3、winapi-i686-pc-windows-gnu 和 winapi-x86_64-pc-windows-gnu 0.4.0。另在 r-efi [5.3.0](https://github.com/r-efi/r-efi/blob/97b55bed1c2c91dcbf787674849f05337ff80b33/AUTHORS) 和 [6.0.0](https://github.com/r-efi/r-efi/blob/7e1b0322d31d625f81a5656096330934f9cd835d/AUTHORS) 的 AUTHORS 找到许可文本。symbolic-common 包内七个源码文件与[带许可的同版本标签](https://github.com/getsentry/symbolic/blob/12.18.3/LICENSE)一致。
- XERJ 六平台均选中 [tree-sitter-groovy 0.1.2](https://github.com/amaanq/tree-sitter-groovy/tree/70efb0b9b50f95bcbd89dcfd42b275e0304e10cf)。已核对 crate 的源码、Rust 绑定和原始清单。该提交的 Cargo.toml、package.json 和 [grammar.js](https://github.com/amaanq/tree-sitter-groovy/blob/70efb0b9b50f95bcbd89dcfd42b275e0304e10cf/grammar.js#L1-L10) 均标 MIT，作者为 Amaan Qureshi。依赖的 [Java 0.23.4](https://github.com/amaanq/tree-sitter-groovy/blob/70efb0b9b50f95bcbd89dcfd42b275e0304e10cf/package-lock.json#L1399-L1403) 的 [MIT 声明](https://github.com/tree-sitter/tree-sitter-java/blob/a1bbe92a6370bb4c15386735fbda12f2b812a923/LICENSE)（2017 Ayman Nadeem）只对应 Java 材料。该提交、crate 和同版 npm 包仍缺 Groovy 自身的完整版权与许可声明，[上游询问](https://github.com/amaanq/tree-sitter-groovy/issues/4)尚未得到维护者确认。公开引擎的 [xerj-autoindex](https://github.com/xerj-org/xerj/blob/aaaebb6d45e61eed8086aac099945d7e6f276c65/engine/crates/xerj-autoindex/Cargo.toml#L143) 也直接依赖该语法。

用 `--edges normal,no-proc-macro` 再排除构建依赖和过程宏后，XERJ 六平台仍选中六个 MPL-2.0 候选项，均未选中 colored。已逐字节对照 [option-ext 0.2.0](https://github.com/soc/option-ext/tree/272f22fc9ea1ac6b08f01704af52c4ac338df4e2) 和 [WebAuthn 0.5.5](https://github.com/kanidm/webauthn-rs/tree/d2c10d53ca5ef033d37ee6462e936e9eb72ad98c) 的五个包（base64urlsafedata、webauthn-attestation-ca、webauthn-rs、webauthn-rs-core、webauthn-rs-proto）。六个 crate 的 `src/`、原始清单和随包构建脚本共 36 个文件均与各自记录的提交一致。仍须核对发行构建有无修改，按 [MPL 第 3 节](https://www.mozilla.org/en-US/MPL/2.0/)向收件人说明如何取得实际对应的源码。

仍需核对下列运行库及第三方声明。

- 两个 Linux 文件可见 [rustc 1.100.1](https://github.com/rust-lang/rust/blob/20ddd01716a87c0fcf06ae4752d85a4abc15bcdf/src/version) 版本字符串。该版 Rust 的 [musl 工具链脚本](https://github.com/rust-lang/rust/blob/20ddd01716a87c0fcf06ae4752d85a4abc15bcdf/src/ci/docker/scripts/musl-toolchain.sh)使用带补丁的 1.2.5。还需确认两个目标实际使用的 libc 和工具链运行库。
- [XERJ 控制台](https://github.com/xerj-org/xerj/blob/v1.0.0-rc.107/engine/crates/xerj-console-api/Cargo.toml)启用内置 OpenSSL，[自动索引](https://github.com/xerj-org/xerj/blob/v1.0.0-rc.107/engine/crates/xerj-autoindex/Cargo.toml)启用内置 SQLite。归档中的版本线索包括 OpenSSL 3.6.3（Windows）、SQLite 3.46.0（六平台）和 jemalloc 5.3.0-1-ge13ca99…（macOS、Linux）。需核对这些库及 zstd 等嵌入源码的独立声明。
- XERJ 归档含 [Apache-2.0 许可](https://github.com/xerj-org/xerj/blob/v1.0.0-rc.107/LICENSE)，仍需将[项目 NOTICE](https://github.com/xerj-org/xerj/blob/v1.0.0-rc.107/NOTICE)和 [Unicode 18.0.0 转换表](https://github.com/xerj-org/xerj/blob/v1.0.0-rc.107/engine/crates/xerj-fts/src/t2s_table.rs)的归属及许可纳入发行声明。

## CodeGraph 语法与声明

六个归档均含原生内核。已用 `gh attestation verify` 指定仓库和 `.github/workflows/release.yml` 校验六份构建证明，均指向[同一次构建](https://github.com/colbymchenry/codegraph/actions/runs/32991644939)。[构建提交与 v1.6.0 的差异](https://github.com/colbymchenry/codegraph/compare/b59023f01b1837985812a32aafe547083f3b8ce9...dfccdf62547fcd76d343344d823a0e1998d3a89f)仅为 CHANGELOG.md。仍需随发行物提供[项目许可](https://github.com/colbymchenry/codegraph/blob/v1.6.0/LICENSE)、[Node 第三方声明](https://github.com/nodejs/node/blob/v24.16.0/LICENSE)和依赖声明。

**原生语法。** 依据[内核构建脚本](https://github.com/colbymchenry/codegraph/blob/v1.6.0/codegraph-kernel/build.rs)，逐一比对四个语法的 parser.c、scanner.c 及三个头文件，20 个文件均与对应上游一致。[Kotlin 0.3.8](https://github.com/fwcd/tree-sitter-kotlin/blob/0.3.8/LICENSE) 的 MIT 声明（2019 fwcd）需另附。[Lua 0.4.1](https://github.com/tree-sitter-grammars/tree-sitter-lua/blob/v0.4.1/LICENSE.md)、[Scala 0aca5d0](https://github.com/tree-sitter/tree-sitter-scala/blob/0aca5d0a6fe115b16d55cb100e1bb05e7fb11385/LICENSE) 和 [Dart d4d8f3e](https://github.com/UserNobody14/tree-sitter-dart/blob/d4d8f3e337d8be23be27ffc35a0aef972343cd54/LICENSE) 的许可文件均与内核源码中的副本一致。

**WebAssembly。** [npm 锁文件](https://github.com/colbymchenry/codegraph/blob/v1.6.0/package-lock.json)对应的 12 项生产依赖均有许可文件，11 项标 MIT，tree-sitter-wasms 标 Unlicense。各平台有 68 个 WebAssembly 文件，含 web-tree-sitter 的 3 个运行时文件，另外两组如下。

- **聚合包内 36 个语法。** 全部与 [tree-sitter-wasms 0.1.13](https://registry.npmjs.org/tree-sitter-wasms/0.1.13) 一致。依 npm 记录的 gitHead 找到[构建脚本](https://github.com/Gregoor/tree-sitter-wasms/blob/3e88dc9e36b4e8bf752ce53bea61e4b67282a2bb/build.ts)和[锁文件](https://github.com/Gregoor/tree-sitter-wasms/blob/3e88dc9e36b4e8bf752ce53bea61e4b67282a2bb/pnpm-lock.yaml)。已校验 31 个 npm 输入包的完整性摘要并取得 4 个指定提交的 Git 输入（Dart、ReScript、Solidity、Vue）。35 项输入中 TypeScript 同时生成 TSX。34 项附有许可文件，其中 Elixir 另有 NOTICE。2027-01-02 复核 36 个语法的解析表，34 项与锁定输入的 parser.c 逐表一致，Swift 与同版 crate 的 parser.c 逐表一致，ReScript 的状态及动作重新编号后可逐项对应。尚未从源码重建全部 WASM。
- **[直接随附的 29 个语法](https://github.com/colbymchenry/codegraph/tree/v1.6.0/src/extraction/wasm)。** 均与标签内的二进制一致。2027-01-02 对 macOS ARM64 归档复核，23 项用公开源码重建后逐字节一致，含按 CodeGraph 补丁修改的 COBOL、VB.NET 和按[构建记录](https://github.com/colbymchenry/codegraph/pull/1165)选取的 Erlang。CFML、CFQuery、CFScript 还与 [cfmleditor v0.26.29 的成品](https://github.com/cfmleditor/tree-sitter-cfml/tree/5279bde9b31d54efa68efb77a4b18ee9508518e4/docs)相同。R、Luau、[ArkTS 0.2.0](https://registry.npmjs.org/tree-sitter-arkts/0.2.0)、[HCL 1.2.0 中的 Terraform](https://registry.npmjs.org/@tree-sitter-grammars/tree-sitter-hcl/1.2.0) 和 Dart 只匹配上游成品。Scala 仅编译器元数据与长度不同，未计入重建一致。两组同名的 17 项中仅 Dart 逐字节一致。

[逐项来源、摘要和复核方法](component-review/codegraph-wasm.md)区分完整重建与解析表比对。两者都不能单独确定原构建环境或授权范围。

**Pascal。** [引入提交](https://github.com/colbymchenry/codegraph/commit/77135445db0d5af66a0af57e176d73669a6b3767)删除了[旧依赖 0.10.2](https://github.com/colbymchenry/codegraph/blob/e377a957b996c27848a607e9b2f42189ec709a16/package-lock.json#L2585-L2591)。现已用对应修订和 WASI SDK 29.0 两次重建出相同的完整 WASM。[MIT 声明](https://github.com/Isopod/tree-sitter-pascal/blob/042119eca2e18a60e56317fb06ee3ba5c32cb447/LICENSE)注明 2018 Benjamin Gray。重建结果无法区分编译输入相同的其他修订。

**QL。** [npm 1.0.0](https://registry.npmjs.org/tree-sitter-ql/1.0.0) 的 grammar.js、package.json 与[对应提交](https://github.com/tree-sitter/tree-sitter-ql/tree/1f9af7fe99cff88d0ea263a0716d0c7e050cac4c)一致，清单列 Sam Lanning 和 MIT。该提交未收录 npm 包中的生成文件。聚合包 [0.1.6](https://registry.npmjs.org/tree-sitter-wasms/0.1.6) 至 0.1.13 连续八版 QL 产物相同，最早一份早于[补入许可的提交](https://github.com/tree-sitter/tree-sitter-ql/commit/76ee7b9d9b096ca288f67ad0486ea762f9c941b1)。[维护者回复](https://github.com/tree-sitter/tree-sitter-ql/issues/13#issuecomment-2098230464)确认补入 [MIT 许可](https://github.com/tree-sitter/tree-sitter-ql/blob/76ee7b9d9b096ca288f67ad0486ea762f9c941b1/LICENSE)（2019–2024 GitHub, Inc.），未指明该版权行是否适用于 1.0.0 及 npm 生成文件。[两次提交之间](https://github.com/tree-sitter/tree-sitter-ql/compare/1f9af7fe99cff88d0ea263a0716d0c7e050cac4c...76ee7b9d9b096ca288f67ad0486ea762f9c941b1)修改了 grammar.js 并新增 src/parser.c。

**许可字段与随附文本。** 两个语法的 package.json 标 ISC，同一修订另有明确的 MIT 声明。

- [Dart](https://github.com/UserNobody14/tree-sitter-dart/blob/d4d8f3e337d8be23be27ffc35a0aef972343cd54/package.json) 的维护者[同意并合并 MIT 许可](https://github.com/UserNobody14/tree-sitter-dart/pull/27#issuecomment-1120243722)。固定修订的 [Cargo.toml](https://github.com/UserNobody14/tree-sitter-dart/blob/d4d8f3e337d8be23be27ffc35a0aef972343cd54/Cargo.toml) 也标 MIT，[LICENSE](https://github.com/UserNobody14/tree-sitter-dart/blob/d4d8f3e337d8be23be27ffc35a0aef972343cd54/LICENSE) 与合并时相比只更新了版权年份（2020–2023 UserNobody14 and others）。
- [VB.NET](https://github.com/govindbanura/tree-sitter-vbnet/blob/538b7087bf80e86004531b392fe1186379c0a2b5/package.json) 的 [README](https://github.com/govindbanura/tree-sitter-vbnet/blob/538b7087bf80e86004531b392fe1186379c0a2b5/README.md#license) 明确指定 MIT 并指向同一提交的 [LICENSE](https://github.com/govindbanura/tree-sitter-vbnet/blob/538b7087bf80e86004531b392fe1186379c0a2b5/LICENSE)（2025 Govind Banura）。

应保留这两份 MIT 文本供审核，仍需核实 ISC 字段的适用范围以及修改后产物的声明。

此次未生成发行用 `review.json`。各平台的文件核对不能证明实际安装成功，实装范围以[验证记录](validation.md)为准。
