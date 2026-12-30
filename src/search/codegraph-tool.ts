import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { environment, toolPaths } from '../shared/tool-paths.ts'
import { promisify } from 'node:util'
import type { NetworkPreferences } from './download-network.ts'
import { downloadVerified, hash, privateDir } from './managed.ts'
import { IndexError } from './xerj.ts'

const release = '1.6.0'
const target = process.platform + '-' + process.arch
// https://github.com/colbymchenry/codegraph/releases/download/v1.6.0/SHA256SUMS
const digests: Record<string, string> = {
  'darwin-arm64': '1c73033512d55f67be04717e81532e8beaf7be6fb8531f51a179fa23064ad480',
  'darwin-x64': 'cb86a2b62ee676b62a56bf8423600e7d867e752e57f323cdc98c0f6236efd908',
  'linux-arm64': '6dc935a7b8f1a61e688a578b98ea34680eb2e36d7b91db079d64f4011f1a668f',
  'linux-x64': 'de3391f79ed42622d937e6cd5b7642a7ea8bb7d1473607e80b879ba73ef216b0',
  'win32-arm64': '3ca980010bd718a6b5e75be1145806ae6491afb1a59a2cec6cee4bf5c39f1b3a',
  'win32-x64': 'cd76c3c3391f2d40abef12b142151950b6d77abc2d8429e648f89eaa90f5b68a',
}
const win = process.platform === 'win32'
const tar = win ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar'
const bundle = 'codegraph-' + target
const archive = bundle + (win ? '.zip' : '.tar.gz')
const url = 'https://github.com/colbymchenry/codegraph/releases/download/v' + release + '/' + archive
const runtime = win ? 'node.exe' : 'node'
const entry = 'lib/dist/bin/codegraph.js'
const files = [runtime, entry, 'lib/kernel/codegraph-kernel.node']
const exec = promisify(execFile)

function identify(dir: string) {
  try {
    const manifest = join(dir, 'lib', 'package.json')
    const stat = lstatSync(manifest, { throwIfNoEntry: false })
    if (!stat?.isFile() || stat.size > 128 * 1024) return
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'))
    if (pkg.name !== '@colbymchenry/codegraph' || !/^1\.6\.\d+$/.test(pkg.version)) return
    accessSync(join(dir, runtime), constants.X_OK)
    if (files.every((f) => lstatSync(join(dir, f)).isFile()))
      return { dir: realpathSync(dir), version: String(pkg.version) }
  } catch {
    // Unrelated command, broken symlink or incomplete install.
  }
}

// Discover the vendor bundle directly. Running arbitrary PATH shims can trigger
// npm downloads, global upgrades and agent setup, even for a version check.
function externalBundle() {
  const local = win
    ? join(environment('LOCALAPPDATA') || join(homedir(), 'AppData', 'Local'), 'codegraph')
    : undefined
  for (const root of [environment('CODEGRAPH_INSTALL_DIR'), local, join(homedir(), '.codegraph')]) {
    if (!root || !isAbsolute(root)) continue
    for (const dir of [
      root,
      join(root, 'current'),
      join(root, bundle),
      join(root, 'bundles', target + '-' + release),
    ]) {
      const found = identify(dir)
      if (found) return found
    }
  }
  for (const path of toolPaths()) {
    const bin = (win ? ['codegraph.cmd', 'codegraph.exe', 'codegraph.ps1'] : ['codegraph'])
      .map((name) => join(path, name))
      .find((file) => existsSync(file))
    if (!bin) continue
    try {
      const dir = dirname(realpathSync(bin))
      for (const base of [
        dir,
        dirname(dir),
        join(dirname(dir), bundle),
        join(dir, 'node_modules', '@colbymchenry', bundle),
        join(dir, 'node_modules', '@colbymchenry', 'codegraph', 'node_modules', '@colbymchenry', bundle),
      ]) {
        const found = identify(base)
        if (found) return found
      }
    } catch {}
  }
}

function isolatedEnv(home: string): NodeJS.ProcessEnv {
  return {
    HOME: home,
    USERPROFILE: home,
    TMP: home,
    TEMP: home,
    TMPDIR: home,
    XDG_CACHE_HOME: home,
    XDG_CONFIG_HOME: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    PATH: win ? dirname(tar) : '/usr/bin:/bin',
    ...(win ? { SystemRoot: process.env.SystemRoot } : {}),
    CI: '1',
    NO_COLOR: '1',
    DO_NOT_TRACK: '1',
    CODEGRAPH_TELEMETRY: '0',
    CODEGRAPH_NO_UPDATE_CHECK: '1',
    CODEGRAPH_NO_DOWNLOAD: '1',
    CODEGRAPH_NO_INSTALL_REFRESH: '1',
    CODEGRAPH_NO_DAEMON: '1',
    CODEGRAPH_NO_WATCH: '1',
    CODEGRAPH_NO_PROMPT_HOOK: '1',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
  }
}

async function unpack(dir: string, file: string, signal: AbortSignal) {
  const opts = {
    signal,
    cwd: dir,
    env: isolatedEnv(dir),
    timeout: 120000,
    windowsHide: true,
    maxBuffer: 8 * 1024 ** 2,
  }
  const { stdout } = await exec(tar, ['-tf', file], opts)
  for (const name of stdout.split(/\r?\n/).filter(Boolean)) {
    if (!name.startsWith(bundle + '/') || /[\\:]/.test(name) || name.split('/').includes('..'))
      throw new IndexError('CodeGraph 安装包目录异常，已停止安装')
  }
  await exec(tar, ['-xf', file], opts)
  const staged = join(dir, bundle)
  privateDir(staged)
  if (!win) chmodSync(join(staged, runtime), 0o700)
  if (identify(staged)?.version !== release) throw new IndexError('CodeGraph 安装包不完整或版本不匹配')
  return staged
}

export class CodeGraphTool {
  afterInstall?: () => void
  private root: string
  private assets: string
  private sandbox: string
  private network: NetworkPreferences
  private life = new AbortController()
  private job?: Promise<void>
  private controller?: AbortController
  private active = new Set<Promise<string>>()
  private checked?: Promise<boolean>
  private fingerprint = ''
  private phase = ''
  private bytes = 0
  private error = ''
  constructor(home: string, network: NetworkPreferences) {
    this.network = network
    this.root = join(home, 'local-codegraph')
    this.assets = join(this.root, release + '-' + target)
    this.sandbox = join(this.root, 'sandbox')
  }
  private async installed() {
    const marker = join(this.assets, 'verified.json')
    const found = identify(this.assets)
    if (!found || found.dir !== this.assets || found.version !== release) return false
    const stamp = [...files, 'verified.json']
      .map((f) => {
        const stat = lstatSync(join(this.assets, f), { throwIfNoEntry: false, bigint: true })
        return stat?.isFile() ? String(stat.ino) + '/' + stat.ctimeNs : ''
      })
      .join(',')
    if (this.fingerprint !== stamp) this.checked = undefined
    this.fingerprint = stamp
    this.checked ??= (async () => {
      const stat = lstatSync(marker)
      if (!stat.isFile() || stat.size > 8192) return false
      const record = JSON.parse(readFileSync(marker, 'utf8'))
      if (record.archive !== archive || record.digest !== digests[target]) return false
      for (const f of files)
        if ((await hash(join(this.assets, f), this.life.signal)) !== record.hashes[f]) return false
      return true
    })().catch(() => false)
    return this.checked
  }
  async status() {
    const installed = await this.installed()
    const external = installed || this.job ? undefined : externalBundle()
    return {
      installed,
      external: !!external,
      externalPath: external?.dir,
      available: installed || !!external,
      supported: !!digests[target] && existsSync(tar),
      running: this.active.size > 0,
      phase: this.phase,
      bytes: this.bytes,
      error: this.error,
      version: installed ? release : external?.version || release,
      folder: this.root,
      network: this.network.current(),
    }
  }
  async install() {
    this.life.signal.throwIfAborted()
    const status = await this.status()
    if (this.job || status.installed) return this.status()
    if (!status.supported) throw new IndexError('当前平台缺少 CodeGraph 安装包或系统 tar')
    this.controller = new AbortController()
    const signal = AbortSignal.any([this.controller.signal, this.life.signal])
    this.phase = '准备下载'
    this.bytes = 0
    this.error = ''
    this.job = this.setup(signal)
      .catch((err) => {
        this.error = signal.aborted
          ? '已取消安装'
          : err instanceof IndexError
            ? err.message
            : 'CodeGraph 安装未完成，请检查网络、系统 tar 和磁盘权限后重试。'
      })
      .finally(() => {
        this.phase = ''
        this.controller = undefined
        this.job = undefined
        if (!this.error && !signal.aborted) this.afterInstall?.()
      })
    return this.status()
  }
  cancel() {
    this.controller?.abort()
  }
  private async setup(signal: AbortSignal) {
    privateDir(this.root)
    const space = statfsSync(this.root)
    if (space.bavail * space.bsize < 512 * 1024 ** 2)
      throw new IndexError('安装 CodeGraph 至少需要 512 MiB 可用磁盘空间')
    const dir = join(this.root, '.install-' + randomUUID())
    privateDir(dir)
    try {
      const file = join(dir, archive)
      const client = await this.network.open()
      try {
        this.phase = '下载 CodeGraph'
        await downloadVerified(
          url,
          file,
          digests[target],
          signal,
          (bytes) => {
            this.bytes = bytes
          },
          client,
        )
      } finally {
        await client.close()
      }
      this.phase = '校验并解压 CodeGraph'
      const staged = await unpack(dir, file, signal)
      const hashes: Record<string, string> = {}
      for (const f of files) hashes[f] = await hash(join(staged, f), signal)
      writeFileSync(
        join(staged, 'verified.json'),
        JSON.stringify({ archive, digest: digests[target], hashes }),
        { flag: 'wx', mode: 0o600 },
      )
      const version = await this.invoke(staged, dir, ['--version'], signal)
      if (version.trim() !== release) throw new IndexError('CodeGraph 版本检查失败')
      signal.throwIfAborted()
      const old = dir + '-previous'
      if (existsSync(this.assets)) renameSync(this.assets, old)
      try {
        renameSync(staged, this.assets)
        this.checked = undefined
      } catch (err) {
        if (existsSync(old)) renameSync(old, this.assets)
        throw err
      }
      rmSync(old, { recursive: true, force: true })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  private async invoke(base: string, cwd: string, args: string[], signal: AbortSignal) {
    privateDir(this.root)
    privateDir(this.sandbox)
    try {
      signal.throwIfAborted()
      const { stdout } = await exec(
        join(base, runtime),
        ['--liftoff-only', '--disable-warning=ExperimentalWarning', join(base, entry), ...args],
        {
          cwd,
          env: { ...isolatedEnv(this.sandbox), GIT_CEILING_DIRECTORIES: dirname(cwd) },
          signal,
          timeout: 300000,
          maxBuffer: 4 * 1024 ** 2,
          windowsHide: true,
        },
      )
      return stdout
    } catch {
      signal.throwIfAborted()
      throw new IndexError('CodeGraph 执行失败，请检查组件版本、运行权限和可用磁盘空间')
    }
  }
  async run(directory: string, args: string[], signal: AbortSignal): Promise<string> {
    if (args.length !== 2 || !['init --yes', 'sync --quiet', 'status --json'].includes(args.join(' ')))
      throw new IndexError('不支持的 CodeGraph 操作')
    const key = basename(dirname(directory))
    const marker = join(dirname(directory), '.dsh-managed')
    if (
      !isAbsolute(directory) ||
      basename(directory) !== 'project' ||
      !/^[0-9a-f]{64}$/.test(key) ||
      !lstatSync(marker, { throwIfNoEntry: false })?.isFile() ||
      readFileSync(marker, 'utf8') !== key ||
      !lstatSync(directory).isDirectory() ||
      realpathSync(directory) !== directory
    )
      throw new IndexError('CodeGraph 快照目录不可用')
    const joined = AbortSignal.any([this.life.signal, signal])
    joined.throwIfAborted()
    const base = (await this.installed()) ? this.assets : externalBundle()?.dir
    if (!base) throw new IndexError('请先在库设置中安装 CodeGraph')
    const task = this.invoke(base, directory, args, joined)
    this.active.add(task)
    try {
      return await task
    } finally {
      this.active.delete(task)
    }
  }
  async close() {
    this.life.abort()
    await Promise.allSettled([this.job, this.checked, ...this.active])
  }
}
