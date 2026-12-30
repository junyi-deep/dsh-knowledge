// Only synthetic sources under a private temporary profile; never run init on
// the developer checkout or require a network install for this test.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync, existsSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-code-graph-')))
const file = join(root, 'fixture.mjs')
let s, tool, graph
try {
  await build({
    stdin: {
      contents: `
        export { Store } from './src/core/store.ts'
        export { loadPaths } from './src/core/paths.ts'
        export { SyncStore } from './src/sync/store.ts'
        export { CodeGraphTool } from './src/search/codegraph-tool.ts'
        export { CodeGraphIndex } from './src/core/code-graph.ts'
        export { codeTokens,codeTerms } from './src/core/code-terms.ts'
      `,
      resolveDir: process.cwd(),
    },
    bundle: true,
    outfile: file,
    format: 'esm',
    platform: 'node',
    target: 'node24',
    external: ['undici'],
  })
  const { Store, loadPaths, SyncStore, CodeGraphTool, CodeGraphIndex, codeTokens, codeTerms } = await import(
    pathToFileURL(file).href
  )
  assert.deepEqual(codeTokens('HTTPClient_getStock'), ['http', 'client', 'get', 'stock'])
  assert.deepEqual(codeTerms('如何释放库存？'), [
    ['release', 'free'],
    ['stock', 'inventory'],
  ])
  s = new Store(loadPaths(join(root, 'profile')))
  new SyncStore(s.db)
  const l = randomUUID(),
    source = randomUUID(),
    docSource = randomUUID()
  s.run('INSERT INTO kb_libraries(id,name,created) VALUES(?,?,?)', l, 'demo', Date.now())
  for (const id of [source, docSource]) {
    s.run(
      "INSERT INTO sync_sources(id,libraryId,name,kind,config,proof,updated) VALUES(?,?,?,'local','{}','',?)",
      id,
      l,
      id,
      Date.now(),
    )
  }
  let available = false,
    staleOnce = false
  const invocations = [],
    ready = []
  tool = new CodeGraphTool(s.paths.home, { current: () => ({ mode: 'direct' }) })
  const adapter = {
    status: async () => ({ available }),
    run: async (cwd, args, signal) => {
      assert.ok(
        cwd.startsWith(s.paths.cache + '/codegraph/') || cwd.startsWith(join(s.paths.cache, 'codegraph')),
      )
      assert.ok(!existsSync(join(cwd, 'guide.md')))
      invocations.push({ cwd, args })
      if (staleOnce && args[0] === 'sync') {
        staleOnce = false
        return ''
      }
      return tool.run(cwd, args, signal)
    },
  }
  graph = new CodeGraphIndex(s, adapter, (_, id, rev) => ready.push([id, rev]))
  const put = (id, path, text, revision = '1', src = source) => {
    s.run(
      `INSERT INTO kb_items(libraryId,id,title,kind,revision,updated,sourceId) VALUES(?,?,?,'doc',?,?,?)
      ON CONFLICT(libraryId,id) DO UPDATE SET revision=excluded.revision,title=excluded.title,updated=excluded.updated`,
      l,
      id,
      path,
      revision,
      Date.now(),
      src,
    )
    s.putVersion(l, id, revision, 'doc', path, text)
    if (!path.endsWith('.md'))
      s.run(
        `INSERT INTO kb_code_files VALUES(?,?,?,?,?,'typescript','',1,1)
      ON CONFLICT(libraryId,id) DO UPDATE SET path=excluded.path,revision=excluded.revision`,
        l,
        id,
        src,
        revision,
        path,
      )
  }
  const until = async (condition) => {
    const deadline = Date.now() + 20000
    while (!condition()) {
      if (Date.now() > deadline) throw new Error('Graph timeout ' + JSON.stringify(graph.status(l)))
      await delay(20)
    }
  }
  put('guide', 'guide.md', '调用 `cancelOrder` 后回补库存。')
  put('unrelated', 'other.md', 'cancelOrder', '1', docSource)
  put(
    'order',
    'src/orders.ts',
    "import {releaseStock} from './stock'\nexport function cancelOrder(id:number){\n return releaseStock(id)\n}\n",
  )
  put('stock', 'src/stock.ts', '// stock\nexport function releaseStock(id:number){return id}\n')
  put('styles', 'layout.css', 'body { display: flex }', '1', docSource)
  s.run("UPDATE kb_code_files SET graph=0,language='CSS' WHERE id='styles'")
  graph.start()
  await until(() => graph.status(l).error)
  assert.equal(graph.status(l, source).pending, 2)
  assert.equal(graph.status(l, docSource).total, 0)
  assert.equal(graph.status(l, docSource).files, 1)
  assert.equal(graph.status(l).files, 3)
  assert.deepEqual(
    graph.relations(l, {}).nodes.map((n) => n.kind),
    ['file', 'file'],
  )
  assert.equal(invocations.length, 0)
  available = (await tool.status()).available
  if (!available) {
    console.log('CodeGraph offline fallback OK. Optional CLI unavailable, skipping live checks.')
  } else {
    graph.wake()
    await until(() => graph.status(l).indexed === 2)
    assert.deepEqual(
      invocations.map((x) => x.args),
      [['init', '--yes']],
    )
    const cwd = invocations[0].cwd
    const stockMtime = statSync(join(cwd, 'src', 'stock.ts')).mtimeMs
    const allowed = new Set(['order', 'stock'])
    assert.equal(graph.hints(l, '如何释放库存', allowed, 10)[0].symbol, 'releaseStock')
    const incoming = graph.hints(l, '谁调用了 releaseStock？', allowed, 10)
    assert.equal(incoming[0].id, 'order')
    assert.equal(incoming[0].start, 3)
    assert.match(incoming[0].via, /cancelOrder.*releaseStock/)
    assert.ok(!graph.hints(l, '谁调用 releaseStock', new Set(['stock']), 10).some((h) => h.via))
    assert.ok(!graph.expand(l, 'order', '1', 2, new Set(['stock'])).length)
    assert.equal(graph.expand(l, 'order', '1', 2, allowed)[0].symbol, 'releaseStock')
    assert.equal(graph.symbols(l, 'order', '1')[0].name, 'cancelOrder')
    assert.equal(graph.relations(l, { query: 'src/orders.ts' }).nodes[0].path, 'src/orders.ts')
    assert.equal(graph.relations(l, { query: 'cancelOr' }).nodes[0].name, 'cancelOrder')
    assert.equal(graph.relations(l, { docId: 'order' }).nodes[0].start, 2)
    const result = graph.relations(l, { combined: true, query: '取消订单' })
    assert.ok(result.nodes.some((n) => n.docId === 'guide'))
    assert.ok(!result.nodes.some((n) => n.docId === 'unrelated'))
    assert.ok(result.edges.some((e) => e.kind === 'calls' && e.line === 3))
    assert.ok(result.edges.some((e) => e.kind === 'documents'))
    assert.ok(graph.relations(l, { limit: 1 }).truncated)
    const node = result.nodes.find((n) => n.name === 'cancelOrder')
    assert.ok(graph.relations(l, { focus: node.id }).nodes.some((n) => n.name === 'releaseStock'))
    put('order', 'src/orders.ts', 'export function refundOrder(id:number){return id}\n', '2')
    assert.equal(graph.symbols(l, 'order', '1').length, 0)
    assert.equal(graph.status(l).indexed, 0)
    graph.wake()
    await until(() => graph.status(l).indexed === 2)
    assert.equal(statSync(join(cwd, 'src', 'stock.ts')).mtimeMs, stockMtime)
    assert.deepEqual(invocations[1].args, ['sync', '--quiet'])
    assert.equal(graph.symbols(l, 'order', '2')[0].name, 'refundOrder')
    assert.ok(!graph.relations(l, {}).edges.some((e) => e.kind === 'calls'))
    assert.deepEqual(ready, [
      ['order', '1'],
      ['stock', '1'],
      ['order', '2'],
    ])
    s.run("UPDATE kb_items SET status='deleted' WHERE libraryId=? AND id='stock'", l)
    graph.wake()
    await until(() => graph.status(l).indexed === 1)
    assert.ok(!existsSync(join(cwd, 'src', 'stock.ts')))
    // Simulate an apparently successful sync that left its previous digest.
    staleOnce = true
    put('order', 'src/orders.ts', 'export function restoreOrder(id:number){return id}\n', '3')
    graph.wake()
    await until(() => graph.status(l).indexed === 1)
    assert.equal(graph.symbols(l, 'order', '3')[0].name, 'restoreOrder')
    assert.deepEqual(invocations.at(-1).args, ['init', '--yes'])
    s.run('UPDATE sync_sources SET deleted=1 WHERE id=?', source)
    assert.equal(graph.relations(l, {}).nodes.length, 0)
    graph.wake()
    await until(() => !existsSync(cwd))
    s.run("UPDATE kb_code_files SET graph=1 WHERE id='styles'")
    graph.wake()
    await until(() => graph.status(l).pending === 0)
    const styles = graph.status(l, docSource)
    assert.equal(styles.total, 1)
    assert.equal(styles.indexed, 0)
    assert.equal(styles.skipped, 1)
    assert.match(styles.error, /仍可按源码检索/)
    assert.equal(graph.relations(l, {}).nodes[0].path, 'layout.css')
    console.log(
      'Real CodeGraph CLI: fallback, scoped hints, graph/document links, incremental sync and cleanup OK',
    )
  }
} finally {
  await graph?.close()
  await tool?.close()
  s?.close()
  rmSync(root, { force: true, recursive: true })
}
