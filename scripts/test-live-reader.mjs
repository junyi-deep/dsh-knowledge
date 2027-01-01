// Scope: packaged plugin, isolated main conversation, including a real restart.
import assert from 'node:assert/strict'
import { runSession } from './dsh-ui-test.mjs'

const document = [
  '# 开始',
  '[跳到交接](#交接)',
  ...Array.from({ length: 700 }, (_, i) => '## 台站 ' + i + '\n\n' + '检查夜航标志。'.repeat(16)),
  '## 交接',
  '夜班 **月港**，次日 **月港**。',
  '```js\nconst duty = true\n```',
].join('\n\n')
await runSession([
  async function read({ page, button, click, field, shot }) {
    await click('知识库')
    await button('添加资料').waitFor({ timeout: 120000 })
    await click('添加资料')
    await click('粘贴文字作为原始资料')
    await field('标题').fill('长篇手册')
    // Paste as a user would. Playwright fill can time out inserting 2,800 lines on macOS.
    const body = field('正文')
    await body.click()
    await page.context().grantPermissions(['clipboard-write'], { origin: new URL(page.url()).origin })
    await page.evaluate((text) => navigator.clipboard.writeText(text), document)
    await body.press('ControlOrMeta+v')
    assert((await body.inputValue()) === document, 'complete long Markdown before saving')
    await click('保存到原始资料')
    const reader = page.locator('.k-reading:visible')
    await reader.getByRole('heading', { name: '开始', exact: true }).waitFor()
    assert.equal(await reader.getByRole('heading', { name: '交接', exact: true }).count(), 0)
    assert.equal(await button('同步分析').isVisible(), false)
    await reader.getByRole('link', { name: '跳到交接' }).click()
    await reader.getByRole('heading', { name: '交接', exact: true }).waitFor()
    await button('复制代码').waitFor()
    await page.keyboard.press('Meta+f')
    const find = reader.getByRole('searchbox', { name: '在本文中查找' })
    await find.fill('月港')
    await find.press('Enter')
    await reader.getByText('1/2 处').waitFor()
    await find.press('Shift+Enter')
    await reader.getByText('2/2 处').waitFor()
    assert.equal(await reader.locator('strong').last().locator('mark').innerText(), '月港')
    await click('查看资料信息')
    await page.getByLabel('阅读布局').selectOption('wide')
    await shot('wide')
    await click('关闭详情')
  },
  async function resume({ page, click, button }) {
    await click('知识库')
    await button('查看全部资料').waitFor({ timeout: 120000 })
    await click('查看全部资料')
    await click('打开「长篇手册」')
    const reader = page.locator('.k-reading:visible')
    await reader.getByRole('heading', { name: '交接', exact: true }).waitFor()
    assert.equal(await reader.getByRole('searchbox').inputValue(), '')
    await click('查看资料信息')
    assert.equal(await page.getByLabel('阅读布局').inputValue(), 'wide')
    await page.getByLabel('阅读布局').selectOption('auto')
  },
])
