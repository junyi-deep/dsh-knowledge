import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Dispatcher } from 'undici'
import { writeJSON } from '../core/paths.ts'
import { systemProxy } from './system-proxy.ts'
import { IndexError } from './xerj.ts'

export interface DownloadNetwork {
  mode: 'system' | 'direct' | 'http'
  proxy: string
  ignoreTls: boolean
}
const initial: DownloadNetwork = { mode: 'system', proxy: '', ignoreTls: false }
const invalidFile = '无法读取组件下载配置。请到「网络设置」检查并重新保存。'

export function httpProxy(input: string) {
  const value = input.trim()
  const address = value.includes('://') ? value : 'http://' + value
  const url = URL.parse(address)
  if (
    !url ||
    address.length > 1024 ||
    !/^http:\/\/[^/?#@\\\s]+\/?$/i.test(address) ||
    url.protocol !== 'http:' ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.port === '0' ||
    /:\/?$/.test(address)
  )
    throw new IndexError('请填写 HTTP 代理地址，例如 http://127.0.0.1:7890。地址中不能包含账号、密码或路径。')
  return url.origin
}
function validate(value: unknown): DownloadNetwork {
  const { mode, proxy, ignoreTls } = (value || {}) as Partial<DownloadNetwork>
  if (
    (mode !== 'direct' && mode !== 'system' && mode !== 'http') ||
    typeof ignoreTls !== 'boolean' ||
    typeof proxy !== 'string'
  )
    throw new IndexError('请检查组件下载的网络设置')
  return { mode, proxy: mode === 'http' || proxy.trim() ? httpProxy(proxy) : '', ignoreTls }
}

// Kept with this device/profile, not copied with a library or its backup.
export class NetworkPreferences {
  private file: string
  private value: DownloadNetwork = { ...initial }
  private invalid = false
  constructor(home: string) {
    this.file = join(home, 'download-network.json')
    try {
      const file = lstatSync(this.file, { throwIfNoEntry: false })
      if (!file) return
      if (!file.isFile() || file.size > 8192) throw new IndexError(invalidFile)
      this.value = validate(JSON.parse(readFileSync(this.file, 'utf8')))
    } catch {
      // Do not silently fall back to a different route or weaker TLS policy.
      this.invalid = true
    }
  }
  current() {
    return { ...this.value }
  }
  async detail() {
    const { status, detail } = await systemProxy()
    return { ...this.value, system: { status, detail }, error: this.invalid ? invalidFile : undefined }
  }
  save(data: unknown) {
    const next = validate(data)
    try {
      writeJSON(this.file, next)
    } catch {
      throw new IndexError('无法保存网络设置，请检查知识库配置目录的写入权限')
    }
    this.invalid = false
    this.value = next
    return this.detail()
  }
  async open() {
    if (this.invalid) throw new IndexError(invalidFile)
    return downloadClient(this.current())
  }
}

function explain(error: unknown, proxied: boolean): IndexError {
  const cause = (error as { cause?: { code?: string; message?: string } })?.cause
  const code = String(cause?.code || '')
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER/.test(code))
    return new IndexError('组件下载证书校验失败，请检查网络代理和受信任的证书。')
  if (proxied && /407/.test(cause?.message || ''))
    return new IndexError('HTTP 代理要求身份验证，请在「网络设置」更换代理。')
  return new IndexError(
    proxied
      ? '通过 HTTP 代理下载失败，请检查「网络设置」的代理地址、端口和连通性。未切换为直连。'
      : '组件下载连接失败，请在「网络设置」检查代理和网络连接。',
  )
}

// An installation owns its dispatchers. Never change global fetch, the
// Node TLS environment, the DSH host or an unrelated XERJ connection.
export async function downloadClient(settings: DownloadNetwork) {
  const system = settings.mode === 'system' ? await systemProxy() : undefined
  if (system?.status === 'error') throw new IndexError(system.detail)
  const { Agent, ProxyAgent, fetch } = await import('undici')
  const agents = new Map<string, Dispatcher>()
  const tls = { rejectUnauthorized: !settings.ignoreTls }
  return {
    async get(url: URL, signal: AbortSignal, offset = 0) {
      signal.throwIfAborted()
      const via = settings.mode === 'http' ? httpProxy(settings.proxy) : system?.resolve(url)
      const key = via || ''
      let dispatcher = agents.get(key)
      try {
        if (!dispatcher) {
          dispatcher = via
            ? new ProxyAgent({ uri: via, requestTls: tls, connectTimeout: 20000 })
            : new Agent({ connect: tls, connectTimeout: 20000 })
          agents.set(key, dispatcher)
        }
        return await fetch(url, {
          dispatcher,
          signal,
          redirect: 'manual',
          credentials: 'omit',
          headers: { 'Accept-Encoding': 'identity', ...(offset ? { Range: 'bytes=' + offset + '-' } : {}) },
        })
      } catch (error) {
        if (signal.aborted) throw new IndexError('组件下载超时或已取消，请检查网络后重试。')
        throw explain(error, !!via)
      }
    },
    async close() {
      await Promise.allSettled([...agents.values()].map((agent) => agent.destroy()))
      agents.clear()
    },
  }
}
export type DownloadClient = Awaited<ReturnType<typeof downloadClient>>
