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
  const { id: doc } = await owner('doc.add', { title: '手册', text: body })
  const { id: different } = await owner('doc.add', { title: '未授权手册', text: secret })
  const { id: foreign } = await owner('doc.add', { title: '他库资料', text: secret, libraryId: other })
  const onlyPages = { sessionId: 'project-only-pages' }
  await owner('grant.set', { ...onlyPages, expectedRevision: 0, access: 'read' })
  const { inventory } = await owner('grant.get', onlyPages)
  assert.deepEqual(inventory, { docs: 2, pages: 0, issues: 0, stale: 0 })
  const {
    grants: [restricted],
  } = await owner('grant.session', onlyPages)
  assert.equal(restricted.visibility, 'empty')
  assert.equal(restricted.hasDocuments, true)
  assert.equal((await query('RED-723', onlyPages)).total, 0)
  await owner('grant.set', { ...onlyPages, expectedRevision: 1, access: 'off' })
  const { id: pending } = await owner('draft.create', { title: '已发布', body: 'GREEN-333' })
  const { pageId } = await owner('draft.decide', { id: pending, expectedRevision: 1, state: 'approved' })
  await assert.rejects(grant(0, 'off', { docIds: [foreign] }))
  await assert.rejects(grant(0, 'off', { docIds: [pageId] }))
  await assert.rejects(create('拒绝', { sourceIds: ['manual'] }))
  await assert.rejects(query('RED-723'))
  const old = await create('旧版管理', undefined, 'manage')
  await grant(0, 'read')
  // Reconstruct an actual v4 schema with no extra authorization tables.
  await host.close()
  const db = new DatabaseSync(join(dir, 'catalog.sqlite'))
  db.exec('DROP TABLE kb_session_scope; DROP TABLE kb_client_scope; PRAGMA user_version=4')
  db.close()
  host = await start()
  for (const identity of [session, old]) {
    assert.equal((await query('GREEN-333', identity)).total, 1)
    assert.equal((await query('RED-723', identity)).total, 0)
    await assert.rejects(invoke('read', doc, identity))
  }
  await grant(1, 'off', { docIds: [doc] })
  const client = await create('原文只读', { docIds: [doc] })
  for (const actor of [session, client]) {
    const found = await query('RED-723', actor)
    assert.equal(found.total, 1)
    const hit = found.results[0]
    assert.equal(hit.docId, doc)
    assert.match(hit.quote, /RED-723/)
    assert(!hit.quote.includes('句首标记'))
    const result = await invoke('read', hit.pageId, actor)
    assert.equal(result.page.text, hit.quote)
    await assert.rejects(invoke('read', hit.pageId, actor === session ? client : session))
    for (const id of [doc, different, foreign]) await assert.rejects(invoke('read', id, actor))
    await assert.rejects(invoke('neighbors', hit.pageId, actor))
    assert.equal((await query(secret, actor)).total, 0)
    assert.equal((await query('GREEN-333', actor)).total, actor === session ? 0 : 1)
  }
  const [ref] = (await owner('grant.session', session)).hits
  const detail = { ...session, ticket: ref.ticket }
  assert.match((await owner('grant.citation', detail)).quote, /RED-723/)
  await assert.rejects(owner('grant.citation', { ...detail, sessionId: 'other' }))
  await assert.rejects(invoke('read', pageId))
  await grant(2, 'off')
  await assert.rejects(owner('grant.citation', detail))
  await assert.rejects(query('RED-723'))
  await grant(3, 'off', { docIds: [doc] })
  await assert.rejects(owner('grant.citation', detail))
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
  await grant(4, 'off', { sourceIds: [sourceId] })
  assert.equal((await query('INDIGO802')).total, 1)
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
    'Scopes OK · legacy grants, bounded fragments, session isolation, dynamic source, revoke and recovery',
  )
} finally {
  await host?.close()
  rmSync(root, { recursive: true, force: true })
}
