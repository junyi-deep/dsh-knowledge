// Real files + real SQLite catalog. The fixture, bundles and generated data live
// only in an isolated temporary directory. Set KB_PERF_SOURCE to another src/
// tree for a comparison with the same dataset and runtime.
import { build } from 'esbuild'
import { strict as assert } from 'node:assert'
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir, cpus } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const src = resolve(process.env.KB_PERF_SOURCE || 'src')
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kb-perf-')))
const small = process.argv.includes('--small')
const documents = small ? 120 : 2000
const batch = small ? 32 : 300
const trials = small ? 2 : 5
const results = {}
const round = (ms) => Math.round(ms * 100) / 100
function time(label, run) {
  run()
  const times = []
  for (let i = 0; i < trials; i++) {
    const start = performance.now()
    run()
    times.push(performance.now() - start)
  }
  times.sort((a, b) => a - b)
  results[label] = round(times[Math.floor(times.length / 2)])
}
const file = join(dir, 'fixture.mjs')
try {
  await build({
    stdin: {
      contents: [
        "export { Store } from './core/store.ts'",
        "export { loadPaths } from './core/paths.ts'",
        "export { Catalog } from './core/catalog.ts'",
        "export * from './core/concepts.ts'",
        "export { KnowledgeMap } from './core/knowledge-map.ts'",
        "export { createSync } from './sync/index.ts'",
        "export { SyncStore } from './sync/store.ts'",
        "export { compare } from './sync/collect.ts'",
      ].join('\n'),
      resolveDir: src,
    },
    outfile: file,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    external: ['pdfjs-dist/*', '@napi-rs/canvas'],
  })
  const api = await import(pathToFileURL(file).href)
  console.log(process.version, cpus()[0].model, { documents, batch, trials })
  if (!process.argv.includes('--graph')) await syncTest(api)
  if (!process.argv.includes('--sync')) graphTest(api)
  console.log(JSON.stringify(results, null, 2))
} finally {
  rmSync(dir, { recursive: true, force: true })
}

async function syncTest({ Store, loadPaths, Catalog, createSync, compare }) {
  const s = new Store(loadPaths(join(dir, 'sync-db')))
  const c = new Catalog(s, { enqueue() {} })
  const libraryId = c.tax('library.create', { name: '多源同步' }).id
  let committing = 0,
    fault = false,
    inFlight = 0,
    peak = 0,
    cancel
  const sync = createSync({
    db: s.db,
    dir: s.dir,
    libraryDir: (id) => s.paths.require('library', id),
    hasLibrary: (id) => id === libraryId,
    resolveCredential: async () => undefined,
    ingest: (item) => {
      assert(s.db.isTransaction)
      c.ingest(item)
      if (fault && ++committing === 2) throw Error('simulated rollback')
    },
    prepareVersion:
      s.prepareVersion &&
      (async (item, signal) => {
        peak = Math.max(peak, ++inFlight)
        try {
          const staged = await s.prepareVersion(item, signal)
          if (cancel) {
            const id = cancel
            cancel = undefined
            await call('run.cancel', { id })
          }
          return staged
        } finally {
          inFlight--
        }
      }),
  })
  const call = (op, args = {}) => sync.call(op, { libraryId, ...args, requestId: crypto.randomUUID() })
  const sources = []
  try {
    for (let j = 0; j < 3; j++) {
      const location = join(dir, 'source-' + j)
      mkdirSync(location)
      for (let i = 0; i < batch; i++) {
        const text =
          '文档 ' +
          i +
          ' 库 ' +
          j +
          ' 唯一标识 KEYS' +
          j +
          'X' +
          i +
          '\n' +
          ('订单服务需要先校验凭据，再记录一条审计信息。'.repeat(12) + '\n').repeat(3)
        writeFileSync(join(location, i + '.md'), text)
      }
      const { token } = await call('source.preview', {
        config: { kind: 'local', name: '并行来源' + j, location },
      })
      const { id } = await call('source.save', { token, confirmed: true })
      sources.push(id)
    }
    sync.start()
    const runs = async (name, unchanged) => {
      let max = 0,
        running = 0
      const t = performance.now()
      let previous = t
      const pulse = setInterval(() => {
        const now = performance.now()
        max = Math.max(max, now - previous)
        previous = now
      }, 5)
      try {
        const jobs = await Promise.all(sources.map((sourceId) => call('run.start', { sourceId })))
        while (true) {
          await delay(8)
          const rows = await Promise.all(jobs.map(({ id }) => call('run.get', { id })))
          running = Math.max(running, rows.filter((row) => row.status === 'running').length)
          assert(performance.now() - t < 120000, '同步超时')
          if (rows.some((row) => ['queued', 'running'].includes(row.status))) continue
          for (const row of rows) {
            assert.equal(row.status, 'success', row.message)
            assert.equal(row.diff.unchanged, unchanged ? batch : 0)
            assert.equal(row.diff.counts.新增 || 0, unchanged ? 0 : batch)
          }
          break
        }
        assert.equal(running, 3)
        while (s.one('SELECT 1 FROM kb_dirty LIMIT 1')) {
          assert(performance.now() - t < 120000, '全文索引超时')
          await delay(5)
        }
        results[name] = round(performance.now() - t)
        results[name + 'MaxPulse'] = round(max)
      } finally {
        clearInterval(pulse)
      }
      assert.equal(s.one("SELECT count(*) n FROM kb_items WHERE status='available'").n, batch * 3)
      assert.equal(s.one('SELECT count(*) n FROM kb_versions').n, batch * 3)
      assert.equal(c.browse({ libraryId, kind: 'doc', query: 'KEYS1X' + (batch - 1) }).items.length, 1)
    }
    await runs('sync', false)
    await runs('unchanged', true)
    if (s.prepareVersion) {
      assert(peak > 1 && peak <= 12)
      const sourceId = sources[0]
      const excerpts = join(s.paths.library(libraryId), 'excerpts')
      const files = () =>
        readdirSync(excerpts, { recursive: true })
          .filter((p) => p.endsWith('.md'))
          .sort()
      const before = files()
      for (let i = 0; i < 4; i++) writeFileSync(join(dir, 'source-0', i + '.md'), 'REJECTEDDOCUMENT' + i)
      for (const state of ['failed', 'canceled']) {
        fault = state === 'failed'
        const { id } = await call('run.start', { sourceId })
        if (!fault) cancel = id
        const deadline = Date.now() + 20000
        while (sync.busy()) {
          assert(Date.now() < deadline, '回滚超时')
          await delay(8)
        }
        assert.equal((await call('run.get', { id })).status, state)
        assert.equal(s.one('SELECT count(*) n FROM kb_versions').n, batch * 3)
        assert.equal(c.browse({ libraryId, query: 'REJECTEDDOCUMENT' }).items.length, 0)
        assert.equal(c.browse({ libraryId, query: 'KEYS0X0' }).items.length, 1)
        assert.deepEqual(files(), before)
        assert.equal(inFlight, 0)
      }
      assert.equal(committing, 2)
      // A partially rebuilt index cannot hide a valid hit from a foreground
      // search. The first background pass acknowledges only its own batch.
      if (batch * 3 > 128) {
        s.run('DELETE FROM kb_index_keys WHERE libraryId=?', libraryId)
        s.index.read(libraryId, () => {}, true)
        assert(s.one('SELECT count(*) n FROM kb_dirty').n >= batch * 3 - 128)
        assert.equal(c.browse({ libraryId, query: 'KEYS2X' + (batch - 1) }).items.length, 1)
        assert.equal(s.one('SELECT count(*) n FROM kb_dirty').n, 0)
      }
      const longText = 'A'.repeat(1_100_000) + ' LASTCHUNK842'
      writeFileSync(join(dir, 'source-0', 'large.txt'), longText)
      const { id } = await call('run.start', { sourceId })
      const deadline = Date.now() + 20000
      while (sync.busy()) {
        assert(Date.now() < deadline, '大文件同步超时')
        await delay(8)
      }
      assert.equal((await call('run.get', { id })).status, 'success')
      const [large] = c.browse({ libraryId, query: 'LASTCHUNK842' }).items
      assert.equal(s.version(libraryId, large.id, large.revision).text, longText)
      console.log('atomic failure, cancellation, durable queue and concurrency verified', { peak })
    }
    const count = small ? 512 : 10000
    const prev = Array.from({ length: count }, (_, n) => ({
      id: 'id' + n,
      key: 'f' + n,
      status: 'available',
      hash: 'identical',
      identity: 'inode' + n,
    }))
    time('duplicateComparison', () => {
      const result = compare({ id: 's', config: { kind: 'local' } }, prev, {
        rows: [],
        skipped: 0,
        full: true,
      })
      assert(result.diff.confirmation && result.changes.length === count)
    })
  } finally {
    await sync.close()
    s.close()
  }
}

function graphTest({
  Store,
  loadPaths,
  SyncStore,
  initConcepts,
  indexConcepts,
  conceptCall,
  conceptHits,
  KnowledgeMap,
}) {
  const s = new Store(loadPaths(join(dir, 'graph-db')))
  try {
    new SyncStore(s.db)
    initConcepts(s)
    const l = '11111111-1111-4111-8111-111111111111'
    const item = s.db.prepare(
      "INSERT INTO kb_items(libraryId,id,title,kind,revision,updated,sourceId) VALUES(?,?,?,'doc','v1',?,?)",
    )
    const begin = performance.now()
    s.tx(() => {
      s.run("INSERT INTO kb_libraries(id,name,created) VALUES(?,'压测',1)", l)
      for (let n = 0; n < documents; n++) {
        const id = 'doc' + n
        const lines = ['公共网关依赖认证服务。', '订单服务' + n + '调用支付中心' + (n % 100) + '。']
        for (let k = 0; k < 48; k++)
          lines.push('组件' + n + 'X' + k + '连接分区' + (n % 100) + 'X' + k + '。')
        const body = lines.join('\n')
        item.run(l, id, '资料 ' + n, n, 'src' + (n % 3))
        s.putVersion(l, id, 'v1', 'doc', '资料 ' + n, body, { segments: [{ text: body, location: '原文' }] })
        indexConcepts(s, l, id, 'v1')
      }
    })
    const count = s.one('SELECT count(*) n FROM kb_concept_claims').n
    assert.equal(count, documents * 50)
    results.graphSetup = round(performance.now() - begin)
    console.log('claims', count, 'prepared')
    const graph = (params) =>
      conceptCall(s, 'concept.graph', { libraryId: l, limit: 90, view: 'concept', ...params })
    const last = documents - 1
    const term = '订单服务' + last
    const center = s.one('SELECT a FROM kb_concept_claims WHERE libraryId=? AND ka=?', l, term).a
    const hits = (q, scope) => conceptHits(s, l, q, 8, scope)
    time('conceptGraph', () => {
      const g = graph({})
      assert(g.truncated && g.nodes.length <= 90 && g.edges.length <= 270)
      assert.equal(g.documents, documents)
    })
    time('documentsGraph', () => {
      const g = graph({ view: 'docs', limit: 120 })
      assert.equal(g.files.length, 120)
      assert(g.similar.some((p) => p.evidence.length === 2))
    })
    time('neighbors', () => assert.equal(graph({ center, hops: 1 }).edges.length, 1))
    time('searchGraph', () => assert(graph({ query: term }).nodes.some((n) => n.id === center)))
    time('retrieval', () => assert.equal(hits('请查' + term + '的依赖')[0].id, 'doc' + last))
    time('popularRetrieval', () => assert.equal(hits('公共网关').length, 8))
    time('scopedMiss', () => assert.deepEqual(hits(term, { docIds: ['doc0'] }), []))
    const owner = new KnowledgeMap(s)
    try {
      const read = () => owner.call('concept.graph', { libraryId: l, view: 'concept', limit: 90 })
      time('repeatGraph', () => assert.equal(read().documents, documents))
      const edge = read().edges[0]
      owner.call('concept.resolve', { libraryId: l, id: edge.id, decision: 'dismiss' })
      assert(!read().edges.some((row) => row.id === edge.id))
      owner.call('concept.resolve', { libraryId: l, id: edge.id, decision: 'reset' })
      assert(read().edges.some((row) => row.id === edge.id))
    } finally {
      owner.stop()
    }
  } finally {
    s.close()
  }
}
