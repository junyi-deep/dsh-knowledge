import { Worker } from 'node:worker_threads'
import { ensure, execute, SyncFailure } from './process.ts'

const ole = Buffer.from('d0cf11e0a1b11ae1', 'hex')
const encrypted = Buffer.from('EncryptedPackage', 'utf16le')
const convert = '请用 Word 或 WPS 打开原件，另存为 .docx 后重新同步或重新添加。'
const diagnostics: Record<string, string> = {
  protected: 'Word 文件已加密，请使用有权读取的无密码副本。' + convert,
  notWord: '没有找到 Word 主文档，可能是其他格式改了扩展名。' + convert,
  invalid: 'Word 文档结构损坏或版本暂不支持。' + convert,
  xml: 'Word 主文档包含不支持的 XML 声明。' + convert,
  empty:
    'Word 中未找到可读正文。若为图片，请先用 Word 或 WPS 识别文字，另存为 .docx 或可搜索的 PDF 后再添加。',
  large: 'Word 文档结构过大，请拆分后重新添加（主文档 XML 最多 32 MiB）。',
  long: 'Word 正文超过 400 万字符或 10 万段，请拆分后重新添加。',
  timeout: 'Word 提取超时，请拆分或简化文档后重试。',
  unavailable: '内置 Word 提取器启动失败。请重启宿主并重试，仍失败时请更新知识库插件。',
}
function run(kind: 'doc' | 'docx' | 'probe', input: Buffer, signal: AbortSignal) {
  signal.throwIfAborted()
  return new Promise<{ text?: string; error?: string }>((resolve, reject) => {
    let worker: Worker
    try {
      const bytes = Uint8Array.from(input)
      worker = new Worker(new URL('./word-worker.mjs', import.meta.url), {
        workerData: { kind, bytes },
        transferList: [bytes.buffer],
        execArgv: [],
        resourceLimits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 24 },
      })
    } catch {
      return resolve({ error: 'unavailable' })
    }
    const timer = setTimeout(() => finish({ error: 'timeout' }), 30000)
    const abort = () => finish()
    function finish(result?: { text?: string; error?: string }) {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      worker.removeAllListeners('exit')
      void worker.terminate()
      if (result) resolve(result)
      else reject(new SyncFailure('已取消'))
    }
    signal.addEventListener('abort', abort, { once: true })
    worker.once('message', finish)
    worker.once('error', (e: NodeJS.ErrnoException) =>
      finish({ error: e.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'large' : 'unavailable' }),
    )
    worker.once('exit', () => finish({ error: 'unavailable' }))
  })
}

export async function wordStatus(signal: AbortSignal) {
  const result = await run('probe', Buffer.alloc(0), signal)
  return {
    available: !!result.text,
    message: result.text
      ? '本机内置 DOCX 和 Word 97–2003 DOC 提取器已就绪，无需安装 Office。可直接重试提取。若原件已损坏或加密，请在 Word 或 WPS 中修复或解密后另存为 .docx，再重新同步或重新添加。'
      : diagnostics.unavailable,
  }
}

export function explainOldWordError(message: string, history = false) {
  if (!message?.startsWith('本机没有可用的 Word 提取器')) return message
  return history
    ? '旧版缺少 Word 提取器，本次历史记录未提取正文。现可回到来源「同步并重试」。'
    : '旧版未能提取 Word 正文。新版已内置 DOC 和 DOCX 提取器，无需安装 Office，请重试提取。'
}

export async function wordText(bytes: Buffer, dir: string, signal: AbortSignal) {
  // Word and WPS files sometimes have the wrong suffix. Route by signature,
  // never pass arbitrary renamed binary/text input to the document readers.
  const binary = bytes.subarray(0, ole.length).equals(ole)
  const zipped = bytes.length >= 4 && bytes.readUInt32LE(0) === 0x04034b50
  const rtf = bytes.subarray(0, 5).toString('ascii') === '{\\rtf'
  if (binary && bytes.includes(encrypted)) throw new SyncFailure(diagnostics.protected)
  ensure(binary || zipped || rtf, diagnostics.notWord)
  const result = rtf ? { error: 'invalid' } : await run(zipped ? 'docx' : 'doc', bytes, signal)
  signal.throwIfAborted()
  if (result.text) return result.text
  const reason = result.error || 'invalid'
  // Native fallback only for old binary DOC and RTF; never bypass ZIP,
  // encryption, time or memory limits, and never render active Office content.
  if (process.platform === 'darwin' && !zipped && ['invalid', 'unavailable'].includes(reason)) {
    try {
      const data = await execute(
        '/usr/bin/textutil',
        [
          '-convert',
          'txt',
          '-format',
          rtf ? 'rtf' : 'doc',
          '-noload',
          '-encoding',
          'UTF-8',
          '-stdin',
          '-stdout',
        ],
        { cwd: dir, env: { TMPDIR: dir }, signal, input: bytes, label: 'Word 正文提取', timeout: 30000 },
      )
      const text = data.toString('utf8').replace(/\r\n?/g, '\n').trim()
      if (text && !text.includes('\0')) {
        ensure(text.length <= 4_000_000 && (text.match(/\n/g) || []).length < 100_000, diagnostics.long)
        return text
      }
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof SyncFailure && error.message === diagnostics.long) throw error
    }
  }
  throw new SyncFailure(diagnostics[reason] || diagnostics.invalid)
}
