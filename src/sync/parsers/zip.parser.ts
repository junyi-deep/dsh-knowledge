import { ensure } from '../process.ts'
import { eligible, memberName, withArchive, type Archive } from './archive.ts'
import { htmlText } from './html.parser.ts'
import { lineSegments } from './lines.ts'
import { screenLines } from './sensitive.ts'
import type { Parser, Segment } from './types.ts'

// Intentionally narrower than the top-level catalog. Never recurse into a
// second container, parse project files, or dispatch based on arbitrary data.
async function documents({ entries, read }: Archive) {
  const segments: Segment[] = []
  let skipped = 0,
    chars = 0,
    ordinal = 0
  for (const [path, entry] of entries) {
    if (path.endsWith('/')) continue
    ordinal++
    if (!/\.(?:txt|md|markdown|rst|html?)$/i.test(path) || !eligible(entry)) {
      skipped++
      continue
    }
    const bytes = await read(path)
    const html = /\.html?$/i.test(path)
    const body = html ? htmlText(bytes) : new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (body.includes('\0')) {
      skipped++
      continue
    }
    const screened = screenLines(body.replace(/\r\n?/g, '\n'))
    const parts = lineSegments(screened, /\.(?:md|markdown)$/i.test(path))
    if (!parts.length) skipped++
    chars += screened.length
    ensure(
      chars <= 16_000_000 && parts.length + segments.length <= 100_000,
      'ZIP 正文超过 1600 万字符或 10 万段，请拆分压缩包',
    )
    const prefix = '文件 ' + ordinal + ' · ' + memberName(path) + ' · '
    for (const [i, part] of parts.entries()) {
      segments.push({ text: part.text, location: prefix + (html ? '第 ' + (i + 1) + ' 段' : part.location) })
    }
  }
  ensure(segments.length, 'ZIP 未找到可读文档，请使用非隐藏、未加密的文本、Markdown 或 HTML')
  return {
    text: segments.map((s) => s.text).join('\n\n'),
    segments,
    ...(skipped
      ? {
          partial: true,
          warning:
            '已跳过 ' + skipped + ' 个敏感、隐藏、加密、空白或不支持的文件。仅收录文本、Markdown 和 HTML。',
        }
      : {}),
  }
}
export default [
  {
    label: 'ZIP 文档',
    extensions: ['zip'],
    kind: 'isolated',
    version: 1,
    parse: (bytes) => withArchive(bytes, documents),
  },
] satisfies Parser[]
