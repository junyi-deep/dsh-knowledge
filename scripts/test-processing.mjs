import assert from 'node:assert/strict'
import { createCanvas } from '@napi-rs/canvas'
import { readFileSync, mkdtempSync, rmSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { createKnowledge } from '../lib/host/service.mjs'
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kb-processing-')))
const canvas = createCanvas(740, 300)
const ctx = canvas.getContext('2d')
ctx.fillStyle = 'white'
ctx.fillRect(0, 0, 740, 300)
ctx.fillStyle = 'black'
ctx.font = '54px Arial'
ctx.fillText('CableOrbit 009', 50, 160)
const png = canvas.toBuffer('image/png')
function raster(n, withText = false) {
  const image = canvas.toBuffer('image/jpeg').toString('latin1')
  const content =
    'q 740 0 0 300 0 0 cm /F Do Q' +
    (withText
      ? '\nBT /TypeA 16 Tf 40 50 Td (This is a long text layer containing more than forty letters with a diagram below.) Tj ET'
      : '')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count ' +
      n +
      ' /Kids [' +
      Array.from({ length: n }, (_, k) => k + 5 + ' 0 R').join(' ') +
      '] >>',
    '<< /Type /XObject /Subtype /Image /Width 740 /Height 300 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' +
      image.length +
      ' >>\nstream\n' +
      image +
      '\nendstream',
    '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream',
    ...Array(n).fill(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 740 300] /Resources << /XObject << /F 3 0 R >> /Font << /TypeA << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> /Contents 4 0 R >>',
    ),
  ]
  let pdf = '%PDF-1.5\n'
  const offsets = objects.map((x, i) => {
    const at = pdf.length
    pdf += i + 1 + ' 0 obj\n' + x + '\nendobj\n'
    return String(at).padStart(10, '0') + ' 00000 n \n'
  })
  return Buffer.from(
    pdf +
      'xref\n0 ' +
      (objects.length + 1) +
      '\n0000000000 65535 f \n' +
      offsets.join('') +
      'trailer\n<< /Root 1 0 R /Size ' +
      (objects.length + 1) +
      ' >>\nstartxref\n' +
      pdf.length +
      '\n%%EOF',
    'latin1',
  )
}
let attempts = 0,
  block = false,
  bad = false
const start = () =>
  createKnowledge({
    dir,
    profile: 'test',
    resolveCredential: async () => undefined,
    askVision: async (input, signal) => {
      assert.equal(input.provider, 'test')
      assert.equal(input.model, 'vision')
      assert.equal(Buffer.from(input.data, 'base64').subarray(0, 2).toString('hex'), 'ffd8')
      attempts++
      if (block) await wait(60000, null, { signal })
      if (bad) return 'unstructured'
      return JSON.stringify({
        text: 'CableOrbit 009',
        description: 'CableOrbit 依赖 DockStation。',
        uncertain: '示意图方向待核对',
      })
    },
  })
let k = await start()
try {
  const { id: libraryId } = await k.call('library.create', { name: '图片处理' })
  const call = (op, i = {}) => k.call(op, { libraryId, ...i })
  const upload = async (name, bytes) => {
    const { token } = await call('import.begin', { name, size: bytes.length })
    await call('import.chunk', { token, offset: 0, data: bytes.toString('base64') })
    return call('import.finish', { token })
  }
  const sourceId = 'manual'
  const status = () => call('media.status', { sourceId })
  const poll = async (id, state, timeout = 15000) => {
    let row
    for (let t = Date.now(); Date.now() - t < timeout;) {
      row = (await status()).items.find((r) => r.id === id)
      if (row?.state === state) return row
      if (row?.state === 'failed' && state !== 'failed') throw Error(row.message)
      await wait(55)
    }
    throw Error('Task did not enter ' + state + ': ' + JSON.stringify(row))
  }
  const image = await upload('示意图.png', png)
  assert.equal(image.status, 'error')
  const old = await call('item.get', { id: image.id })
  const target = { docId: image.id, sourceId, revision: old.revision }
  assert.equal((await status()).missing, 1)
  assert.equal((await call('media.preview', { ...target, page: 1 })).mimeType, 'image/jpeg')
  await assert.rejects(call('media.preview', { ...target, page: 2 }))
  const config = { vision: 'figures', provider: 'test', model: 'vision', daily: 10, autoVision: true }
  await assert.rejects(call('media.save', { sourceId, version: 0, config }), /允许/)
  await call('media.save', { sourceId, version: 0, config, allowImages: true })
  const task = { ...target, mode: 'vision', version: 1, confirmed: true }
  await assert.rejects(call('media.start', task), /授权/)
  assert.equal(attempts, 0)
  bad = true
  await call('media.start', { ...task, allowImages: true })
  await poll(image.id, 'failed')
  assert.equal((await call('item.get', { id: image.id })).status, 'error')
  bad = false
  await call('media.control', { ...target, action: 'retry' })
  await poll(image.id, 'done')
  const result = await call('item.get', { id: image.id })
  assert.equal(result.status, 'available')
  assert.equal(result.segments[1].location, '图片 1 · 视觉解析')
  assert.match(result.segments[1].text, /DockStation/)
  assert.deepEqual(readFileSync(result.path), png)
  const match = await call('search', { query: 'DockStation', raw: true })
  assert.equal(match.items[0].id, image.id)
  assert.equal(match.items[0].locator, '图片 1 · 视觉解析')
  await assert.rejects(call('media.preview', { ...target, page: 1 }), /版本/)
  const pdf = await upload('三页图.pdf', raster(3))
  const complete = await poll(pdf.id, 'done')
  assert.equal(complete.vision, 3)
  assert.equal(complete.done, 3)
  assert.equal(attempts, 5)
  block = true
  const canceled = await upload('二页图.pdf', raster(2))
  await poll(canceled.id, 'running')
  const stop = {
    sourceId,
    docId: canceled.id,
    revision: (await call('item.get', { id: canceled.id })).revision,
  }
  await call('media.control', { ...stop, action: 'pause' })
  await poll(canceled.id, 'paused')
  await assert.rejects(call('media.start', { ...stop, mode: 'audit' }), /暂停/)
  assert.equal((await call('media.policy', { sourceId })).config.autoVision, true)
  await k.close()
  k = await start()
  await poll(canceled.id, 'paused')
  block = false
  await call('media.control', { ...stop, action: 'resume' })
  await poll(canceled.id, 'done')
  assert.equal((await call('item.get', { id: canceled.id })).extraction.visionPages.length, 2)
  await call('media.save', { sourceId, version: 1, config: {} })
  await assert.rejects(call('media.start', { ...task, revision: result.revision, allowImages: true }))
  const legacy = await upload(
    '旧版.pdf',
    Buffer.from(
      '%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 620 240] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n5 0 obj\n<< /Length 49 >>\nstream\nBT /F1 16 Tf 40 50 Td (Data recovery 610) Tj ET\nendstream\nendobj\ntrailer\n<< /Root 1 0 R /Size 6 >>\n%%EOF',
    ),
  )
  assert.equal(legacy.status, 'available')
  await k.close()
  const db = new DatabaseSync(join(dir, 'catalog.sqlite'))
  db.prepare("UPDATE kb_items SET status='error',error='旧版失败' WHERE id=?").run(legacy.id)
  db.prepare('DELETE FROM kb_extract WHERE id=?').run(legacy.id)
  db.close()
  k = await start()
  const before = await poll(legacy.id, 'done')
  assert.equal(before.level, 'repair')
  await call('media.start', {
    sourceId,
    docId: legacy.id,
    revision: before.revision,
    mode: 'repair',
    confirmed: true,
  })
  await poll(legacy.id, 'done')
  assert.equal((await call('item.get', { id: legacy.id })).status, 'available')
  // A page with an ordinary text layer and no raster illustration is out of
  // scope in both batch modes. Only the broader mode admits an explicit page.
  const textOnly = await call('item.get', { id: legacy.id })
  const modern = await upload('纯文字.pdf', Buffer.concat([readFileSync(textOnly.path), Buffer.from('\n')]))
  const request = {
    ...task,
    docId: modern.id,
    revision: (await call('item.get', { id: modern.id })).revision,
    allowImages: true,
  }
  const prior = attempts
  await call('media.save', {
    sourceId,
    version: 2,
    config: { ...config, autoVision: false, vision: 'missing' },
    allowImages: true,
  })
  const illustrated = await upload('插图和正文.pdf', raster(1, true))
  const item = await call('item.get', { id: illustrated.id })
  assert.deepEqual(item.extraction.imagePages, [1])
  assert.deepEqual(item.extraction.sparsePages, [])
  const diagram = { ...request, docId: illustrated.id, revision: item.revision }
  assert.equal((await call('media.start', { ...diagram, version: 3 })).count, 0)
  await assert.rejects(call('media.start', { ...diagram, version: 3, page: 1 }), /不包含该页/)
  await assert.rejects(call('media.start', { ...request, version: 3, page: 1 }), /不包含该页/)
  assert.equal((await call('media.start', { ...request, version: 3 })).count, 0)
  await call('media.save', {
    sourceId,
    version: 3,
    config: { ...config, autoVision: false },
    allowImages: true,
  })
  assert.equal((await call('media.start', { ...request, version: 4 })).count, 0)
  assert.equal(attempts, prior)
  await call('media.start', { ...request, version: 4, page: 1 })
  await poll(modern.id, 'done')
  assert.equal(attempts, prior + 1)
  assert.equal((await call('media.start', { ...diagram, version: 4 })).count, 1)
  await poll(illustrated.id, 'done')
  assert.equal(attempts, prior + 2)
  const next = await call('item.get', { id: illustrated.id })
  assert.equal((await call('media.start', { ...diagram, revision: next.revision, version: 4 })).count, 0)
  await call('media.save', { sourceId, version: 4, config: { vision: 'off', autoVision: true } })
  assert.equal((await call('media.policy', { sourceId })).config.autoVision, false)
  console.log(
    'Legacy audit, repair, image consent, visual citations, page selection, automatic vision, retry, pause, restart, revocation passed',
  )
  if (process.argv.includes('--ocr')) {
    const many = await upload('三十三页图.pdf', raster(33))
    const d = await call('item.get', { id: many.id })
    await call('media.start', {
      sourceId,
      docId: many.id,
      revision: d.revision,
      mode: 'ocr',
      confirmed: true,
    })
    const done = await poll(many.id, 'done', 380000)
    assert.equal(done.ocr, 33)
    assert.equal(done.done, 33)
    const pages = (await call('item.get', { id: many.id })).segments
    assert.deepEqual(
      pages.map((p) => p.location),
      Array.from({ length: 33 }, (_, i) => '第 ' + (i + 1) + ' 页 · 文字识别'),
    )
    console.log('33 image-only PDF pages processed in two native OCR batches')
  }
} finally {
  await k.close()
  rmSync(dir, { recursive: true, force: true })
}
