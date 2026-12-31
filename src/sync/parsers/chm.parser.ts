import { fileLimitBytes } from '../../shared/file-limits.ts'
import { readFileSync } from 'node:fs'
import { ChmArchive, initSync } from '@file-viewer/assets-chm/viewer/vendor/chm/chm_wasm.js'
import { ensure, SyncFailure } from '../process.ts'
import { Parser as HtmlParser } from 'htmlparser2'
import { decodeHtml, htmlText } from './html.parser.ts'
import type { Parser, Segment } from './types.ts'

const limits = {
  maxArchiveBytes: fileLimitBytes,
  maxEntries: 20000,
  maxEntryBytes: 16 << 20,
  maxTotalDecompressedBytes: 128 << 20,
  maxHtmlBytes: 8 << 20,
}
function canonical(path: string) {
  const name = path
    .split(/[?#]/, 1)[0]
    .replaceAll('\\', '/')
    .replace(/^(?:\.\/|\/)+/, '')
  try {
    return decodeURIComponent(name).toLowerCase()
  } catch {
    return name.toLowerCase()
  }
}
function manual(bytes: Buffer) {
  ensure(bytes.toString('latin1', 0, 4) === 'ITSF', 'CHM 文件头无效，请检查原件')
  initSync({
    module: readFileSync(
      new URL(import.meta.resolve('@file-viewer/assets-chm/viewer/vendor/chm/chm_wasm_bg.wasm')),
    ),
  })
  const archive = new ChmArchive(bytes, limits)
  try {
    const entries = archive.entries()
    const tooLarge = 'CHM 展开后超过主题数量或大小限制，请拆分手册'
    ensure(entries.length <= limits.maxEntries, tooLarge)
    const pages = new Map(
      entries.filter((e) => /\.x?html?$/i.test(e.path)).map((e) => [canonical(e.path), e]),
    )
    ensure(pages.size <= 10000, tooLarge)
    const order = new Map<string, string>()
    let bad = 0,
      ordinal = 0
    const info = (() => {
      try {
        return archive.manifest()
      } catch {
        return {}
      }
    })() as ReturnType<ChmArchive['manifest']>
    function walk(rows: NonNullable<typeof info.contents>, parent = '', depth = 0) {
      ensure(depth < 64, tooLarge)
      for (const row of rows) {
        const key = canonical(row.path || row.local || '')
        const label = [parent, row.title || row.name].filter(Boolean).join(' › ').slice(0, 240)
        if (key && pages.has(key) && !order.has(key)) order.set(key, label)
        if (row.children?.length) walk(row.children, label, depth + 1)
      }
    }
    // Compiled help often lacks a language record. Decode the original HHC
    // before using the archive's binary TOC, which can default to Latin-1.
    const toc = entries.find((e) => /\.hhc$/i.test(e.path))
    if (toc && !(toc.size > limits.maxHtmlBytes)) {
      try {
        const headings: string[] = []
        let title = '',
          local = '',
          depth = 0
        const contents = new HtmlParser({
          onopentag(name, attrs) {
            if (name === 'ul') depth++
            if (name === 'object') title = local = ''
            if (name === 'param') {
              if (attrs.name?.toLowerCase() === 'name') title = attrs.value || ''
              if (attrs.name?.toLowerCase() === 'local') local = attrs.value || ''
            }
          },
          onclosetag(name) {
            if (name === 'ul') depth = Math.max(0, depth - 1)
            if (name !== 'object' || depth > 64) return
            headings.length = Math.max(0, depth - 1)
            headings.push(title.slice(0, 128))
            const key = canonical(local)
            if (pages.has(key) && !order.has(key)) order.set(key, headings.filter(Boolean).join(' › '))
          },
        })
        contents.end(
          decodeHtml(archive.read(toc.path), /^big5/i.test(info.encoding || '') ? 'big5' : 'gb18030'),
        )
      } catch {
        /* Missing or damaged TOC: fall back to the binary directory. */
      }
    }
    walk(info.contents || info.toc || [])
    walk(info.topics || [])
    for (const key of pages.keys()) if (!order.has(key)) order.set(key, '')
    const segments: Segment[] = []
    let total = 0,
      chars = 0
    for (const [key, chapter] of order) {
      ordinal++
      const page = pages.get(key)!
      ensure(!(page.size > limits.maxHtmlBytes), tooLarge)
      let content = ''
      try {
        const data = archive.read(page.path)
        total += data.length
        if (total > limits.maxTotalDecompressedBytes || data.length > limits.maxHtmlBytes)
          throw new SyncFailure(tooLarge)
        content = htmlText(data, /^(?:gb|big5)/i.test(info.encoding || '') ? info.encoding : 'gb18030')
      } catch (error) {
        if (
          (error instanceof SyncFailure && error.message === tooLarge) ||
          String(error).includes('CHM_LIMIT_EXCEEDED')
        )
          throw new SyncFailure(tooLarge)
      }
      if (!content || content.includes('\0')) {
        bad++
        continue
      }
      chars += content.length
      ensure(chars <= 16_000_000, tooLarge)
      const clean = (s: string) => s.replace(/[^\p{L}\p{M}\p{N} ._()（）›–·-]/gu, ' ').trim()
      const name = clean(key.split('/').at(-1)!).slice(-96)
      const location = ['主题 ' + ordinal, clean(chapter).slice(0, 120), name].filter(Boolean).join(' · ')
      segments.push({ location, text: chapter ? clean(chapter).slice(0, 240) + '\n' + content : content })
    }
    ensure(segments.length, 'CHM 没有可读主题，请检查手册是否损坏或仅包含图片')
    return {
      text: segments.map((s) => s.text).join('\n\n'),
      segments,
      ...(bad ? { partial: true, warning: '有 ' + bad + ' 个主题损坏或未提取到文字，已保留其余主题。' } : {}),
    }
  } finally {
    archive.free()
  }
}
export default [
  { label: 'CHM', extensions: ['chm'], kind: 'isolated', version: 1, parse: manual },
] satisfies Parser[]
