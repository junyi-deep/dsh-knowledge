import { execFile } from 'node:child_process'
import { BlockList, isIP } from 'node:net'
import { join } from 'node:path'
import { promisify } from 'node:util'

// Component downloads accept HTTPS destinations only. "HTTPS proxy" in
// Internet Settings and scutil names the destination, not the CONNECT transport.
export type SystemRoute = {
  status: 'proxy' | 'direct' | 'error'
  detail: string
  resolve: (url: URL) => string | undefined
}

const direct: SystemRoute = {
  status: 'direct',
  detail: '系统未启用 HTTPS 下载代理，将直接连接',
  resolve: () => undefined,
}
function problem(reason: string): SystemRoute {
  const detail = reason + '，请手动指定 HTTP 代理或关闭代理'
  return {
    status: 'error',
    detail,
    resolve() {
      throw new Error(detail)
    },
  }
}
const automatic = problem('暂不支持系统自动代理（PAC 或 WPAD）')
const unsupported = problem('系统代理协议暂不支持')
const invalid = problem('无法识别系统代理地址')
const unavailable = problem('无法读取系统代理配置')

function matches(rule: string, url: URL, suffix: boolean) {
  const host = url.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
  let pattern = rule.trim().toLowerCase()
  if (!pattern) return false
  if (pattern === '<local>') return !host.includes('.') && !isIP(host)
  if (pattern.includes('://')) {
    if (!pattern.startsWith(url.protocol + '//')) return false
    pattern = pattern.slice(url.protocol.length + 2)
  }
  if (pattern.includes('/')) {
    // Never resolve a hostname locally to test IP ranges on a proxied request.
    const [base, prefix, rest] = pattern.split('/')
    const family = isIP(base)
    if (!family || family !== isIP(host) || rest !== undefined || !/^\d+$/.test(prefix)) return false
    if (+prefix > (family === 4 ? 32 : 128)) return false
    const block = new BlockList()
    const kind = family === 4 ? 'ipv4' : 'ipv6'
    block.addSubnet(base, Number(prefix), kind)
    return block.check(host, kind)
  }
  const address = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(pattern)
  if (address) {
    if (address[2] !== (url.port || '443')) return false
    pattern = address[1]
  }
  pattern = pattern.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (!pattern) return false
  if (pattern.startsWith('.')) return host === pattern.slice(1) || host.endsWith(pattern)
  // Match '*' without interpolating operating-system settings into a regexp.
  if (pattern.includes('*')) {
    const parts = pattern.split('*')
    const start = parts.shift()!,
      end = parts.pop()!
    if (!host.startsWith(start) || !host.endsWith(end)) return false
    let cursor = start.length
    for (const part of parts) {
      cursor = host.indexOf(part, cursor)
      if (cursor < 0) return false
      cursor += part.length
    }
    return cursor <= host.length - end.length
  }
  return host === pattern || (suffix && host.endsWith('.' + pattern))
}

function route(value: string, exceptions: string[], environment = false): SystemRoute {
  if (value.includes('@')) return problem('暂不支持含登录信息的系统代理')
  if (/^[\w+.-]+:\/\//i.test(value) && !/^http:\/\//i.test(value)) return unsupported
  if (!/^(?:http:\/\/)?(?:\[[\da-f:.]+\]|[^\s/:\\?#%]+)(?::\d+)?\/?$/i.test(value)) return invalid
  try {
    const endpoint = new URL(/^http:\/\//i.test(value) ? value : 'http://' + value)
    if (!endpoint.hostname || endpoint.port === '0') return invalid
    return {
      status: 'proxy',
      detail: (environment ? '环境代理' : '系统代理') + ' · ' + endpoint.host,
      resolve(url) {
        return exceptions.some((rule) => matches(rule, url, environment)) ? undefined : endpoint.origin
      },
    }
  } catch {
    return invalid
  }
}
function endpoint(host: string, port: string, exceptions: string[]) {
  if (!host || !/^\d+$/.test(port)) return invalid
  return route((isIP(host) === 6 ? '[' + host + ']' : host) + ':' + port, exceptions)
}

export function macProxy(raw: string): SystemRoute {
  if (!/^<dictionary>\s*\{/.test(raw.trim())) return unavailable
  // Read only top-level keys. Scoped network interfaces may have other routes.
  const fields = new Map<string, string>()
  const exceptions: string[] = []
  let depth = 0,
    list = false
  for (const line of raw.split('\n')) {
    const key = line.trim().match(/^(\w+) : (.+)$/)
    if (depth === 1 && key) {
      fields.set(key[1], key[2])
      list = key[1] === 'ExceptionsList'
    } else if (depth === 2 && list && key) exceptions.push(key[2])
    if (/<(?:dictionary|array)>\s*\{\s*$/.test(line)) depth++
    else if (line.trim() === '}') depth--
  }
  const enabled = (key: string) => fields.get(key) === '1'
  if (enabled('ProxyAutoConfigEnable') || enabled('ProxyAutoDiscoveryEnable')) return automatic
  if (enabled('ExcludeSimpleHostnames')) exceptions.push('<local>')
  if (enabled('HTTPSEnable'))
    return endpoint(fields.get('HTTPSProxy') || '', fields.get('HTTPSPort') || '', exceptions)
  return enabled('SOCKSEnable') ? unsupported : direct
}

export function windowsProxy(raw: string): SystemRoute {
  const fields = new Map<string, string>()
  for (const line of raw.split(/\r?\n/)) {
    const match = line.trim().match(/^(\w+)\s+REG_(?:DWORD|SZ|EXPAND_SZ)\s+(.+)$/i)
    if (match) fields.set(match[1].toLowerCase(), match[2])
  }
  if (fields.get('autoconfigurl') || Number(fields.get('autodetect'))) return automatic
  if (!Number(fields.get('proxyenable'))) return direct
  const exceptions = (fields.get('proxyoverride') || '').split(/[;,]/)
  const servers = (fields.get('proxyserver') || '').trim()
  if (!servers.includes('=')) return route(servers, exceptions)
  const byScheme = new Map<string, string>()
  for (const pair of servers.split(';')) {
    const entry = /^(\w+)\s*=\s*(.*)$/.exec(pair.trim())
    if (entry) byScheme.set(entry[1].toLowerCase(), entry[2])
  }
  if (byScheme.has('https')) return route(byScheme.get('https')!, exceptions)
  if (byScheme.has('socks')) return unsupported
  return byScheme.has('http') || byScheme.has('ftp') ? direct : invalid
}

export function linuxEnvironmentProxy(env: NodeJS.ProcessEnv): SystemRoute {
  const value =
    env.https_proxy || env.HTTPS_PROXY || env.http_proxy || env.HTTP_PROXY || env.all_proxy || env.ALL_PROXY
  return value ? route(value, (env.no_proxy || env.NO_PROXY || '').split(','), true) : direct
}

const run = promisify(execFile)
async function read(binary: string, args: string[]) {
  const { stdout } = await run(binary, args, { windowsHide: true, timeout: 2500, maxBuffer: 256 * 1024 })
  return stdout.trim()
}
async function gnomeProxy() {
  // Query individual keys so that we never request stored authentication data.
  const get = (key: string, section = '') =>
    read('/usr/bin/gsettings', ['get', 'org.gnome.system.proxy' + section, key])
  const mode = await get('mode')
  if (mode === "'none'") return direct
  if (mode === "'auto'") return automatic
  if (mode !== "'manual'") return unavailable
  const [host, port, list] = await Promise.all([
    get('host', '.https'),
    get('port', '.https'),
    get('ignore-hosts'),
  ])
  if (host === "''") return (await get('host', '.socks')) === "''" ? direct : unsupported
  const exceptions = Array.from(list.matchAll(/'([^']*)'/g), (x) => x[1])
  return endpoint(host.slice(1, -1), port, exceptions)
}

export async function systemProxy(): Promise<SystemRoute> {
  try {
    if (process.platform === 'darwin') return macProxy(await read('/usr/sbin/scutil', ['--proxy']))
    if (process.platform === 'win32') {
      const reg = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe')
      const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
      return windowsProxy(await read(reg, ['query', key]))
    }
    if (process.platform === 'linux') {
      if (/(^|:)GNOME(:|$)/i.test(process.env.XDG_CURRENT_DESKTOP || '')) return await gnomeProxy()
      return linuxEnvironmentProxy(process.env)
    }
  } catch {
    // Never pass a registry dump, child stderr or a credential-bearing URL into the UI.
  }
  return unavailable
}
