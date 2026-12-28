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
let host, browser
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
  const page = await browser.newPage({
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
  await click('新建目录')
  await set('目录名称', '工程规范')
  await click('保存目录')
  await click('手动添加一份原始资料')
  await set('标题', '部署指南')
  await set('正文', '灰度发布分三批进行。每批至少观察 20 分钟。')
  await click('保存到原始资料')
  await click('关闭详情')
  await click('查看知识主题')
  await page.getByText(/开启自动整理后/).waitFor()
  await check('first-page')
  await click('按知识源设置自动整理和发布')
  await btn('查看知识主题').waitFor()
  await click('查看知识主题')
  await click('选择原文，整理为知识主题')
  await click('部署指南')
  await page.getByText(/选中下方要保留的文字/).waitFor()
  await click('创建附有原文证据的知识主题草稿')
  await click('提交到待审核列表')
  await click('核对引用和修改内容')
  await check('review')
  await click('采纳并发布到知识库')
  await click('设置目录、标签和摘要')
  await click('选择归属目录')
  await click('工程规范')
  await set('手动标签，用逗号分隔', '发布，运维')
  await click('保存整理信息')
  await click('查看标签管理')
  await click('固定到导航')
  await click('查看目录 工程规范')
  await click('筛选标签与关系')
  await click('切换标签 发布')
  await click('应用筛选')
  await click('保存当前筛选为集合')
  await set('保存智能集合', '发布检查')
  await click('保存')
  await click('查看集合 发布检查')
  await click('打开「部署指南」')
  await page.getByText('引用原文', { exact: true }).waitFor()
  await check('library')
  await click('查看知识主题')
  await click('新建知识或添加资料')
  await page.getByRole('menuitem', { name: '新建知识主题', exact: true }).click()
  await set('标题', '研发约定')
  await set('正文', '交付前请根据部署指南核对批次。')
  await click('添加同库知识主题关系')
  await click('部署指南')
  await click('提交到待审核列表')
  await click('核对引用和修改内容')
  await click('采纳并发布到知识库')
  await click('查看知识图谱')
  await click('图谱高级视图')
  await page.getByRole('menuitem', { name: '知识主题关系', exact: true }).click()
  await btn('研发约定').waitFor()
  await check('graph')
  await click('全库检索 · ⌘ K / Ctrl K')
  await set('搜索整个知识库', '灰度发布')
  await click('查看 部署指南')
  await click('关闭详情')
  await set('询问知识库', '灰度发布')
  await click('询问当前知识库')
  await btn('回看证据版本').first().waitFor()
  await click('保存为待审核草稿')
  await click('提交到待审核列表')
  await click('核对引用和修改内容')
  await click('驳回此草稿')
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
  await click('检查来源范围与可读资料')
  await page
    .locator('.sync-preview')
    .getByText(/不支持的格式/)
    .waitFor()
  await click('保存来源并立即同步')
  await page.locator('.sync-source tbody tr').filter({ hasText: '提取失败' }).first().waitFor()
  await click('查看知识源详情 发布文档')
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
  await page.getByText('语义检索与图谱索引', { exact: true }).waitFor()
  await click('查看知识主题')
  await page.setViewportSize({ width: 640, height: 660 })
  await btn('打开知识库导航').waitFor()
  await page.keyboard.press('Tab')
  await btn('打开知识库导航').focus()
  await page.getByRole('tooltip').filter({ hasText: '打开知识库导航' }).waitFor()
  await click('打开知识库导航')
  await check('drawer')
  await click('查看目录 工程规范')
  await click('打开「部署指南」')
  await check('narrow')
  assert.deepEqual(errors, [])
  console.log(
    'Panel OK · library, document, review, tags, folders, collection, graph, retrieval, sources, settings, keyboard, drawer',
  )
} finally {
  await browser?.close()
  if (host && host.exitCode === null) {
    const exit = once(host, 'exit')
    host.kill('SIGTERM')
    await exit
  }
  if (!prepared) rmSync(fixture.root, { recursive: true, force: true })
}
