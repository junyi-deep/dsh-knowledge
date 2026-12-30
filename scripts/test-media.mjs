import assert from 'node:assert/strict'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { accepts, extract } from '../src/sync/files.ts'
import { scanMedia, renderMedia, mediaLevel, imageTiles } from '../src/sync/media.ts'
import { ocrStatus, recognizeMedia } from '../src/sync/ocr.ts'

// ASCII stream plus an explicit ToUnicode entry mapping X to the zero scalar.
// Font extraction failures encountered in otherwise readable PDF books use this mapping.
function mediaPDF(text = '17X41', fax = false) {
  const stream = (s) => '<< /Length ' + Buffer.byteLength(s, 'latin1') + ' >>\nstream\n' + s + '\nendstream'
  const unicode = `/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /Repair def
/CMapType 2 def
1 begincodespacerange
<00> <FF>
endcodespacerange
1 beginbfrange
<00> <FF> <0000>
endbfrange
1 beginbfchar
<58> <0000>
endbfchar
endcmap
CMapName currentdict /CMap defineresource pop
end
end`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 520 260] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 6 0 R >>',
    stream('BT /F1 36 Tf 40 60 Td (' + text + ') Tj ET'),
    stream(unicode),
  ]
  if (fax) {
    // Eight Group 3 scan lines (8 white, then 8 black pixels). PDF.js
    // uses the same jbig2.wasm module for both CCITT and JBIG2 data.
    const bits = '10011000101'.repeat(8)
    const payload = String.fromCharCode(...bits.match(/.{8}/g).map((b) => parseInt(b, 2)))
    objects[1] = text
      ? '<< /Type /Pages /Kids [3 0 R 7 0 R] /Count 2 >>'
      : '<< /Type /Pages /Kids [7 0 R] /Count 1 >>'
    objects.push(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 520 260] /Resources << /XObject << /Raster 8 0 R >> >> /Contents 9 0 R >>',
      stream(payload).replace(
        '<< /Length',
        '<< /Type /XObject /Subtype /Image /Width 16 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /CCITTFaxDecode /DecodeParms << /K 0 /Columns 16 /Rows 8 /EndOfBlock false >> /Length',
      ),
      stream('q 520 0 0 260 0 0 cm /Raster Do Q'),
    )
  }
  let pdf = '%PDF-1.4\n'
  const offset = objects.map((obj, i) => {
    const start = pdf.length
    pdf += i + 1 + ' 0 obj\n' + obj + '\nendobj\n'
    return String(start).padStart(10, '0') + ' 00000 n \n'
  })
  const xref = pdf.length
  pdf +=
    'xref\n0 ' +
    (objects.length + 1) +
    '\n0000000000 65535 f \n' +
    offset.join('') +
    'trailer\n<< /Size ' +
    (objects.length + 1) +
    ' /Root 1 0 R >>\nstartxref\n' +
    xref +
    '\n%%EOF'
  return Buffer.from(pdf, 'latin1')
}

const signal = new AbortController().signal
const read = (format, bytes, ocr = false) => extract({ format }, bytes, '.', signal, { ocr })
const fixed = await read('pdf', mediaPDF())
assert.equal(fixed.text, '17 41')
const audit = await scanMedia(mediaPDF(), 'pdf', signal, { audit: true })
assert.equal(audit.quality.audit, true)
assert.equal(audit.text, fixed.text)
assert.equal(audit.quality.repairedChars, 1)
assert.deepEqual(fixed.quality.repairedPages, [1])
assert.equal(fixed.quality.repairedChars, 1)
assert.equal(fixed.segments[0].location, '第 1 页')
await assert.rejects(read('txt', Buffer.from('17\0' + '41')), /二进制/)
assert.equal(mediaLevel({ pageCount: 702, textPages: 2, charCount: 82, sparsePages: [] }), 'sparse')
assert.equal(mediaLevel({ pageCount: 50, textPages: 50, charCount: 95, sparsePages: [] }), 'sparse')
assert.equal(mediaLevel({ pageCount: 4, textPages: 4, charCount: 980, sparsePages: [3] }), 'partial')
assert.equal(
  mediaLevel({ pageCount: 6, textPages: 6, charCount: 192, sparsePages: [1, 2, 3, 4, 5, 6] }),
  'sparse',
)

const image = createCanvas(1200, 450)
const ctx = image.getContext('2d')
ctx.fillStyle = 'white'
ctx.fillRect(0, 0, 1200, 450)
ctx.font = '72px Arial'
ctx.fillStyle = 'black'
ctx.fillText('Delivery code 62734', 80, 165)
const png = await image.encode('png')
for (const format of ['png', 'jpeg', 'jpg', 'webp']) {
  const settings = { include: '', exclude: '', recursive: true }
  assert(accepts(settings, 'sub/diagram.' + format.toUpperCase()))
  assert(!accepts({ ...settings, exclude: '*.' + format }, 'sub/diagram.' + format))
  const bytes = await image.encode(format === 'jpg' ? 'jpeg' : format, 95)
  const metadata = Buffer.from('TEST-GB-934719-private')
  const preview = await renderMedia(Buffer.concat([bytes, metadata]), format, 1, signal)
  assert.equal(preview.mimeType, 'image/jpeg')
  const raster = Buffer.from(preview.data, 'base64')
  assert(!raster.includes(metadata))
  assert.equal((await loadImage(raster)).width, 1200)
  const { quality } = await scanMedia(bytes, format, signal)
  assert.deepEqual(quality.imagePages, [1])
  assert.deepEqual(quality.emptyPages, [1])
  assert.equal(quality.level, 'missing')
  await assert.rejects(read(format, bytes), (e) => e.quality?.level === 'missing' && /待本机/.test(e.message))
}
await assert.rejects(read('png', Buffer.from('<svg>image masquerading as png</svg>')), /格式/)
assert.equal((await scanMedia(png, 'jpg', signal)).quality.pageCount, 1)
const { default: sharp } = await import('sharp')
const largeImage = await sharp({ create: { width: 8200, height: 4000, channels: 3, background: '#fff' } })
  .png()
  .toBuffer()
const previewLarge = await renderMedia(largeImage, 'jpg', 1, signal)
assert.equal((await loadImage(Buffer.from(previewLarge.data, 'base64'))).width, 2100)
const tiles = await imageTiles(largeImage, signal)
assert.equal(tiles.indices.length, 8)
assert.equal((await loadImage(Buffer.from(await tiles.raster(0), 'base64'))).width, 2048)
const large = Buffer.from(png)
large.writeUInt32BE(0x7fffffff, 16)
await assert.rejects(read('png', large), /尺寸/)
await assert.rejects(renderMedia(png, 'png', 2, signal), /页码/)
await assert.rejects(renderMedia(png, 'png', 1, AbortSignal.abort()), { name: 'AbortError' })
await assert.rejects(recognizeMedia(png, 'png', [0], signal), /页码/)
await assert.rejects(recognizeMedia(png, 'png', Array(33).fill(1), signal), /单批/)
{
  const pdf = mediaPDF('Existing text 628', true)
  const { quality, segments } = await scanMedia(pdf, 'pdf', signal)
  const quick = await scanMedia(pdf, 'pdf', signal, { audit: true })
  assert.deepEqual(quick.segments, segments)
  assert.deepEqual(quick.quality.emptyPages, [2])
  assert.deepEqual(quick.quality.imagePages, [])
  assert.equal(quick.quality.level, 'partial')
  assert.equal(quality.pageCount, 2)
  assert.equal(quality.textPages, 1)
  assert.equal(quality.level, 'partial')
  assert.deepEqual(quality.imagePages, [2])
  assert.deepEqual(quality.emptyPages, [2])
  assert.deepEqual(segments, [{ text: 'Existing text 628', location: '第 1 页' }])
  await assert.rejects(renderMedia(pdf, 'pdf', 3, signal), /页码/)
  const raster = Buffer.from((await renderMedia(pdf, 'pdf', 2, signal)).data, 'base64')
  const decoded = await loadImage(raster)
  assert.equal(decoded.width, 2100)
  assert.equal(decoded.height, 1050)
  assert(!raster.includes(Buffer.from('Existing text')))
  const small = createCanvas(16, 8).getContext('2d')
  small.drawImage(decoded, 0, 0, 16, 8)
  assert(small.getImageData(1, 3, 1, 1).data[0] > 200)
  assert(small.getImageData(14, 3, 1, 1).data[0] < 50)
  const scanned = mediaPDF('', true)
  await assert.rejects(
    read('pdf', scanned),
    (e) => e.quality?.level === 'missing' && e.quality.imagePages[0] === 1,
  )
}
console.log('PDF 字符修复、逐页覆盖、图片元数据隔离、受限尺寸与页码验证通过')
const status = await ocrStatus(signal)
if (status.available && ['darwin', 'win32'].includes(process.platform)) {
  const result = await read('png', png, true)
  assert.match(result.text, /62734/)
  assert.equal(result.segments[0].location, '图片 1 · 文字识别')
  assert.deepEqual(result.quality.ocrPages, [1])
  assert.equal(result.quality.level, 'complete')
  console.log(status.engine, '已按页识别合成 PNG，出处可定位')
}
