// Exercise the real worker. Only the DSH text-model callback is synthetic.
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createKnowledge } from '../lib/host/service.mjs'

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kb-ranking-')))
const prompts = []
let reply
const start = () =>
  createKnowledge({
    dir,
    profile: 'test',
    resolveCredential: async () => undefined,
    askModel: async (prompt, signal) => {
      prompts.push(prompt)
      return reply(JSON.parse(prompt.split('\n').at(-1)), signal)
    },
  })
const names = (rows) => rows.map((r) => r.name)
const last = () => JSON.parse(prompts.at(-1).split('\n').at(-1))
const allRelevant = ({ passages }) => JSON.stringify(passages.map(() => 100))

// Hold a model response until the owner changes the facts on which it depends.
async function duringRanking(search, change, error) {
  const entered = Promise.withResolvers()
  const resume = Promise.withResolvers()
  reply = async (payload) => {
    entered.resolve()
    await resume.promise
    return allRelevant(payload)
  }
  const pending = search()
  await Promise.race([entered.promise, pending.then(() => assert.fail('Expected a rerank request'))])
  try {
    await change()
  } finally {
    resume.resolve()
  }
  await assert.rejects(pending, error)
}

let core = await start()
try {
  const { id: libraryId } = await core.call('library.create', { name: '排名测试' })
  const { id: other } = await core.call('library.create', { name: '另一知识库' })
  const call = (op, input = {}, actor) => core.call(op, { libraryId, ...input }, actor)
  const query = 'Cobalt inventory'
  const search = (args = {}) => call('search', { query, ...args })
  const defaults = await call('retrieval.get')
  assert.equal(defaults.version, 0)
  assert.equal(defaults.settings.level, 'balanced')
  assert.equal(defaults.settings.rerank, false)
  let config = defaults
  const save = async (patch) => {
    const settings = { ...config.settings, ...patch }
    const expectedRevision = config.version
    config = await call('retrieval.save', { settings, expectedRevision })
    assert.deepEqual(config, { settings, version: expectedRevision + 1 })
  }
  for (const invalid of [
    { limit: 0 },
    { candidates: 1 },
    { window: 21 },
    { minimum: 101 },
    { hybridScore: -1 },
    { semanticWeight: 0 },
    { rerankMinimum: -1 },
    { unknown: true },
  ]) {
    await assert.rejects(save(invalid), /检索设置/)
  }
  assert.deepEqual(await call('retrieval.get'), defaults)
  await save({
    level: 'strict',
    mode: 'hybrid',
    limit: 4,
    candidates: 12,
    minimum: 80,
    keywordWeight: 3,
    semanticWeight: 2,
    keywordScore: 1,
    semanticScore: 0.32,
    hybridScore: 0.02,
    window: 3,
    rerank: true,
    rerankMinimum: 60,
  })
  await assert.rejects(call('retrieval.save', { expectedRevision: 0, settings: defaults.settings }), {
    code: 'CONFLICT',
  })
  await core.close()
  core = await start()
  assert.deepEqual(await call('retrieval.get'), config)
  assert.deepEqual((await call('library.info')).retrieval, config.settings)
  assert.deepEqual(await call('retrieval.get', { libraryId: other }), defaults)
  console.log('检索参数校验、版本冲突、重启持久化与库隔离通过')

  const add = (title, marker, tags = []) => call('doc.add', { title, tags, text: query + ' ' + marker })
  await add('First', 'Amber', ['session'])
  await add('Second', 'Coral', ['session'])
  await add('Third', 'Jade', ['client'])
  const hidden = await add('Private', 'Obsidian')
  await call('doc.add', { title: 'Partial', text: 'Cobalt is a metal.', tags: ['session', 'client'] })
  await call('doc.add', { libraryId: other, title: 'Foreign', text: query + ' Violet' })
  await save({ filter: false, limit: 5 })
  assert(names((await search({ localOnly: true })).items).includes('Partial'))
  await save({ filter: true, limit: 4 })
  const baseline = await search({ localOnly: true })
  assert.deepEqual(names(baseline.items).sort(), ['First', 'Private', 'Second', 'Third'])
  assert(baseline.filtered > 0)
  assert.equal(baseline.reranked, false)
  assert.deepEqual(names((await search({ libraryId: other })).items), ['Foreign'])
  assert.equal((await search({ query: 'Zirconium' })).items.length, 0)
  assert.equal(prompts.length, 0)

  // Threshold is inclusive. The fourth (unscored) row must not bypass it.
  reply = () => '[12,60,99]'
  const sorted = await search()
  assert.equal(sorted.reranked, true)
  assert.equal(prompts.length, 1)
  assert.equal(last().question, query)
  assert.deepEqual(
    last().passages.map((r) => r.title),
    names(baseline.items.slice(0, 3)),
  )
  assert.deepEqual(names(sorted.items), names(baseline.items.slice(1, 3).reverse()))
  assert.equal((await search({ limit: 1 })).items[0].id, sorted.items[0].id)
  await save({ rerankMinimum: 0 })
  assert.deepEqual(
    names((await search()).items),
    [2, 1, 0, 3].map((i) => baseline.items[i].name),
  )
  await save({ rerankMinimum: 60 })
  for (const malformed of ['not JSON', '[90]', '[101,60,10]', '["90",0,40]', undefined]) {
    reply = () => {
      if (malformed === undefined) throw Error('synthetic outage')
      return malformed
    }
    const fallback = await search()
    assert.equal(fallback.reranked, false)
    assert.match(fallback.warning, /重排/)
    assert.deepEqual(names(fallback.items), names(baseline.items))
  }
  console.log('候选窗口、低相关过滤、AI 重排、阈值边界及错误降级通过')

  const tag = async (label) => ({ tagIds: [(await call('tag.list', { query: label })).items[0].id] })
  const session = { sessionId: 'primary' }
  await call('grant.set', { ...session, expectedRevision: 0, raw: await tag('session') })
  const connection = await call('connection.create', { name: 'Scoped MCP', raw: await tag('client') })
  const client = { clientId: connection.createdId }
  reply = allRelevant
  const before = prompts.length
  const check = await core.call('knowledge_preflight', { question: query }, session)
  assert.equal(check.state, 'matched')
  await call('library.save', { name: '排名测试', model: true, expectedRevision: 1 })
  assert.equal((await call('model.ask', { question: query, localOnly: true })).mode, 'extract')
  await save({ mode: 'local' })
  assert.equal((await search()).reranked, false)
  await save({ mode: 'auto' })
  assert.equal(prompts.length, before)

  const tool = (actor) => call('knowledge_search', { query }, actor)
  for (const [actor, peer, expected] of [
    [session, client, ['First', 'Second']],
    [client, session, ['Third']],
  ]) {
    const count = prompts.length
    for (const op of ['retrieval.get', 'retrieval.save', 'search']) {
      await assert.rejects(
        call(op, { query, settings: defaults.settings, expectedRevision: config.version }, actor),
        { code: 'FORBIDDEN' },
      )
    }
    await assert.rejects(call('knowledge_search', { query, libraryId: other }, actor), { code: 'FORBIDDEN' })
    assert.equal(prompts.length, count)
    const { results } = await tool(actor)
    assert.equal(prompts.length, count + 1)
    assert.deepEqual(
      last()
        .passages.map((r) => r.title)
        .sort(),
      expected,
    )
    assert.doesNotMatch(
      prompts.at(-1),
      actor === session ? /Violet|Obsidian|Jade/ : /Violet|Obsidian|Amber|Coral/,
    )
    assert.deepEqual(names(results).sort(), expected)
    const { pageId } = results[0]
    await call('knowledge_read', { pageId }, actor)
    await assert.rejects(call('knowledge_read', { pageId }, peer), { code: 'READ_SCOPE' })
  }
  console.log('仅本地检索和预检不调用模型，DSH 会话与 MCP 各自按授权发送片段、检索及阅读通过')

  await duringRanking(search, () => save({ window: 4 }), /检索设置已更新/)
  await duringRanking(
    search,
    () => call('item.change', { id: hidden.id, summary: 'Updated', expectedRevision: 1 }),
    /资料已变化/,
  )
  await duringRanking(
    () => tool(session),
    () => call('grant.set', { ...session, expectedRevision: 1, access: 'off' }),
    { code: 'REVOKED' },
  )
  await duringRanking(
    () => tool(client),
    () => call('connection.revoke', { id: client.clientId }),
    { code: 'REVOKED' },
  )
  await assert.rejects(tool(session), { code: 'FORBIDDEN' })
  await assert.rejects(tool(client), { code: 'FORBIDDEN' })
  console.log('重排期间修改设置或资料、撤销会话与 MCP 授权均会丢弃过期结果')

  const backup = await call('backup.create')
  await call('backup.restore', { id: backup.id, confirmed: true })
  await core.close()
  core = await start()
  const restored = await call('retrieval.get')
  assert.deepEqual(restored.settings, { ...config.settings, rerank: false })
  assert(restored.version > config.version)
  const count = prompts.length
  await search()
  assert.equal(prompts.length, count)
  console.log('恢复备份后不会自动向模型发送候选正文')
} finally {
  await core.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
}
