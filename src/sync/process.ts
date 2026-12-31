import { spawn } from 'node:child_process'
import { delimiter, dirname, join } from 'node:path'
import { systemPaths, environment } from '../shared/tool-paths.ts'

export class SyncFailure extends Error {
  retry: boolean
  readonly retryAfter: number
  constructor(message: string, retry = false, retryAfter = 0) {
    super(message)
    this.retry = retry
    this.retryAfter = retryAfter
  }
}
export const ensure = (ok: unknown, message: string) => {
  if (!ok) throw new SyncFailure(message)
}
export const pathEnv = (
  process.platform === 'win32'
    ? [
        dirname(process.execPath),
        join(environment('SystemRoot') || 'C:\\Windows', 'System32'),
        ...systemPaths(),
      ]
    : [dirname(process.execPath), '/usr/bin', '/bin', '/usr/local/bin', '/opt/homebrew/bin']
).join(delimiter)

type Options = {
  signal: AbortSignal
  cwd: string
  env?: Record<string, string>
  input?: string | Buffer
  maxBytes?: number
  consume?: (stream: AsyncIterable<Buffer>) => Promise<void>
  exchange?: (stream: AsyncIterable<Buffer>, send: (input: string) => void) => Promise<void>
  timeout?: number
  label: string
  git?: boolean
}

// Keep stdout separate from diagnostics. Never forward third party stderr,
// arguments or process errors, which might include credentials or document data.
export function execute(command: string, args: string[], options: Options) {
  const { signal, cwd, env, input, maxBytes = 8 * 1024 * 1024, timeout = 60000, label } = options
  signal.throwIfAborted()
  return new Promise<Buffer>((resolve, reject) => {
    const grouped = process.platform !== 'win32'
    const child = spawn(command, args, {
      shell: false,
      cwd,
      stdio: 'pipe',
      detached: grouped,
      windowsHide: true,
      env: { PATH: pathEnv, LANG: 'en_US.UTF-8', ...env },
    })
    let failure: Error | undefined
    const stop = (reason: Error) => {
      if (failure) return
      failure = reason
      if (grouped && child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL')
          return
        } catch {}
      }
      child.kill('SIGKILL')
    }
    const abort = () => stop(new SyncFailure('已取消'))
    signal.addEventListener('abort', abort, { once: true })
    const timer = setTimeout(() => stop(new SyncFailure(label + '超时', !!options.git)), timeout)
    const chunks: Buffer[] = []
    let bytes = 0,
      error = ''
    // A streaming consumer drives the pipe with backpressure. The byte budget
    // applies only to commands that intentionally return a single Buffer.
    const consuming = (
      options.exchange
        ? options.exchange(child.stdout, (line) => {
            child.stdin.write(line)
          })
        : options.consume?.(child.stdout)
    )?.catch((err) => {
      stop(err instanceof Error ? err : new SyncFailure(label + '输出无效'))
    })
    if (!consuming) {
      child.stdout.on('data', (chunk: Buffer) => {
        bytes += chunk.length
        if (bytes > maxBytes) stop(new SyncFailure(label + '输出超限'))
        else chunks.push(chunk)
      })
    }
    child.stderr.on('data', (chunk: Buffer) => {
      if (error.length < 4096) error += chunk.toString('utf8', 0, 4096)
    })
    child.on('error', () => {
      failure ??= new SyncFailure(label + '启动失败，请确认所需程序与目录可用')
    })
    child.stdin.on('error', () => {})
    if (!options.exchange) child.stdin.end(input)
    child.on('close', async (code) => {
      // A child can close its pipe while the final record is being staged.
      await consuming
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      if (failure) return reject(failure)
      if (code !== 0) {
        if (/Authentication failed|could not read Username|Permission denied|\b40[13]\b/i.test(error))
          return reject(new SyncFailure(label + '认证失败，请检查凭据与访问权限'))
        if (options.git && /\b429\b|too many requests|rate limit/i.test(error)) {
          const wait = Number(error.match(/Retry-After:\s*(\d+)/i)?.[1] || 60)
          return reject(new SyncFailure(label + '限流，请稍后重试', true, wait * 1000))
        }
        const retry =
          !!options.git &&
          /Could not resolve host|timed out|connection (?:reset|refused)|network is unreachable|failed to connect|\b50[234]\b/i.test(
            error,
          )
        if (retry) return reject(new SyncFailure(label + '网络不可用，请检查连接', true))
        return reject(new SyncFailure(label + '失败（退出码 ' + code + '）', retry))
      }
      resolve(Buffer.concat(chunks))
    })
  })
}
