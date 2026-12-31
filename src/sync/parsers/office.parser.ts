import { fromBufferPromise, type Entry } from 'yauzl'
import { crc32 } from 'node:zlib'
import { SaxesParser } from 'saxes'
import type { PptShape } from '@file-viewer/ppt'
import type { Parser, Segment } from './types.ts'
import { ensure } from '../process.ts'

const large = '办公文档展开超限，请拆分文件后重试'
const damaged = '办公文档内容损坏或与格式不符，请用 Office 或 WPS 重新保存'
const maxXml = 32 << 20
const maxExpanded = 128 << 20
const maxParts = 100_000

// Verify the actual inflated sizes, not just ZIP directory declarations.
// Presentation XML is processed one slide at a time, in manifest order.
// No extraction to disk and no URL resolution of external relationships.
async function xmlParts(bytes: Buffer, presentation: boolean, visit: (name: string, xml: string) => void) {
  ensure(bytes.readUInt32LE() === 0x04034b50, damaged)
  const zip = await fromBufferPromise(bytes, {
    autoClose: false,
    validateEntrySizes: true,
    strictFileNames: true,
  })
  try {
    ensure(zip.entryCount <= 20000, large)
    const parts = new Map<string, Entry>()
    let expanded = 0
    for await (const e of zip.eachEntry()) {
      ensure(!parts.has(e.fileName), damaged)
      ensure(!e.isEncrypted(), '办公文档已加密，请提供有权读取的未加密副本')
      parts.set(e.fileName, e)
    }
    ensure(parts.has(presentation ? 'ppt/presentation.xml' : 'xl/workbook.xml'), damaged)
    for (const [name, e] of parts) {
      const read =
        presentation &&
        /^ppt\/(?:presentation\.xml|_rels\/presentation\.xml\.rels|slides\/slide\d+\.xml)$/.test(name)
      if ((presentation && !read) || name.endsWith('/')) continue
      ensure(e.uncompressedSize <= maxXml && expanded + e.uncompressedSize <= maxExpanded, large)
      const stream = await zip.openReadStreamPromise(e)
      const chunks: Buffer[] = []
      let length = 0,
        crc = 0
      for await (const chunk of stream) {
        length += chunk.length
        expanded += chunk.length
        ensure(length <= maxXml && expanded <= maxExpanded, large)
        crc = crc32(chunk, crc)
        if (read) chunks.push(chunk)
      }
      ensure(length === e.uncompressedSize && crc === e.crc32, damaged)
      if (read) visit(name, new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
    }
  } finally {
    zip.close()
  }
}
const ole = (bytes: Buffer) => ensure(bytes.subarray(0, 8).toString('hex') === 'd0cf11e0a1b11ae1', damaged)
async function spreadsheet(bytes: Buffer, format: string) {
  if (format === 'xls') ole(bytes)
  else await xmlParts(bytes, false, () => {})
  const { read, utils } = await import('@e965/xlsx')
  const book = read(bytes, {
    type: 'buffer',
    cellFormula: false,
    cellHTML: false,
    bookVBA: false,
    bookFiles: false,
  })
  ensure(book.SheetNames.length <= 1024, large)
  const segments: Segment[] = []
  let length = 0
  for (const [index, name] of book.SheetNames.entries()) {
    const sheet = book.Sheets[name]
    if (!sheet || book.Workbook?.Sheets?.[index]?.Hidden) continue
    // Do not expand sparse sheet ranges, parse links, or evaluate formulas.
    for (const address of Object.keys(sheet)) {
      if (!/^[A-Z]{1,3}[1-9]\d{0,6}$/.test(address)) continue
      const text = utils.format_cell(sheet[address]).trim()
      if (!text) continue
      length += text.length
      ensure(length <= 16_000_000 && segments.length < maxParts, large)
      const label = name.replace(/[^\p{L}\p{N} ._()（）-]/gu, ' ').trim() || String(index + 1)
      segments.push({ location: '工作表 ' + label + ' · ' + address, text })
    }
  }
  ensure(segments.length, '未提取到可见单元格，请检查工作表和公式计算结果')
  return { text: segments.map((s) => s.text).join('\n'), segments }
}

async function presentation(bytes: Buffer, format: string) {
  const slides: string[] = []
  if (format === 'ppt') {
    ole(bytes)
    const { parsePpt } = await import('@file-viewer/ppt/parser')
    const doc = parsePpt(bytes, {
      limits: {
        maxStreamBytes: 100 << 20,
        maxSlides: 5000,
        maxShapes: 100000,
        maxAssetBytes: 32 << 20,
        maxTextLength: 16_000_000,
      },
    })
    for (const slide of doc.slides) {
      const lines: string[] = []
      function collect(shapes: PptShape[]) {
        for (const shape of shapes) {
          if (shape.text)
            for (const p of shape.text.paragraphs) lines.push(p.runs.map((r) => r.text).join(''))
          if (shape.children) collect(shape.children)
        }
      }
      collect(slide.shapes)
      slides.push(lines.join('\n').trim() || slide.name || '')
    }
  } else {
    const ids: string[] = [],
      targets = new Map<string, string>(),
      byPath = new Map<string, string>()
    let length = 0
    await xmlParts(bytes, true, (name, xml) => {
      const parser = new SaxesParser({ xmlns: true })
      const manifest = name === 'ppt/presentation.xml',
        rels = name.endsWith('.rels')
      let content = '',
        inside = false
      parser.on('doctype', () => ensure(false, damaged))
      parser.on('opentag', (tag) => {
        if (manifest && tag.local === 'sldId') {
          const rel = Object.values(tag.attributes).find(
            (a) => a.local === 'id' && a.uri.endsWith('/relationships'),
          )
          ensure(rel && ids.length < 5000, damaged)
          ids.push(rel!.value)
        } else if (rels && tag.local === 'Relationship') {
          const { Target, Id, TargetMode, Type } = tag.attributes
          if (
            Type?.value.endsWith('/slide') &&
            TargetMode?.value !== 'External' &&
            /^(?:\/ppt\/)?slides\/slide\d+\.xml$/.test(Target?.value)
          ) {
            targets.set(
              Id.value,
              Target.value.startsWith('/') ? Target.value.slice(1) : 'ppt/' + Target.value,
            )
          }
        } else if (!manifest && !rels && tag.local === 't' && tag.uri.endsWith('/main')) inside = true
      })
      parser.on('closetag', (tag) => {
        if (tag.local === 't') inside = false
        if (tag.local === 'p' || tag.local === 'br') content += '\n'
      })
      const append = (text: string) => {
        if (!inside) return
        length += text.length
        ensure(length <= 16_000_000, large)
        content += text
      }
      parser.on('text', append)
      parser.on('cdata', append)
      parser.write(xml).close()
      if (!manifest && !rels) byPath.set(name, content.trim())
    })
    for (const id of ids) slides.push(byPath.get(targets.get(id) || '') || '')
  }
  const segments = slides.flatMap((text, i) =>
    text.trim() ? [{ location: '第 ' + (i + 1) + ' 张幻灯片', text }] : [],
  )
  ensure(segments.length, '演示文稿未提取到幻灯片文字，请检查原件是否仅含图片')
  const missing = slides.length - segments.length
  return {
    text: segments.map((s) => s.text).join('\n\n'),
    segments,
    ...(missing ? { partial: true, warning: '有 ' + missing + ' 张幻灯片未提取到文字。' } : {}),
  }
}
export default [
  { label: 'Excel', extensions: ['xls', 'xlsx'], kind: 'isolated', version: 1, parse: spreadsheet },
  { label: 'PowerPoint', extensions: ['ppt', 'pptx'], kind: 'isolated', version: 1, parse: presentation },
] satisfies Parser[]
