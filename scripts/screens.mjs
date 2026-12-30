import { chromium } from 'playwright'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

const directory = process.env.DSH_TEST_SCREENSHOTS || '.cache/demo-screens'
mkdirSync(directory, { recursive: true })
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1180, height: 720 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(5000)
  const btn = (name) => page.getByRole('button', { name, exact: true })
  async function shot(name) {
    await page.mouse.move(2, 2)
    await page.getByRole('tooltip').waitFor({ state: 'hidden' })
    await page.screenshot({ path: join(directory, 'demo-' + name + '.png') })
  }
  await page.goto(new URL('../prototype/index.html', import.meta.url).href)
  await btn('配置会话知识库').waitFor()
  await shot('library')
  await btn('配置会话知识库').click()
  await page.getByRole('tab', { name: '知识源' }).click()
  await page.getByRole('checkbox', { name: /课程讲义/ }).check()
  await shot('sources')
  await btn('保存选择').click()
  await btn('同步分析标签').click()
  await btn('选择 向量检索实践 的标签 技术文档').click()
  await shot('tags')
  await btn('采纳选中标签').click()
  await page.setViewportSize({ width: 390, height: 710 })
  await btn('阅读 向量检索实践').click()
  await shot('mobile')
} finally {
  await browser.close()
}
