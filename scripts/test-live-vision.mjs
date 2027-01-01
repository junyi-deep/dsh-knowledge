// node scripts/test-live-vision.mjs /path/to/dsh-knowledge.tgz
// All model calls, attachment writes and browser interactions run in a disposable local DSH.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import { isolated } from './dsh-isolated.mjs'
import { name, overlay } from './dsh-probe.mjs'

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
  await page.screenshot({ path: join(folder, 'vision-' + name + '.png') })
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
  host = fixture.start(['--profile', 'web', '--patch', visionProbe(), '--no-open', '--port', String(port)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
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
  const accept = async () => {
    // Some DSH profiles dismiss a duplicate preview notice during startup.
    try {
      await notice.click({ timeout: 6000 })
    } catch (error) {
      if (await notice.isVisible()) throw error
    }
  }
  if (await notice.isVisible()) await accept()
  await page.addLocatorHandler(notice, accept)
  await page.addLocatorHandler(
    page.getByRole('dialog').getByRole('button', { name: 'Sign in', exact: true }).first(),
    async () => page.keyboard.press('Escape'),
  )
}

// Executed only by the isolated host. No credentials, HTTP model server or real documents.
function adapter(ctx) {
  const provider = 'synthetic-vision'
  const models = [
    { provider, id: 'text-only', name: 'Text only', inputModalities: ['text'] },
    { provider, id: 'diagram', name: 'Diagram', inputModalities: ['text', 'image'] },
  ]
  ctx.llm.registerAdapter([provider], {
    providerInfo: (id) => ({ id, name: 'Synthetic' }),
    providerRetryPolicy: () => undefined,
    listModels: async () => models,
    resolveModel: async (_, id) => models.find((m) => m.id === id),
    async prepareCall(provider, id) {
      return { model: await this.resolveModel(provider, id), stream: (options) => this.stream(options) }
    },
    async *stream({ messages, model, signal }) {
      signal.throwIfAborted()
      if (model !== 'diagram' || messages.length !== 1 || messages[0].role !== 'user')
        throw Error('Unexpected call')
      const [prompt, picture, ...rest] = messages[0].content
      if (rest.length || prompt.type !== 'text' || !prompt.text.includes('JSON') || picture.type !== 'image')
        throw Error('Missing multimodal input')
      const { data, ref } = await ctx.attachments.readImage(picture.attachment, signal)
      if (
        data.length !== ref.bytes ||
        data.length < 300 ||
        ref.mediaType !== 'image/jpeg' ||
        Buffer.from(data).readUInt16BE() !== 0xffd8 ||
        ref.width !== 640 ||
        ref.height !== 320
      )
        throw Error('Invalid JPEG attachment')
      console.log('TEST_VISION_JPEG ' + data.length)
      const text = JSON.stringify({
        text: 'Orbit-7392',
        description: '星轨网关依赖星轨仓库。',
        uncertain: '幽灵网关依赖幽灵服务。',
      })
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  })
}
function visionProbe() {
  const patch = overlay(fixture, { browserOnly: true })
  writeFileSync(
    join(fixture.root, 'observer', 'index.mjs'),
    'export const name=' +
      JSON.stringify(name) +
      '; export const inject=["llm","attachments"]; export const apply=' +
      adapter.toString(),
  )
  return patch
}

async function verify() {
  const diagram = await browser.newPage({ viewport: { width: 640, height: 320 } })
  await diagram.setContent(
    '<body style="padding:48px;background:#eef5ff;color:#023;font:30px sans-serif">Orbit-7392<p>星轨网关 → 星轨仓库</p></body>',
  )
  const buffer = await diagram.screenshot()
  await diagram.close()
  const lib = '图像证据' + (prepared ? ' ' + String(Date.now()).slice(-4) : '')
  const { id: libraryId } = await call('library.create', { name: lib })
  const status = () => call('media.status', { libraryId, sourceId: 'manual' })
  assert.equal((await status()).config.vision, 'off')
  await click('知识库')
  await button('查看知识图谱').waitFor()
  if (!(await page.locator('.k-switch').innerText()).includes(lib)) {
    await click('切换知识库')
    await click(lib)
  }
  await click('知识库设置')
  await click('查看手动资料与图片')
  const range = button('图片解析范围')
  const model = button('选择 DSH 视觉模型')
  const item = (name) => page.getByRole('menuitem', { name, exact: true })
  const option = '图片和扫描页'
  await range.hover()
  await page.getByRole('tooltip').filter({ hasText: '图片解析范围' }).waitFor()
  await range.press('Enter')
  await item('不使用视觉模型').waitFor()
  await item('图片、扫描页和 PDF 插图页').waitFor()
  await shot('range-menu')
  await page.keyboard.press('Escape')
  await item(option).waitFor({ state: 'hidden' })
  assert.equal(await model.count(), 0)
  await range.press('Enter')
  await item(option).press('Enter')
  await model.waitFor()
  assert.equal(await page.getByRole('checkbox', { name: /授权当前来源/ }).count(), 0)
  assert((await range.innerText()).includes(option))
  await page.getByText('正在读取模型…').waitFor({ state: 'hidden' })
  const diagramModel = (await call('media.models', { libraryId })).items.find(
    (item) => item.provider === 'synthetic-vision' && item.model === 'diagram',
  )
  assert(diagramModel)
  const modelName = diagramModel.label + ' / ' + diagramModel.model
  await model.click()
  const choice = item(modelName)
  await choice.waitFor()
  assert.equal(await choice.getAttribute('data-tip'), modelName)
  assert.equal(await page.getByRole('menuitem', { name: /text-only|Text only/ }).count(), 0)
  await shot('model-menu')
  await choice.click()
  await choice.waitFor({ state: 'hidden' })
  assert.match(await model.innerText(), /diagram/i)
  await page.getByRole('checkbox', { name: /在本机自动识别/ }).uncheck()
  await shot('consent')
  await click('应用此来源的识别与图片设置')
  await page.getByText('请先选择模型并确认图片授权').first().waitFor()
  assert.equal((await status()).config.vision, 'off')
  await page.getByRole('checkbox', { name: /授权当前来源/ }).check()
  await click('应用此来源的识别与图片设置')
  await page.locator('.k-proc-policy summary').filter({ hasText: 'diagram' }).waitFor()
  const { config } = await status()
  assert.equal(config.vision, 'missing')
  assert.equal(config.model, 'diagram')
  assert.equal(config.autoVision, false)
  await shot('settings')
  console.log('01 OK · model filtering, explicit source consent and saved policy')
  await click('查看全部资料')
  await click('添加资料')
  const file = '星轨架构.png'
  await page
    .locator('input[aria-label="选择本地文档"]')
    .setInputFiles({ name: file, mimeType: 'image/png', buffer })
  assert.equal((await status()).config.ocr, false)
  const toggle = '检查此资料的提取质量与图片处理任务'
  await button('查看已添加的资料').or(button(toggle)).first().waitFor()
  if (await button('查看已添加的资料').isVisible()) await click('查看已添加的资料')
  await click(toggle)
  const before = await status()
  assert.equal(before.usage, 0)
  assert.equal(before.docs, 1)
  assert.doesNotMatch(logs, /TEST_VISION_JPEG/)
  await page.getByRole('button', { name: /^图片解析 · 星轨架构/ }).click()
  await page.locator('.k-toast').waitFor({ state: 'hidden' })
  await shot('confirm')
  await click('确认图片解析')
  const done = await waitFor(async () => {
    const s = await status()
    assert.equal(s.failed, 0, s.items[0]?.message)
    return !s.active && s.vision === 1 ? s : null
  }, 'Vision job did not finish')
  assert.equal(done.usage, 1)
  assert.equal(logs.match(/TEST_VISION_JPEG \d+/g)?.length, 1)
  console.log('02 OK · explicit image dispatch, DSH attachment and multimodal stream')
  const doc = done.items[0]
  assert.notEqual(doc.revision, before.items[0].revision)
  const detail = await call('item.get', { libraryId, id: doc.id })
  assert.deepEqual(
    detail.segments.map((p) => p.location),
    ['图片 1 · 模型转写', '图片 1 · 视觉解析', '图片 1 · 待核对'],
  )
  await button('针对本文提问').waitFor()
  await page.locator('.k-original').filter({ hasText: 'Orbit-7392' }).first().waitFor()
  await click('下一段原文')
  const preview = page.getByRole('img', { name: '图片 1 · 视觉解析 原图预览' })
  await preview.waitFor()
  await preview.evaluate((el) => el.decode())
  assert.deepEqual(await preview.evaluate((el) => [el.naturalWidth, el.naturalHeight]), [640, 320])
  await shot('preview')
  await click('知识搜索 · ⌘ K / Ctrl K')
  await page.getByRole('textbox', { name: '搜索知识', exact: true }).fill('星轨仓库')
  await click('提交知识搜索')
  await page.locator('.k-main .k-hits .k-result').filter({ hasText: file }).first().click()
  await page.locator('.k-original mark').filter({ hasText: '星轨仓库' }).first().waitFor()
  await preview.waitFor()
  const graph = await waitFor(async () => {
    const g = await call('concept.graph', { libraryId })
    return g.documents === 1 ? g : null
  }, 'Image concept graph')
  assert.match(JSON.stringify(graph), /星轨仓库/)
  assert.doesNotMatch(JSON.stringify(graph), /幽灵服务/)
  await click('关闭详情')
  await click('查看知识图谱')
  await button('查看关系证据 星轨网关 · 依赖 · 星轨仓库').focus()
  await page.keyboard.press('Enter')
  await page.locator('.kr-quotes h4').filter({ hasText: '图像依据' }).first().waitFor()
  await shot('graph')
  await click('定位原文 星轨架构.png · 图片 1 · 视觉解析')
  await page.locator('.k-original mark').filter({ hasText: '星轨网关依赖星轨仓库' }).first().waitFor()
  await preview.waitFor()
  await shot('citation')
  assert.deepEqual(pageErrors, [])
  console.log(
    '03 OK · versioned segments, JPEG preview, search and graph citations, uncertainty excluded from claims',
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
