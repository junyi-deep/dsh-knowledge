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
  const { id: f } = await call('folder.save', { name: '开发' })
  const { id: sub } = await call('folder.save', { name: '手册', parentId: f })
  await assert.rejects(call('folder.save', { id: f, parentId: sub, name: '错误', expectedRevision: 1 }))
  const { id: doc } = await call('doc.add', {
    title: '操作手册',
    text: 'ORBIT-417 是演练口令。',
    tags: ['FAQ'],
    folderId: sub,
  })
  const { revision: sourceRev } = await call('item.get', { id: doc })
  const refs = [{ doc, sourceRev, quote: 'ORBIT-417' }]
  const create = async (data) =>
    (
      await call('draft.create', {
        title: '操作手册',
        body: '演练口令为 ORBIT-417',
        folderId: sub,
        refs,
        ...data,
      })
    ).id
  const publish = async (id) =>
    (await call('draft.decide', { id, expectedRevision: 1, state: 'approved' })).pageId
  await assert.rejects(create({ refs: [{ doc, sourceRev, quote: 'not a quote' }] }))
  const draft = await create()
  const actor = { sessionId: 'A' }
  await assert.rejects(call('knowledge_search', { query: 'ORBIT' }, actor))
  await call('grant.set', { ...actor, access: 'propose', expectedRevision: 0 })
  assert.equal((await call('knowledge_search', { query: 'ORBIT' }, actor)).total, 0)
  const pageId = await publish(draft)
  assert.equal((await call('knowledge_search', { query: 'ORBIT' }, actor)).results[0].id, pageId)
  await assert.rejects(call('knowledge_read', { pageId, libraryId: other }, actor))
  await assert.rejects(call('knowledge_read', { pageId: doc }, actor))
  await assert.rejects(call('draft.decide', { id: draft, expectedRevision: 2, state: 'rejected' }, actor))
  const page2 = await publish(
    await create({
      title: '流程',
      body: '第二篇',
      links: [{ target: pageId, type: '参考', evidence: '手册' }],
    }),
  )
  assert.equal((await call('graph')).edges.length, 1)
  assert.equal((await call('knowledge_neighbors', { pageId }, actor)).results[0].id, page2)
  assert.equal((await call('browse.list', { folderId: f })).items.length, 2)
  const args = { limit: 1 }
  const a = await call('browse.list', args)
  assert.notEqual((await call('browse.list', { ...args, cursor: a.nextCursor })).items[0].id, a.items[0].id)
  await call('item.change', { id: pageId, expectedRevision: 1, tags: ['FAQ', '指南'], star: true })
  await assert.rejects(call('browse.list', { ...args, cursor: a.nextCursor }), /刷新/)
  const tags = (await call('tag.list')).items
  const old = tags.find((t) => t.label === 'FAQ'),
    dest = tags.find((t) => t.label === '指南')
  await call('collection.save', { name: '问答', rule: { tags: [old.id] } })
  await call('tag.merge', { id: old.id, target: dest.id, expectedRevision: 1 })
  assert.equal((await call('collection.list')).items[0].rule.tags[0], dest.id)
  assert.equal((await call('browse.list', { query: 'FAQ' })).items.length, 1)
  const prop = await call('knowledge_propose', { pageId, baseVersion: 2, body: '新提议' }, actor)
  await call('item.change', { id: pageId, expectedRevision: 2, star: false })
  await assert.rejects(publish(prop.id), /修改/)
  await call('draft.decide', { id: prop.id, expectedRevision: 1, state: 'rejected' })
  const update = await create({ pageId, baseVersion: 3, body: '重新整理' })
  const first = (await call('item.get', { id: pageId })).revision
  await publish(update)
  const back = await call('page.revert', { id: pageId, revision: first, expectedRevision: 4 })
  await publish(back.id)
  assert.match((await call('item.get', { id: pageId })).text, /ORBIT/)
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
  assert.match((await call('item.get', { id: pageId })).text, /ORBIT/)
  console.log('Core OK · identity, scope, review, graph, restore, conflict, revocation, rollback')
} finally {
  await api.close()
  rmSync(dir, { recursive: true, force: true })
}
