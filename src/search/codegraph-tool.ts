import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { assets, graphRelease as release, platform as target } from './manifest.ts'
import { readdir } from 'node:fs/promises'
import { accessSync, chmodSync, constants, existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { environment, toolPaths } from '../shared/tool-paths.ts'
import { promisify } from 'node:util'
import type { NetworkPreferences } from './download-network.ts'
import { hash, privateDir } from './managed.ts'
import { IndexError } from './xerj.ts'

const win = process.platform === 'win32'
const tar = win ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar'
const bundle = 'codegraph-' + target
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
export function externalBundle() {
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

export async function unpackGraph(dir: string, file: string, signal: AbortSignal) {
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

// Digest every file including imported JavaScript, the native kernel and
// the bundled Node runtime. Reject links, extra executable files and shims.
export async function validGraph(dir: string, signal: AbortSignal) {
  try {
    if (identify(dir)?.version !== release || realpathSync(dir) !== dir) return false
    const entries = await readdir(dir, { recursive: true, withFileTypes: true })
    const files: string[] = []
    for (const entry of entries) {
      if (entry.isDirectory()) continue
      if (!entry.isFile()) return false
      const path = join(entry.parentPath, entry.name)
        .slice(dir.length + 1)
        .replaceAll('\\', '/')
      if (path !== 'verified.json') files.push(path)
    }
    if (files.length !== 940) return false
    files.sort()
    const checksums: string[][] = []
    for (let i = 0; i < files.length; i += 16) {
      checksums.push(
        ...(await Promise.all(
          files.slice(i, i + 16).map(async (p) => [p, await hash(join(dir, p), signal)]),
        )),
      )
    }
    return createHash('sha256').update(JSON.stringify(checksums)).digest('hex') === assets?.graph.installed
  } catch {
    signal.throwIfAborted()
    return false
  }
}

export class CodeGraphTool {
  readonly assets: string
  private root: string
  private sandbox: string
  private life = new AbortController()
  private active = new Set<Promise<string>>()
  constructor(
    home: string,
    private network: NetworkPreferences,
  ) {
    this.root = join(home, 'local-codegraph')
    this.assets = join(this.root, release + '-' + target)
    this.sandbox = join(this.root, 'sandbox')
  }
  async status() {
    const installed = identify(this.assets)?.version === release
    return {
      installed,
      external: false,
      available: installed,
      supported: !!assets,
      running: this.active.size > 0,
      phase: '',
      bytes: 0,
      error: '',
      version: release,
      folder: this.root,
      network: this.network.current(),
    }
  }
  async probe(base: string, cwd: string, signal: AbortSignal) {
    const version = await this.invoke(base, cwd, ['--version'], signal)
    if (version.trim() !== release) throw new IndexError('CodeGraph 版本检查失败')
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
    const base = this.assets
    if (!(await validGraph(base, joined))) throw new IndexError('CodeGraph 校验失败，请重新准备组件')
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
    await Promise.allSettled([...this.active])
  }
}
