import { createHash, randomUUID } from 'node:crypto'
import {
  createWriteStream,
  createReadStream,
  existsSync,
  lstatSync,
  readFileSync,
  mkdirSync,
  rmSync,
  chmodSync,
  statfsSync,
  writeFileSync,
  realpathSync,
} from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { join, isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import { environment, toolPaths } from '../shared/tool-paths.ts'
import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { promisify } from 'node:util'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { setTimeout as pause } from 'node:timers/promises'
import { assets, models, previousEngine, xerjRelease as release } from './manifest.ts'
import { IndexError, xerj } from './xerj.ts'
import { NetworkPreferences, type DownloadClient } from './download-network.ts'

// Colon is invalid in a user-supplied credential name, so old servers cannot collide.
export const localRef = 'managed:xerj'
const platform = process.platform
export const executable = platform === 'win32' ? 'xerj.exe' : 'xerj'
export const tar =
  platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar'
const GiB = 1024 ** 3
export function privateDir(dir: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (!lstatSync(dir).isDirectory() || realpathSync(dir) !== dir)
    throw new IndexError('本机检索目录不可用，请检查链接或权限')
}
export async function hash(file: string, signal: AbortSignal) {
  if (!lstatSync(file).isFile()) throw new IndexError('本机组件文件异常，请重新安装')
  const h = createHash('sha256')
  for await (const chunk of createReadStream(file, { signal })) h.update(chunk)
  return h.digest('hex')
}
// An existing v1 Linux installation can still be used on newer GNU hosts.
// Check compatibility only for the previously pinned digest, and still run
// the full launch and semantic-backend probe before enabling the library.
export function validInstalledEngine(digest: string) {
  if (digest === assets?.engine.installed) return true
  if (digest !== previousEngine?.installed) return false
  const report = process.report.getReport() as { header?: { glibcVersionRuntime?: string } }
  const [major, minor] = (report.header?.glibcVersionRuntime || '').split('.').map(Number)
  return major > 2 || (major === 2 && minor >= 43)
}
// Only fixed HTTPS assets are accepted. The digest is part of this build,
// never taken from the download site at runtime.
export async function downloadVerified(
  url: string,
  path: string,
  expected: string,
  signal: AbortSignal,
  progress: (size: number) => void,
  client: Pick<DownloadClient, 'get'>,
  size: number,
) {
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(600000)])
  const partial = lstatSync(path, { throwIfNoEntry: false })
  if (partial && (!partial.isFile() || partial.nlink !== 1))
    throw new IndexError('下载缓存异常，请检查组件目录')
  if (partial && partial.size >= size) rmSync(path)
  const offset = partial && partial.size < size ? partial.size : 0
  const origin = new URL(url).hostname
  const domains =
    origin === 'github.com'
      ? [
          'github.com',
          'release-assets.githubusercontent.com',
          'objects.githubusercontent.com',
          'github-releases.githubusercontent.com',
        ]
      : origin === 'huggingface.co'
        ? [
            'huggingface.co',
            'cas-bridge.xethub.hf.co',
            'cdn-lfs.huggingface.co',
            'cdn-lfs.hf.co',
            'cdn-lfs-us-1.hf.co',
            'cdn-lfs-eu-1.hf.co',
          ]
        : []
  let location = new URL(url)
  for (let i = 0; i < 6; i++) {
    if (
      location.protocol !== 'https:' ||
      location.port ||
      location.username ||
      location.password ||
      !(
        domains.includes(location.hostname) ||
        (origin === 'huggingface.co' && location.hostname.endsWith('.cdn.hf.co'))
      )
    )
      break
    const response = await client.get(location, timeout, offset)
    const next = response.headers.get('location')
    if (next && response.status >= 300 && response.status < 400) {
      await response.body?.cancel()
      const resolved = URL.parse(next, location)
      if (!resolved) break
      location = resolved
      continue
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      throw new IndexError(
        '下载 ' +
          path.split(/[\\/]/).at(-1) +
          ' 失败，HTTP ' +
          response.status +
          (origin === 'github.com' ? '。请检查 GitHub 网络后重试' : '。请检查 Hugging Face 网络后重试'),
      )
    }
    const resume = response.status === 206
    if (
      resume &&
      response.headers.get('content-range') !== 'bytes ' + offset + '-' + (size - 1) + '/' + size
    ) {
      await response.body.cancel()
      rmSync(path, { force: true })
      throw new IndexError('组件续传范围错误，请重试')
    }
    if (!resume && offset) rmSync(path)
    let received = resume ? offset : 0
    const body = response.body as unknown as AsyncIterable<Uint8Array>
    async function* checked() {
      for await (const chunk of body) {
        received += chunk.length
        if (received > size) throw new IndexError('组件包超出预期大小，已停止安装')
        progress(received)
        yield chunk
      }
    }
    await pipeline(
      checked(),
      createWriteStream(path, { mode: 0o600, flags: resume && offset ? 'a' : 'wx', flush: true }),
      { signal: timeout },
    )
    if (received !== size) throw new IndexError('组件传输中断，可继续下载')
    if ((await hash(path, timeout)) !== expected) {
      rmSync(path)
      throw new IndexError('组件 SHA-256 校验不一致，已拒绝安装')
    }
    return
  }
  throw new IndexError('组件下载地址异常，已停止安装')
}
export async function unpackEngine(file: string, out: string, signal: AbortSignal) {
  // Extract only the verified executable to a fresh file. No archive path,
  // symbolic link or executable from PATH is used as an output target.
  const { stdout } = await promisify(execFile)(tar, ['-tf', file], {
    signal,
    windowsHide: true,
    timeout: 30000,
  })
  const names = stdout
    .split(/\r?\n/)
    .filter((n) => /^(?:[\w.-]+\/)*xerj(?:\.exe)?$/.test(n) && n.split('/').at(-1) === executable)
  if (names.length !== 1) throw new IndexError('没有找到适用于本机的 XERJ 可执行文件')
  const p = spawn(tar, ['-xOf', file, names[0]], {
    signal,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  const [exit] = await Promise.all([
    once(p, 'close'),
    pipeline(p.stdout, createWriteStream(out, { flags: 'wx', mode: 0o700 }), { signal }),
  ])
  if (exit[0] !== 0) throw new IndexError('XERJ 解压失败，请检查系统 tar 工具')
  if (platform !== 'win32') chmodSync(out, 0o700)
}
async function ports() {
  const servers = Array.from({ length: 3 }, () => createServer())
  try {
    for (const s of servers) {
      s.listen(0, '127.0.0.1')
      await once(s, 'listening')
    }
    return servers.map((s) => (s.address() as { port: number }).port)
  } finally {
    for (const s of servers) s.close()
  }
}
function room(dir: string, writing = false) {
  const d = statfsSync(dir),
    bytes = d.bavail * d.bsize
  // A startup probe creates only a throwaway empty index. Leave the
  // service's real disk check in force and reserve bulk capacity on writes.
  if (writing && bytes < 3 * GiB) throw new IndexError('剩余空间不足 3 GiB，请先清理磁盘或使用已有服务')
  // Use the default 5% reserve on smaller disks. Large disks retain at least 8 GiB.
  const threshold = Math.max(95, Math.min(98, Math.floor(100 - (800 * GiB) / (d.bsize * d.blocks))))
  const reserve = (d.blocks * d.bsize * (100 - threshold)) / 100
  if (writing && bytes <= reserve)
    throw new IndexError(
      '本机 XERJ 已达到磁盘写保护阈值，当前剩余 ' +
        (bytes / GiB).toFixed(2) +
        ' GiB。请保留超过 ' +
        (Math.ceil((reserve / GiB) * 10) / 10).toFixed(1) +
        ' GiB 可用空间后重试。文档和源码仍可在本地检索。',
    )
  return threshold
}
export function externalXerj() {
  const paths = toolPaths()
  if (platform === 'win32') {
    const local = environment('LOCALAPPDATA') || join(homedir(), 'AppData', 'Local')
    for (const root of [
      environment('XERJ_INSTALL_DIR'),
      join(local, 'xerj'),
      join(local, 'Programs', 'xerj'),
      join(homedir(), '.xerj'),
    ]) {
      if (!root || !isAbsolute(root)) continue
      paths.add(root)
      paths.add(join(root, 'bin'))
    }
  }
  for (const dir of paths) {
    try {
      const file = realpathSync(join(dir, executable))
      if (lstatSync(file).isFile()) return file
    } catch {}
  }
}
type Connection = { url: string; key: string }
export class ManagedXerj {
  readonly network: NetworkPreferences
  private root: string
  readonly assets: string
  private data: string
  private child?: ChildProcess
  private life = new AbortController()
  private boot?: Promise<Connection>
  private draining?: Promise<void>
  private error = ''
  constructor(home: string, staged?: string) {
    this.network = new NetworkPreferences(home)
    this.root = join(home, 'local-search')
    this.assets = staged || join(this.root, release + '-' + platform + '-' + process.arch)
    this.data = join(this.root, 'data')
  }
  status() {
    const installed = [executable, ...Object.keys(models).map((n) => join('model', n))].every((name) =>
      lstatSync(join(this.assets, name), { throwIfNoEntry: false })?.isFile(),
    )
    return {
      installed,
      external: false,
      supported: !!assets,
      running: !!this.child && !!this.boot,
      version: release,
      phase: '',
      bytes: 0,
      error: this.error,
      folder: this.root,
      network: this.network.current(),
    }
  }
  async probe(signal: AbortSignal) {
    const abort = () => this.life.abort()
    signal.addEventListener('abort', abort, { once: true })
    try {
      signal.throwIfAborted()
      const { url, key } = await this.launch(false)
      const api = xerj(url, key, signal)
      const version = await api.version()
      if (!version.includes(release)) throw new IndexError('本机 XERJ 版本不匹配 · ' + version)
      await api.create('dsh-component-check')
      if ((await api.backend('dsh-component-check')) !== 'neural')
        throw new IndexError('本机 XERJ 无法加载配套语义模型')
    } finally {
      signal.removeEventListener('abort', abort)
      await this.close()
    }
  }
  connect(signal: AbortSignal): Promise<Connection> {
    signal.throwIfAborted()
    // A new library may become active while the previous process is exiting.
    if (this.draining) return this.draining.then(() => this.connect(signal))
    if (!this.boot)
      this.boot = this.launch().catch(async (e) => {
        await this.stop()
        this.error = e instanceof IndexError ? e.message : '无法启动本机检索，请检查运行权限或重新安装'
        this.boot = undefined
        throw e instanceof IndexError
          ? e
          : new IndexError('本机 XERJ 启动失败，请检查磁盘、模型或重新安装组件')
      })
    return this.boot
  }
  private async launch(writing = true) {
    const signal = this.life.signal
    signal.throwIfAborted()
    if (!this.status().installed) throw new IndexError('请先在库设置中完成本机 XERJ 安装')
    privateDir(this.root)
    privateDir(this.assets)
    privateDir(this.data)
    const flood = room(this.root, writing)
    const bin = join(this.assets, executable),
      model = join(this.assets, 'model')
    if (!validInstalledEngine(await hash(bin, signal)))
      throw new IndexError('本机 XERJ 校验不一致，请重新安装')
    for (const [name, digest] of Object.entries(models))
      if ((await hash(join(model, name), signal)) !== digest) throw new IndexError('模型校验失败，请重新安装')
    const [http, rest, grpc] = await ports()
    const file = join(this.root, 'node-' + randomUUID() + '.toml')
    writeFileSync(
      file,
      [
        '[server]',
        'bind_address = "127.0.0.1"',
        'data_dir = ' + JSON.stringify(this.data),
        'es_compat_port = ' + http,
        'rest_port = ' + rest,
        'grpc_port = ' + grpc,
        '[auth]',
        'enabled = true',
        '[embedding]',
        'mode = "neural"',
        'local_model_dir = ' + JSON.stringify(model),
        '[rerank]',
        'enabled = false',
        '[limits]',
        'disk_flood_stage_percent = ' + flood,
      ].join('\n') + '\n',
      { mode: 0o600, flag: 'wx' },
    )
    signal.throwIfAborted()
    const env: NodeJS.ProcessEnv = {
      HOME: this.root,
      TMPDIR: this.root,
      XDG_CACHE_HOME: this.root,
      XERJ_EMBED_DEVICE: 'cpu',
    }
    if (platform === 'win32')
      Object.assign(env, {
        SystemRoot: process.env.SystemRoot,
        TEMP: this.root,
        TMP: this.root,
        USERPROFILE: this.root,
      })
    const child = (this.child = spawn(bin, ['--config', file], {
      cwd: this.root,
      env,
      stdio: 'ignore',
      windowsHide: true,
    }))
    const cleanup = () => {
      try {
        rmSync(file, { force: true })
      } catch {
        /* offline profile */
      }
      if (this.child === child) {
        this.child = undefined
        this.boot = undefined
      }
    }
    child.once('exit', cleanup)
    child.once('error', cleanup)
    const url = 'http://127.0.0.1:' + http
    const deadline = Date.now() + 45000
    while (Date.now() < deadline && child === this.child) {
      await pause(180, undefined, { signal })
      try {
        const key = readFileSync(join(this.data, 'admin.key'), 'utf8').trim()
        if (!key) continue
        const response = await fetch(url + '/_nodes', {
          headers: { Authorization: 'ApiKey ' + key },
          signal: AbortSignal.any([signal, AbortSignal.timeout(1400)]),
          redirect: 'error',
        })
        if (response.ok && (await response.json()).nodes && this.child === child) {
          this.error = ''
          return { url, key }
        }
      } catch {}
    }
    const reason = child.signalCode || (child.exitCode !== null ? '退出码 ' + child.exitCode : '')
    throw new IndexError(
      '本机 XERJ 未能启动' +
        (reason ? '（' + reason + '）' : '') +
        '，请检查系统兼容性、数据目录、磁盘空间和运行权限',
    )
  }
  private async stop() {
    const child = this.child
    if (!child || child.exitCode !== null || child.signalCode) return
    const done = once(child, 'exit').catch(() => {})
    child.kill('SIGINT')
    const timer = setTimeout(() => child.kill('SIGKILL'), 3500)
    try {
      await done
    } finally {
      clearTimeout(timer)
    }
  }
  async idle() {
    if (!this.boot) return
    return (this.draining ??= this.boot
      .then(
        () => this.stop(),
        () => {},
      )
      .finally(() => {
        this.draining = undefined
      }))
  }
  async close() {
    this.life.abort()
    await Promise.allSettled([this.boot, this.draining ?? this.stop()])
  }
}
