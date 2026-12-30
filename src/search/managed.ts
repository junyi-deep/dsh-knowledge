import { createHash, randomUUID } from 'node:crypto'
import {
  createWriteStream,
  createReadStream,
  existsSync,
  lstatSync,
  readFileSync,
  mkdirSync,
  renameSync,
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
import { IndexError } from './xerj.ts'
import { NetworkPreferences, type DownloadClient } from './download-network.ts'

// Colon is invalid in a user-supplied credential name, so old servers cannot collide.
export const localRef = 'managed:xerj'
const release = '1.0.0-rc.107'
const modelRevision = '1110a243fdf4706b3f48f1d95db1a4f5529b4d41'
const platform = process.platform
const executable = platform === 'win32' ? 'xerj.exe' : 'xerj'
const targets: Record<string, [string, string]> = {
  'darwin-arm64': [
    'aarch64-apple-darwin.tar.gz',
    '2ef85fe123f7d48d7bd64860081ede081623d01e41ac35c64b8ce341968c5d89',
  ],
  'darwin-x64': [
    'x86_64-apple-darwin.tar.gz',
    'abb7677f9083213934926c8b9be907e017117de95ab8acf21462de67f4654ac9',
  ],
  'win32-x64': [
    'x86_64-pc-windows-msvc.zip',
    '77e55cba140c2c9d94d98b27ae2f9d5880f16850c92e2bec7d124049c0edd627',
  ],
  'win32-arm64': [
    'aarch64-pc-windows-msvc.zip',
    'c1982e3885e58991dafca5993c6e5eac123ee4c68091257258f35ca2c62e3e3f',
  ],
  'linux-arm64': [
    'aarch64-unknown-linux-gnu.tar.gz',
    '12792b857c79d2bc5aba6440c3b6f2c67f0b897c85d44fa84952c68cfb417947',
  ],
  'linux-x64': [
    'x86_64-unknown-linux-gnu.tar.gz',
    'c3fe98c59d105f79fbc31a1ffde6d19b22bde8bb9d51b556bb0bcc8d18b8d1b7',
  ],
}
const models: Record<string, string> = {
  'config.json': '953f9c0d463486b10a6871cc2fd59f223b2c70184f49815e7efbcab5d8908b41',
  'tokenizer.json': 'be50c3628f2bf5bb5e3a7f17b1f74611b2561a3a27eeab05e5aa30f411572037',
  'model.safetensors': '53aa51172d142c89d9012cce15ae4d6cc0ca6895895114379cacb4fab128d9db',
}
const target = targets[platform + '-' + process.arch]
const tar =
  platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/tar'
const archive = 'xerj-' + release + '-' + target?.[0]
const downloadBase = 'https://github.com/xerj-org/xerj/releases/download/v' + release + '/'
const modelBase =
  'https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/resolve/' + modelRevision + '/'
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
// Only fixed HTTPS assets are accepted. The digest is part of this build,
// never taken from the download site at runtime.
export async function downloadVerified(
  url: string,
  path: string,
  expected: string,
  signal: AbortSignal,
  progress: (size: number) => void,
  client: Pick<DownloadClient, 'get'>,
) {
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(600000)])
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
    const response = await client.get(location, timeout)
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
    const h = createHash('sha256')
    let received = 0
    const body = response.body as unknown as AsyncIterable<Uint8Array>
    async function* checked() {
      for await (const chunk of body) {
        received += chunk.length
        if (received > 256 * 1024 ** 2) throw new IndexError('组件包超出预期大小，已停止安装')
        h.update(chunk)
        progress(received)
        yield chunk
      }
    }
    await pipeline(checked(), createWriteStream(path, { mode: 0o600, flags: 'wx' }), { signal: timeout })
    if (h.digest('hex') !== expected) throw new IndexError('组件 SHA-256 校验不一致，已拒绝安装')
    return
  }
  throw new IndexError('组件下载地址异常，已停止安装')
}
async function unpack(file: string, out: string, signal: AbortSignal) {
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
  if (bytes < 3 * GiB) throw new IndexError('剩余空间不足 3 GiB，请先清理磁盘或使用已有服务')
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
function externalXerj() {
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
  private assets: string
  private data: string
  private child?: ChildProcess
  private life = new AbortController()
  private job?: Promise<void>
  private boot?: Promise<Connection>
  private phase = ''
  private bytes = 0
  private error = ''
  private installController?: AbortController
  constructor(home: string) {
    this.network = new NetworkPreferences(home)
    this.root = join(home, 'local-search')
    this.assets = join(this.root, release + '-' + platform + '-' + process.arch)
    this.data = join(this.root, 'data')
  }
  status() {
    const installed = [
      'verified.json',
      executable,
      ...Object.keys(models).map((name) => join('model', name)),
    ].every((file) => lstatSync(join(this.assets, file), { throwIfNoEntry: false })?.isFile())
    const externalPath = installed || this.job ? undefined : externalXerj()
    return {
      installed,
      external: !!externalPath,
      externalPath,
      supported: !!target && existsSync(tar),
      running: !!this.child && !!this.boot,
      version: release,
      phase: this.phase,
      bytes: this.bytes,
      error: this.error,
      folder: this.root,
      network: this.network.current(),
    }
  }
  install(repair = false) {
    const status = this.status()
    if (this.job || (status.installed && !(repair && this.error))) return status
    if (!status.supported) throw new IndexError('当前平台缺少可用安装包或系统 tar，请连接已有服务')
    if (this.child || this.boot) throw new IndexError('本机服务正在使用，暂时不能重新安装')
    this.error = ''
    this.phase = '准备下载'
    this.bytes = 0
    this.installController = new AbortController()
    const signal = AbortSignal.any([this.life.signal, this.installController.signal])
    this.job = this.setup(signal)
      .catch((e) => {
        this.error = signal.aborted
          ? '已取消安装'
          : e instanceof IndexError
            ? e.message
            : '本机安装未完成，请检查网络和磁盘权限后重试。原有检索仍可用。'
      })
      .finally(() => {
        this.job = undefined
        this.phase = ''
        this.installController = undefined
      })
    return this.status()
  }
  cancel() {
    this.installController?.abort()
  }
  private async setup(signal: AbortSignal) {
    privateDir(this.root)
    room(this.root)
    const dir = join(this.root, '.install-' + randomUUID())
    privateDir(dir)
    let client: DownloadClient | undefined
    try {
      client = await this.network.open()
      signal.throwIfAborted()
      const packageFile = join(dir, archive)
      this.phase = '下载 XERJ'
      await downloadVerified(
        downloadBase + archive,
        packageFile,
        target[1],
        signal,
        (n) => {
          this.bytes = n
        },
        client,
      )
      this.phase = '校验并解压引擎'
      const bin = join(dir, executable)
      await unpack(packageFile, bin, signal)
      rmSync(packageFile)
      const checksum = await hash(bin, signal)
      const model = join(dir, 'model')
      privateDir(model)
      for (const [name, digest] of Object.entries(models)) {
        this.phase = '下载本机模型'
        const offset = this.bytes
        await downloadVerified(
          modelBase + name,
          join(model, name),
          digest,
          signal,
          (n) => {
            this.bytes = offset + n
          },
          client,
        )
      }
      signal.throwIfAborted()
      writeFileSync(join(dir, 'verified.json'), JSON.stringify({ archive, checksum }), {
        mode: 0o600,
        flag: 'wx',
      })
      const old = dir + '-previous'
      if (existsSync(this.assets)) renameSync(this.assets, old)
      try {
        renameSync(dir, this.assets)
      } catch (e) {
        if (existsSync(old)) renameSync(old, this.assets)
        throw e
      }
      rmSync(old, { recursive: true, force: true })
    } finally {
      await client?.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
  connect(signal: AbortSignal) {
    signal.throwIfAborted()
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
  private async launch() {
    const signal = this.life.signal
    signal.throwIfAborted()
    if (this.job || !this.status().installed) throw new IndexError('请先在库设置中完成本机 XERJ 安装')
    privateDir(this.root)
    privateDir(this.assets)
    privateDir(this.data)
    const flood = room(this.root, true)
    const bin = join(this.assets, executable),
      model = join(this.assets, 'model')
    const record = JSON.parse(readFileSync(join(this.assets, 'verified.json'), 'utf8'))
    if (record.archive !== archive || (await hash(bin, signal)) !== record.checksum)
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
    throw new IndexError('本机检索服务未能启动，请检查数据目录、可用磁盘空间和运行权限')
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
    await this.boot.catch(() => {})
    await this.stop()
  }
  async close() {
    this.life.abort()
    await Promise.allSettled([this.job, this.boot, this.stop()])
  }
}
