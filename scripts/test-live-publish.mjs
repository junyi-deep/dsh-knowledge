// node scripts/test-live-publish.mjs /absolute/path/to/dsh-knowledge-0.6.0.tgz
// Actual sandboxed DSH, three-page Chromium PDF, background model transport
// and separate read-only MCP process. Inference is deterministic and loopback-only.
import { once } from 'node:events'
import { createServer } from 'node:http'
import { join, sep } from 'node:path'
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { isolated } from './dsh-isolated.mjs'
import { overlay } from './dsh-probe.mjs'
import { modelServer } from './dsh-model.mjs'

const tarball = realpathSync(process.argv[2])
assert(tarball.endsWith('.tgz'))
let calls = 0
const model = modelServer({
  generator: '',
  observe: ({ prompt }, block) => {
    if (!prompt.includes('用户整理规则')) return
    calls++
    const { title, segments } = JSON.parse(prompt.split('\n').at(-1))
    if (prompt.includes('"topics":[')) {
      const text = segments[0].text
      block.text = JSON.stringify({
        topics: [{ name: '航站网关', quotes: [{ segment: 0, quote: text }] }],
        complete: true,
        conflict: false,
      })
      return
    }
    const row = segments.find((p) => p.text.includes('观察')) || segments[0]
    block.text = JSON.stringify({
      title,
      body: row.text,
      quotes: [{ segment: row.segment, quote: row.text }],
      complete: true,
      conflict: false,
    })
  },
})
model.listen(0, '127.0.0.1')
await once(model, 'listening')
model.unref()
process.env.DSH_TEST_BASE_URL = 'http://127.0.0.1:' + model.address().port
const fixture = isolated()
let browser, host, page, libraryId, reader
let sessionUrl,
  trace = ''
const clients = []
async function until(action, description) {
  const end = Date.now() + 30000
  while (Date.now() < end) {
    if (host.exitCode !== null || host.signalCode !== null) throw Error('隔离的 DSH 已退出')
    const data = await action()
    if (data) return data
    await wait(120)
  }
  throw Error('超时：' + description)
}
async function boot() {
  fixture.run(['plugin', '--profile', 'web', 'add', tarball], { timeout: 240000 })
  const free = createServer().listen(0, '127.0.0.1')
  await once(free, 'listening')
  const port = free.address().port
  await new Promise((resolve) => free.close(resolve))
  host = fixture.start(
    ['--profile', 'web', '--patch', overlay(fixture), '--no-open', '--port', String(port)],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  for (const stream of [host.stderr, host.stdout])
    stream.on('data', (r) => {
      trace += r.toString()
    })
  const url = await until(() => trace.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+/)?.[0], 'DSH')
  sessionUrl = url
  assert.equal(Number(new URL(url).port), port)
  browser = await chromium.launch()
  page = await (
    await browser.newContext({ viewport: { width: 1460, height: 930 }, locale: 'en-US' })
  ).newPage()
  page.setDefaultTimeout(30000)
  await page.goto(url)
  await page.waitForFunction(() => typeof globalThis.testKnowledge === 'function')
  const notice = page
    .getByRole('dialog')
    .filter({ hasText: 'Preview Notice' })
    .getByRole('button', { name: 'Continue' })
  await page.addLocatorHandler(notice, (b) => b.click())
  const sign = page.getByRole('dialog').getByRole('button', { name: 'Sign in', exact: true }).first()
  await page.addLocatorHandler(sign, () => page.keyboard.press('Escape'))
  assert.deepEqual((await call('library.list')).items, [])
  console.log('隔离 DSH', fixture.version, '本地模型协议夹具')
}
async function call(op, attrs = {}, tab = page) {
  const result = await tab.evaluate(
    ([op, input]) => globalThis.testKnowledge(op, input),
    [op, { libraryId, requestId: crypto.randomUUID(), ...attrs }],
  )
  if (!result.ok) throw Error(op + ' ' + result.error)
  return result.data
}
async function fresh(name) {
  if (reader) await reader.close()
  libraryId = (await call('library.create', { name })).id
  const conn = await call('connection.create', { name: '只读验收' })
  const file = conn.items.find((q) => q.id === conn.createdId).file
  assert(realpathSync(file).startsWith(realpathSync(fixture.root) + sep))
  assert(realpathSync(conn.bin).startsWith(realpathSync(fixture.profile) + sep))
  reader = new Client({ name: 'publication-check', version: '1.0.0' })
  clients.push(reader)
  await reader.connect(
    new StdioClientTransport({
      command: 'node',
      args: [conn.bin, 'mcp', '--connection', file],
      env: fixture.env,
      cwd: fixture.cwd,
      stderr: 'ignore',
    }),
  )
  const names = (await reader.listTools()).tools.map((t) => t.name)
  assert(!names.includes('knowledge_add'))
}
async function tool(op, input) {
  const r = await reader.callTool({ name: 'knowledge_' + op, arguments: input })
  assert(!r.isError && r.structuredContent, op + ' 请求失败')
  assert.equal(r.structuredContent.library.id, libraryId)
  return r.structuredContent
}
async function pdf(location, n) {
  const p = await browser.newPage()
  try {
    await p.setContent(
      '<style>div{break-after:page;font-size:18pt}</style><div>交付手册</div><div>每批观察 ' +
        n +
        ' 分钟。</div><div>附录</div>',
    )
    writeFileSync(join(location, '交付手册.pdf'), await p.pdf())
  } finally {
    await p.close()
  }
}
async function source(name) {
  const dir = join(fixture.cwd, name)
  mkdirSync(dir)
  const { token } = await call('source.preview', { config: { name, kind: 'local', location: dir } })
  const { id } = await call('source.save', { token, confirmed: true })
  return { id, dir }
}
const policy = (sourceId, mode, extra = {}) =>
  call('publish.save', {
    sourceId,
    config: { mode },
    expectedRevision: 0,
    enabled: true,
    authorized: true,
    confirmed: true,
    ...extra,
  })
async function sync(src) {
  const { id } = await call('run.start', { sourceId: src.id })
  const run = await until(async () => {
    const r = await call('run.get', { id })
    if (!['running', 'queued'].includes(r.status)) return r
  }, '同步 ' + src.id)
  assert.equal(run.status, 'success', run.message)
  return id
}
async function batch(batchId, n = 1) {
  return until(async () => {
    const { items } = await call('publish.list', { batchId })
    if (items.length !== n || items.some((t) => ['queued', 'running'].includes(t.state))) return
    for (const t of items) assert.notEqual(t.state, 'failed', t.reason)
    return items
  }, '整理批次 ' + batchId)
}
const draft = (id) => call('draft.get', { id })
const item = (id) => call('item.get', { id })
const accept = (id, extra = {}) =>
  call('draft.decide', { id, expectedRevision: 1, state: 'approved', ...extra })
const query = async (q) => (await tool('search', { query: q })).results
const pending = async () => (await call('draft.list', { state: 'pending' })).items
const pages = async () => (await call('browse.list', { kind: 'page' })).items
async function run() {
  await fresh('只收录')
  const first = await source('只收录文件夹')
  await pdf(first.dir, 20)
  assert.equal((await call('publish.policy', { sourceId: first.id })).config.mode, 'collect')
  await sync(first)
  const doc = (await call('browse.list', { kind: 'doc' })).items[0]
  const original = await item(doc.id)
  assert.match(original.segments[1].text, /20\s*分钟/)
  assert.equal((await pending()).length + (await pages()).length, 0)
  assert.equal((await query('观察')).length, 0)
  assert.equal(calls, 0)
  console.log('15 原文可查，未向模型或 MCP 发布')
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  await click('知识库')
  await click('查看知识源')
  await click('查看整理与发布')
  await click('设置发布策略 手动添加')
  await click('自动整理知识')
  const panel = page.locator('.pub-root:visible').first()
  await panel.getByText('DSH 默认模型', { exact: true }).waitFor()
  assert(await panel.getByText('允许后台交给', { exact: false }).isVisible())
  await click('保存配置并关闭后台处理')
  await until(
    async () => (await call('publish.policy', { sourceId: 'manual' })).version === 1,
    '保存未授权策略',
  )
  assert.equal((await call('publish.policy', { sourceId: 'manual' })).enabled, false)
  await call('doc.add', { title: '未授权', text: '不可发给模型' })
  assert.equal((await call('publish.list')).items.length, 0)
  console.log('面板发布策略：未启用时原文仅在本地')
  await fresh('审核')
  const review = await source('审核文件夹')
  await pdf(review.dir, 20)
  await policy(review.id, 'review')
  const [r] = await batch(await sync(review))
  assert.equal(r.state, 'pending')
  assert.equal((await pending()).length, 1)
  assert.equal((await query('观察')).length, 0)
  const row = await draft(r.draft)
  assert.match(row.refs[0].locator, /第\s*2\s*页/)
  const { pageId } = await accept(row.id)
  assert.equal((await query('观察'))[0].pageId, pageId)
  const result = await tool('read', { pageId })
  assert.match(result.page.text, /20\s*分钟/)
  assert.match(result.sources[0].location, /第\s*2\s*页/)
  assert.equal((await item(pageId)).publication.mode, 'review')
  console.log('16 采纳前后由独立只读 MCP 验证，引用落在第 2 页')
  await fresh('自动发布')
  const auto = await source('发布文件夹'),
    other = await source('待审文件夹')
  await policy(auto.id, 'auto')
  await policy(other.id, 'review')
  await pdf(auto.dir, 20)
  writeFileSync(join(other.dir, '交接.md'), '每班必须完成交接。')
  const [published] = await batch(await sync(auto))
  const [held] = await batch(await sync(other))
  assert.equal(published.state, 'published')
  assert.equal(held.state, 'pending')
  const p = await item(published.page)
  assert.equal(p.publication.mode, 'auto')
  assert.match(p.refs[0].locator, /第\s*2\s*页/)
  const before = calls
  await sync(auto)
  await sync(other)
  assert.equal((await pages()).length, 1)
  assert.equal((await pending()).length, 1)
  assert.equal((await item(p.id)).version, p.version)
  assert.equal(before, calls)
  console.log('17 来源隔离，重复同步没有模型调用或多余版本')
  writeFileSync(join(auto.dir, '补充.md'), '每批观察 35 分钟。')
  const [conflict] = await batch(await sync(auto))
  assert.equal(conflict.state, 'pending')
  const diff = await draft(conflict.draft)
  assert.match(diff.conflicts[0].refs[0].quote, /20\s*分钟/)
  assert.match(diff.refs[0].quote, /35\s*分钟/)
  assert.equal((await query('35')).length, 0)
  assert.match((await tool('read', { pageId: p.id })).page.text, /20\s*分钟/)
  console.log('18 冲突进入审核，20 和 35 分钟两份原句均可见')
  await fresh('版本检查')
  const changing = await source('变更原件')
  await policy(changing.id, 'review')
  await pdf(changing.dir, 20)
  const [old] = await batch(await sync(changing))
  const opened = await draft(old.draft)
  await pdf(changing.dir, 25)
  await batch(await sync(changing))
  await assert.rejects(accept(opened.id), /变化|核对/)
  const stale = await draft(opened.id)
  assert(stale.refs[0].stale)
  const updated = stale.refs[0].current
  assert.match(updated.quote, /25\s*分钟/)
  await call('draft.decide', {
    id: opened.id,
    expectedRevision: 1,
    state: 'pending',
    body: updated.quote + '\n必须保留的说明',
  })
  const saved = await accept(opened.id, { expectedRevision: 2, refs: [updated] })
  const current = await item(saved.pageId)
  assert.match(current.refs[0].locator, /第\s*2\s*页/)
  assert.match(current.refs[0].quote, /25\s*分钟/)
  console.log('19 旧引文拦截，暂存无损，更新引文后采纳成功')
  const tab = await page.context().newPage()
  await tab.goto(sessionUrl)
  await tab.waitForFunction(() => typeof globalThis.testKnowledge === 'function')
  const mirror = await call('item.get', { id: current.id }, tab)
  assert.equal(mirror.version, current.version)
  const edit = (body, tab) =>
    call(
      'draft.create',
      { pageId: current.id, baseVersion: current.version, title: current.title, refs: current.refs, body },
      tab,
    )
  const a = await edit(updated.quote, page),
    b = await edit('第二份修改', tab)
  await accept(a.id)
  await assert.rejects(
    call('draft.decide', { id: b.id, expectedRevision: 1, state: 'approved' }, tab),
    /修改|核对/,
  )
  const comparison = await call('draft.get', { id: b.id }, tab)
  await tab.close()
  assert.equal(comparison.baseline, current.text)
  assert.equal(comparison.body, '第二份修改')
  assert.equal(comparison.current.text, updated.quote)
  console.log('20 同版两份修改，第二次覆盖被拦截，基准和现行版本可对照')
  const rev = await call('page.revert', { id: current.id, revision: current.revision, expectedRevision: 2 })
  const read = async () => tool('read', { pageId: current.id })
  assert.equal((await read()).page.text, updated.quote)
  await accept(rev.id)
  const final = await read()
  assert.equal(final.page.version, 3)
  assert.match(final.page.text, /必须保留的说明/)
  assert.match(final.sources[0].location, /第\s*2\s*页/)
  assert.equal((await item(current.id)).versions.length, 3)
  console.log('21 恢复为新草稿，采纳后第三版原句和历史完整')
  await fresh('自动更新')
  const updating = await source('自动更新文件夹')
  await policy(updating.id, 'auto')
  await pdf(updating.dir, 20)
  const [oldAuto] = await batch(await sync(updating))
  await pdf(updating.dir, 30)
  const [nextAuto] = await batch(await sync(updating))
  assert.equal(nextAuto.page, oldAuto.page)
  assert.equal((await item(nextAuto.page)).version, 2)
  assert.equal(
    (await call('publish.action', { batchId: nextAuto.batchId, action: 'rollback', confirmed: true }))
      .changed,
    1,
  )
  const restored = await item(nextAuto.page)
  assert.equal(restored.version, 3)
  assert.equal(restored.review, 1)
  assert.match(restored.text, /20\s*分钟/)
  assert.equal((await query('观察')).length, 0)
  console.log('自动页按来源更新，撤回更新后保留历史引文并标为待核对')
  await fresh('批次恢复')
  for (const n of ['甲', '乙']) await call('doc.add', { title: n, text: '人工收录' + n })
  const sample = (await call('publish.documents', { sourceId: 'manual' })).items
  const trial = await call('publish.run', {
    sourceId: 'manual',
    trial: true,
    expectedRevision: 0,
    authorized: true,
    config: { mode: 'auto' },
    ids: [sample[0].id],
  })
  assert.equal((await batch(trial.batchId))[0].state, 'trial')
  assert.equal((await pages()).length, 0)
  const backfill = await policy('manual', 'auto', { include: true })
  assert.equal((await batch(backfill.batchId, 2)).filter((r) => r.state === 'published').length, 2)
  const undo = await call('publish.action', {
    batchId: backfill.batchId,
    action: 'rollback',
    confirmed: true,
  })
  assert.equal(undo.changed, 2)
  assert.equal((await query('人工收录')).length, 0)
  console.log('额外验收：手动来源、试跑、补处理、整批撤回，模型请求 ' + calls + ' 次')
  await fresh('跨文档主题')
  const x = await source('航站资料')
  await policy(x.id, 'auto', { config: { mode: 'auto', fusion: true } })
  const path = join(x.dir, '网关.md')
  writeFileSync(path, '航站网关依赖数据服务。')
  const [initial] = await batch(await sync(x))
  assert.equal(initial.state, 'published')
  writeFileSync(join(x.dir, '架构.md'), '航站网关使用安全连接。')
  const [second] = await batch(await sync(x))
  assert.equal(second.page, initial.page)
  const merged = await item(second.page)
  assert.equal(merged.refs.length, 2)
  assert.match(merged.text, /数据服务/)
  assert.match(merged.text, /安全连接/)
  assert.equal((await pages()).length, 1)
  assert.equal((await query('航站网关')).length, 1)
  writeFileSync(path, '航站网关依赖新的日志模块。')
  const [third] = await batch(await sync(x))
  assert.equal(third.page, initial.page)
  const updatedPage = await item(third.page)
  assert.doesNotMatch(updatedPage.text, /数据服务/)
  assert.match(updatedPage.text, /安全连接/)
  assert.match(updatedPage.text, /日志模块/)
  assert.equal(updatedPage.review, 0)
  assert.equal(updatedPage.refs.length, 2)
  assert(updatedPage.refs.every((r) => !r.stale))
  console.log('跨文档归并、来源增量更新、MCP 可见性和引文版本通过')
}
try {
  await boot()
  await run()
} finally {
  await Promise.allSettled(clients.map((c) => c.close()))
  await browser?.close()
  if (host && host.exitCode === null && host.signalCode === null) {
    const exit = once(host, 'exit')
    host.kill('SIGTERM')
    const timeout = setTimeout(() => host.kill('SIGKILL'), 10000)
    try {
      await exit
    } finally {
      clearTimeout(timeout)
    }
  }
  model.close()
  rmSync(fixture.root, { recursive: true, force: true })
}
