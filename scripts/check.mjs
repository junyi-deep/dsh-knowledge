import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const browser = await chromium.launch()
const errors = []
try {
  for (const [width, height, touch] of [
    [1240, 810, false],
    [390, 730, true],
    [320, 580, true],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height },
      hasTouch: touch,
      isMobile: touch,
      reducedMotion: 'reduce',
    })
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(5000)
    await page.goto(new URL('../prototype/index.html', import.meta.url).href)
    const btn = (name) => page.getByRole('button', { name, exact: true })
    const activate = async (name) => (touch ? btn(name).tap() : btn(name).click())
    const check = async () => {
      assert.deepEqual(
        await page.evaluate(() =>
          [...document.querySelectorAll('button,[role="tab"],[role="menuitem"]')]
            .filter((b) => b.querySelector('svg') && (!b.dataset.tip || !b.getAttribute('aria-label')))
            .map((b) => b.outerHTML),
        ),
        [],
      )
      assert(
        await page.evaluate(() =>
          [...document.querySelectorAll('body,.demo,header,[role="dialog"]')].every(
            (b) => b.scrollWidth <= b.clientWidth + 1,
          ),
        ),
        String(width),
      )
    }
    await btn('切换知识库').waitFor()
    await check()
    if (!touch) {
      const tip = page.getByRole('tooltip')
      const trigger = btn('导出当前示例库的离线快照')
      await trigger.hover()
      await tip.waitFor()
      assert.match(await tip.innerText(), /离线快照/)
      await page.mouse.move(1, 1)
      await tip.waitFor({ state: 'hidden' })
      await page.keyboard.press('Tab')
      await trigger.focus()
      await tip.waitFor()
      const box = await tip.boundingBox()
      assert(box.x >= 0 && box.y >= 0 && box.x + box.width <= width)
      await page.keyboard.press('Escape')
    }
    await activate('配置会话知识库')
    await page.getByRole('checkbox', { name: '个人知识库', exact: true }).waitFor()
    await check()
    await activate('展开「个人知识库」的来源')
    await page.getByRole('checkbox', { name: '课程讲义 · 个人知识库', exact: true }).waitFor()
    await check()
    await activate('更多选择')
    await activate('精确选择资料')
    await page.getByRole('checkbox', { name: /LLM Wiki/ }).waitFor()
    await check()
    await activate('配置会话知识库')
    await page.getByRole('dialog', { name: '会话知识库' }).waitFor({ state: 'hidden' })
    await activate('同步分析标签')
    await btn('选中此页的所有建议').waitFor()
    await check()
    await activate('放弃已选标签')
    await page.close()
  }
  assert.deepEqual(errors, [])
  console.log('离线原型在桌面、触屏和窄屏上的布局、悬停和键盘提示通过')
} finally {
  await browser.close()
}
