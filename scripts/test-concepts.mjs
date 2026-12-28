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
      export * from './src/core/concept-index.ts'
      export { KnowledgeMap } from './src/core/knowledge-map.ts'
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
    KnowledgeMap,
    advanceConcepts,
    conceptInput,
    conceptProgress,
    pauseConcepts,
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
  put('image', '图像网关依赖三层交换机。\n图像网关依赖可疑来源。')
  const segments = [
    { text: '图像网关依赖三层交换机。', location: '图片 1 · 视觉解析' },
    { text: '图像网关依赖可疑来源。', location: '图片 1 · 待核对' },
  ]
  s.run('UPDATE kb_versions SET segments=? WHERE id=?', JSON.stringify(segments), 'image')
  const visual = index('image', {
    relations: [{ from: '图像网关', type: '依赖', to: '可疑来源', quote: segments[1].text, segment: 1 }],
  })
  assert.equal(visual.rejected, 1)
  assert.equal(hits('图像网关')[0].locator, '图片 1 · 视觉解析')
  assert.equal(hits('可疑来源').length, 0)
  assert.equal(graph({ docId: 'image' }).edges.length, 1)
  const carried = Array.from({ length: 240 }, (_, n) => 'Gateway' + n + ' uses Store' + n + '.')
  const long = [
    ...carried,
    ...Array.from({ length: 160 }, (_, n) => '《实体代号' + n + '》'),
    '《超过上限的概念》',
    '部署服务依赖队列。'.repeat(30000),
    ...Array.from({ length: 6500 }, (_, n) => '第 ' + n + ' 页'),
    '不换行'.repeat(1364) + '《连续长行的概念》' + '无'.repeat(3700) + '。最末段使用稽核系统。',
    '无'.repeat(4096) + '半句依赖虚构对象。完整句依赖真实对象。',
    '尾章依赖最后一站。',
  ].join('\n')
  put('large', long)
  const progress = (docId = 'large') => conceptProgress(s, l, { docId })
  const firstInput = conceptInput(s, l, 'large', 'v1')
  const step = () => advanceConcepts(s, firstInput, 0)
  assert(!step().done)
  assert.equal(progress().pending, 1)
  assert.equal(progress().active.locator, '第 1 页')
  const resumeFrom = progress().active.processed
  assert(resumeFrom > 0)
  const pause = (paused) => pauseConcepts(s, l, { sourceId: 'manual', paused })
  pause(true)
  assert(step().paused)
  assert(!pendingConcepts(s, l).some((r) => r.id === 'large'))
  assert.equal(progress().pausedCount, 1)
  assert.equal(progress().pending, 0)
  s.close()
  s = open()
  assert(conceptProgress(s, l, { sourceId: 'manual' }).paused)
  assert.throws(() => pauseConcepts(s, other, { sourceId: 's1', paused: true }), /知识源不存在/)
  pause(false)
  assert.equal(progress().active.processed, resumeFrom)
  const indexed = index('large')
  assert.equal(indexed.truncated, false)
  assert.equal(indexed.pending, false)
  assert(indexed.edges > 240)
  assert.equal(progress().percent, 100)
  assert.equal(graph({ docId: 'large' }).files[0].locator, '第 ' + long.split('\n').length + ' 页')
  assert.equal(graph({ query: '虚构对象', docId: 'large' }).nodes.length, 0)
  for (const query of ['超过上限的概念', '连续长行的概念', '最末段', '真实对象', '最后一站', 'Store239']) {
    assert(graph({ query, docId: 'large' }).nodes.length > 0, query)
    assert(
      hits(query, { docIds: ['large'] }).some((h) => h.id === 'large'),
      query,
    )
    assert.equal(hits(query, { docIds: ['a'] }).length, 0, query)
  }
  assert(graph({ docId: 'large', limit: 5 }).truncated)
  assert.equal(graph({ docId: 'large', limit: 5 }).clipped, 0)
  console.log('断点恢复、按来源暂停、完整扫描长行和超过 6000 页的原文、尾部关系和隔离验证通过')
  put('shift', '旧句使用旧数据。\n保留服务依赖稳定服务。\n归档系统。')
  index('shift')
  put('shift', '新句使用新数据。\n增加一页。\n保留服务依赖稳定服务。\n归档系统。', { rev: 'v2' })
  assert(!graph({ docId: 'shift' }).edges.length)
  index('shift', undefined, 'v2')
  const moved = graph({ docId: 'shift' })
  assert.equal(moved.files[0].reused, 2)
  assert.equal(moved.files[0].pieces, 4)
  assert.equal(moved.edges.find((e) => e.toName === '稳定服务').evidence[0].locator, '第 3 页')
  assert.equal(graph({ query: '旧数据' }).nodes.length, 0)
  // v0.6.0 had no coverage rows. Revisit even a legacy "complete" graph.
  // Decisions for the same evidence survive this one-time backfill.
  const edge = moved.edges[0]
  act(edge.id, 'dismiss')
  s.run("DELETE FROM kb_concept_progress WHERE libraryId=? AND doc='shift'", l)
  assert.equal(progress('shift').pending, 1)
  index('shift', undefined, 'v2')
  assert.equal(
    graph({ docId: 'shift', includeDismissed: true }).edges.find((x) => x.id === edge.id).status,
    'dismissed',
  )
  console.log('复用未变化段落、页码重绑定、旧版图谱补建及核对决定保留通过')
  removeConcepts(s, l, 's1')
  assert.equal(graph({ docId: 'a' }).nodes.length, 0)
  assert.equal(pendingConcepts(s, l).length, 1)
  const map = new KnowledgeMap(s)
  const owner = (op, input = {}) => map.call('concept.' + op, { libraryId: l, ...input })
  try {
    owner('pause', { sourceId: 's1', paused: true })
    assert.equal(owner('progress', { sourceId: 's1' }).pausedCount, 1)
    assert.equal(owner('graph').pending, 0)
    owner('pause', { sourceId: 's1', paused: false })
    put('background', '初始。'.repeat(50000) + '陈旧服务依赖已撤回。')
    for (let i = 0; i < 200 && !progress('background').active; i++) await new Promise((r) => setTimeout(r, 5))
    assert(progress('background').active)
    put('background', '最终服务依赖新模块。', { rev: 'v2' })
    for (let i = 0; i < 200 && owner('progress').pending; i++) await new Promise((r) => setTimeout(r, 5))
    assert.equal(owner('progress').percent, 100)
    assert.equal(owner('graph', { docId: 'background' }).edges[0].toName, '新模块')
    assert.equal(owner('progress').failed, 0)
  } finally {
    map.stop()
  }
  console.log('后台任务自动续跑、换版停止旧任务、模型引文、重启与幂等、别名、失败重试及移除验证通过')
} finally {
  s?.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 3 })
}
