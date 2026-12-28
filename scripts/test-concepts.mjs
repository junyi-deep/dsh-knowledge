// Offline service-level tests with the real catalog, no shared distribution builds.
import { build } from 'esbuild'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-concepts-')))
const file = join(root, 'fixture.mjs')
let s
try {
  await build({
    stdin: {
      contents: `
      export * from './src/core/concepts.ts'
      export { Store } from './src/core/store.ts'
      export { loadPaths } from './src/core/paths.ts'
      export { SyncStore } from './src/sync/store.ts'
    `,
      resolveDir: process.cwd(),
    },
    outfile: file,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
  })
  const {
    Store,
    SyncStore,
    loadPaths,
    initConcepts,
    indexConcepts,
    pendingConcepts,
    removeConcepts,
    conceptTopics,
    conceptHits,
    conceptCall,
  } = await import(pathToFileURL(file).href)
  const open = () => {
    const db = new Store(loadPaths(join(root, 'catalog')))
    new SyncStore(db.db)
    initConcepts(db)
    return db
  }
  s = open()
  const l = randomUUID(),
    other = randomUUID()
  for (const id of [l, other])
    s.run('INSERT INTO kb_libraries(id,name,created) VALUES(?,?,?)', id, id, Date.now())
  s.run(
    "INSERT INTO sync_sources(id,libraryId,name,kind,config,proof,updated) VALUES(?,?,'知识源 1','local','{}','',?)",
    's1',
    l,
    Date.now(),
  )
  const put = (id, text, { library = l, rev = 'v1', source = 'manual' } = {}) => {
    const parts = text.split('\n').map((text, n) => ({ text, location: '第 ' + (n + 1) + ' 页' }))
    s.run(
      `INSERT INTO kb_items(libraryId,id,title,kind,revision,updated,sourceId) VALUES(?,?,?,'doc',?,?,?)
      ON CONFLICT(libraryId,id) DO UPDATE SET revision=excluded.revision,updated=excluded.updated`,
      library,
      id,
      id + ' 标题',
      rev,
      Date.now(),
      source,
    )
    s.putVersion(library, id, rev, 'doc', id + ' 标题', text, { segments: parts })
  }
  const index = (id, model, rev = 'v1', library = l) => indexConcepts(s, library, id, rev, model)
  const graph = (i = {}) => conceptCall(s, 'concept.graph', { libraryId: l, ...i })
  const act = (id, decision, libraryId = l) => conceptCall(s, 'concept.resolve', { libraryId, id, decision })
  const hits = (q, scope) => conceptHits(s, l, q, 10, scope)
  put('a', '前言\n订单服务依赖 Redis。订单服务依赖 Redis。', { source: 's1' })
  put('b', 'redis 连接 CacheHost。')
  put('c', 'CacheHost is deployed on Host3.')
  put('d', 'REDIS 连接 CacheHost。')
  put('a', '订单服务使用 SUPERSECRET。', { library: other })
  put('empty', '普通句子。')
  assert.equal(pendingConcepts(s).length, 6)
  for (const row of pendingConcepts(s)) index(row.id, undefined, row.revision, row.libraryId)
  assert.equal(pendingConcepts(s).length, 0)
  let g = graph()
  assert.equal(g.documents, 5)
  assert.equal(g.nodes.length, 4)
  assert.equal(g.edges.length, 3)
  assert.equal(g.nodes.find((n) => n.name.toLowerCase() === 'redis').docs, 3)
  assert.equal(g.edges.find((n) => n.type === '连接').count, 2)
  assert.equal(g.similar.find((p) => [p.a, p.b].sort().join('') === 'bd').score, 1)
  assert(g.similar.every((p) => p.evidence.length === 2))
  assert.equal(g.files.find((f) => f.id === 'a').sourceName, '知识源 1')
  assert.equal(g.files.find((f) => f.id === 'empty').concepts.length, 0)
  assert.equal(graph({ query: '订单服务' }).edges.length, 1)
  assert.equal(graph({ sourceId: 's1' }).edges.length, 1)
  assert.equal(graph({ limit: 2 }).nodes.length, 2)
  assert.equal(graph({ query: '不存在' }).documents, 5)
  assert.equal(graph({ fileQuery: 'a 标题', limit: 1 }).files[0].id, 'a')
  assert(graph({ fileQuery: 'a 标题' }).similar.some((p) => p.a === 'a' || p.b === 'a'))
  assert.equal(graph({ fileQuery: 'SUPERSECRET' }).files.length, 0)
  const center = g.nodes.find((n) => n.name === '订单服务').id
  assert.equal(graph({ center, hops: 1 }).edges.length, 1)
  assert.equal(graph({ center, hops: 2 }).edges.length, 2)
  assert(!JSON.stringify(g).includes('SUPERSECRET'))
  assert.equal(graph({ libraryId: other }).edges.length, 1)
  assert.deepEqual(
    hits('订单服务')
      .map((r) => [r.id, r.hops])
      .sort(),
    [
      ['a', 1],
      ['b', 2],
      ['d', 2],
    ],
  )
  assert.deepEqual(
    hits('订单服务', { docIds: ['a', 'c'] }).map((r) => r.id),
    ['a'],
  )
  assert.deepEqual(
    hits('订单服务', { sourceIds: ['s1'] }).map((r) => r.id),
    ['a'],
  )
  assert.deepEqual(hits('订单服务', {}), [])
  assert.deepEqual(hits('订单服务', { docIds: ['b', 'd'] }), [])
  assert.deepEqual(hits('SUPERSECRET'), [])
  assert.deepEqual(hits('Redistribution'), [])
  assert.deepEqual(
    hits('订单服务', { docIds: ['a'] }).map((r) => [r.quote, r.locator, r.segment]),
    [['订单服务依赖 Redis。', '第 2 页', 1]],
  )
  assert.equal(conceptTopics(s, l, 'a').find((x) => x.name === 'Redis').segment, 1)
  s.run("UPDATE sync_sources SET deleted=1 WHERE id='s1'")
  assert.deepEqual(hits('订单服务', { sourceIds: ['s1'] }), [])
  s.run("UPDATE sync_sources SET deleted=0 WHERE id='s1'")
  console.log('原文图谱、合并、相似度、位置、跨库隔离、两跳授权验证通过')
  put('e', '订单服务不依赖 Redis。')
  index('e')
  assert.equal(graph({ conflictsOnly: true }).edges.length, 2)
  assert.equal(graph().conflicts, 2)
  assert.equal(hits('订单服务').length, 0)
  assert.equal(hits('订单服务', { docIds: ['a'] }).length, 1)
  assert.equal(conceptTopics(s, l, 'a').length, 0)
  const no = graph().edges.find((e) => e.type === '不依赖')
  assert.throws(() => act(no.id, 'dismiss', other), /已失效/)
  act(no.id, 'dismiss')
  assert(!graph().edges.some((e) => e.id === no.id))
  assert.equal(graph({ includeDismissed: true }).edges.find((e) => e.id === no.id).status, 'dismissed')
  assert.equal(graph().conflicts, 0)
  assert.equal(hits('订单服务').length, 3)
  act(no.id, 'reset')
  act(no.id, 'confirm')
  assert.equal(graph().conflicts, 1)
  assert.equal(hits('订单服务')[0].id, 'e')
  put('e', '变更。', { rev: 'v2' })
  assert.throws(() => index('e'), /资料已变化/)
  assert.throws(() => act(no.id, 'confirm'), /已失效/)
  assert.equal(graph().conflicts, 0)
  assert.equal(graph().documents, 5)
  assert.equal(pendingConcepts(s, l).length, 1)
  index('e', undefined, 'v2')
  put('f', '订单服务的负责人是张三。')
  put('g', '订单服务负责人为李四。')
  index('f')
  index('g')
  assert.equal(graph().conflicts, 2)
  s.run("UPDATE kb_items SET status='missing' WHERE id='f'")
  assert.equal(graph().conflicts, 0)
  assert(!JSON.stringify(graph()).includes('张三'))
  console.log('矛盾陈述、数值与属性冲突、核对、忽略、恢复、改版失效验证通过')
  const quote = '海鸥工程接收蓝鲸数据包。'
  put('m', quote)
  index('m')
  const input = { from: '海鸥工程', type: '接收', to: '蓝鲸数据包', segment: 0, quote }
  const result = index('m', {
    relations: [
      input,
      input,
      { ...input, segment: 1 },
      { ...input, to: '不存在' },
      { ...input, type: '销毁' },
      { ...input, quote: '任意' },
      { ...input, from: input.to, to: input.from },
    ],
  })
  assert.equal(result.rejected, 5)
  assert.equal(graph({ docId: 'm' }).edges.length, 1)
  assert.equal(graph({ docId: 'm' }).edges[0].evidence[0].method, 'model')
  index('m')
  s.close()
  s = open()
  assert.equal(graph({ docId: 'm' }).edges.length, 1)
  put('value1', '发布观察期为 20 分钟。')
  put('value2', '发布观察时间是 35 分钟。')
  index('value1')
  index('value2')
  assert.equal(graph({ conflictsOnly: true }).edges.length, 2)
  assert.equal(hits('发布').length, 0)
  put('x', 'PostgreSQL 又称 Postgres。')
  put('y', 'Postgres uses WAL.')
  index('x')
  index('y')
  assert.equal(hits('PostgreSQL').find((x) => x.id === 'y').hops, 2)
  assert.equal(hits('PostgreSQL', { docIds: ['y'] }).length, 0)
  put('z', '文本')
  s.run('INSERT INTO kb_concept_failures VALUES(?,?,?,?)', l, 'z', 'v1', '不可用')
  assert(!pendingConcepts(s, l).some((r) => r.id === 'z'))
  index('z')
  put('large', '部署服务依赖队列。'.repeat(30000))
  assert(index('large').truncated)
  removeConcepts(s, l, 's1')
  assert.equal(graph({ docId: 'a' }).nodes.length, 0)
  assert.equal(pendingConcepts(s, l).length, 1)
  console.log('模型引文、重启与幂等、别名、失败重试、上限和按来源移除验证通过')
} finally {
  s?.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 3 })
}
