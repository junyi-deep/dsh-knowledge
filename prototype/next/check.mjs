// Offline browser regression for the proposed flows. Run from the repository root.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
const browser = await chromium.launch()
const url = new URL('./index.html', import.meta.url).href
const errors = []
const dir = '.cache/knowledge-review'
mkdirSync(dir, { recursive: true })
const page = await browser.newPage({ viewport: { width: 1230, height: 808 }, reducedMotion: 'reduce' })
page.setDefaultTimeout(3200)
page.on('pageerror', (e) => errors.push(e.message))
page.on('request', (req) => {
  if (/^https?:/.test(req.url())) errors.push('Network request ' + req.url())
})
page.on('console', (msg) => {
  if (msg.type() === 'error') console.log(msg.text().slice(0, 140))
})
const btn = (name) => page.getByRole('button', { name, exact: true })
const read = async (string) =>
  page.locator('main:visible').getByText(string, { exact: false }).first().waitFor()
const set = async (name, v) => page.getByRole('textbox', { name, exact: true }).fill(v)
const go = async (name) => btn(name).click()
async function size(width, height = 760) {
  await page.setViewportSize({ width, height })
}
async function snap(name) {
  await page.mouse.move(4, 4)
  await page.waitForTimeout(260)
  const bad = await page.evaluate(
    () =>
      [...document.querySelectorAll('button:has(svg)')].filter(
        (b) => !b.hasAttribute('aria-label') || !b.dataset.tip,
      ).length,
  )
  assert.equal(bad, 0)
  const overflow = await page.evaluate(() =>
    [
      ...document.querySelectorAll(
        '.app:not([hidden]) :is(header,main,.wrap,.grid,.gridrow,.composer,.row,.sessionbox,.item,.preview,.tools)',
      ),
    ]
      .filter((el) => el.scrollWidth > el.clientWidth + 2)
      .map((el) => [el.className, el.scrollWidth - el.clientWidth]),
  )
  if (overflow.length) errors.push([name, overflow])
  await page.screenshot({ path: dir + '/' + name + '.png' })
}
const narrow = async (name) => {
  await size(375, 720)
  await snap(name + '-375')
  await size(320, 640)
  await snap(name + '-320')
  await size(1230, 808)
}
try {
  const fixture = await browser.newPage()
  await fixture.setContent(
    '<style>div{break-after:page}</style><div>First page</div><div>Release code LYRA731</div>',
  )
  const buffer = await fixture.pdf()
  await fixture.close()
  await page.goto(url)
  await read('想问哪份资料')
  await snap('start')
  await narrow('start')
  await btn('添加文件并带到当前会话').hover()
  await page
    .getByRole('tooltip')
    .getByText('添加文件并带到当前会话')
    .or(page.getByRole('tooltip', { name: '添加文件并带到当前会话' }))
    .first()
    .waitFor()
  await go('添加文件并带到当前会话')
  await snap('add')
  await page
    .locator('.app:not([hidden]) input[type=file]')
    .setInputFiles({ name: 'test.pdf', mimeType: 'application/pdf', buffer })
  await read('仅此文档可用')
  await set('提问', 'LYRA731')
  await go('查找答案并显示出处')
  await read('第 2 页')
  await go('定位原文 test.pdf 第 2 页')
  await read('命中位置')
  await go('返回上一级')
  await set('提问', 'unique_ptr')
  await go('查找答案并显示出处')
  await read('没有找到匹配的原文')
  await go('撤销当前会话的原文访问')
  await read('想问哪份资料')
  await go('只在本次会话使用 现代 C++ 实践.pdf')
  await go('试问 智能指针应该怎么选？')
  await read('第 86 页')
  await snap('answer')
  await narrow('answer')
  await go('查看全部资料')
  await snap('library')
  await narrow('library')
  await set('搜索资料', 'weak_ptr')
  assert.equal(await page.locator('.app:not([hidden]) .filescroll .gridrow').count(), 1)
  await go('打开 现代 C++ 实践.pdf')
  await read('第 86 页 · 命中位置')
  await go('查看知识页')
  await read('资料已可用')
  await go('查看整理与发布')
  await page.getByLabel('适用来源').selectOption('团队文档')
  await page.getByText('自动发布', { exact: true }).first().click()
  await page.getByRole('checkbox', { name: /同时整理已有/ }).check()
  await page.getByRole('checkbox', { name: /确认模拟自动发布/ }).check()
  await page.locator('main:visible').evaluate((n) => (n.scrollTop = 0))
  await snap('publish')
  await narrow('publish')
  await go('确认影响范围并保存演示策略')
  await read('已发布 2')
  await read('待审核 1')
  await snap('result')
  await go('仅撤回本次演示新建的知识页和草稿，保留策略与原文')
  await go('查看知识页')
  await read('资料已可用')
  await go('查看来源 团队文档')
  await go('更改此来源的发布策略')
  await page.getByRole('checkbox', { name: /同时整理已有/ }).check()
  await page.getByRole('checkbox', { name: /确认模拟自动发布/ }).check()
  await go('确认影响范围并保存演示策略')
  await go('查看草稿 旧项目的灰度间隔')
  await read('请核对生效时间')
  await go('搁置草稿原文仍可检索')
  await go('查看知识图谱')
  await read('引用依据')
  await snap('graph')
  await narrow('graph')
  await go('查看待处理')
  await go('查看失败原因 课程手记扫描件.pdf')
  await go('模拟替换为带文字层的 PDF 并重新提取')
  await read('补充练习')
  await go('切换知识库或体验空库')
  await go('切换到个人资料')
  await read('第一份文档')
  await go('打开添加资料页面')
  await read('本次预览')
  await go('试用示例 PDF')
  await read('已加入本库')
  await go('试问 接口超时能重试几次？')
  await read('第 42 页')
  await go('查看整理与发布')
  await page.getByText('整理后审核', { exact: true }).first().click()
  await page.getByRole('checkbox', { name: /同时整理已有/ }).check()
  await page.getByRole('checkbox', { name: /确认模拟自动整理/ }).check()
  await go('确认影响范围并保存演示策略')
  await read('待审核 1')
  await go('查看草稿 接口重试次数与间隔')
  await go('核实证据并模拟采纳发布')
  await read('已发布')
  await go('查看全部资料')
  await go('切换浅色与深色')
  await snap('dark')
  await page.reload()
  await read('想问哪份资料')
  await go('查看全部资料')
  await read('6 份可检索')
  await page.keyboard.press('Tab')
  await btn('打开添加资料页面').focus()
  await page.getByRole('tooltip', { name: '打开添加资料页面' }).waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'PASS · direct session PDF → cited page, scope, revoke, search, review, conflict, graph, repair, empty library, reset, keyboard, mobile and offline',
  )
} catch (e) {
  console.log('Check failed', errors, (await page.locator('main:visible').innerText()).slice(0, 280))
  throw e
} finally {
  await browser.close()
}
