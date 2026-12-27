import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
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
  const upload = async (name, bytes) => {
    const token = await begin(name, bytes.length)
    for (let offset = 0; offset < bytes.length; offset += 192 * 1024) {
      const data = bytes.subarray(offset, offset + 192 * 1024).toString('base64')
      await call('import.chunk', { token, offset, data })
    }
    return call('import.finish', { token })
  }
  await assert.rejects(begin('../outside.md', 8))
  await assert.rejects(begin('example.png', 20))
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
  console.log(
    'Managed files OK · cancellation, replay, large file, tail, migration, tamper checks and backup recovery',
  )
} finally {
  await api.close()
  rmSync(root, { recursive: true, force: true })
}
