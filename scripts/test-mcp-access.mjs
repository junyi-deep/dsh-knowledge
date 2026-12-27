// Exercise the host boundary directly, independent of the MCP SDK's schema checks.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createConnection } from 'node:net'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, readFileSync, realpathSync, rmSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createKnowledge } from '../lib/host/service.mjs'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'mcp-access-')))
const dir = join(root, 'home')
const start = () => createKnowledge({ dir, profile: 'mcp-test', resolveCredential: async () => undefined })
let host = await start()
const call = (op, input = {}, actor) => host.call(op, input, actor)
const descriptor = (file) => JSON.parse(readFileSync(file, 'utf8'))
function raw({ endpoint, id, token }, op, input = {}, fields = {}) {
  return new Promise((ok, fail) => {
    const client = createConnection(endpoint)
    let reply = ''
    client.setEncoding('utf8')
    client.once('connect', () => client.end(JSON.stringify({ id, token, op, input, ...fields })))
    client.on('data', (s) => (reply += s))
    client.once('error', fail)
    client.once('end', () => {
      try {
        ok(JSON.parse(reply))
      } catch (err) {
        fail(err)
      }
    })
  })
}
async function denied(pending) {
  const reply = await pending
  assert.ok(reply.error)
  assert.equal(reply.data, undefined)
  assert(!JSON.stringify(reply).includes(root))
}
try {
  const { id: libraryId } = await call('library.create', { name: 'A' })
  const { id: other } = await call('library.create', { name: 'B' })
  const op = (action, data = {}) => call(action, { libraryId, ...data })
  const { id: foreign } = await call('folder.save', { libraryId: other, name: 'B only' })
  const read = (await op('connection.create', { name: 'legacy' })).items[0]
  assert.equal(read.expires, null)
  assert.equal(read.status, 'active')
  const old = descriptor(read.file)
  assert.deepEqual(Object.keys(old).sort(), ['endpoint', 'id', 'token'])
  await host.close()
  // Reproduce v2 on disk, with a connection file already in use.
  const file = join(dir, 'catalog.sqlite')
  const db = new DatabaseSync(file)
  db.exec('DROP TABLE kb_mcp_requests; ALTER TABLE kb_clients DROP COLUMN access; PRAGMA user_version=2')
  db.prepare('UPDATE kb_clients SET expires=?').run(Date.now() + 86_400_000)
  db.close()
  host = await start()
  assert.deepEqual(descriptor(read.file), old)
  assert.equal((await op('connection.list')).items[0].access, 'read')
  assert.equal((await op('connection.list')).items[0].expires, null)
  assert.equal((await raw(old, 'knowledge_capabilities')).data.access, 'read')
  await assert.rejects(op('connection.create', { name: 'bad', access: 'admin' }))
  const input = { title: '独立记录', body: 'Cedar-100' }
  for (const method of [
    'knowledge_add',
    'knowledge_propose',
    'knowledge_folders',
    'draft.decide',
    'connection.create',
    'library.delete',
  ]) {
    await denied(raw(old, method, input))
  }
  await denied(raw(old, 'knowledge_add', input, { access: 'manage' }))
  await denied(raw(old, 'knowledge_add', { ...input, access: 'manage' }))
  const created = await op('connection.create', { name: 'editor', access: 'manage' })
  const manager = descriptor(created.items.find((r) => r.id === created.createdId).file)
  async function issue(name) {
    const response = await op('connection.create', { name, access: 'manage' })
    const row = response.items.find((item) => item.id === response.createdId)
    return { ...descriptor(row.file), file: row.file }
  }
  const expired = await issue('expired')
  const revoked = await issue('revoked')
  const malformed = await issue('missing deadline')
  await op('connection.revoke', { id: revoked.id })
  await host.close()
  // v3 has separate read and management roles. Simulate its original deadlines.
  const legacy = new DatabaseSync(file)
  legacy.exec('PRAGMA user_version=3')
  legacy.prepare('UPDATE kb_clients SET expires=?').run(Date.now() + 86_400_000)
  legacy.prepare('UPDATE kb_clients SET expires=? WHERE id=?').run(Date.now() - 1000, expired.id)
  legacy.prepare('UPDATE kb_clients SET expires=NULL WHERE id=?').run(malformed.id)
  legacy.close()
  host = await start()
  const inventory = (await op('connection.list')).items
  for (const [client, role] of [
    [old, 'read'],
    [manager, 'manage'],
  ]) {
    const row = inventory.find((item) => item.id === client.id)
    assert.equal(row.expires, null)
    assert.equal(row.access, role)
    assert.equal(row.status, 'active')
    assert.equal((await raw(client, 'knowledge_capabilities')).data.access, role)
  }
  assert.ok(!inventory.some((item) => item.id === revoked.id))
  for (const client of [expired, malformed]) {
    const row = inventory.find((item) => item.id === client.id)
    assert.equal(row.status, 'expired')
    assert.equal(row.file, undefined)
  }
  for (const client of [expired, revoked, malformed]) {
    await denied(raw(client, 'knowledge_capabilities'))
    await denied(raw(client, 'knowledge_add', input))
    await assert.rejects(call('knowledge_search', { libraryId, query: 'Cedar' }, { clientId: client.id }))
  }
  await op('connection.revoke', { id: malformed.id })
  assert.ok(!existsSync(malformed.file))
  const add = (args) => raw(manager, 'knowledge_add', args)
  await denied(raw({ ...manager, token: old.token }, 'knowledge_add', input))
  await denied(raw(manager, 'knowledge_add', input, { libraryId: other }))
  await denied(raw(manager, 'knowledge_add', { ...input, libraryId: other }))
  await denied(raw(manager, 'connection.create', { access: 'manage', name: 'other' }))
  await denied(raw(manager, 'knowledge_delete', { pageId: other }))
  for (const bad of [
    { folderId: foreign },
    { body: ' ' },
    { tags: [''] },
    { title: 'unexpected', path: '/tmp/ignored' },
    { source: { title: 'Invalid', text: 'evidence', url: 'file:///example' } },
    { source: { title: 'Invalid', text: 'evidence', quote: 'absent' } },
    { source: { title: 'Invalid', text: 'evidence', url: 'https://user:pass@example.org/' } },
    { links: [{ target: foreign, type: '参考' }] },
    { body: 'x'.repeat(100001) },
  ])
    await denied(add({ ...input, ...bad }))
  assert.equal((await op('library.info')).docs, 0)
  assert.equal((await op('library.info')).pages, 0)
  await op('grant.set', { sessionId: 'session', access: 'propose', expectedRevision: 0 })
  await assert.rejects(call('knowledge_add', { libraryId, ...input }, { sessionId: 'session' }))
  await assert.rejects(call('knowledge_add', { libraryId, ...input }, { clientId: old.id }))
  const [a, b] = await Promise.all([add(input), add(input)])
  assert.ok(a.data?.pageId)
  assert.equal(a.data.pageId, b.data.pageId)
  assert.equal([a, b].filter((r) => r.data.replayed).length, 1)
  const data = {
    title: '文档',
    body: '多行 Markdown 文本\n'.repeat(5000),
    requestId: 'article-001',
    tags: ['研发', '复盘'],
    links: [{ target: a.data.pageId, type: '参照', evidence: '同一项目' }],
    source: {
      title: '项目纪要',
      url: 'https://example.org/minutes',
      text: '会议纪要，按需复核。',
      quote: '按需复核',
    },
  }
  const result = await add(data)
  assert.equal(result.data?.state, 'published')
  await denied(add({ ...data, body: 'different' }))
  const { pageId } = result.data
  const detail = (await raw(old, 'knowledge_read', { pageId })).data
  assert.equal(detail.page.text, data.body.trim())
  assert.equal(detail.sources[0].url, data.source.url)
  assert.equal(detail.sources[0].quote, data.source.quote)
  assert.equal((await raw(old, 'knowledge_neighbors', { pageId })).data.results[0].id, a.data.pageId)
  const approved = await op('draft.list', { state: 'approved' })
  assert(approved.items.every((d) => d.origin === 'MCP · editor'))
  assert.equal((await op('library.info')).pages, 2)
  assert.equal((await op('library.info')).docs, 1)
  const backup = await op('backup.create')
  const v3 = await op('backup.create')
  const v3File = join(v3.dir, 'catalog.sqlite')
  const archive = new DatabaseSync(v3File)
  archive.exec('PRAGMA user_version=3')
  archive.prepare('UPDATE kb_clients SET expires=? WHERE expires IS NULL').run(Date.now() + 86_400_000)
  archive.close()
  const index = join(v3.dir, 'manifest.json')
  const manifest = JSON.parse(readFileSync(index, 'utf8'))
  manifest.files[0].digest = createHash('sha256').update(readFileSync(v3File)).digest('hex')
  writeFileSync(index, JSON.stringify(manifest))
  await host.close()
  host = await start()
  assert.equal((await add(data)).data.replayed, true)
  await denied(raw(expired, 'knowledge_capabilities'))
  await denied(raw(revoked, 'knowledge_capabilities'))
  assert.equal((await op('library.info')).pages, 2)
  const expire = new DatabaseSync(file)
  expire.prepare('UPDATE kb_clients SET expires=0 WHERE id=?').run(manager.id)
  expire.close()
  await denied(add(input))
  await denied(raw(manager, 'knowledge_capabilities'))
  const reader = await raw(old, 'knowledge_search', { query: 'Cedar-100' })
  assert.equal(reader.data.results.length, 1)
  for (const snapshot of [v3, backup]) {
    await op('backup.restore', { id: snapshot.id, confirmed: true })
    await host.close()
    host = await start()
    assert.equal((await op('connection.list')).items.length, 0)
    assert.equal((await op('library.info')).pages, 2)
    assert(existsSync(read.file))
    await denied(raw(old, 'knowledge_read', { pageId }))
    await denied(add(data))
  }
  const restored = new DatabaseSync(file, { readOnly: true })
  assert.equal(restored.prepare('SELECT count(*) n FROM kb_mcp_requests').get().n, 0)
  assert.equal(restored.prepare('PRAGMA user_version').get().user_version, 4)
  restored.close()
  console.log('MCP host OK · v2/v3 upgrade, permanent access, expired and revoked credentials, v3/v4 restore')
} finally {
  await host.close()
  rmSync(root, { recursive: true, force: true })
}
