import { createKnowledge } from '../lib/host/service.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
const dir = mkdtempSync(join(tmpdir(), 'kb-core-'))
const start = () =>
  createKnowledge({
    dir,
    profile: 'test',
    resolveCredential: async () => undefined,
    askModel: async (p) => (p.includes('ORBIT-417') ? 'ORBIT-417 [1]' : ''),
  })
let api = await start()
try {
  await assert.rejects(start(), /重复/)
  const requestId = randomUUID()
  const { id: libraryId } = await api.call('library.create', { name: '主库', requestId })
  const { id: other } = await api.call('library.create', { name: '副库' })
  assert.equal((await api.call('library.create', { name: '主库', requestId })).id, libraryId)
  await assert.rejects(api.call('library.create', { name: '改名', requestId }))
  const call = (op, i = {}, a) => api.call(op, { libraryId, ...i }, a)
  const { id: doc } = await call('doc.add', {
    title: '操作手册',
    text: 'ORBIT-417 是演练口令。',
    tags: ['FAQ'],
  })
  const actor = { sessionId: 'A' }
  for (const op of [
    'folder.list',
    'draft.create',
    'draft.decide',
    'page.revert',
    'publish.list',
    'topic.list',
  ])
    await assert.rejects(call(op))
  await assert.rejects(call('knowledge_search', { query: 'ORBIT' }, actor))
  await call('grant.set', { ...actor, raw: { all: true }, expectedRevision: 0 })
  const { pageId } = (await call('knowledge_search', { query: 'ORBIT' }, actor)).results[0]
  assert.ok(pageId && pageId !== doc)
  await assert.rejects(call('knowledge_read', { pageId, libraryId: other }, actor))
  await assert.rejects(call('knowledge_read', { pageId: doc }, actor))
  assert.match(JSON.stringify(await call('knowledge_read', { pageId }, actor)), /ORBIT-417/)
  await assert.rejects(call('knowledge_propose', { pageId }, actor))
  await assert.rejects(call('knowledge_neighbors', { pageId }, actor))
  await call('doc.add', { title: '流程', text: '第二篇' })
  const args = { limit: 1 }
  const a = await call('browse.list', args)
  assert.notEqual((await call('browse.list', { ...args, cursor: a.nextCursor })).items[0].id, a.items[0].id)
  await call('item.change', { id: doc, expectedRevision: 1, tags: ['FAQ', '指南'] })
  await assert.rejects(call('browse.list', { ...args, cursor: a.nextCursor }), /刷新/)
  const tags = (await call('tag.list')).items
  const old = tags.find((t) => t.label === 'FAQ'),
    dest = tags.find((t) => t.label === '指南')
  await call('collection.save', { name: '问答', rule: { tags: [old.id] } })
  await call('tag.merge', { id: old.id, target: dest.id, expectedRevision: 1 })
  assert.equal((await call('collection.list')).items[0].rule.tags[0], dest.id)
  assert.equal((await call('browse.list', { query: 'FAQ' })).items.length, 1)
  const current = await call('item.get', { id: doc })
  assert(!('star' in current))
  await assert.rejects(call('item.change', { id: doc, expectedRevision: current.version, star: true }))
  await assert.rejects(call('browse.list', { state: 'star' }))
  await call('item.change', { id: doc, expectedRevision: current.version, summary: '演练口令说明' })
  await assert.rejects(
    call('item.change', { id: doc, expectedRevision: current.version, summary: '旧版说明' }),
  )
  assert.equal((await call('item.get', { id: doc })).summary, '演练口令说明')
  assert.match(current.text, /ORBIT/)
  assert.equal((await call('model.ask', { question: '口令' })).mode, 'extract')
  await call('library.save', { name: '主库', model: true, expectedRevision: 1 })
  assert.equal((await call('model.ask', { docId: doc, question: '演练' })).mode, 'model')
  const backup = await call('backup.create')
  await call('library.create', { name: '恢复后不可见' })
  const manifest = JSON.parse(readFileSync(join(backup.dir, 'manifest.json'), 'utf8'))
  const copy = join(backup.dir, manifest.files[1].file)
  const content = readFileSync(copy)
  writeFileSync(copy, '损坏')
  await assert.rejects(call('backup.restore', { id: backup.id, confirmed: true }), /校验/)
  writeFileSync(copy, content)
  await call('backup.restore', { id: backup.id, confirmed: true })
  await api.close()
  api = await start()
  assert.equal((await call('library.list')).items.length, 2)
  await assert.rejects(call('knowledge_search', { query: '演练' }, actor))
  assert.equal((await call('library.info')).model, 0)
  assert.equal((await call('browse.list')).items.length, 2)
  assert.match((await call('item.get', { id: doc })).text, /ORBIT/)
  console.log('Core OK · identity, scope, search, tags, restore, conflict, revocation, rollback')
} finally {
  await api.close()
  rmSync(dir, { recursive: true, force: true })
}
