import { parserFor } from './formats.ts'
import { fileURLToPath } from 'node:url'
import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { ensure, SyncFailure } from './process.ts'

export type MediaQuality = {
  /** Lightweight legacy coverage pass. Embedded figure counts are not yet known. */
  audit?: boolean
  pageCount: number
  textPages: number
  charCount: number
  /** All page numbers exposed to callers are 1-based. */
  emptyPages: number[]
  imagePages: number[]
  sparsePages: number[]
  repairedPages: number[]
  repairedChars: number
  ocrPages: number[]
  restricted: boolean
  level: 'complete' | 'partial' | 'missing' | 'sparse'
}

export type MediaScan = {
  text: string
  segments: { location: string; text: string }[]
  emptyPages: number[]
  quality: MediaQuality
}
export type MediaImage = { mimeType: 'image/jpeg'; data: string }

export const isImage = (format: string) => parserFor(format)?.kind === 'image'
const maxPixels = 128_000_000
const restrictedMessage = 'PDF 限制复制，请使用有权提取文字的版本'
const invalidImage = '图片格式与扩展名不符或文件损坏，请重新导出 PNG、JPEG 或 WebP 图片'

function sizeCheck(width: number, height: number) {
  ensure(
    width > 0 && height > 0 && width <= 32768 && height <= 32768 && width * height <= maxPixels,
    '图片尺寸异常或超过 1.28 亿像素或单边 32768，请先缩小尺寸',
  )
  return width * height
}

// Check dimensions before invoking a native pixel decoder. Pass only bytes,
// never an untrusted path, URL, HTML or SVG to loadImage.
function checkImageHeader(b: Buffer) {
  ensure(b.length >= 24, invalidImage)
  if (b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' && b.toString('ascii', 12, 16) === 'IHDR') {
    const pixels = sizeCheck(b.readUInt32BE(16), b.readUInt32BE(20))
    for (let p = 8; p + 12 <= b.length; p += b.readUInt32BE(p) + 12) {
      const tag = b.toString('ascii', p + 4, p + 8)
      ensure(tag !== 'acTL', '暂不支持动态图，请导出静态图片')
      if (tag === 'IDAT') return pixels
    }
  }
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
    for (let p = 12; p + 8 <= b.length;) {
      const tag = b.toString('ascii', p, p + 4)
      const n = b.readUInt32LE(p + 4)
      ensure(p + 8 + n <= b.length, invalidImage)
      if (tag === 'VP8X' && n >= 10) {
        ensure(!(b[p + 8] & 2), '暂不支持动态图，请导出静态图片')
        sizeCheck(1 + b.readUIntLE(p + 12, 3), 1 + b.readUIntLE(p + 15, 3))
      }
      if (tag === 'VP8L' && n >= 5) {
        const bits = b.readUInt32LE(p + 9)
        return sizeCheck(1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff))
      }
      if (tag === 'VP8 ' && n >= 10)
        return sizeCheck(b.readUInt16LE(p + 14) & 0x3fff, b.readUInt16LE(p + 16) & 0x3fff)
      p += 8 + n + (n & 1)
    }
  }
  if (b.readUInt16BE(0) === 0xffd8) {
    for (let p = 2; p + 4 < b.length && b[p] === 0xff;) {
      while (b[p] === 0xff) p++
      if (p + 3 > b.length) break
      const marker = b[p++]
      const n = b.readUInt16BE(p)
      if (n < 2 || p + n > b.length || marker === 0xda || marker === 0xd9) break
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && n >= 8)
        return sizeCheck(b.readUInt16BE(p + 5), b.readUInt16BE(p + 3))
      p += n
    }
  }
  throw new SyncFailure(invalidImage)
}

async function canvasModule() {
  try {
    return await import('@napi-rs/canvas')
  } catch {
    throw new SyncFailure('无法加载本机图片解码组件，请检查安装是否完整或重新安装插件')
  }
}

async function resizer() {
  return (
    await import('sharp').catch(() => {
      throw new SyncFailure('无法加载大图缩放组件，请重新安装插件')
    })
  ).default
}

// A 2100px preview loses small labels on large diagrams. Keep a bounded
// 64 MiB luminance plane for OCR, and encode only one tile at a time.
export async function imageTiles(bytes: Buffer, signal: AbortSignal, format?: string) {
  const parser = format && parserFor(format)
  if (parser && parser.kind === 'image' && parser.preview) return
  if (checkImageHeader(bytes) <= 32_000_000) return
  const sharp = await resizer()
  const { data, info } = await sharp(bytes, { limitInputPixels: maxPixels, sequentialRead: true })
    .rotate()
    .resize(8192, 8192, { fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#fff' })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true })
  signal.throwIfAborted()
  const { width, height } = info
  const tiles: { left: number; top: number; width: number; height: number }[] = []
  for (let top = 0; top < height; top += 2048)
    for (let left = 0; left < width; left += 2048)
      tiles.push({ left, top, width: Math.min(2048, width - left), height: Math.min(2048, height - top) })
  return {
    indices: tiles.map((_, k) => k),
    raster: async (k: number) => {
      signal.throwIfAborted()
      const tile = tiles[k]
      const pixels = Buffer.allocUnsafe(tile.width * tile.height)
      for (let y = 0; y < tile.height; y++) {
        const offset = (y + tile.top) * width + tile.left
        data.copy(pixels, y * tile.width, offset, offset + tile.width)
      }
      return (
        await sharp(pixels, { raw: { width: tile.width, height: tile.height, channels: 1 } })
          .jpeg({ quality: 94 })
          .toBuffer()
      ).toString('base64')
    },
  }
}

async function decodeImage(bytes: Buffer, format: string, signal: AbortSignal) {
  const parser = parserFor(format)
  if (parser?.kind === 'image' && parser.preview) bytes = await parser.preview(bytes, signal)
  const pixels = checkImageHeader(bytes)
  if (pixels > 32_000_000) {
    // Downsample in the decoder before allocating a full-size canvas.
    const sharp = await resizer()
    bytes = await sharp(bytes, { limitInputPixels: maxPixels, sequentialRead: true })
      .rotate()
      .resize(2100, 2100, { fit: 'inside' })
      .png()
      .toBuffer()
      .catch(() => {
        throw new SyncFailure(invalidImage)
      })
    signal.throwIfAborted()
  }
  const { loadImage } = await canvasModule()
  const picture = await loadImage(bytes).catch(() => {
    throw new SyncFailure(invalidImage)
  })
  signal.throwIfAborted()
  sizeCheck(picture.width, picture.height)
  return picture
}

// The Node factory reads filesystem paths. URL.href would turn spaces and
// non-Latin paths into the wrong filename. PDF.js requires a trailing '/'.
function assets(name: 'wasm' | 'cmaps' | 'standard_fonts') {
  return fileURLToPath(new URL('./' + name, import.meta.resolve('pdfjs-dist/package.json'))) + '/'
}

async function withPdf<T>(
  bytes: Buffer,
  signal: AbortSignal,
  render: boolean,
  read: (pdf: PDFDocumentProxy, restricted: boolean) => Promise<T>,
) {
  signal.throwIfAborted()
  const { getDocument, PermissionFlag } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  try {
    // The serverless build skips the JBIG2 and JPEG2000 decoders, which
    // silently turns many scanned pages white. Load the bundled WASM locally.
    const pdf = await getDocument({
      data: new Uint8Array(bytes),
      verbosity: 0,
      maxImageSize: 40_000_000,
      useSystemFonts: true,
      disableFontFace: true,
      useWorkerFetch: false,
      wasmUrl: assets('wasm'),
      standardFontDataUrl: assets('standard_fonts'),
      cMapUrl: assets('cmaps'),
      cMapPacked: true,
    }).promise
    try {
      ensure(pdf.numPages <= 5000, 'PDF 超过 5000 页，请拆分文件')
      const permissions = await pdf.getPermissions()
      const restricted = permissions !== null && !permissions.has(PermissionFlag.COPY)
      signal.throwIfAborted()
      if (render) ensure(!restricted, restrictedMessage)
      return await read(pdf, restricted)
    } finally {
      await pdf.loadingTask.destroy()
    }
  } catch (e) {
    signal.throwIfAborted()
    if (e instanceof SyncFailure) throw e
    if (e instanceof Error && (e.name === 'PasswordException' || /password/i.test(e.message)))
      throw new SyncFailure('PDF 已加密，请使用有权读取的无密码副本重新导入')
    throw new SyncFailure(
      render
        ? 'PDF 页面渲染失败，请检查页面是否完整或重新导出'
        : 'PDF 格式无效或文件损坏，请检查文件完整性并重新导出',
    )
  }
}

export function mediaLevel(
  q: Pick<MediaQuality, 'pageCount' | 'textPages' | 'charCount' | 'sparsePages'>,
): MediaQuality['level'] {
  if (!q.textPages) return 'missing'
  // A repeated short watermark on every scan can otherwise look like a full book.
  if (
    q.textPages * 4 < q.pageCount ||
    (q.pageCount >= 5 && (q.charCount < q.pageCount * 20 || q.sparsePages.length * 2 >= q.pageCount))
  )
    return 'sparse'
  if (q.textPages < q.pageCount || q.sparsePages.length) return 'partial'
  return 'complete'
}

function validate(bytes: Buffer, format: string, signal: AbortSignal) {
  signal.throwIfAborted()
  ensure(format === 'pdf' || isImage(format), '请选择 PDF 或支持的图片格式')
  ensure(
    Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 100 * 1024 * 1024,
    '请选择非空文件，单份最大 100 MB',
  )
}

// A successful scan of a document without a text layer still reports coverage.
// Consumers can schedule OCR without treating a filename as extracted evidence.
export async function scanMedia(
  bytes: Buffer,
  format: string,
  signal: AbortSignal,
  options: { audit?: boolean } = {},
): Promise<MediaScan> {
  validate(bytes, format, signal)
  const quality: MediaQuality = {
    pageCount: 1,
    textPages: 0,
    charCount: 0,
    emptyPages: [],
    imagePages: [],
    sparsePages: [],
    repairedPages: [],
    repairedChars: 0,
    ocrPages: [],
    restricted: false,
    level: 'missing',
  }
  const segments: MediaScan['segments'] = []
  if (isImage(format)) {
    await decodeImage(bytes, format, signal)
    quality.emptyPages.push(1)
    quality.imagePages.push(1)
  } else {
    await withPdf(bytes, signal, false, async (pdf, restricted) => {
      if (options.audit) quality.audit = true
      quality.restricted = restricted
      quality.pageCount = pdf.numPages
      const { OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs')
      const images = new Set<number>([
        OPS.paintImageXObject,
        OPS.paintImageXObjectRepeat,
        OPS.paintInlineImageXObject,
        OPS.paintInlineImageXObjectGroup,
        OPS.paintImageMaskXObject,
        OPS.paintImageMaskXObjectRepeat,
      ])
      // Keep one page of PDF.js objects live at a time. The text joining rules
      // match the previous non-merged output, so existing page citations stay stable.
      for (let n = 1; n <= pdf.numPages; n++) {
        signal.throwIfAborted()
        if (n % 8 === 0) await new Promise<void>((resolve) => setImmediate(resolve))
        const page = await pdf.getPage(n)
        try {
          const content = await page.getTextContent()
          const raw = content.items
            .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : ''))
            .join('')
          if (raw.includes('\0')) {
            quality.repairedPages.push(n)
            quality.repairedChars += raw.match(/\0/g)!.length
          }
          // PDF font mapping failures may produce U+0000 within normal text.
          // Use a space so a missing glyph cannot inadvertently join two numbers.
          const text = raw.replaceAll('\0', ' ').trim()
          if (text) {
            quality.charCount += text.length
            ensure(quality.charCount + 2 * segments.length <= 4_000_000, '正文超过 400 万字符，请拆分文件')
            segments.push({ location: '第 ' + n + ' 页', text })
          } else quality.emptyPages.push(n)
          // The first legacy audit only measures text coverage. getOperatorList
          // eagerly decodes images, including pages that will never be rendered.
          // Avoid treating blank or uninspected pages as confirmed figures.
          if (options.audit) {
            if (text && text.replace(/\s+/gu, '').length < 40) quality.sparsePages.push(n)
            continue
          }
          // Image detection must not discard a good text layer if a damaged
          // embedded image cannot be decoded. All empty pages remain OCR candidates.
          const ops = await page.getOperatorList().catch(() => null)
          if (ops?.fnArray.some((op: number) => images.has(op))) {
            quality.imagePages.push(n)
            if (text && text.replace(/\s+/gu, '').length < 40) quality.sparsePages.push(n)
          }
        } finally {
          page.cleanup()
        }
      }
    })
  }
  signal.throwIfAborted()
  if (
    quality.audit &&
    segments.length * 4 >= quality.pageCount &&
    quality.charCount >= quality.pageCount * 20
  ) {
    // Short pages without an image can just be chapter dividers. In an
    // inexpensive audit, only keep these candidates if most pages repeat a
    // short label (e.g. a publisher watermark on an otherwise scanned book).
    const occurrences = new Map<string, number>()
    for (const { text } of segments) {
      if (text.length > 120) continue
      occurrences.set(text, (occurrences.get(text) || 0) + 1)
    }
    const repeating =
      quality.pageCount >= 5 && [...occurrences.values()].some((n) => n * 2 >= quality.pageCount)
    if (!repeating) quality.sparsePages = []
  }
  quality.textPages = segments.length
  quality.level = mediaLevel(quality)
  return { text: segments.map((s) => s.text).join('\n\n'), segments, emptyPages: quality.emptyPages, quality }
}

// Only transmit a newly encoded, bounded page raster. No EXIF/GPS metadata,
// hidden text layer, filenames, original bytes or neighboring PDF pages.
export async function renderMedia(
  bytes: Buffer,
  format: string,
  page: number,
  signal: AbortSignal,
): Promise<MediaImage> {
  validate(bytes, format, signal)
  ensure(Number.isSafeInteger(page) && page >= 1 && (format === 'pdf' || page === 1), '页码无效')
  const { createCanvas } = await canvasModule()
  const maxEdge = 2100
  const create = (w: number, h: number) => {
    ensure(Number.isFinite(w + h) && w > 0 && h > 0 && Math.max(w, h) <= maxEdge + 1, '页面尺寸异常')
    return createCanvas(Math.ceil(w), Math.ceil(h))
  }
  const jpeg = async (canvas: ReturnType<typeof create>): Promise<MediaImage> => {
    signal.throwIfAborted()
    const data = await canvas.encode('jpeg', 90)
    signal.throwIfAborted()
    ensure(data.length < 5 * 1024 * 1024, '图像太大，请缩小尺寸')
    return { mimeType: 'image/jpeg', data: data.toString('base64') }
  }
  if (isImage(format)) {
    const img = await decodeImage(bytes, format, signal)
    const scale = Math.min(1, maxEdge / Math.max(img.width, img.height))
    const canvas = create(img.width * scale, img.height * scale)
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    return jpeg(canvas)
  }
  return withPdf(bytes, signal, true, async (pdf) => {
    ensure(page <= pdf.numPages, '页码无效')
    const p = await pdf.getPage(page)
    const { width, height } = p.getViewport({ scale: 1 })
    const viewport = p.getViewport({ scale: maxEdge / Math.max(width, height) })
    const canvas = create(viewport.width, viewport.height)
    const task = p.render({ canvas: canvas as unknown as HTMLCanvasElement, viewport })
    const cancel = () => task.cancel()
    signal.addEventListener('abort', cancel, { once: true })
    try {
      await task.promise
      return await jpeg(canvas)
    } finally {
      signal.removeEventListener('abort', cancel)
      p.cleanup()
    }
  })
}
