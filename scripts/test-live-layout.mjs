// Sole seam: isolated DSH main conversation and the knowledge panel opened from it.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { runSession } from './dsh-ui-test.mjs'

const calls = []
const entry = '配置当前会话的知识库'
const gear = '打开知识库设置'
const widths = [320, 390, 740, 1024, 1440]

async function fits(item, label) {
  await item.waitFor()
  const box = await item.evaluate((el) => {
    const { left, top, right, bottom } = el.getBoundingClientRect()
    return {
      left,
      top,
      right,
      bottom,
      width: innerWidth,
      height: innerHeight,
      overflow: el.scrollWidth - el.clientWidth,
    }
  })
  assert(
    box.left >= -1 &&
      box.top >= -1 &&
      box.right <= box.width + 1 &&
      box.bottom <= box.height + 1 &&
      box.overflow <= 1,
    label + JSON.stringify(box),
  )
}
await runSession(
  async function layout({ page, click, button, field, shot, until }) {
    const composer = page.locator('[data-composer-input=true]').first()
    await click(entry)
    await page.getByLabel('添加文件到本会话').setInputFiles(
      {
        name: '手册.md',
        mimeType: 'text/markdown',
        buffer: Buffer.from('# 规则\nSyntheticOrbit **LAYOUT867**'),
      },
      { timeout: 120000 },
    )
    await click('查看当前会话的读取范围')
    await page.getByText('1 份可用', { exact: true }).waitFor()
    await click('返回会话选择')
    await page.keyboard.press('Escape')
    await composer.fill('请查 SyntheticOrbit')
    await click('Send message')
    await page
      .getByText(/来自 手册.md .*〔资料/)
      .first()
      .waitFor({ timeout: 30000 })
    assert(calls.some((c) => c.results.some((t) => t.includes('LAYOUT867'))))
    await click('知识库')
    for (let n = 1; n <= 8; n++) {
      await click('切换知识库')
      await click('新建知识库')
      const name = '布局测试' + n
      await field('新建知识库').fill(name)
      await click('创建')
      await button('切换知识库').getByText(name).waitFor()
    }
    await page.getByText('Synthetic fixture', { exact: true }).first().click()
    const picker = page.getByRole('dialog', { name: '会话知识库', exact: true })
    const list = picker.getByRole('group', { name: '知识库与来源' })
    const boxes = list.getByRole('checkbox')
    await composer.fill('保留草稿')
    await composer.press('Home')
    await composer.press('ArrowRight')
    await click(entry)
    await boxes.nth(8).waitFor()
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme })
      await until(
        () => picker.evaluate((el, c) => getComputedStyle(el).colorScheme === c, colorScheme),
        '主题未生效',
      )
      for (const width of widths) {
        await page.setViewportSize({ width, height: 720 })
        await page.evaluate(
          () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        )
        await shot('picker-' + colorScheme + '-' + width)
        await fits(picker, '会话知识库')
        const [row, second] = await Promise.all([boxes.first().boundingBox(), boxes.nth(1).boundingBox()])
        const viewport = await list.boundingBox()
        assert(viewport.height <= (second.y - row.y) * 8 + 1 && viewport.height >= second.y - row.y)
        await boxes.nth(8).scrollIntoViewIfNeeded()
        assert(await list.evaluate((el) => el.scrollTop > 0))
        await fits(boxes.nth(8), '第 9 行')
        await fits(button(gear), '会话齿轮')
      }
    }
    await page.setViewportSize({ width: 320, height: 680 })
    await button('更多选择').hover()
    const tip = (name) => page.getByRole('tooltip').filter({ hasText: name })
    await fits(tip('更多选择'), '相邻气泡')
    await button(gear).hover()
    await fits(tip(gear), '设置气泡')
    await page.mouse.move(1, 1)
    await tip(gear).waitFor({ state: 'hidden' })
    await button('更多选择').press('Tab')
    await fits(tip(gear), '键盘气泡')
    assert(await button(gear).evaluate((el) => document.activeElement === el))
    await page.keyboard.press('Escape')
    await picker.waitFor({ state: 'hidden' })
    await until(() => composer.evaluate((el) => document.activeElement === el), '未还原输入焦点')
    assert.equal(await composer.innerText(), '保留草稿')
    assert.equal(await composer.evaluate(() => window.getSelection()?.focusOffset), 1)
    await click(entry)
    await click('查看本轮引用')
    const cite = '核对引用「手册.md」'
    await click(cite)
    const reader = page.getByRole('dialog', { name: '手册.md', exact: true })
    await reader
      .getByText(/LAYOUT867/)
      .first()
      .waitFor()
    await shot('reader')
    await fits(reader, '引用阅读器')
    await fits(button('复制带出处的引用'), '复制带出处的引用')
    assert.equal(await reader.evaluate((el) => getComputedStyle(el).colorScheme), 'dark')
    await page.keyboard.press('Escape')
    await reader.waitFor({ state: 'hidden' })
    const focused = (el) => el === document.activeElement
    await until(() => button(cite).evaluate(focused), '引用阅读器关闭后未回到出处')
    await page.keyboard.press('Escape')
    await picker.waitFor()
    await until(() => button('查看本轮引用').evaluate(focused), '引用列表关闭后未回到会话选择')
    await click(gear)
    await button('返回会话').waitFor()
    const panel = page.locator('.k-app:visible')
    await button('选标签').waitFor()
    for (const colorScheme of ['dark', 'light']) {
      await page.emulateMedia({ colorScheme })
      await until(
        () => panel.evaluate((el, c) => getComputedStyle(el).colorScheme === c, colorScheme),
        '主题未生效',
      )
      for (const width of widths) {
        // At desktop widths DSH reserves a sidebar. Measure the actual panel, then compensate.
        await page.setViewportSize({ width, height: 720 })
        const nav = button(width <= 740 ? '打开知识库导航' : '收起知识库导航')
        await nav.waitFor()
        await until(() => panel.evaluate((el) => el.clientWidth > 0), '等待面板')
        const sidebar = await panel.evaluate((el) => innerWidth - el.clientWidth)
        if (sidebar) await page.setViewportSize({ width: width + sidebar, height: 720 })
        await until(() => panel.evaluate((el, w) => el.clientWidth === w, width), '面板宽度错误 ' + width)
        await fits(panel, '知识库面板')
        await fits(panel.locator('.k-settings'), '会话设置')
        await fits(button('返回会话'), '返回会话')
        await fits(nav, '知识库导航')
        await shot('settings-' + colorScheme + '-' + width)
      }
    }
    await page.setViewportSize({ width: 320, height: 680 })
    // Wait for DSH to release the desktop sidebar before zooming the narrow panel.
    const toggle = button('打开知识库导航')
    await toggle.waitFor()
    await until(() => panel.evaluate((el) => el.clientWidth === 320), '缩放前面板未切换到 320 px')
    await fits(toggle, '缩放前知识库导航')
    // Pinch zoom changes the visual viewport independently of CSS reflow or DPR.
    const session = await page.context().newCDPSession(page)
    await session.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 })
    await until(() => page.evaluate(() => visualViewport.scale === 2), '200% 页面缩放未生效')
    assert(
      await toggle.evaluate((el) => {
        const { left, top, right, bottom } = el.getBoundingClientRect()
        const { width, height, offsetLeft: x, offsetTop: y } = visualViewport
        return left >= x && top >= y && right <= x + width && bottom <= y + height
      }),
      '缩放时导航入口超出视口',
    )
    await toggle.click()
    await page.getByRole('dialog', { name: '知识库导航' }).waitFor()
    await shot('navigation-200')
    await session.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 })
    await session.detach()
    await fits(button('知识库设置'), '抽屉设置')
    await click('知识库设置')
    await click('返回会话')
    await picker.waitFor()
    await page.keyboard.press('Escape')

    const touch = await page
      .context()
      .browser()
      .newContext({
        storageState: await page.context().storageState(),
        hasTouch: true,
        viewport: { width: 320, height: 400 },
        deviceScaleFactor: 2,
        colorScheme: 'dark',
      })
    try {
      const mobile = await touch.newPage()
      await mobile.goto(page.url())
      const action = (name) => mobile.getByRole('button', { name, exact: true }).first()
      await action(entry).tap()
      await fits(action(gear), '触屏齿轮')
      assert(!(await mobile.getByRole('tooltip').isVisible()))
      const targets = await Promise.all(['更多选择', gear].map((name) => action(name).boundingBox()))
      await action(gear).tap()
      await fits(action('返回会话'), '触屏返回')
      assert(
        targets.every((box) => box.width >= 44 && box.height >= 44),
        '触屏相邻操作至少 44 px ' + JSON.stringify(targets),
      )
      assert(targets[0].x + targets[0].width <= targets[1].x, '触屏按钮重叠')
    } finally {
      await touch.close()
    }
  },
  {
    generator: fileURLToPath(new URL('./fixtures/selected-model.mjs', import.meta.url)),
    observe(c) {
      calls.push(c)
    },
  },
)
