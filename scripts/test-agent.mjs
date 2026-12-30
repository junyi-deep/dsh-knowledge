import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const bin = fileURLToPath(new URL('../bin/knowledge.mjs', import.meta.url))
const temp = mkdtempSync(join(tmpdir(), 'knowledge test-'))
const file = join(temp, '测试知识库.json')
const other = join(temp, '另一个库.json')
const fixture = {
  schemaVersion: 2,
  library: { id: 'my-library', name: '个人知识库' },
  documents: [
    {
      id: 'wiki',
      name: 'LLM Wiki',
      tags: ['文档'],
      text: '保持资料更新。',
      revision: 'a1',
      location: '第 3 节',
      source: '开发规范',
      sourceKind: 'git',
      relativePath: 'docs/spec.md',
      sourceId: 'src-1',
      commit: 'a'.repeat(40),
    },
    { id: 'raw', name: '原始资料', tags: ['Wiki'], text: '保留原文。', revision: 'b1', location: '图片 1' },
    {
      id: 'links',
      name: '双向链接',
      tags: [],
      text: 'Wiki 页面间的关系。',
      revision: 'c1',
      location: '第 1 页',
    },
  ],
}
const second = { schemaVersion: 2, library: { id: 'private', name: '私有库' }, documents: [] }
const put = (path, data) => writeFileSync(path, JSON.stringify(data))
function cli(args, ok = true) {
  const run = spawnSync(process.execPath, [bin, ...args, '--snapshot', file], {
    encoding: 'utf8',
    timeout: 8000,
  })
  assert.equal(run.status, ok ? 0 : 1, run.error?.message || run.stderr || run.stdout)
  if (!ok) {
    assert.equal(run.stdout, '')
    assert(run.stderr.trim())
    return
  }
  assert.equal(run.stderr, '')
  return args.includes('--json') ? JSON.parse(run.stdout) : run.stdout
}

const client = new Client({ name: 'snapshot-test', version: '1.0.0' })
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [bin, 'mcp', '--snapshot', file],
})
const call = (tool, args) => client.callTool({ name: 'knowledge_' + tool, arguments: args })
try {
  put(file, fixture)
  put(other, second)
  const search = cli(['search', 'wIkI', '--limit', '2', '--json'])
  assert.equal(search.total, 3)
  assert.deepEqual(
    search.results.map((p) => p.id),
    ['wiki', 'raw'],
  )
  assert.deepEqual(
    cli(['search', '文档 更新', '--json']).results.map((p) => p.id),
    ['wiki'],
  )
  assert.match(cli(['read', 'wiki']), /LLM Wiki · 第 3 节/)
  const read = cli(['read', 'wiki', '--json'])
  assert.deepEqual(read.library, fixture.library)
  assert.deepEqual(read.page, { ...fixture.documents[0], docId: 'wiki', kind: 'doc' })
  assert.equal(read.sources[0].location, '第 3 节')
  assert.equal(read.sources[0].revision, 'a1')
  assert.equal(search.results[0].relativePath, 'docs/spec.md')
  assert.equal(read.sources[0].source, '开发规范')
  cli(['neighbors', 'wiki'], false)
  for (const args of [
    ['search', ' '],
    ['search', 'Wiki', '--limit', '21'],
    ['read', 'missing'],
    ['read', 'wiki', '--snapshot', other],
    ['write', 'wiki'],
  ])
    cli(args, false)
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), fixture)

  await client.connect(transport)
  const { tools } = await client.listTools()
  assert.deepEqual(tools.map((t) => t.name).sort(), ['knowledge_read', 'knowledge_search'])
  assert(tools.every((t) => t.annotations.readOnlyHint))
  // The MCP session must remain bound to its initial data even if the export is replaced.
  put(file, second)
  for (const [name, args, expected] of [
    ['search', { query: 'wIkI', limit: 2 }, search],
    ['read', { pageId: 'wiki' }, read],
  ]) {
    const result = await call(name, args)
    assert(!result.isError, result.content[0].text)
    assert.deepEqual(result.structuredContent, expected)
    assert.deepEqual(JSON.parse(result.content[0].text), expected)
  }
  for (const [name, args] of [
    ['read', { pageId: 'wiki', snapshot: other }],
    ['search', { query: 'wiki', libraryId: 'private' }],
    ['search', { query: ' ', limit: 0 }],
    ['read', { pageId: 'missing' }],
    ['read', { pageId: '../secret' }],
  ]) {
    const result = await call(name, args)
    assert.equal(result.isError, true, JSON.stringify(result))
    assert(!result.structuredContent)
  }
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), second)
  assert.equal(cli(['search', 'Wiki', '--json']).total, 0)
  for (const invalid of [
    { schemaVersion: 1 },
    { sources: [] },
    { documents: [...fixture.documents, fixture.documents[0]] },
    { documents: [{ ...fixture.documents[0], id: '../private' }] },
  ]) {
    put(file, { ...fixture, ...invalid })
    cli(['read', 'wiki'], false)
  }
  console.log('已通过 CLI、MCP stdio、来源与库边界检查')
} finally {
  await client.close()
  rmSync(temp, { recursive: true, force: true })
}
