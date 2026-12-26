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
const title = '快照回归专用笔记'
const original = '测试原文仅存在于个人库。'
const revised = '人工审核后的摘要应当出现在快照里。'
let browser

async function download(page, id, stage) {
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  await click('管理 Agent 接入')
  await click('查看 Claude Code 接入方式')
  const [download] = await Promise.all([page.waitForEvent('download'), click('导出当前知识库只读快照')])
  assert.equal(download.suggestedFilename(), 'dsh-' + id + '.json')
  const file = join(scratch, stage + '.json')
  await download.saveAs(file)
  const data = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(data.library.id, id)
  assert.equal(data.schemaVersion, 1)
  assert.deepEqual(Object.keys(data).sort(), ['edges', 'library', 'pages', 'schemaVersion', 'sources'])
  const referenced = new Set(data.pages.flatMap((p) => p.sources))
  assert.deepEqual(new Set(data.sources.map((s) => s.id)), referenced)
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
    assert.deepEqual(
      read.page,
      data.pages.find((p) => p.id === hit.id),
    )
    assert(read.sources.length)
    assert.deepEqual(
      read.sources,
      read.page.sources.map((id) => data.sources.find((s) => s.id === id)),
    )
    const neighbors = await compare('neighbors', hit.id)
    const edges = data.edges.filter(([a, b]) => a === hit.id || b === hit.id)
    assert.deepEqual(
      neighbors.results.map((r) => [r.from, r.to, r.type]),
      edges.slice(0, 20),
    )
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
  const fill = (name, text) => page.getByRole('textbox', { name, exact: true }).fill(text)
  await page.goto(prototype.href)
  await click('添加文件或粘贴资料')
  await fill('资料标题', title)
  await fill('资料正文', original)
  await click('生成资料摘录并进入待审核')
  await fill('修改草稿', revised)
  await click('稍后审核')
  const pending = await download(page, 'personal', '待审')
  for (const value of [title, original, revised]) assert(!JSON.stringify(pending.data).includes(value))
  await click('查看待审核')
  await click('审核变更 ' + title)
  await click('采纳到当前演示知识库')
  const accepted = await download(page, 'personal', '采纳后')
  assert.equal(accepted.data.pages.length, pending.data.pages.length + 1)
  assert.equal(accepted.data.sources.length, pending.data.sources.length + 1)
  await click('切换知识库 · 个人知识库')
  await page.getByRole('menuitem', { name: '公司知识库', exact: true }).click()
  const company = await download(page, 'work', '公司')
  for (const value of [title, original, revised, 'LLM Wiki'])
    assert(!JSON.stringify(company.data).includes(value))
  assert.deepEqual(errors, [])
  await verify(pending, 'LLM Wiki', 'LLM Wiki', title)
  const approved = await verify(accepted, title, title, '回调幂等处理')
  assert.equal(approved.page.text, revised)
  assert.equal(approved.sources[0].desc, original)
  await verify(company, '幂等', '回调幂等处理', title)
  console.log('个人库待审、采纳和公司库的界面导出均已通过 CLI 与 MCP 检索、正文、来源和关联核对。')
} finally {
  await browser?.close()
  await rm(scratch, { recursive: true, force: true })
}
