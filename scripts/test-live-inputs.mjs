// macOS · node scripts/test-live-inputs.mjs /path/to/dsh-knowledge-*.tgz
// Exercise the installed plugin inside DSH so host CSS, portals and focus styles are all present.
import { chromium } from 'playwright'
import { isolated } from './dsh-isolated.mjs'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { setTimeout as wait } from 'node:timers/promises'

const pkg = realpathSync(process.argv[2])
assert.ok(pkg.endsWith('.tgz'))
const fixture = isolated()
let host, browser
try {
  fixture.run(['plugin', '--profile', 'web', 'add', pkg], { timeout: 240000 })
  const socket = createServer()
  socket.listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port
  socket.close()
  host = fixture.start(['--profile', 'web', '--no-open', '--port', String(port)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let logs = ''
  for (const stream of [host.stdout, host.stderr]) stream.on('data', (d) => (logs += d))
  let url
  for (let i = 0; i < 300; i++) {
    url = logs.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=\S+/)?.[0]
    if (url || host.exitCode !== null) break
    await wait(100)
  }
  assert(url)
  assert.equal(new URL(url).port, String(port))
  browser = await chromium.launch()
  const page = await browser.newPage({
    locale: 'en-US',
    reducedMotion: 'reduce',
    viewport: { width: 1360, height: 810 },
  })
  page.setDefaultTimeout(12000)
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  const field = (name) => page.getByRole('textbox', { name, exact: true }).last()
  async function check(label, locator, composite = false) {
    await locator.waitFor()
    const colors = []
    for (const focus of [false, true]) {
      if (focus) await locator.focus()
      else await locator.blur()
      const state = await locator.evaluate(async (input) => {
        const wrapper = input.closest('.k-filter, .k-ask, .sync-search')
        const frame = wrapper || input
        await Promise.allSettled(frame.getAnimations().map((a) => a.finished))
        const s = getComputedStyle(input)
        const f = getComputedStyle(frame)
        return {
          wrapped: !!wrapper,
          active: input === document.activeElement,
          outer: f.borderTopWidth,
          color: f.borderTopColor,
          outline: f.outlineStyle,
          inner: s.borderTopWidth,
          innerOutline: s.outlineStyle,
          shadow: s.boxShadow,
          background: s.backgroundColor,
          fits: !wrapper || input.offsetHeight <= wrapper.clientHeight,
        }
      })
      assert.equal(state.wrapped, composite, label)
      assert.equal(state.active, focus, label)
      assert.equal(state.outer, '1px', label)
      assert.equal(state.outline, 'none', label)
      assert.equal(state.shadow, 'none', label)
      assert(state.fits, label)
      if (composite) {
        assert.equal(state.inner, '0px', label)
        assert.equal(state.innerOutline, 'none', label)
        assert.equal(state.background, 'rgba(0, 0, 0, 0)', label)
      }
      colors.push(state.color)
    }
    assert.notEqual(...colors, label + ' 缺少聚焦反馈')
    console.log(label, colors.join(' → '))
  }
  await page.goto(url)
  const notice = page
    .getByRole('dialog')
    .filter({ hasText: 'Preview Notice' })
    .getByRole('button', { name: 'Continue' })
  await notice.waitFor({ timeout: 6500 }).catch(() => {})
  if (await notice.isVisible()) {
    await notice.click()
    await notice.waitFor({ state: 'hidden' })
  }
  await page.addLocatorHandler(notice, async (button) => button.click())
  const signIn = page.getByRole('dialog').getByRole('button', { name: 'Sign in', exact: true }).first()
  await page.addLocatorHandler(signIn, async () => page.keyboard.press('Escape'))
  await click('知识库')
  await click('新建知识库')
  await field('新建知识库').fill('输入框回归')
  await check('建库', field('新建知识库'))
  await click('创建')
  await check('全部资料', field('搜索标题、标签或正文'), true)
  await check('问答栏', field('询问知识库'), true)
  await click('查看知识主题')
  await check('知识主题', field('搜索标题、标签或正文'), true)
  await click('全库检索 · ⌘ K / Ctrl K')
  await field('搜索整个知识库').fill('手册')
  await check('全库检索', field('搜索整个知识库'), true)
  await click('清除搜索词')
  await page.keyboard.press('Escape')
  await click('查看知识源')
  await check('知识源', field('搜索知识源'), true)
  await check('筛选来源', page.getByRole('combobox', { name: '筛选来源类型' }))
  await click('新增知识源')
  await check('来源配置', field('来源名称'))
  await click('取消来源配置')
  await click('知识库设置')
  await check('库设置', page.locator('.k-settings textarea').first())
  await click('查看知识源')
  await click('查看整理与发布')
  await check('整理与发布', field('搜索来源'), true)
  await click('设置发布策略 手动添加')
  await click('自动整理知识')
  await check('整理规则', page.locator('.pub-form textarea'))
  await check('发布上限', page.locator('.pub-limits input').first())
  await click('查看使用权限')
  await click('查看CLI 与 MCP')
  await click('新建连接，默认只读，可选管理知识')
  await click('选择可读取的整个知识源')
  await check('选择知识源', field('搜索知识源'), true)
} finally {
  await browser?.close()
  if (host && host.exitCode === null && host.signalCode === null) {
    const exit = once(host, 'exit')
    host.kill('SIGTERM')
    await exit
  }
  rmSync(fixture.root, { recursive: true, force: true })
}
