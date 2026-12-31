import { EventEmitter, once } from 'node:events'
import { availableParallelism, freemem } from 'node:os'
import { Worker } from 'node:worker_threads'
import { SyncFailure } from './process.ts'
import type { Parsed } from './parsers/types.ts'

// Upload and sync share one bounded CPU/memory budget. Waiting jobs
// retain their existing input but allocate no worker or second byte buffer.
const slots = Math.max(1, Math.min(2, availableParallelism(), Math.floor(freemem() / (512 * 1024 * 1024))))
const queue = new EventEmitter().setMaxListeners(0)
let running = 0
export async function parseIsolated(format: string, input: Buffer, signal: AbortSignal) {
  while (running >= slots) await once(queue, 'free', { signal })
  running++
  try {
    return await run(format, input, signal)
  } finally {
    running--
    queue.emit('free')
  }
}
async function run(format: string, input: Buffer, signal: AbortSignal) {
  signal.throwIfAborted()
  const bytes = Uint8Array.from(input)
  const worker = new Worker(new URL('./parser-worker.mjs', import.meta.url), {
    workerData: { format, bytes },
    transferList: [bytes.buffer],
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 24 },
  })
  const active = AbortSignal.any([signal, AbortSignal.timeout(45000)])
  let abort: () => void
  try {
    return await new Promise<Parsed>((resolve, reject) => {
      abort = () => reject(new SyncFailure('提取已取消或超时，请拆分文件后重试'))
      active.addEventListener('abort', abort, { once: true })
      worker.once('message', ({ result, message }) =>
        result ? resolve(result) : reject(new SyncFailure(message)),
      )
      worker.once('error', () =>
        reject(new SyncFailure('解析器超出资源限制或未能启动，请拆分文件或更新插件')),
      )
      worker.once('exit', () => reject(new SyncFailure('解析中断，请检查原件后重试')))
    })
  } finally {
    active.removeEventListener('abort', abort!)
    await worker.terminate()
  }
}
