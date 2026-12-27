// The embedded PDF.js worker comes from unpdf (MIT), PDF.js (Apache-2.0).
// See the repository's NOTICE. All parsers operate on user-selected bytes.
type Segment = { location: string; text: string }
const limit = 20 * 1024 * 1024

class ImportError extends Error {}
function stop(reason: string): never {
  throw new ImportError(reason)
}

function decode(data: Uint8Array) {
  const bom = (data[0] << 8) + data[1]
  const encoding = bom === 0xfffe ? 'utf-16le' : bom === 0xfeff ? 'utf-16be' : 'utf-8'
  try {
    const text = new TextDecoder(encoding, { fatal: true }).decode(data)
    if (text.includes('\0')) stop('文件包含二进制数据，请另存为 UTF-8 纯文本。')
    return text
  } catch (error) {
    if (error instanceof ImportError) throw error
    stop('无法识别文字编码，请将文件另存为 UTF-8 后重试。')
  }
}

// Read only the main Word document from the ZIP directory. Never resolve
// relationships, load embedded resources, or extract files onto the filesystem.
async function paragraphs(data: Uint8Array) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const u16 = (n: number) => view.getUint16(n, true)
  const u32 = (n: number) => view.getUint32(n, true)
  let end = data.length - 22
  while (end >= Math.max(0, data.length - 65557) && u32(end) !== 0x06054b50) end--
  if (end < Math.max(0, data.length - 65557)) stop('无法打开 DOCX，请确认文档未加密且格式完整。')
  let pos = u32(end + 16)
  for (let i = 0; i < u16(end + 10); i++) {
    if (u32(pos) !== 0x02014b50) break
    const name = new TextDecoder().decode(data.subarray(pos + 46, pos + 46 + u16(pos + 28)))
    if (name === 'word/document.xml') {
      if (u16(pos + 8) & 1) stop('请先解除 Word 文档密码再导入。')
      const method = u16(pos + 10)
      if (method !== 0 && method !== 8) stop('无法解压这个 DOCX，请用 Word 重新保存或导出为纯文本。')
      const local = u32(pos + 42)
      const start = local + 30 + u16(local + 26) + u16(local + 28)
      const size = u32(pos + 24)
      if (size > limit) stop('Word 内容解压后超过 20 MiB，请拆分文档。')
      const xml = new Uint8Array(size)
      const input = new Blob([data.slice(start, start + u32(pos + 20))]).stream()
      const reader = (method ? input.pipeThrough(new DecompressionStream('deflate-raw')) : input).getReader()
      let offset = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (offset + value.length > size) {
          await reader.cancel()
          stop('Word 文档的压缩数据异常，请重新保存。')
        }
        xml.set(value, offset)
        offset += value.length
      }
      const source = decode(xml)
      if (offset !== size || source.includes('<!DOCTYPE')) break
      const doc = new DOMParser().parseFromString(source, 'application/xml')
      if (doc.documentElement.localName !== 'document' || doc.querySelector('parsererror')) break
      return Array.from(doc.getElementsByTagNameNS('*', 'p'), (p) =>
        Array.from(p.getElementsByTagNameNS('*', 't'), (t) => t.textContent).join(''),
      )
    }
    pos += 46 + u16(pos + 28) + u16(pos + 30) + u16(pos + 32)
  }
  stop('没有读到 Word 正文，请用 Word 重新保存为 DOCX 后重试。')
}

export async function readDocument(file: File): Promise<Segment[]> {
  if (!file.size) stop('文件为空，请选择有正文的文件。')
  if (file.size > limit) stop('单个文件超过 20 MiB，请先拆分再导入。')
  const ext = file.name.split('.').pop()!.toLowerCase()
  const pdf = ext === 'pdf' || file.type === 'application/pdf'
  const word = ext === 'docx'
  if (ext === 'doc') stop('请先将旧版 Word 文档另存为 DOCX 或 PDF。')
  if (
    !pdf &&
    !word &&
    !['txt', 'md', 'markdown', 'text'].includes(ext) &&
    !['text/plain', 'text/markdown'].includes(file.type)
  )
    stop('暂不支持此文件，请选择 PDF、DOCX、TXT 或 Markdown 文档。')
  const rows: Segment[] = []
  let count = 0
  function add(location: string, value: string) {
    const text = value.trim()
    if (!text) return
    count += text.length
    if (count > 2_000_000) stop('正文超过 200 万字符，请拆分成较小的文件。')
    rows.push({ location, text })
  }
  try {
    const data = new Uint8Array(await file.arrayBuffer())
    if (pdf) {
      const { getDocument } = await import('unpdf/pdfjs')
      const task = getDocument({
        data,
        useWorkerFetch: false,
        disableFontFace: true,
        useWasm: false,
        verbosity: 0,
      })
      try {
        const doc = await task.promise
        if (doc.numPages > 1000) stop('PDF 超过 1000 页，请按章节拆分后导入。')
        for (let n = 1; n <= doc.numPages; n++) {
          const page = await doc.getPage(n)
          const { items } = await page.getTextContent()
          add(
            '第 ' + n + ' 页',
            items.map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : '')).join(''),
          )
          page.cleanup()
        }
      } finally {
        await task.destroy()
      }
    } else {
      const lines = word ? await paragraphs(data) : decode(data).split(/\r\n?|\n/)
      const unit = word ? '段' : '行'
      for (let i = 0; i < lines.length; i += 40) {
        const end = Math.min(i + 40, lines.length)
        add('第 ' + (i + 1) + (end > i + 1 ? '–' + end : '') + ' ' + unit, lines.slice(i, end).join('\n'))
      }
    }
  } catch (e) {
    if (e instanceof ImportError) throw e
    if (e instanceof Error && e.name === 'PasswordException') stop('PDF 需要密码，请先解除加密后再导入。')
    stop(
      pdf
        ? '无法读取 PDF，请确认文件完整且未加密。'
        : word
          ? '无法读取 DOCX，请重新保存文档，或导出为纯文本。'
          : '文件读取失败，请重新选择本地文件。',
    )
  }
  if (!rows.length)
    stop(pdf ? '未提取到文字，扫描版 PDF 请先进行文字识别（OCR）。' : '没有可导入的文字，请检查文档正文。')
  return rows
}
