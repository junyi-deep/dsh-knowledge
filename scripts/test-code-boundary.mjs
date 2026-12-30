// Exercise a real HTTP boundary with a loopback XERJ protocol fixture.
// Assert what was transmitted, not just which evidence reached the UI.
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { createKnowledge } from '../lib/host/service.mjs'

const wire = [],
  docs = new Map()
const server = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  wire.push([req.url, body])
  const url = new URL(req.url, 'http://127.0.0.1'),
    p = url.pathname
  let response
  if (p === '/_nodes') response = { nodes: { only: { build_hash: 'xerj', jvm: { vm_version: 'fixture' } } } }
  else if (req.method === 'PUT') response = { acknowledged: true }
  else if (p === '/v1/embedding/identity')
    response = { data: { scope: { index: url.searchParams.get('index') }, backend: 'neural' } }
  else if (p === '/_bulk') {
    const rows = body
        .trim()
        .split('\n')
        .map((t) => JSON.parse(t)),
      items = []
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i],
        command = r.index ? 'index' : 'delete',
        meta = r[command]
      if (r.index) docs.set(meta._id, { ...meta, _source: rows[++i] })
      else docs.delete(meta._id)
      items.push({ [command]: { ...meta, status: 200 } })
    }
    response = { items }
  } else if (p.endsWith('/_count'))
    response = { count: [...docs.values()].filter((r) => r._index === p.split('/')[1]).length }
  else if (p.endsWith('/_mget')) response = { docs: JSON.parse(body).ids.map((id) => docs.get(id)) }
  else if (p.endsWith('/_search')) response = { hits: { hits: [] } }
  else return res.writeHead(404).end()
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(response))
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const root = realpathSync(mkdtempSync(join(tmpdir(), 'kb-source-scope-')))
const host = await createKnowledge({
  dir: join(root, 'home'),
  profile: 'web',
  resolveCredential: async () => 'synthetic-only',
})
try {
  const location = join(root, 'repo')
  mkdirSync(location)
  writeFileSync(join(location, 'reference.md'), 'DocumentationSent915')
  const file = join(location, 'inventory.ts')
  writeFileSync(file, 'export function confidentialReserve(){return "PRIVATE9981"}')
  const create = async (name) => (await host.call('library.create', { name })).id
  const libraryId = await create('combined'),
    other = await create('documentation')
  const call = (op, x = {}) => host.call(op, { libraryId, requestId: randomUUID(), ...x })
  const { token } = await call('source.preview', {
    config: {
      kind: 'local',
      location,
      name: 'source',
      content: 'auto',
      codeSemantic: true,
      codeGraph: false,
    },
  })
  const { id: sourceId } = await call('source.save', { token, codeConfirmed: true })
  async function sync() {
    const { id } = await call('run.start', { sourceId })
    for (let i = 0; i < 150; i++) {
      const row = await call('run.get', { id })
      if (row.status === 'success') return
      await sleep(50)
    }
    assert.fail('source sync timeout')
  }
  await sync()
  const actor = { sessionId: 'scope' }
  for (const l of [libraryId, other]) {
    const status = await call('index.config', {
      libraryId: l,
      enabled: true,
      includeRaw: true,
      url: 'http://127.0.0.1:' + server.address().port,
      credentialRef: 'TEST',
    })
    assert(status.ready, status.error)
    assert.equal(status.indexed, l === libraryId ? 1 : 0)
    await call('grant.set', {
      libraryId: l,
      expectedRevision: 0,
      raw: { all: true, includeCode: true },
      ...actor,
    })
  }
  assert.match(JSON.stringify(wire), /DocumentationSent915/)
  const started = await call('index.rebuild', { background: true })
  assert(started.rebuilding && started.activity.phase)
  let state
  for (let i = 0; i < 100; i++) {
    state = await call('index.status')
    if (!state.activity) break
    await sleep(25)
  }
  assert(state.ready && !state.rebuilding)
  assert.equal(state.indexed, 1)
  assert(state.logs.some((entry) => entry.message.includes('已提交 1 个分块')))
  assert.match(state.logs.at(-1).message, /重建完成/)
  assert.doesNotMatch(JSON.stringify(state.logs), /DocumentationSent915|PRIVATE9981|synthetic-only/)
  const search = (query) => host.call('knowledge_search', { query }, actor)
  const hit = (await search('confidentialReserve')).results[0]
  assert.match(hit.quote, /PRIVATE9981/)
  await search('库存预留逻辑在哪里')
  writeFileSync(file, 'export function confidentialRelease(){return "PRIVATE9982"}')
  await sync()
  await call('index.sync')
  assert(!(await search('confidentialReserve')).results.length)
  assert((await search('confidentialRelease')).results.length)
  await assert.rejects(host.call('knowledge_read', { pageId: hit.pageId }, actor))
  assert.doesNotMatch(JSON.stringify(wire), /confidential|PRIVATE998|inventory\.ts|库存预留|_search/)
  await call('search', { libraryId: other, query: 'public-document' })
  assert.match(JSON.stringify(wire), /public-document/)
  console.log(
    'HTTP verified: prose-only rebuild, source update, code terms, multilingual multi-library agent, old tickets',
  )
} finally {
  await host.close()
  server.closeAllConnections()
  server.close()
  rmSync(root, { recursive: true, force: true })
}
