import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createCanvas } from '@napi-rs/canvas'
import { createKnowledge } from '../lib/host/service.mjs'
const root = realpathSync(mkdtempSync(join(tmpdir(), 'kb-managed-')))
const dir = join(root, 'profile')
const start = () => createKnowledge({ dir, profile: 'test', resolveCredential: async () => undefined })
let api = await start()
try {
  const { id: libraryId } = await api.call('library.create', { name: '测试' })
  const call = (op, i = {}) => api.call(op, { libraryId, ...i })
  const { id: other } = await call('library.create', { name: '其他' })
  const begin = async (name, size) => (await call('import.begin', { name, size })).token
  const upload = async (name, bytes, options = {}) => {
    const token = await begin(name, bytes.length)
    for (let offset = 0; offset < bytes.length; offset += 192 * 1024) {
      const data = bytes.subarray(offset, offset + 192 * 1024).toString('base64')
      await call('import.chunk', { token, offset, data })
    }
    return call('import.finish', { token, ...options })
  }
  await assert.rejects(begin('../outside.md', 8))
  await assert.rejects(begin('example.bmp', 20))
  await assert.rejects(begin('large.pdf', 101 * 1024 ** 2))
  const token = await begin('一.txt', 12)
  const chunk = { token, offset: 0, data: Buffer.from('text').toString('base64') }
  await assert.rejects(call('import.chunk', { ...chunk, libraryId: other }))
  await call('import.chunk', chunk)
  await assert.rejects(call('import.chunk', chunk))
  await assert.rejects(call('import.finish', { token }))
  await call('import.cancel', { token })
  await assert.rejects(call('import.chunk', chunk))
  const bytes = Buffer.from('# 开头\n' + '普通段落\n'.repeat(15360) + '# 末节\n最后一个校验码 MEM-711')
  const [one, two] = await Promise.all([upload('文档.md', bytes), upload('copy.md', bytes)])
  assert.equal(one.id, two.id)
  assert(!!one.duplicate !== !!two.duplicate)
  const { id } = one
  const details = () => call('item.get', { id })
  const p = await details()
  assert.equal(p.versions.length, 1)
  assert.deepEqual(readFileSync(p.path), bytes)
  const search = () => call('model.ask', { docId: id, question: '校验码是什么？' })
  assert.match((await search()).answer, /MEM-711/)
  const overview = await call('model.ask', { docId: id, question: '总结全文' })
  assert.match(overview.warning, /未覆盖全文/)
  assert.match(overview.answer, /MEM-711/)
  const failure = await upload('编码.txt', Buffer.from([254, 251, 255]))
  assert.equal(failure.status, 'error')
  assert.equal((await call('library.info')).issues, 1)
  assert.equal((await call('browse.list', { kind: 'doc', issue: true })).items[0].id, failure.id)
  const plan = await call('storage.preview', {
    scope: 'library',
    path: join(root, '独立'),
    revision: (await call('storage.status')).revision,
  })
  await call('storage.move', { token: plan.token, confirmed: true })
  const moved = await details()
  assert.notEqual(moved.path, p.path)
  assert.deepEqual(readFileSync(moved.path), bytes)
  const backup = await call('backup.create')
  writeFileSync(moved.path, 'changed')
  await assert.rejects(call('import.retry', { id }), /已变化/)
  unlinkSync(moved.path)
  await call('backup.restore', { id: backup.id, confirmed: true })
  await api.close()
  api = await start()
  assert.deepEqual(readFileSync((await details()).path), bytes)
  assert.match((await search()).answer, /MEM-711/)
  assert.equal((await call('import.retry', { id })).duplicate, true)
  assert.equal((await details()).versions.length, 1)
  const long = 'a'.repeat(16383) + '📚' + ' stored row\n'.repeat(334000) + '# 末节\nEND-72845'
  const large = await upload('超长.md', Buffer.from(long))
  assert.equal(large.status, 'available', large.error)
  const doc = await call('item.get', { id: large.id })
  assert.equal(doc.text, long)
  assert.equal(doc.segments.map((s) => s.text).join(''), long)
  assert(doc.segments.every((s) => s.text.length <= 16384 && s.text.isWellFormed()))
  assert.match(doc.segments.at(-1).location, /334002 行$/)
  assert.equal((await call('search', { query: 'END-72845' })).items[0].id, large.id)
  assert.equal((await upload('副本.markdown', Buffer.from(long))).id, large.id)
  const canvas = createCanvas(1024, 420)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = 'white'
  ctx.fillRect(0, 0, 1024, 420)
  ctx.fillStyle = 'black'
  ctx.font = '72px Arial'
  ctx.fillText('Delivery 47389', 70, 160)
  const image = await canvas.encode('png')
  await assert.rejects(upload('证据.png', image, { ocr: true }), /确认/)
  const pending = await upload('证据.png', image)
  assert.equal(pending.status, 'error')
  assert.equal(pending.quality.level, 'missing')
  const picture = async () => call('item.get', { id: pending.id })
  const file = await picture()
  assert.deepEqual(file.extraction.emptyPages, [1])
  assert.deepEqual(readFileSync(file.path), image)
  assert.equal(file.text, '')
  assert.equal((await upload('重传.PNG', image)).duplicate, true)
  if (process.platform === 'darwin' && (await call('source.ocrStatus')).available) {
    const recognized = await upload('重传.PNG', image, { ocr: true, confirmed: true })
    assert.equal(recognized.id, pending.id)
    assert.equal(recognized.status, 'available')
    const doc = await picture()
    assert.equal(doc.segments[0].location, '图片 1 · 文字识别')
    assert.match(doc.text, /47389/)
    assert.equal(doc.extraction.level, 'complete')
    assert.deepEqual(readFileSync(doc.path), image)
  }
  console.log(
    'Managed files OK · cancellation, replay, large file, tail, migration, tamper checks and backup recovery',
  )
} finally {
  await api.close()
  rmSync(root, { recursive: true, force: true })
}
