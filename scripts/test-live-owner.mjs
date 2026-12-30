// Run against a packed local candidate, using the macOS DSH runtime.
// node scripts/test-live-owner.mjs /absolute/path/to/dsh-knowledge.tgz
import assert from 'node:assert/strict'

import { once } from 'node:events'
import { existsSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { join, sep } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { isolated } from './dsh-isolated.mjs'
import { modelServer } from './dsh-model.mjs'
import { overlay } from './dsh-probe.mjs'

assert.equal(process.argv.length, 3, 'Provide the local candidate tarball')
const tarball = realpathSync(process.argv[2])
assert.ok(tarball.endsWith('.tgz'))
const modelPrompts = []
const provider = modelServer({
  generator: fileURLToPath(new URL('./fixtures/cited-answer.mjs', import.meta.url)),
  observe({ kind, prompt }) {
    if (kind === 'text' && prompt.includes('交付手册.pdf')) modelPrompts.push(prompt)
  },
})
provider.listen(0, '127.0.0.1')
await once(provider, 'listening')
provider.unref()
process.env.DSH_TEST_BASE_URL = 'http://127.0.0.1:' + provider.address().port
const fixture = isolated()
const root = realpathSync(fixture.root)
const pageErrors = [],
  version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
let browser,
  page,
  host,
  logs = ''
const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
const fill = (name, value) => page.getByRole('textbox', { name, exact: true }).last().fill(value)
const click = (name) => button(name).first().click()
async function until(check, label) {
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) {
    if (host.exitCode !== null || host.signalCode !== null) throw new Error('DSH stopped before ' + label)
    const result = await check()
    if (result) return result
    await wait(120)
  }
  throw new Error('Timed out waiting for ' + label)
}
async function call(op, params = {}) {
  const result = await page.evaluate(([op, input]) => globalThis.testKnowledge(op, input), [op, params])
  assert.ok(result.ok, op + ' ' + result.error)
  return result.data
}
async function boot(restart = false) {
  logs = ''
  if (!restart) fixture.run(['plugin', '--profile', 'web', 'add', tarball], { timeout: 240000 })
  const installed = realpathSync(join(fixture.profile, 'node_modules', 'dsh-knowledge'))
  assert.ok(installed.startsWith(realpathSync(fixture.profile) + sep))
  const pkg = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'))
  assert.equal(pkg.name, 'dsh-knowledge')
  assert.equal(pkg.version, version)
  const free = createServer()
  free.listen(0, '127.0.0.1')
  await once(free, 'listening')
  const { port } = free.address()
  await new Promise((resolve) => free.close(resolve))
  host = fixture.start(
    ['--profile', 'web', '--patch', overlay(fixture), '--no-open', '--port', String(port)],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  for (const stream of [host.stdout, host.stderr])
    stream.on('data', (chunk) => {
      logs += String(chunk)
    })
  const url = await until(() => logs.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+/)?.[0], 'DSH Web')
  assert.equal(new URL(url).port, String(port))
  browser = await chromium.launch({ headless: true })
  page = await browser.newPage({ locale: 'en-US', viewport: { width: 1490, height: 960 } })
  page.setDefaultTimeout(20000)
  page.on('pageerror', (err) => pageErrors.push(err.message.slice(0, 160)))
  await page.goto(url)
  await button('知识库').waitFor()
  await page.waitForFunction(() => typeof globalThis.testKnowledge === 'function')
  const notice = page
    .getByRole('dialog')
    .filter({ hasText: 'Preview Notice' })
    .getByRole('button', { name: 'Continue' })
  // The preview notice can arrive after the first knowledge API call.
  await notice.waitFor({ timeout: 4500 }).catch(() => {})
  if (await notice.isVisible()) {
    await notice.click()
    await notice.waitFor({ state: 'hidden' })
  }
  await page.addLocatorHandler(notice, async (button) => button.click())
  const signIn = page.getByRole('dialog').getByRole('button', { name: 'Sign in', exact: true }).first()
  await page.addLocatorHandler(signIn, async () => page.keyboard.press('Escape'))
  await until(() => existsSync(join(fixture.cwd, 'deepseek-harness/default-workspace')), 'isolated workspace')
  await until(async () => {
    try {
      return (await call('library.list')).items.length === (restart ? 1 : 0)
    } catch {
      return false
    }
  }, 'new profile')
  console.log('Installed', pkg.name, version, 'in isolated DSH', fixture.version)
}
async function stop() {
  await browser?.close()
  if (host && host.exitCode === null && host.signalCode === null) {
    const exit = once(host, 'exit')
    host.kill('SIGTERM')
    const timer = setTimeout(() => host.kill('SIGKILL'), 15000)
    try {
      await exit
    } finally {
      clearTimeout(timer)
    }
  }
}

import { pdfData } from './scoped-fixture.mjs'
import { createServer as httpServer } from 'node:http'

// Stateful XERJ-compatible service. Both libraries share the same endpoint.
// Return extra hits, including unrelated indexes, to exercise validation at read time.
const indexes = new Map()
let reads = 0
const service = httpServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1'),
    p = url.pathname,
    index = p.split('/')[1]
  let body = ''
  for await (const chunk of req) body += chunk
  let data
  if (p === '/_nodes') data = { nodes: { test: { build_hash: 'xerj', jvm: { vm_version: 'test' } } } }
  else if (req.method === 'PUT') {
    indexes.set(index, new Map())
    data = { acknowledged: true }
  } else if (p === '/v1/embedding/identity')
    data = { data: { scope: { index: url.searchParams.get('index') }, backend: 'lexical' } }
  else if (p === '/_bulk') {
    const lines = body
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l)),
      items = []
    while (lines.length) {
      const action = lines.shift(),
        op = Object.keys(action)[0],
        meta = action[op],
        db = indexes.get(meta._index)
      if (op === 'index') db.set(meta._id, { ...meta, _source: lines.shift() })
      else db.delete(meta._id)
      items.push({ [op]: { ...meta, status: 200 } })
    }
    data = { items }
  } else if (p.endsWith('/_count')) data = { count: indexes.get(index).size }
  else if (p.endsWith('/_mget')) data = { docs: JSON.parse(body).ids.map((id) => indexes.get(index).get(id)) }
  else if (p.endsWith('/_search')) {
    reads++
    data = { hits: { hits: [...indexes.values()].flatMap((v) => [...v.values()]) } }
  } else return res.writeHead(404).end()
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data))
})
service.listen(0, '127.0.0.1')
await once(service, 'listening')
const endpoint = 'http://127.0.0.1:' + service.address().port
const offline = (s) => {
  s.closeAllConnections()
  s.close()
}
async function importDocument(name, buffer) {
  if (await button('添加资料').first().isVisible()) await click('添加资料')
  else if (await button('添加资料或配置知识源').first().isVisible()) {
    await click('添加资料或配置知识源')
    await page.getByRole('menuitem', { name: '添加文件', exact: true }).click()
  } else await click('添加资料')
  await page
    .locator('input[aria-label="选择本地文档"]')
    .setInputFiles({ name, mimeType: 'application/pdf', buffer })
  await click('确认加入本库')
  await button('针对本文提问').waitFor()
}
async function library(name) {
  await click('切换知识库')
  await click('新建知识库')
  await fill('新建知识库', name)
  await click('创建')
  await button('手动添加一份原始资料').waitFor()
  return (await call('library.list')).items.find((v) => v.name === name).id
}
const info = (libraryId) => call('library.info', { libraryId })
const search = async (query, name) => {
  await click('知识搜索 · ⌘ K / Ctrl K')
  await fill('搜索知识', query)
  await click('提交知识搜索')
  const hit = page.locator('.k-main .k-hits .k-result').filter({ hasText: name }).first()
  await hit.waitFor()
  return hit
}
const shot = async (name) => {
  if (process.env.DSH_TEST_SCREENSHOTS)
    await page.screenshot({ path: join(process.env.DSH_TEST_SCREENSHOTS, name + '.png') })
}
async function owner() {
  await click('知识库')
  const small = await pdfData(browser)
  await importDocument('交付手册.pdf', small)
  const l = (await call('library.list')).items[0].id
  const doc = (await call('browse.list', { libraryId: l, kind: 'doc' })).items[0]
  await click('针对本文提问')
  await fill('问题', '每批观察多久？')
  await click('提交问题')
  await button('回看证据版本').waitFor()
  assert.match(await page.locator('.modal').last().innerText(), /原文摘录/)
  const excerpt = await button('回看证据版本').innerText()
  assert.match(excerpt, /第 2 页/)
  assert.match(excerpt, /20\s*分钟/)
  await click('回看证据版本')
  await page
    .locator('.k-original mark')
    .getByText(/20/)
    .or(page.locator('.k-original mark').filter({ hasText: /20/ }))
    .first()
    .waitFor()
  await shot('owner')
  await click('关闭详情')
  await importDocument('交付手册.pdf', small)
  assert.equal((await info(l)).docs, 1)
  assert.equal((await call('item.get', { libraryId: l, id: doc.id })).versions.length, 1)
  await click('关闭详情')
  await click('查看知识图谱')
  await click('查看文档关系')
  await button('打开资料 交付手册.pdf').waitFor()
  await click('查看全部资料')
  await stop()
  await boot(true)
  const after = await info(l)
  assert.equal(after.docs, 1)
  const current = (await call('session.list')).items
  for (const s of current)
    assert.equal((await call('grant.get', { libraryId: l, sessionId: s.id })).access, 'off')
  await click('知识库')
  await button('打开「交付手册.pdf」').waitFor()
  console.log('01 OK · local search only, one managed original, source graph')
  const long = await library('长文')
  await importDocument('长文档.pdf', await pdfData(browser, true))
  const large = (await call('browse.list', { libraryId: long, kind: 'doc' })).items[0]
  const raw = await call('item.get', { libraryId: long, id: large.id })
  assert.equal(raw.segments.length, 121)
  assert(raw.text.length > 120000)
  await click('关闭详情')
  const hit = await search('雪松复核码', '长文档.pdf')
  assert.match(await hit.locator('.k-hit-source').innerText(), /第 121 页/)
  assert.match(await hit.locator('.k-hit-body').innerText(), /LQ-731/)
  await hit.click()
  const mark = page.locator('.k-original mark')
  await mark.waitFor()
  assert.match(await mark.innerText(), /LQ-731/)
  await click('针对本文提问')
  await fill('问题', '雪松复核码是什么？')
  await click('提交问题')
  await button('回看证据版本').waitFor()
  const evidence = await button('回看证据版本').innerText()
  assert.match(evidence, /第 121 页/)
  assert.match(evidence, /LQ-731/)
  await click('回看证据版本')
  await mark.waitFor()
  assert.match(await mark.innerText(), /LQ-731/)
  await shot('long')
  console.log(
    '05 OK ·',
    raw.text.length,
    'characters, 121 pages, search and answer land on highlighted last page',
  )
  await click('关闭详情')
  await click('切换知识库')
  await click('个人资料')
  await button('打开「交付手册.pdf」').waitFor()
  const add = (op, i = {}) => call(op, { libraryId: l, ...i })

  const fresh = await add('item.get', { id: doc.id })
  await add('item.change', { id: doc.id, tags: ['交付'], expectedRevision: fresh.version })
  await click('刷新当前知识库')
  await click('筛选标签')
  await click('切换标签 交付')
  await click('应用筛选')
  await button('打开「交付手册.pdf」').waitFor()
  assert.equal(await page.locator('.k-main').getByRole('textbox').count(), 0)
  await click('知识搜索 · ⌘ K / Ctrl K')
  await fill('搜索知识', '不存在的关键词')
  await click('提交知识搜索')
  await page.locator('.k-main').getByText('没有匹配的资料', { exact: true }).waitFor()
  assert.equal(await page.locator('.k-hits .k-result').count(), 0)
  await click('清除搜索词')
  const query = page.getByRole('textbox', { name: '搜索知识', exact: true })
  assert.equal(await query.inputValue(), '')
  await query.fill('观察')
  await query.press('Enter')
  const citation = page.locator('.k-main .k-hits .k-result').filter({ hasText: '交付手册.pdf' }).first()
  await citation.click()
  await mark.waitFor()
  await click('关闭详情')
  assert.equal(await query.inputValue(), '观察')
  await citation.waitFor()
  console.log('07 OK · tag filter, empty search and reset')
  await add('library.save', { expectedRevision: 1, name: '个人资料', model: true })
  await click('刷新当前知识库')
  const askFromSearch = async (question) => {
    const calls = modelPrompts.length
    await query.fill(question)
    await query.press('Enter')
    await button('询问当前知识库').waitFor()
    assert.equal(modelPrompts.length, calls, '提交搜索不应自动调用回答模型')
    await click('询问当前知识库')
    await button('返回搜索结果').waitFor()
    assert.equal(await page.locator('.k-main').getByRole('textbox').count(), 1)
    assert.equal(await query.inputValue(), question)
  }
  const missing = '周六最晚几点交付？'
  await askFromSearch(missing)
  await page.locator('.k-main').getByText('依据不足', { exact: false }).first().waitFor()
  assert.equal(await page.locator('.dsk-root [role=dialog]:visible').count(), 0)
  const reply = await page.locator('.k-main').innerText()
  assert(!/20\s*分钟|\d+:\d+/.test(reply))
  // The same bottom field can start the next search directly from an answer.
  const question = '每批观察多久？'
  const beforeAsking = modelPrompts.length
  await askFromSearch(question)
  const link = page.getByRole('button', { name: '查看引用 [1] 交付手册.pdf · 第 2 页', exact: true })
  await link.waitFor()
  assert.equal(modelPrompts.length, beforeAsking + 1)
  assert(modelPrompts.at(-1).includes(question))
  assert.equal(await link.innerText(), '[1]')
  await shot('inline-citation')
  await link.click()
  await mark.waitFor()
  assert.match(await mark.innerText(), /20\s*分钟/)
  await click('关闭详情')
  await link.waitFor()
  await click('返回搜索结果')
  await citation.waitFor()
  assert.equal(await query.inputValue(), question)
  console.log('08 OK · no invented deadline')
  await add('library.save', { expectedRevision: 2, name: '个人资料', model: false })
  const other = await library('乙库')
  const temp = await browser.newPage()
  await temp.setContent(
    '<style>div{break-after:page}</style><div>交付手册 第一章</div><div>每批观察 45 分钟。</div><div>第三章 附录</div>',
  )
  await importDocument('交付手册.pdf', await temp.pdf())
  await temp.close()
  const second = (await call('browse.list', { libraryId: other, kind: 'doc' })).items[0]
  const pairs = [
    [l, doc, 20, 45],
    [other, second, 45, 20],
  ]

  for (const [libraryId] of pairs) {
    const c = (op, input) => call(op, { libraryId, ...input })
    const cfg = await c('index.config', {
      url: endpoint,
      credentialRef: 'DEEPSEEK_API_KEY',
      enabled: true,
      includeRaw: true,
    })
    assert(!cfg.error, cfg.error)
  }
  for (const [libraryId, file, n, foreign] of pairs.concat(pairs)) {
    const c = (op, input) => call(op, { libraryId, ...input })
    const result = await c('search', { query: '观察' })
    assert.equal(result.mode, 'xerj')

    assert.ok(result.items.length > 0)
    assert.ok(result.items.every((r) => r.kind === 'doc' && r.id === file.id))
    const reply = await c('model.ask', { question: '每批观察多久？' })
    const detail = await c('item.get', { id: file.id })
    assert.equal(reply.evidence[0].id, file.id)
    assert.equal(reply.evidence[0].locator, '第 2 页')
    assert.match(reply.answer, new RegExp(n + '\\s*分钟'))
    assert.doesNotMatch(JSON.stringify([reply, result, detail]), new RegExp(foreign + '\\s*分钟'))
  }
  assert(reads >= 4)
  console.log('22 OK · shared service, independent names, indexes, quotes and versions')
  await click('知识搜索 · ⌘ K / Ctrl K')
  const beforeTyping = reads
  await query.fill('观察')
  // Wait past the 160 ms request delay used by UI lookups, then check the actual XERJ endpoint.
  await wait(500)
  assert.equal(reads, beforeTyping, '输入草稿时不应向检索服务发送查询')
  assert.equal(await citation.count(), 0)
  await query.press('Enter')
  await citation.waitFor()
  assert(reads > beforeTyping, '提交后应调用已启用的检索服务')
  await click('清除搜索词')
  await citation.waitFor({ state: 'hidden' })
  await click('查看全部资料')
  offline(service)
  const found = await search('观察', '交付手册.pdf')
  assert.match(await found.innerText(), /45\s*分钟/)
  await page.getByText(/已回退到本地/).waitFor()
  await found.click()
  await mark.waitFor()
  await call('library.save', { libraryId: other, expectedRevision: 1, name: '乙库', model: true })
  await click('刷新当前知识库')
  offline(provider)
  await click('针对本文提问')
  await fill('问题', '每批观察多久？')
  await click('提交问题')
  await button('使用原问题重试模型回答').waitFor({ timeout: 90000 })
  assert.equal(await page.getByRole('textbox', { name: '问题', exact: true }).inputValue(), '每批观察多久？')
  assert.match(await page.locator('.modal').last().innerText(), /原文摘录[\s\S]*45\s*分钟/)
  console.log('09 OK · stopped search then model, fallback, preserved question and retry')
}
try {
  await boot()
  await owner()
  assert.deepEqual(pageErrors, [])
} catch (e) {
  if (page && !page.isClosed()) {
    await shot('failed')
    console.error((await page.locator('.dsk-root:visible').allInnerTexts()).join('\n').slice(-650))
  }
  throw e
} finally {
  if (provider.listening) offline(provider)
  if (service.listening) offline(service)
  await stop()
  rmSync(root, { recursive: true, force: true })
}
