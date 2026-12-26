import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const prototype = new URL('../prototype/index.html', import.meta.url)
const browser = await chromium.launch()
const errors = []

async function open(width, height, touch = false) {
  const page = await browser.newPage({
    viewport: { width, height },
    hasTouch: touch,
    isMobile: touch,
    reducedMotion: 'reduce',
  })
  page.setDefaultTimeout(5000)
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(prototype.href)
  const role = (type, name) => page.getByRole(type, { name, exact: true })
  const button = (name) => role('button', name)
  const input = (name) => role('textbox', name)
  const visible = (locator) => locator.waitFor({ state: 'visible' })
  const heading = (name) => visible(role('heading', name))
  const tip = async (text) => {
    const bubble = page.getByRole('tooltip').filter({ hasText: text })
    await visible(bubble)
    const { x, y, width: w, height: h } = await bubble.boundingBox()
    assert(x >= 0 && y >= 0 && x + w <= width && y + h <= height, text)
  }
  await heading('知识图谱')
  return { page, button, input, heading, tip }
}

try {
  const { page, button, input, heading, tip } = await open(1440, 900)
  const click = (name) => button(name).click()
  const hidden = (name) => button(name).waitFor({ state: 'hidden' })
  const nodes = page.locator('.drawing button')
  await heading('LLM Wiki')
  const total = await nodes.count()
  await button('RAG').hover()
  await tip('查看「RAG」的知识页与关联')
  await click('RAG')
  await heading('RAG')
  await click('查看选中知识页的一跳关联')
  await hidden('Obsidian')
  assert((await nodes.count()) < total)
  assert(await button('向量检索').isVisible())
  await click('查看当前范围的完整图谱')
  await page.keyboard.press('Control+k')
  await input('搜索知识').fill('Obsidian')
  await input('搜索知识').press('ArrowDown')
  await tip('定位到 Obsidian')
  await page.keyboard.press('Enter')
  await heading('Obsidian')

  await click('筛选标签与关系')
  await input('搜索标签').fill('大语言模型')
  await click('选择标签 LLM')
  await input('搜索标签').fill('维基')
  await click('选择标签 Wiki')
  await click('标签匹配方式设为全部满足')
  await click('应用筛选条件')
  await hidden('RAG')
  assert(await button('LLM Wiki').isVisible())
  await click('清除筛选')

  const question = 'LLM Wiki 和 RAG 怎么选？'
  await input('向知识库提问').fill(question)
  await input('向知识库提问').press('Enter')
  await heading('知识问答')
  await click('保存为待审核的知识页')
  await heading('审核新知识页')
  assert.equal(await input('知识页标题').inputValue(), question)
  assert.match(await input('修改草稿').inputValue(), /原文/)
  await click('采纳到当前演示知识库')
  await heading(question)
  assert.equal(await nodes.count(), total + 1)
  await click('撤销本次采纳')
  await heading('待审核的变更')
  assert(await button('审核变更 ' + question).isVisible())

  await click('添加文件或粘贴资料')
  await input('资料标题').fill('本地摘录')
  await input('资料正文').fill('资料需保留原始出处。')
  await click('生成资料摘录并进入待审核')
  assert.equal(await input('修改草稿').inputValue(), '资料需保留原始出处。')
  await click('稍后审核')
  await click('管理知识源与同步')
  await click('查看原始资料')
  await click('查看来源 本地摘录')
  await page.getByText('资料需保留原始出处。', { exact: true }).waitFor()

  const mobile = await open(390, 844, true)
  await mobile.button('展开侧栏').tap()
  await mobile.heading('知识导航')
  await mobile.button('查看全部知识').tap()
  await mobile.heading('全部知识')
  await mobile.button('查看知识页 LLM Wiki').tap()
  await mobile.heading('知识页预览')
  await mobile.button('关闭知识页预览').tap()
  await mobile.page.getByRole('dialog').waitFor({ state: 'hidden' })
  assert(await mobile.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.deepEqual(errors, [])
  console.log('图谱、搜索、组合标签、问答审核与撤销、资料、气泡、移动抽屉已通过。')
} finally {
  await browser.close()
}
