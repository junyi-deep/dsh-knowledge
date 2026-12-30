// Run against a local build, in an isolated owner profile. No model or network.
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { createKnowledge } from '../lib/host/service.mjs'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'kb-access-')))
const dir = join(root, 'owner')
const start = () => createKnowledge({ dir, profile: 'web', resolveCredential: async () => undefined })
let host
try {
  host = await start()
  const libraryId = (await host.call('library.create', { name: '甲' })).id
  const other = (await host.call('library.create', { name: '乙' })).id
  const owner = (op, input = {}) => host.call(op, { libraryId, ...input })
  const session = { sessionId: 'active' }
  const query = (q, actor = session) => host.call('knowledge_search', { query: q, libraryId }, actor)
  const invoke = (op, pageId, actor = session) => host.call('knowledge_' + op, { pageId, libraryId }, actor)
  const grant = (expectedRevision, access, raw) =>
    owner('grant.set', { ...session, access, raw, expectedRevision })
  const create = async (name, raw, access = 'read') => {
    const reply = await owner('connection.create', { name, raw, access })
    return { clientId: reply.createdId }
  }
  const secret = 'NEVER-ALLOWED'
  const body = '句首标记。' + '普通文字。'.repeat(460) + 'RED-723'

  const { id: doc } = await owner('doc.add', { title: '手册', text: body, tags: ['可见'] })
  const { id: different } = await owner('doc.add', { title: '未授权手册', text: secret })
  const { id: foreign } = await owner('doc.add', {
    title: '他库资料',
    text: secret,
    libraryId: other,
    tags: ['可见'],
  })
  const tag = (await owner('tag.list')).items.find((t) => t.name === '可见').id
  const selected = { tagIds: [tag] }
  const all = { all: true }
  for (const raw of [
    { docIds: [doc] },
    { docIds: [foreign] },
    { sourceIds: ['manual'] },
    { tagIds: ['unknown'] },
    { all: true, ...selected },
    { ...selected, deep: true },
  ]) {
    await assert.rejects(grant(0, 'read', raw))
    await assert.rejects(create('拒绝', raw))
  }
  await assert.rejects(query('RED-723'))
  const old = await create('旧版管理', all, 'manage')
  await grant(0, 'read', all)
  await host.close()
  // Reconstruct an actual v4 schema without a document authorization.
  const db = new DatabaseSync(join(dir, 'catalog.sqlite'))
  db.exec(
    "DROP TABLE kb_session_scope; DROP TABLE kb_client_scope; UPDATE kb_grants SET access='read'; PRAGMA user_version=4",
  )
  db.close()
  host = await start()
  for (const identity of [session, old]) {
    await assert.rejects(query('RED-723', identity))
    await assert.rejects(invoke('read', doc, identity))
  }
  assert.equal((await owner('connection.list')).items[0].status, 'unscoped')
  assert.equal((await owner('grant.session', session)).grants.length, 0)
  await grant(1, 'read', selected)
  const client = await create('原文只读', selected)
  // V5 document-only scope, with the old excerpt flag. Expand reading
  // within that document, without converting it to library or write access.
  const legacy = await create('旧版单篇管理', all, 'manage')
  const historic = { sessionId: 'historic' }
  await owner('grant.set', { ...historic, expectedRevision: 0, raw: all })
  await host.close()
  const db5 = new DatabaseSync(join(dir, 'catalog.sqlite'))
  const scoped = JSON.stringify({ docIds: [doc], deep: false })
  db5.prepare('UPDATE kb_client_scope SET scope=? WHERE clientId=?').run(scoped, legacy.clientId)
  db5.prepare('UPDATE kb_session_scope SET scope=? WHERE session=?').run(scoped, historic.sessionId)
  db5.close()
  host = await start()
  await assert.rejects(host.call('knowledge_add', { libraryId, title: '禁止越权', text: '拒绝' }, legacy))
  await assert.rejects(
    owner('grant.set', { ...historic, expectedRevision: 1, raw: { docIds: [doc, different] } }),
  )
  for (const actor of [session, client, legacy, historic]) {
    const found = await query('RED-723', actor)
    assert.equal(found.total, 1)
    const hit = found.results[0]
    assert.equal(hit.docId, doc)
    assert.equal(hit.deepRead, true)
    assert.match(hit.quote, /RED-723/)
    assert(!hit.quote.includes('句首标记'))
    assert.equal((await invoke('read', hit.pageId, actor)).page.text, hit.quote)
    const beginning = await host.call('knowledge_read', { libraryId, pageId: hit.pageId, segment: 0 }, actor)
    assert.match(beginning.page.text, /句首标记/)
    await assert.rejects(invoke('read', hit.pageId, actor === session ? client : session))
    for (const id of [doc, different, foreign]) await assert.rejects(invoke('read', id, actor))
    await assert.rejects(invoke('neighbors', hit.pageId, actor))
    assert.equal((await query(secret, actor)).total, 0)
  }
  const ref = (await owner('grant.session', session)).hits.find((h) => h.quote.includes('RED-723'))
  const detail = { ...session, ticket: ref.ticket }
  assert.match((await owner('grant.citation', detail)).quote, /RED-723/)
  await assert.rejects(owner('grant.citation', { ...detail, sessionId: 'other' }))
  await grant(2, 'off')
  await assert.rejects(owner('grant.citation', detail))
  await assert.rejects(query('RED-723'))
  await grant(3, 'read', selected)
  await assert.rejects(owner('grant.citation', detail))
  const extra = await owner('doc.add', { title: '动态资料', text: 'DYNAMIC482', tags: ['可见'] })
  const extraHit = (await query('DYNAMIC482')).results[0]
  assert.equal(extraHit.docId, extra.id)
  assert.equal((await query('DYNAMIC482', legacy)).total, 0)
  await owner('item.change', { id: extra.id, tags: [], expectedRevision: 1 })
  await assert.rejects(invoke('read', extraHit.pageId))
  assert.equal((await query('DYNAMIC482')).total, 0)
  const folder = join(root, 'source')
  mkdirSync(folder)
  writeFileSync(join(folder, 'first.txt'), 'INDIGO802')
  const { token } = await owner('source.preview', {
    config: { name: '团队', kind: 'local', location: folder },
  })
  const { id: sourceId } = await owner('source.save', { token, confirmed: true, requestId: randomUUID() })
  async function sync() {
    const { id } = await owner('run.start', { sourceId, requestId: randomUUID() })
    for (let j = 0; j < 200; j++) {
      const job = await owner('run.get', { id })
      if (job.status === 'success') return
      assert(['running', 'queued'].includes(job.status))
      await wait(30)
    }
    assert.fail('sync timeout')
  }
  await sync()

  const choices = (await owner('grant.sources', { query: '团队' })).items
  assert.deepEqual(
    choices.map((c) => [c.libraryId, c.libraryName, c.id]),
    [[libraryId, '甲', sourceId]],
  )
  assert.equal((await owner('grant.sources', { query: '不存在的来源' })).items.length, 0)
  await assert.rejects(create('禁止按来源添加', { sourceIds: [sourceId] }, 'manage'))
  const batch = (changes) => host.call('grant.batch', { ...session, changes })
  const pick = { libraryId, expectedRevision: 4, raw: { sourceIds: [sourceId] } }
  const second = { libraryId: other, expectedRevision: 0, raw: all }
  await assert.rejects(batch([pick, pick]))
  await assert.rejects(batch([pick, { ...second, expectedRevision: 1 }]))
  await assert.rejects(batch([pick, { ...second, raw: selected }]))
  assert.equal((await query('RED-723')).total, 1)
  assert.equal((await query('INDIGO802')).total, 0)
  const updated = await batch([pick, second])
  assert.equal(updated.grants.length, 2)
  assert.equal(updated.versions[libraryId], 5)
  assert.equal((await query('RED-723')).total, 0)
  const foreignQuery = () => host.call('knowledge_search', { query: secret, libraryId: other }, session)
  assert.equal((await foreignQuery()).total, 1)
  await batch([{ ...second, expectedRevision: 1, raw: null }])
  await assert.rejects(foreignQuery())

  const sourced = await query('INDIGO802')
  assert.equal(sourced.total, 1)
  const hitDoc = sourced.results[0]
  const hitRead = await invoke('read', hitDoc.pageId)
  const exported = (await owner('snapshot')).documents.find((d) => d.id === hitDoc.id)
  for (const item of [hitDoc, hitRead.page, hitRead.sources[0], exported]) {
    assert.equal(item.source, '团队')
    assert.equal(item.sourceId, sourceId)
    assert.equal(item.sourceKind, 'local')
    assert.equal(item.relativePath, 'first.txt')
    assert(!JSON.stringify(item).includes(JSON.stringify(folder).slice(1, -1)))
  }
  writeFileSync(join(folder, 'new.txt'), 'VIOLET381')
  await sync()
  assert.equal((await query('VIOLET381')).total, 1)
  assert.equal((await query('VIOLET381', client)).total, 0)
  const backup = await owner('backup.create')
  await host.close()
  host = await start()
  assert.equal((await query('VIOLET381')).total, 1)
  assert.equal((await query('RED-723', client)).total, 1)
  await owner('backup.restore', { id: backup.id, confirmed: true })
  await host.close()
  host = await start()
  await assert.rejects(query('VIOLET381'))
  await assert.rejects(query('RED-723', client))
  const restored = new DatabaseSync(join(dir, 'catalog.sqlite'), { readOnly: true })
  for (const table of ['kb_client_scope', 'kb_session_scope'])
    assert.equal(restored.prepare('SELECT count(*) n FROM ' + table).get().n, 0)
  restored.close()
  console.log(
    'Scopes OK · legacy grants, in-scope continuous reading, multi-library rollback, session isolation, dynamic tags and sources, revoke and recovery',
  )
} finally {
  await host?.close()
  rmSync(root, { recursive: true, force: true })
}
