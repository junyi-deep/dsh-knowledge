import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { chromium } from 'playwright'

const prototype = new URL('../prototype/index.html', import.meta.url)
const bin = fileURLToPath(new URL('../bin/knowledge.mjs', import.meta.url))
const scratch = await mkdtemp(join(tmpdir(), 'knowledge export-'))
let browser

async function download(page, id, stage) {
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  const [download] = await Promise.all([page.waitForEvent('download'), click('导出当前示例库的离线快照')])
  assert.equal(download.suggestedFilename(), 'dsh-' + id + '.json')
  const file = join(scratch, stage + '.json')
  await download.saveAs(file)
  const data = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(data.library.id, id)
  assert.equal(data.schemaVersion, 2)
  assert.deepEqual(Object.keys(data).sort(), ['documents', 'library', 'schemaVersion'])
  assert.deepEqual(
    data,
    JSON.parse(await readFile(new URL('../examples/' + id + '.json', import.meta.url), 'utf8')),
  )
  return { data, file }
}

async function verify({ data, file }, query, expected, absent) {
  const client = new Client({ name: 'export-smoke-test', version: '1.0.0' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [bin, 'mcp', '--snapshot', file],
  })
  async function compare(tool, value) {
    const args = tool === 'search' ? { query: value } : { pageId: value }
    const result = await client.callTool({ name: 'knowledge_' + tool, arguments: args })
    assert(!result.isError, result.content[0].text)
    const cli = JSON.parse(
      execFileSync(process.execPath, [bin, tool, value, '--snapshot', file, '--json'], {
        encoding: 'utf8',
        timeout: 10_000,
      }),
    )
    assert.deepEqual(result.structuredContent, cli)
    assert.deepEqual(cli.library, data.library)
    return cli
  }
  try {
    await client.connect(transport)
    const found = await compare('search', query)
    const hit = found.results.find((p) => p.name === expected)
    assert(hit, expected)
    const read = await compare('read', hit.id)
    assert.deepEqual(read.page, {
      ...data.documents.find((p) => p.id === hit.id),
      docId: hit.id,
      kind: 'doc',
    })
    assert.equal((await compare('search', absent)).total, 0)
    return read
  } finally {
    await client.close()
  }
}

try {
  browser = await chromium.launch()
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
    acceptDownloads: true,
  })
  page.setDefaultTimeout(7000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  await page.goto(prototype.href)
  const personal = await download(page, 'personal', '个人')
  await click('切换知识库')
  await page.getByRole('menuitem', { name: '项目资料', exact: true }).click()
  const work = await download(page, 'work', '项目')
  assert.deepEqual(errors, [])
  await verify(personal, 'LLM Wiki', 'LLM Wiki', '回调幂等')
  await verify(work, '回调幂等', '回调幂等', 'LLM Wiki')
  console.log('个人和项目示例库的原文快照、CLI、MCP 搜索、读取和隔离验证通过')
} finally {
  await browser?.close()
  await rm(scratch, { recursive: true, force: true })
}
