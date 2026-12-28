// No rendering, file access or Office automation. One job per worker so a
// malformed compound file cannot block the library worker indefinitely.
import { parentPort, workerData } from 'node:worker_threads'
import { crc32 } from 'node:zlib'
import { fromBufferPromise } from 'yauzl'
import { SaxesParser } from 'saxes'
import { parseMsDoc } from '@file-viewer/doc'

class Failure extends Error {}
function check(ok, code) {
  if (!ok) throw new Failure(code)
}
const maxXML = 32 * 1024 * 1024
const maxText = 4_000_000
const maxParagraphs = 100_000
const wordNamespaces = new Set([
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main',
])

function documentText(xml) {
  const parser = new SaxesParser({ xmlns: true })
  let text = '',
    depth = 0,
    body = 0,
    skipped = 0,
    inText = false,
    paragraphs = 0
  let seen = false,
    hidden = false
  const append = (value) => {
    check(text.length + value.length <= maxText, 'long')
    text += value
  }
  parser.on('doctype', () => {
    throw new Failure('xml')
  })
  parser.on('opentag', (tag) => {
    const { uri, local } = tag
    check(++depth <= 256, 'large')
    const word = wordNamespaces.has(uri)
    if (depth === 1) check(word && local === 'document', 'notWord')
    if (skipped) return
    if (
      (word && ['del', 'moveFrom'].includes(local)) ||
      (local === 'Fallback' && uri === 'http://schemas.openxmlformats.org/markup-compatibility/2006')
    ) {
      skipped = depth
      return
    }
    if (!word) return
    if (local === 'body' && depth === 2) {
      body = depth
      seen = true
    }
    if (!body) return
    if (local === 'r') hidden = false
    if (local === 'vanish' || local === 'webHidden') hidden = true
    if (local === 'p') check(++paragraphs <= maxParagraphs, 'long')
    if (local === 't' && !hidden) inText = true
    if (local === 'tab') append('\t')
    if (local === 'br' || local === 'cr') append('\n')
  })
  parser.on('closetag', (tag) => {
    if (skipped) {
      if (depth === skipped) skipped = 0
    } else if (body && wordNamespaces.has(tag.uri)) {
      if (tag.local === 'p') append('\n')
      if (tag.local === 't') inText = false
      if (tag.local === 'body') body = 0
    }
    depth--
  })
  const capture = (s) => {
    if (inText && !skipped) append(s)
  }
  parser.on('text', capture)
  parser.on('cdata', capture)
  const bom = xml.readUInt16BE(0)
  const enc = bom === 0xfffe ? 'utf-16le' : bom === 0xfeff ? 'utf-16be' : 'utf-8'
  parser.write(new TextDecoder(enc, { fatal: true }).decode(xml)).close()
  check(seen, 'notWord')
  return text
}

async function docx(bytes) {
  // Read only the main part, never extract paths, embedded objects, or follow
  // relationships to linked content. Check declared and actual byte counts.
  const zip = await fromBufferPromise(bytes, { autoClose: false, validateEntrySizes: true })
  try {
    check(zip.entryCount <= 20_000, 'large')
    let main
    for await (const e of zip.eachEntry()) {
      if (e.fileName !== 'word/document.xml') continue
      check(!main, 'invalid')
      check(!e.isEncrypted(), 'protected')
      check(e.uncompressedSize <= maxXML, 'large')
      main = e
    }
    check(main, 'notWord')
    const stream = await zip.openReadStreamPromise(main)
    const chunks = []
    let size = 0
    for await (const chunk of stream) {
      size += chunk.length
      check(size <= maxXML, 'large')
      chunks.push(chunk)
    }
    const xml = Buffer.concat(chunks)
    check(size === main.uncompressedSize && crc32(xml) === main.crc32, 'invalid')
    return documentText(xml)
  } finally {
    zip.close()
  }
}

function binaryDoc(bytes) {
  const doc = parseMsDoc(bytes, { includePageGeometry: false, maxPictureBytes: 1 })
  check(!doc.meta.fib.fEncrypted, 'protected')
  const lines = []
  let length = 0
  function visit(blocks, depth = 0) {
    check(depth <= 40, 'large')
    for (const block of blocks) {
      if (block.type === 'table') {
        for (const row of block.rows)
          for (const cell of row.cells) if (!cell.hidden) visit(cell.blocks || cell.paragraphs, depth + 1)
      }
      if (block.type !== 'paragraph') continue
      const text = block.inlines
        .map((i) => {
          if (i.style?.hidden || i.style?.revisionDeleted) return ''
          if (i.type === 'text') return i.text
          return ['lineBreak', 'pageBreak'].includes(i.type) ? '\n' : ''
        })
        .join('')
      length += text.length + 1
      check(length <= maxText && lines.length < maxParagraphs, 'long')
      lines.push(text)
    }
  }
  visit(doc.blocks)
  return lines.join('\n')
}

try {
  const { kind, bytes } = workerData
  if (kind === 'probe') {
    check(
      typeof parseMsDoc === 'function' &&
        typeof fromBufferPromise === 'function' &&
        typeof SaxesParser === 'function',
      'unavailable',
    )
    parentPort.postMessage({ text: 'ok' })
  } else {
    const input = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const result = kind === 'docx' ? await docx(input) : binaryDoc(input)
    const text = result.replace(/\r\n?|\u000b|\f/g, '\n').trim()
    check(!text.includes('\0'), 'invalid')
    check(text.length > 0, 'empty')
    check(text.length <= maxText && (text.match(/\n/g) || []).length < maxParagraphs, 'long')
    parentPort.postMessage({ text })
  }
} catch (e) {
  // Never return parser diagnostics containing bytes, stream names or XML.
  const error =
    e instanceof Failure ? e.message : /encrypted|password/i.test(e?.message || '') ? 'protected' : 'invalid'
  parentPort.postMessage({ error })
}
