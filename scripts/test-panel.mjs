// Browser acceptance against the actual installed DSH panel, without test plugins.
import { chromium } from 'playwright'
import { isolated } from './dsh-isolated.mjs'
import { rmSync, realpathSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'

const prepared = process.argv[2] === '--installed'
const fixture = isolated(prepared ? process.argv[3] : undefined)
const server = createServer()
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const port = server.address().port
server.close()
let host, browser, page
const folder = process.env.DSH_TEST_SCREENSHOTS
if (folder) mkdirSync(folder, { recursive: true })
try {
  if (!prepared)
    fixture.run(['plugin', '--profile', 'web', 'add', realpathSync(process.argv[2])], { timeout: 240000 })
  host = fixture.start(['--profile', 'web', '--no-open', '--port', String(port)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let logs = ''
  for (const stream of [host.stdout, host.stderr])
    stream.on('data', (d) => {
      logs += d.toString()
    })
  let url
  for (let j = 0; j < 300; j++) {
    url = logs.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=\S+/)?.[0]
    if (url || host.exitCode !== null) break
    await delay(100)
  }
  assert(url)
  assert.equal(new URL(url).port, String(port))
  browser = await chromium.launch()
  page = await browser.newPage({
    locale: 'en-US',
    viewport: { width: 1450, height: 830 },
    reducedMotion: 'reduce',
  })
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  const btn = (name) => page.getByRole('button', { name, exact: true }).first()
  const click = (name) => btn(name).click()
  const set = (name, str) => page.getByRole('textbox', { name, exact: true }).last().fill(str)
  async function check(name) {
    await page.mouse.move(3, 3)
    await delay(300)
    const bad = await page
      .locator('.dsk-root :is(button,[role=menuitem]):visible')
      .evaluateAll((nodes) =>
        nodes
          .filter(
            (b) => b.querySelector('svg') && !(b.getAttribute('data-tip') && b.getAttribute('aria-label')),
          )
          .map((b) => b.innerText),
      )
    assert.deepEqual(bad, [])
    if (folder) await page.screenshot({ path: folder + '/' + name + '.png' })
  }
  await page.goto(url)
  await btn('知识库').waitFor()
  // These first-run overlays may arrive after the sidebar is already interactive.
  const notice = page
    .getByRole('dialog')
    .filter({ hasText: 'Preview Notice' })
    .getByRole('button', { name: 'Continue' })
  // On clean profiles wait for the initial notice so it cannot steal hover focus.
  await notice.waitFor({ timeout: 6500 }).catch(() => {})
  if (await notice.isVisible()) {
    await notice.click()
    // Do not let the fallback handler click a second time during the exit animation.
    await notice.waitFor({ state: 'hidden' })
  }
  await page.addLocatorHandler(notice, async (button) => button.click())
  const signIn = page.getByRole('dialog').getByRole('button', { name: 'Sign in', exact: true }).first()
  await page.addLocatorHandler(signIn, async () => page.keyboard.press('Escape'))
  await click('知识库')
  await btn('新建知识库').hover()
  await page.getByRole('tooltip').filter({ hasText: '新建知识库' }).waitFor()
  await click('新建知识库')
  await set('新建知识库', '产品手册')
  await click('创建')
  assert.equal(await btn('查看知识主题').count(), 0)
  assert.equal(await btn('新建目录').count(), 0)
  await click('手动添加一份原始资料')
  await set('标题', '部署指南')
  await set('正文', '灰度发布分三批进行。每批至少观察 20 分钟。星轨网关依赖星轨仓库。接口文档。 #灰度')
  await click('保存到原始资料')
  await click('整理标签和摘要')
  await btn('添加标签 技术文档').waitFor()
  await check('tags-edit')
  await click('添加标签 使用指南')
  await set('输入标签', '发布，运维')
  await click('保存标签和摘要')
  const docs = page.locator('.k-reader')
  await docs.getByText(/#使用指南/).waitFor()
  for (const text of ['#发布', '#运维']) assert((await docs.innerText()).includes(text))
  await click('同步分析')
  await click('选择 部署指南 的标签 技术文档')
  await check('tags-analyze')
  await click('放弃已选标签')
  assert(!(await docs.innerText()).includes('#技术文档'))
  await click('关闭详情')
  await click('查看标签管理')
  await click('同步分析')
  await set('搜索资料标题', '不会匹配')
  await page.getByText('没有匹配的可读资料', { exact: true }).waitFor()
  await set('搜索资料标题', '部署')
  await btn('选择 部署指南 的标签 技术文档').waitFor()
  await click('按最新资料重新分析并清空选项')
  await click('选择 部署指南 的标签 技术文档')
  await check('tags-confirm')
  await click('采纳选中标签')
  await btn('筛选 技术文档').waitFor()
  await click('固定到导航')
  await click('查看全部资料')
  await click('筛选标签')
  await click('切换标签 发布')
  await click('应用筛选')
  await click('保存当前筛选为集合')
  await set('保存智能集合', '发布检查')
  await click('保存')
  await click('查看集合 发布检查')
  await click('打开「部署指南」')
  await docs.getByText(/#技术文档/).waitFor()
  await check('library')
  await click('关闭详情')
  await click('查看知识图谱')
  await btn('查看文档关系').waitFor()
  await check('graph')
  await click('查看全部资料')
  await click('知识搜索 · ⌘ K / Ctrl K')
  await set('搜索知识', '灰度发布')
  await click('提交知识搜索')
  await page.locator('.k-main .k-hits .k-result').filter({ hasText: '部署指南' }).first().click()
  await page.locator('.k-original mark').filter({ hasText: '灰度发布' }).first().waitFor()
  await click('关闭详情')
  await click('询问当前知识库')
  await page.locator('.k-main').getByRole('button', { name: '回看证据版本' }).first().waitFor()
  assert.equal(await page.locator('.dsk-root [role=dialog]:visible').count(), 0)
  await click('回看证据版本')
  await docs
    .getByText(/观察 20 分钟/)
    .first()
    .waitFor()
  await click('关闭详情')
  await click('查看知识源')
  const source = join(fixture.cwd, '同步文件')
  mkdirSync(source, { recursive: true })
  const filename = 'DSH-验证-' + crypto.randomUUID().slice(0, 8) + '.pdf'
  const pdf = await browser.newPage()
  await pdf.setContent('<main style="margin:64px;font:28px system-ui">DSH Knowledge · Test document</main>')
  await pdf.pdf({ path: join(source, filename) })
  await pdf.close()
  writeFileSync(join(source, '空白.txt'), '')
  writeFileSync(join(source, '图片.bmp'), '')
  writeFileSync(join(source, '交付要求.md'), '检查发布批次')
  await click('新增知识源')
  await set('来源名称', '发布文档')
  await set('目录或文件绝对路径', source)
  const trust = page.getByRole('checkbox', { name: '同路径文本大幅改写时自动沿用原件' })
  assert.equal(await trust.isChecked(), true)
  await trust.uncheck()
  await page.getByText(/常规修订会自动同步/).waitFor()
  await trust.check()
  await page.getByText(/同名替换可能被记成原件的新版本/).waitFor()
  await click('检查来源范围与可读资料')
  await page
    .locator('.sync-preview')
    .getByText(/不支持的格式/)
    .waitFor()
  await click('保存来源并立即同步')
  await page.locator('.sync-source tbody tr').filter({ hasText: '提取失败' }).first().waitFor()
  await click('查看知识源详情 发布文档')
  await page.getByText('大幅改写也沿用原件', { exact: true }).waitFor()
  await btn('重新提取上次失败的文件').waitFor()
  await page.locator('.sync-files .sync-error').first().waitFor()
  assert.equal(await page.locator('.dsk-root [role=dialog]:visible').count(), 0)
  await delay(2200)
  await check('source-detail')
  await set('搜索同步文件', 'dsh-')
  await page.waitForFunction(() => document.querySelectorAll('.sync-files .sync-change').length === 1)
  const openName = '用系统应用打开 ' + filename
  await page.getByLabel('筛选文件状态').focus()
  await page.keyboard.press('Tab')
  assert(await btn(openName).evaluate((node) => node.matches(':focus-visible')))
  await page.getByRole('tooltip').filter({ hasText: filename }).waitFor()
  await page.keyboard.press('Shift+Tab')
  await btn(openName).hover()
  await page.getByRole('tooltip').filter({ hasText: filename }).waitFor()
  if (process.env.DSH_TEST_OPEN === '1') {
    await click(openName)
    await delay(1800)
    await page.waitForFunction(
      () => document.querySelector('.sync-files .sync-open')?.getAttribute('aria-disabled') !== 'true',
    )
    assert.deepEqual(await page.locator('.sync-files [role=alert]').allTextContents(), [])
    console.log('System open dispatched for', filename)
  }
  await page.locator('.sync-recent .sync-small').first().click()
  await page.getByLabel('筛选变更类型').selectOption('skipped')
  await page.locator('.sync-change').filter({ hasText: '图片.bmp' }).waitFor()
  await page.getByLabel('筛选变更类型').selectOption('')
  await page.locator('.sync-files .sync-error').first().waitFor()
  await check('run-detail')
  await click('返回上一级')
  await btn('重新提取上次失败的文件').waitFor()
  await click('返回上一级')
  await click('查看定时任务')
  await check('sources')
  await click('查看运行记录')
  await click('查看使用权限')
  await click('查看CLI 与 MCP')
  await btn('新建连接，默认只读，可选管理知识').waitFor()
  await click('知识库设置')
  await click('查看XERJ')
  await page.getByText('原文语义检索', { exact: true }).waitFor()
  await click('查看全部资料')
  await page.setViewportSize({ width: 640, height: 660 })
  await btn('打开知识库导航').waitFor()
  await page.keyboard.press('Tab')
  await btn('打开知识库导航').focus()
  await page.getByRole('tooltip').filter({ hasText: '打开知识库导航' }).waitFor()
  await click('打开知识库导航')
  await check('drawer')
  await click('查看全部资料')
  await click('打开「部署指南」')
  await check('narrow')
  await page.setViewportSize({ width: 390, height: 660 })
  await btn('同步分析').waitFor()
  assert(await docs.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  const first = await btn('查看版本历史').boundingBox()
  const last = await btn('同步分析').boundingBox()
  assert(first && last && Math.abs(first.y - last.y) <= 2, '资料详情操作应集中在一行')
  await check('reader-mobile')
  await click('整理标签和摘要')
  await btn('移除标签 技术文档').waitFor()
  await check('tags-narrow')
  assert(await page.locator('.k-tag-dialog').evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
  await click('取消并放弃标签改动')
  assert.deepEqual(errors, [])
  console.log(
    'Panel OK · library, document, presets, tag suggestions, confirmation, collection, graph, retrieval, sources, settings, keyboard, drawer',
  )
} catch (err) {
  if (page && !page.isClosed()) {
    if (folder) await page.screenshot({ path: folder + '/panel-failure.png' })
    console.error((await page.locator('.dsk-root').allInnerTexts()).join(' ').slice(-530))
  }
  throw err
} finally {
  await browser?.close()
  if (host && host.exitCode === null) {
    const exit = once(host, 'exit')
    host.kill('SIGTERM')
    await exit
  }
  if (!prepared) rmSync(fixture.root, { recursive: true, force: true })
}
