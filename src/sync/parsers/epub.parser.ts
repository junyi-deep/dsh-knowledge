import { posix } from 'node:path'
import { SaxesParser, type SaxesTagNS } from 'saxes'
import { ensure } from '../process.ts'
import { eligible, memberName, withArchive, type Archive } from './archive.ts'
import { htmlText } from './html.parser.ts'
import { svgLabels } from './svg.parser.ts'
import { screenLines } from './sensitive.ts'
import type { Parser, Segment } from './types.ts'

const invalid = 'EPUB 目录无效，请重新导出电子书'
function metadata(bytes: Buffer, root: string, visit: (tag: SaxesTagNS, parent?: string) => void) {
  const xml = new SaxesParser({ xmlns: true })
  const stack: string[] = []
  xml.on('doctype', () => ensure(false, invalid))
  xml.on('opentag', (tag) => {
    ensure(stack.length < 64 && (stack.length || tag.local === root), invalid)
    visit(tag, stack.at(-1))
    stack.push(tag.local)
  })
  xml.on('closetag', () => {
    stack.pop()
  })
  xml.write(new TextDecoder('utf-8', { fatal: true }).decode(bytes)).close()
}

async function book({ entries, read }: Archive) {
  ensure((await read('mimetype')).toString('utf8') === 'application/epub+zip', invalid)
  ensure(!entries.has('META-INF/encryption.xml'), 'EPUB 包含加密资源，请提供有权读取的无加密副本')
  let opf = ''
  metadata(await read('META-INF/container.xml'), 'container', (tag, parent) => {
    if (!opf && parent === 'rootfiles' && tag.local === 'rootfile') opf = tag.attributes['full-path']?.value
  })
  ensure(opf && opf.endsWith('.opf'), invalid)
  const manifest = new Map<string, { path: string; svg: boolean }>()
  const spine: string[] = []
  metadata(await read(opf), 'package', (tag, parent) => {
    const attrs = tag.attributes
    if (parent === 'spine' && tag.local === 'itemref') {
      ensure(spine.length < 4096, invalid)
      spine.push(attrs.idref?.value)
    }
    if (parent !== 'manifest' || tag.local !== 'item') return
    const type = attrs['media-type']?.value
    if (!['application/xhtml+xml', 'text/html', 'image/svg+xml'].includes(type)) return
    const href = decodeURIComponent(attrs.href.value.split('#')[0])
    if (!href || href.startsWith('/') || /[:?\\]/.test(href)) return
    const path = posix.join(posix.dirname(opf), href)
    const svg = type === 'image/svg+xml'
    if (!(svg ? /\.svg$/i : /\.x?html?$/i).test(path)) return
    const id = attrs.id.value
    ensure(!manifest.has(id) && manifest.size < 4096, invalid)
    manifest.set(id, { path, svg })
  })
  const segments: Segment[] = []
  let skipped = 0,
    chars = 0
  for (const [i, id] of spine.entries()) {
    const chapter = manifest.get(id)
    const entry = chapter && entries.get(chapter.path)
    if (!chapter || !entry || !eligible(entry)) {
      skipped++
      continue
    }
    const bytes = await read(chapter.path)
    const text = chapter.svg
      ? svgLabels(bytes)
          .map((s) => s.text)
          .join('\n')
      : screenLines(htmlText(bytes))
    if (!text.trim()) {
      skipped++
      continue
    }
    chars += text.length
    ensure(chars <= 16_000_000, 'EPUB 正文超过 1600 万字符，请拆分电子书')
    segments.push({ location: '第 ' + (i + 1) + ' 章 · ' + memberName(chapter.path), text })
  }
  ensure(segments.length, 'EPUB 没有可读取的章节，请检查目录或重新导出')
  return {
    text: segments.map((s) => s.text).join('\n\n'),
    segments,
    ...(skipped ? { partial: true, warning: '有 ' + skipped + ' 章缺失、不支持或未提取到文字。' } : {}),
  }
}

export default [
  {
    label: 'EPUB',
    extensions: ['epub'],
    kind: 'isolated',
    version: 1,
    parse: (bytes) => withArchive(bytes, book),
  },
] satisfies Parser[]
