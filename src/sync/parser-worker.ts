import { parentPort, workerData } from 'node:worker_threads'
import { parserFor } from './formats.ts'
import { SyncFailure, ensure } from './process.ts'
const { format, bytes } = workerData
const parser = parserFor(format)
if (parser?.kind === 'isolated') {
  try {
    const result = await parser.parse(Buffer.from(bytes.buffer), format)
    ensure(
      result.text.length <= 16_000_000 && result.segments.length <= 100_000,
      '正文超过 1600 万字符或 10 万段，请拆分文件',
    )
    let chars = 0
    for (const part of result.segments) {
      chars += part.text.length
      ensure(
        part.location.length <= 512 && chars <= 16_000_000 && !part.text.includes('\0'),
        '分段正文或定位超限，请检查文档',
      )
    }
    parentPort!.postMessage({ result })
  } catch (e) {
    const message =
      e instanceof SyncFailure
        ? e.message
        : String(e).includes('LIMIT_EXCEEDED')
          ? parser.label + ' 展开超过限制，请拆分文件'
          : parser.label + ' 结构损坏、加密或格式不符，请检查原件后重试'
    parentPort!.postMessage({ message })
  }
}
