// Browser acceptance against the actual installed DSH panel, without test plugins.
import { chromium } from 'playwright'
import { isolated } from './dsh-isolated.mjs'
import { rmSync, realpathSync, mkdirSync } from 'node:fs'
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
  await btn('Continue')
    .waitFor({ timeout: 5000 })
    .catch(() => {})
  if (await btn('Continue').isVisible()) await click('Continue')
  await btn('Sign in')
    .waitFor({ timeout: 2600 })
    .catch(() => {})
  if (await btn('Sign in').isVisible()) await page.keyboard.press('Escape')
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
  await click('创建附有原文证据的知识页草稿')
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
  await click('查看知识页')
  await click('新建知识或添加资料')
  await page.getByRole('menuitem', { name: '新建知识页', exact: true }).click()
  await set('标题', '研发约定')
  await set('正文', '交付前请根据部署指南核对批次。')
  await click('添加同库知识页关系')
  await click('部署指南')
  await click('提交到待审核列表')
  await click('核对引用和修改内容')
  await click('采纳并发布到知识库')
  await click('查看知识图谱')
  await btn('研发约定').waitFor()
  await check('graph')
  await click('全库检索 · ⌘ K / Ctrl K')
  await set('搜索整个知识库', '灰度发布')
  await click('查看 部署指南')
  await click('关闭详情')
  await set('询问知识库', '灰度发布')
  await click('询问当前知识库')
  await btn('回看证据版本').waitFor()
  await click('保存为待审核草稿')
  await click('提交到待审核列表')
  await click('核对引用和修改内容')
  await click('驳回此草稿')
  await click('查看知识源')
  await click('查看定时任务')
  await check('sources')
  await click('查看运行记录')
  await click('查看Agent 接入')
  await click('查看CLI 与 MCP')
  await btn('为外部 Agent 创建 30 天的只读连接').waitFor()
  await click('知识库设置')
  await click('查看XERJ')
  await page.getByText('语义检索与图谱索引', { exact: true }).waitFor()
  await click('查看知识页')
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
