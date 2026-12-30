// Local, synthetic fixtures against the current catalog, FTS and live MCP/CLI.
import { build } from 'esbuild'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-kb-read-')))
const bundle = join(root, 'test.mjs')
const bin = resolve('bin/knowledge.mjs')
const mcp = new Client({ name: 'fixture', version: '1.0.0' })
let s, socket
try {
  await build({
    stdin: {
      contents: [
        "export { Store } from './src/core/store.ts'",
        "export { loadPaths } from './src/core/paths.ts'",
        "export { SyncStore } from './src/sync/store.ts'",
        "export { state } from './src/search/state.ts'",
        "export { Catalog } from './src/core/catalog.ts'",
        "export { connections } from './src/core/connections.ts'",
        "export { initGrants,grantCall,sessionPreflight,publicLocator } from './src/core/grants.ts'",
      ].join('\n'),
      resolveDir: process.cwd(),
    },
    outfile: bundle,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
  })
  const {
    Store,
    loadPaths,
    SyncStore,
    state,
    Catalog,
    connections,
    initGrants,
    grantCall,
    sessionPreflight,
    publicLocator,
  } = await import(pathToFileURL(bundle).href)
  for (const base of ['图片 1', '第 12345 页']) {
    for (const label of ['', ' · 文字识别', ' · 视觉解析', ' · 模型转写']) {
      assert.equal(publicLocator(base + label), base + label)
      const unsure = base + label + ' · 待核对'
      assert.equal(publicLocator(unsure), unsure)
    }
  }
  for (const invalid of [
    '/local/path.pdf',
    '图片 1 · ./private',
    '第 1 页\nfile',
    '图片 1 · 视觉解析 路径',
  ]) {
    assert.equal(publicLocator(invalid), undefined)
  }
  s = new Store(loadPaths(join(root, 'store')))
  new SyncStore(s.db)
  state(s.db)
  initGrants(s)
  let suggestions = []
  const c = new Catalog(s, {
    enqueue() {},
    async search() {
      return suggestions
    },
  })
  const { id: libraryId } = c.tax('library.create', { name: 'test' })
  const record = (id, segments, revision = 'r1') =>
    c.ingest({
      id,
      segments,
      libraryId,
      revision,
      sourceId: 'manual',
      title: id,
      text: segments.map((x) => x.text).join('\n'),
    })
  const long = 'ROOT411 ' + '甲😄乙'.repeat(3110) + ' 終'
  const parts = [
    { location: '第 1 页', text: '第一章 启动\nROOT411-a' },
    { location: '第 3 页', text: '第二章 核对\nROOT411-b' },
    { location: '第 3 页 · 视觉解析', text: '图注 A' },
    { location: '第 4 页', text: long },
    { location: '第 5 页', text: '本章最后一行\n第三章 总结\n下章文字' },
  ]
  record('manual.pdf', parts)
  record('diagram.png', [{ location: '图片 1 · 模型转写 · 待核对', text: 'SCOPE19' }])
  record('handbook.md', [
    { location: '第 1–2 行', text: '# Install\nLUMEN114' },
    { location: '第 3–4 行', text: '## Linux\nSHELL5' },
    { location: '第 5–6 行', text: '# Usage\nRUN3' },
  ])
  record('outside.pdf', [{ location: '第 3 页', text: 'SENSITIVE-CODE-8' }])
  const session = { sessionId: 'alpha' }
  for (const id of ['manual.pdf', 'diagram.png', 'handbook.md']) s.setTags(libraryId, id, ['已选手册'])
  const tag = s.one('SELECT id FROM kb_tags WHERE libraryId=? AND label=?', libraryId, '已选手册')
  const select = { tagIds: [tag.id] }
  const grant = (expectedRevision, raw, actor = session) =>
    grantCall(s, 'grant.set', { ...actor, libraryId, access: 'off', expectedRevision, raw })
  const search = (query, actor = session) => c.agent('knowledge_search', { libraryId, query }, actor)
  const read = (pageId, extra = {}, actor = session) =>
    c.agent('knowledge_read', { libraryId, pageId, ...extra }, actor)
  grant(0, select)
  const old = (await search('ROOT411')).results[0]
  assert.equal(old.deepRead, true)
  assert.equal((await read(old.pageId)).page.text, old.quote)
  assert.match((await read(old.pageId, { page: 3 })).page.text, /ROOT411-b/)
  const deep = select
  grant(1, deep)
  await assert.rejects(read(old.pageId, { context: 0 }))
  await assert.rejects(read(old.pageId))
  assert.throws(() => grantCall(s, 'grant.citation', { ...session, libraryId, ticket: old.pageId }))
  const peer = { sessionId: 'beta' }
  grant(0, deep, peer)
  await sessionPreflight(c, session, { question: 'ROOT411' }, new AbortController().signal)
  const status = () => grantCall(s, 'grant.session', session)
  await assert.rejects(read(status().localHits[0].ticket, { context: 1 }))
  const { results } = await search('ROOT411')
  assert.deepEqual(
    results.map((x) => x.segment),
    [0, 1, 3],
  )
  const { pageId } = results[0]
  assert.equal(results[0].deepRead, true)
  await assert.rejects(read(pageId, { page: 3 }, peer))
  await assert.rejects(read('manual.pdf', { page: 3 }))
  await assert.rejects(read(pageId, { context: 4 }))
  await assert.rejects(read(pageId, { page: 3, chapter: '第二章' }))
  await assert.rejects(read(pageId, { page: 2 }), { code: 'READ_POSITION' })
  const pdf = await read(pageId, { page: 3 })
  assert.deepEqual(
    pdf.sources.map((r) => r.locator),
    ['第 3 页', '第 3 页 · 视觉解析'],
  )
  assert.equal(pdf.page.text, '第二章 核对\nROOT411-b\n图注 A')
  assert.equal(pdf.previousSegment, 0)
  assert.equal(pdf.nextSegment, 3)
  const context = await read(results[1].pageId, { context: 1 })
  assert.deepEqual(
    context.sources.map((r) => r.segment),
    [0, 1, 2],
  )
  const book = await read(pageId, { chapter: '第二章' })
  assert(book.nextCursor)
  await assert.rejects(read(results[1].pageId, { cursor: book.nextCursor }))
  const rest = await read(pageId, { cursor: book.nextCursor })
  assert.equal(rest.nextCursor, undefined)
  assert.equal(
    book.page.text + rest.page.text,
    '第二章 核对\nROOT411-b\n图注 A\n' + long + '\n本章最后一行\n',
  )
  for (const src of [...book.sources, ...rest.sources]) {
    assert(parts[src.segment].text.startsWith(src.quote, src.offset))
    assert(src.quote.isWellFormed())
  }
  assert.equal((await read(pageId, { segment: 0 })).page.text, parts[0].text)
  await assert.rejects(read(pageId, { chapter: '第五章' }), { code: 'READ_CHAPTER' })
  const image = (await search('SCOPE19')).results[0]
  assert.equal(image.locator, '图片 1 · 模型转写 · 待核对')
  const citation = grantCall(s, 'grant.citation', { ...session, libraryId, ticket: image.pageId })
  assert.equal(citation.id, image.docId)
  assert.equal(citation.revision, image.revision)
  assert.equal(citation.segment, 0)
  assert.equal(citation.locator, image.locator)
  const md = (await search('LUMEN114')).results[0]
  assert.equal(
    (await read(md.pageId, { chapter: 'Install' })).page.text,
    '# Install\nLUMEN114\n## Linux\nSHELL5',
  )
  console.log('Page, image, chapter, context, exact quotation offsets and cursor isolation passed')

  // Neither channel may promote stale, unknown, unrelated or ungranted text.
  s.run(
    "INSERT INTO kb_xerj(libraryId,enabled,includeRaw,url,credentialRef) VALUES(?,1,1,'http://localhost','test')",
    libraryId,
  )
  s.run("UPDATE kb_xerj SET backend='lexical' WHERE libraryId=?", libraryId)
  suggestions = [{ id: 'manual.pdf', revision: 'r1', location: parts[0].location, excerpt: parts[0].text }]
  const keyword = await search('核对')
  assert.deepEqual(
    keyword.results.map((r) => r.segment),
    [1],
  )
  assert.equal((await search('unrelated998')).results.length, 0)
  s.run("UPDATE kb_xerj SET backend='neural' WHERE libraryId=?", libraryId)
  const defaults = c.tax('retrieval.get', { libraryId }).settings
  const save = (patch) =>
    c.tax('retrieval.save', {
      libraryId,
      expectedRevision: c.tax('retrieval.get', { libraryId }).version,
      settings: { ...defaults, ...patch },
    })
  // A neural rank by itself no longer passes the default relevance check.
  assert.equal((await search('unrelated998')).results.length, 0)
  save({ filter: false })
  assert.deepEqual(
    (await search('unrelated998')).results.map((r) => r.segment),
    [0],
  )
  suggestions = [
    { id: 'outside.pdf', revision: 'r1', excerpt: 'SENSITIVE-CODE-8' },
    { id: 'diagram.png', revision: 'r1', excerpt: 'SCOPE19' },
    { id: 'manual.pdf', revision: 'r0', excerpt: 'ROOT411-a' },
    { id: 'handbook.md', revision: 'r1', excerpt: 'not in file' },
  ]
  const expanded = {
    id: 'manual.pdf',
    revision: 'r1',
    segment: 2,
    locator: parts[2].location,
    quote: '图注 A',
    hops: 2,
  }
  c.map = { hits: () => [expanded, { ...expanded, id: 'outside.pdf', quote: 'SENSITIVE-CODE-8' }], wake() {} }
  save({})
  assert.deepEqual(
    (await search('SCOPE19')).results.map((h) => h.docId),
    ['diagram.png'],
  )
  save({ level: 'loose', minimum: 20 })
  const fusion = await search('SCOPE19')
  assert.deepEqual(
    fusion.results.map((h) => h.docId),
    ['diagram.png', 'manual.pdf'],
  )
  assert.equal(fusion.results[1].hops, 2)
  assert.equal(fusion.results[1].quote, '图注 A')
  assert(!JSON.stringify(fusion).includes('SENSITIVE'))
  save({})
  suggestions = []
  c.map = undefined
  grant(2)
  await assert.rejects(read(pageId, { cursor: book.nextCursor }))
  grant(3, deep)
  await assert.rejects(read(pageId))
  await assert.rejects(read(pageId, { cursor: book.nextCursor }))
  assert.throws(() => grantCall(s, 'grant.citation', { ...session, libraryId, ticket: pageId }))
  console.log(
    'Multi-passage reranking, remote and graph scope checks, stale suggestions and revocation passed',
  )

  socket = connections(c)
  await socket.start()
  const created = socket.call('connection.create', { libraryId, name: 'read-only', raw: deep })
  const { file } = created.items.find((x) => x.id === created.createdId)
  const cli = async (...args) =>
    JSON.parse(
      (
        await promisify(execFile)(process.execPath, [bin, ...args, '--connection', file, '--json'], {
          cwd: root,
          timeout: 10000,
        })
      ).stdout,
    )
  const first = (await cli('search', 'ROOT411')).results[0]
  assert.equal((await cli('read', first.pageId, '--page', '3')).page.text, pdf.page.text)
  await mcp.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [bin, 'mcp', '--connection', file],
      cwd: root,
    }),
  )
  const call = (args) =>
    mcp.callTool({ name: 'knowledge_read', arguments: { pageId: first.pageId, ...args } })
  const sdk = (await call({ chapter: '第二章' })).structuredContent
  assert(sdk.nextCursor)
  assert.equal(sdk.sources[1].location, '第 3 页 · 视觉解析')
  assert.equal((await call({ cursor: sdk.nextCursor })).structuredContent.page.text, rest.page.text)
  const recent = (await search('ROOT411')).results[0]
  assert.equal((await read(recent.pageId, { page: 3 })).page.text, pdf.page.text)
  record('manual.pdf', [{ location: '第 1 页', text: 'new' }], 'r2')
  await assert.rejects(read(recent.pageId))
  await assert.rejects(read(recent.pageId, { page: 3 }))
  assert.throws(() => grantCall(s, 'grant.citation', { ...session, libraryId, ticket: recent.pageId }))
  assert((await call({ page: 1 })).isError)
  assert((await call({ cursor: sdk.nextCursor })).isError)
  console.log('Live CLI and MCP navigation, revocation on revision changes passed')
} finally {
  await mcp.close()
  await socket?.close()
  s?.close()
  rmSync(root, { recursive: true, force: true })
}
