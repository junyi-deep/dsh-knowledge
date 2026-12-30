// Pause the first real XERJ request in a session search. No later library
// may receive the query if its grant is withdrawn while that request waits.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createKnowledge } from '../lib/host/service.mjs'

const calls = []
const first = Promise.withResolvers()
const release = Promise.withResolvers()
let pause = false
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  const path = url.pathname
  let body = ''
  for await (const chunk of req) body += chunk
  let reply
  if (path === '/_nodes') reply = { nodes: { demo: { build_hash: 'xerj', jvm: { vm_version: 'test' } } } }
  else if (req.method === 'PUT') reply = { acknowledged: true }
  else if (path === '/v1/embedding/identity')
    reply = { data: { scope: { index: url.searchParams.get('index') }, backend: 'lexical' } }
  else if (path.endsWith('/_count')) reply = { count: 0 }
  else if (path.endsWith('/_search')) {
    calls.push({ path, body })
    if (pause) {
      pause = false
      first.resolve(path)
      await release.promise
    }
    reply = { hits: { hits: [] } }
  } else return res.writeHead(404).end()
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply))
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kb-search-revoke-')))
const host = await createKnowledge({ dir, profile: 'test', resolveCredential: async () => 'synthetic' })
try {
  const actor = { sessionId: 'multi-library' }
  const ids = new Map()
  for (const name of ['甲', '乙']) {
    const { id: libraryId } = await host.call('library.create', { name })
    const status = await host.call('index.config', {
      libraryId,
      enabled: true,
      includeRaw: true,
      url: 'http://127.0.0.1:' + server.address().port,
      credentialRef: 'TEST',
    })
    assert(status.ready, status.error)
    await host.call('grant.set', { ...actor, libraryId, expectedRevision: 0, raw: { all: true } })
    // Associate the actual random index with its library, without relying
    // on a particular grant order or on private database fields.
    await host.call('knowledge_search', { libraryId, query: 'warmup' }, actor)
    assert.equal(calls.length, 1)
    ids.set(calls.pop().path, libraryId)
  }
  assert.equal(ids.size, 2)
  const query = 'syntheticRevocationQuery'
  const search = () => host.call('knowledge_search', { query }, actor)
  await search()
  assert.deepEqual(new Set(calls.map((r) => r.path)), new Set(ids.keys()))
  calls.length = 0
  pause = true
  const outcome = search().then(
    () => 'completed',
    (e) => e.code,
  )
  const active = await Promise.race([first.promise, outcome])
  assert(ids.has(active), 'The first library did not receive the requested search')
  const other = [...ids.keys()].find((path) => path !== active)
  await host.call('grant.set', { ...actor, libraryId: ids.get(other), expectedRevision: 1, access: 'off' })
  release.resolve()
  assert.equal(await outcome, 'REVOKED')
  assert.deepEqual(
    calls.map((r) => r.path),
    [active],
    'A revoked index received the query',
  )
  assert(calls[0].body.includes(query))
  console.log('跨库检索期间撤销后续库权限，已阻止向该库发送查询')
} finally {
  release.resolve()
  await host.close()
  server.closeAllConnections()
  server.close()
  rmSync(dir, { recursive: true, force: true })
}
