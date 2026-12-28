// node scripts/test-live-relations.mjs /path/to/dsh-knowledge.tgz
// All graph writes and browser interactions run in a disposable local DSH.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import { isolated } from './dsh-isolated.mjs'
import { overlay } from './dsh-probe.mjs'

const prepared = process.argv[2] === '--installed'
const folder = process.env.DSH_TEST_SCREENSHOTS
const fixture = isolated(prepared ? process.argv[3] : undefined)
let host,
  browser,
  page,
  logs = ''
const pageErrors = []
const button = (name) => page.getByRole('button', { name, exact: true }).first()
const click = (name) => button(name).click()
async function waitFor(test, reason) {
  for (let j = 0; j < 180; j++) {
    const value = await test()
    if (value) return value
    await delay(100)
  }
  throw Error(reason)
}
async function shot(name) {
  if (!folder) return
  mkdirSync(folder, { recursive: true })
  await page.mouse.move(2, 2)
  await delay(260)
  await page.screenshot({ path: join(folder, 'relations-' + name + '.png') })
}
async function call(op, input = {}) {
  const reply = await page.evaluate(([op, input]) => globalThis.testKnowledge(op, input), [op, input])
  assert(reply.ok, op + ' ' + reply.error)
  return reply.data
}
async function load() {
  if (!prepared) {
    assert(process.argv[2]?.endsWith('.tgz'), 'Provide a local dsh-knowledge tarball')
    fixture.run(['plugin', '--profile', 'web', 'add', realpathSync(process.argv[2])], { timeout: 240000 })
  }
  const free = createServer()
  free.listen(0, '127.0.0.1')
  await once(free, 'listening')
  const { port } = free.address()
  await new Promise((done) => free.close(done))
  host = fixture.start(
    [
      '--profile',
      'web',
      '--patch',
      overlay(fixture, { browserOnly: true }),
      '--no-open',
      '--port',
      String(port),
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  for (const stream of [host.stdout, host.stderr]) stream.on('data', (d) => (logs += String(d)))
  const url = await waitFor(
    () => logs.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=\S+/)?.[0],
    'missing isolated DSH',
  )
  assert.equal(new URL(url).port, String(port))
  browser = await chromium.launch()
  page = await browser.newPage({
    locale: 'en-US',
    viewport: { width: 1460, height: 890 },
    reducedMotion: 'reduce',
  })
  page.on('pageerror', (e) => pageErrors.push(e.message.slice(0, 150)))
  page.setDefaultTimeout(9500)
  await page.goto(url)
  await page.waitForFunction(() => typeof globalThis.testKnowledge === 'function')
  const notice = page
    .getByRole('dialog')
    .filter({ hasText: 'Preview Notice' })
    .getByRole('button', { name: 'Continue' })
  await notice.waitFor({ timeout: prepared ? 800 : 4500 }).catch(() => {})
  if (await notice.isVisible()) await notice.click()
  await page.addLocatorHandler(notice, async (btn) => btn.click())
  await page.addLocatorHandler(
    page.getByRole('dialog').getByRole('button', { name: 'Sign in', exact: true }).first(),
    async () => page.keyboard.press('Escape'),
  )
}

async function verify() {
  const name = '支付服务 ' + Date.now()
  const { id: libraryId } = await call('library.create', { name })
  const add = (title, text) => call('doc.add', { libraryId, title, text })
  const a = await add(
    '支付规范',
    '支付网关依赖风控服务。风控服务使用 Redis。支付网关的默认端口为 8443。支付网关调用订单服务。',
  )
  await add(
    '部署手册',
    '支付网关的默认端口为 9443。支付网关依赖风控服务。支付网关部署在 Kubernetes。订单服务使用 MySQL。',
  )
  await add(
    '资金结算',
    '结算服务调用支付网关。结算服务使用 Kafka。结算服务依赖账本服务。账本服务使用 MySQL。',
  )
  const graph = () => call('concept.graph', { libraryId })
  const data = await waitFor(async () => {
    const g = await graph()
    return g.documents === 3 ? g : null
  }, 'local indexing')
  assert.equal((await call('library.info', { libraryId })).pages, 0)
  assert.equal(data.conflicts, 2)
  assert.equal(data.progress.percent, 100)
  assert.equal((await call('concept.progress', { libraryId, sourceId: 'manual' })).documents, 3)
  await click('知识库')
  await button('查看知识图谱').waitFor()
  if (!(await page.locator('.k-switch').innerText()).includes(name)) {
    await click('切换知识库')
    await click(name)
  }
  await click('查看知识图谱')
  const gateway = button('查看节点 支付网关')
  await gateway.waitFor()
  await shot('entities')
  await page.keyboard.press('Tab')
  await gateway.focus()
  await page.getByRole('tooltip').filter({ hasText: '查看节点 支付网关' }).waitFor()
  await page.keyboard.press('Enter')
  await button('询问概念 支付网关').waitFor()
  await click('放大图谱')
  await page.locator('.kr-controls').getByText('120%').waitFor()
  await click('适应画布')
  const before = await gateway.boundingBox()
  const x = before.x + before.width / 2,
    y = before.y + before.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 25, y + 18, { steps: 6 })
  await page.mouse.up()
  await waitFor(async () => Math.abs((await gateway.boundingBox()).x - before.x) > 12, 'dragging a vertex')
  await click('适应画布')
  await click('以 支付网关 为中心查看关联')
  await click('扩展到两跳关联')
  await click('返回完整图谱')
  const edge = button('查看关系证据 支付网关 · 依赖 · 风控服务')
  await edge.focus()
  await page.keyboard.press('Enter')
  await page.locator('.kr-quote').first().waitFor()
  await shot('evidence')
  await page.locator('.kr-quote').first().click()
  await page.locator('.k-original mark').filter({ hasText: '支付网关依赖风控服务' }).first().waitFor()
  await click('关闭详情')
  await gateway.click()
  await click('询问概念 支付网关')
  await page.getByRole('dialog').filter({ hasText: '询问知识库' }).waitFor()
  await click('关闭窗口')
  await click('只看待核对的冲突')
  const conflict = button('查看关系证据 支付网关 · 端口 · 9443')
  await conflict.focus()
  await page.keyboard.press('Enter')
  await button('对照另一条关系 端口 · 8443').waitFor()
  await shot('conflict')
  await click('忽略此关系')
  await waitFor(async () => !(await graph()).conflicts, 'conflict resolution')
  await click('显示全部关系')
  await click('关系显示选项')
  await page.getByRole('menuitem', { name: '包含已忽略' }).click()
  await conflict.focus()
  await page.keyboard.press('Enter')
  await click('撤销对此关系的处理')
  await waitFor(async () => (await graph()).conflicts === 2, 'restore decision')
  await click('查看文档关系')
  await button('查看节点 支付规范').click()
  await button('打开资料 支付规范').waitFor()
  await page.locator('.kr-coverage').filter({ hasText: '已分析全部可读正文' }).waitFor()
  const similar = page.locator('[data-relation^="similar:"]').first()
  await similar.focus()
  await page.keyboard.press('Enter')
  await page.locator('.kr-info').getByText('共同概念').waitFor()
  assert.equal(await page.locator('.kr-info .kr-quote').count(), 2)
  await shot('documents')
  await click('查看来源关系')
  await button('查看节点 手动添加').click()
  await button('查看同一来源收录的资料').waitFor()
  await shot('sources')
  await click('查看实体关系')
  await gateway.waitFor()
  await add('增量变更', '支付网关调用审计服务。')
  await button('查看节点 审计服务').waitFor({ timeout: 15000 })
  await page.getByText('新增 1 份资料，图谱已更新').waitFor()
  await page.getByRole('textbox', { name: '搜索概念或关系' }).fill('审计服务')
  await waitFor(async () => (await page.locator('.kr-point').count()) === 2, 'query')
  await click('清除搜索词')
  await button('查看节点 风控服务').waitFor()
  await click('全屏查看图谱')
  await click('退出专注模式')
  const doc = await call('item.get', { libraryId, id: a.id })
  const draft = await call('draft.create', {
    libraryId,
    title: '网关主题',
    body: doc.text,
    refs: [{ doc: doc.id, sourceRev: doc.revision, quote: '支付网关依赖风控服务。' }],
  })
  await call('draft.decide', { libraryId, id: draft.id, expectedRevision: 1, state: 'approved' })
  await click('查看来源关系')
  await button('查看节点 网关主题').waitFor()
  const fileQuery = page.getByRole('textbox', { name: '查找文档或来源' })
  await fileQuery.fill('不会命中的资料')
  await page.getByText('没有匹配的关系').waitFor()
  await fileQuery.fill('网关主题')
  await button('查看节点 网关主题').waitFor()
  await click('图谱高级视图')
  await page.getByRole('menuitem', { name: '知识主题关系' }).click()
  await button('网关主题').waitFor()
  await click('查看实体关系')
  await page.setViewportSize({ width: 390, height: 813 })
  await gateway.waitFor()
  await delay(400)
  await shot('mobile')
  assert(await page.locator('.kr-shell').evaluate((el) => el.scrollWidth <= el.clientWidth + 2))
  assert.deepEqual(
    await page
      .locator('.kr-shell :is(button,[role=button]),.kr-tabs button')
      .evaluateAll((els) =>
        els
          .filter((el) => !el.getAttribute('data-tip') || !el.getAttribute('aria-label'))
          .map((el) => el.innerText),
      ),
    [],
  )
  assert.deepEqual(pageErrors, [])
  console.log(
    'DSH graph OK · 0 topics, evidence, keyboard, drag, zoom, conflicts, provenance, similarity, incremental update, compact layout',
  )
}
try {
  await load()
  await verify()
} catch (error) {
  if (page && !page.isClosed()) {
    await shot('failure')
    console.error((await page.locator('body').innerText()).slice(-620), pageErrors)
  }
  throw error
} finally {
  await browser?.close()
  if (host && host.exitCode === null && host.signalCode === null) {
    const exit = once(host, 'exit')
    host.kill('SIGTERM')
    const timer = setTimeout(() => host.kill('SIGKILL'), 11000)
    await exit.finally(() => clearTimeout(timer))
  }
  if (!prepared) rmSync(fixture.root, { recursive: true, force: true })
}
