// 唯一验收入口为隔离 DSH 主会话及其真实插件面板。接收途中退出宿主，
// 重启后仅补交尚未收到的文件，并用可见正文和资料列表验证没有重复。
import { runSession } from './dsh-ui-test.mjs'
import assert from 'node:assert/strict'
const receipt = { name: '收讫.txt', mimeType: 'text/plain', buffer: Buffer.from('ORBIT 7199') }
const large = { name: '续交.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(16 * 1024 * 1024, 32) }
const other = { ...receipt, buffer: Buffer.from('COMET 0229') }
const remaining = { name: '末项.md', mimeType: 'text/markdown', buffer: Buffer.from('ALTA 7331') }
await runSession([
  async function beforeReceipt({ click, button, page }) {
    await click('知识库')
    await button('添加资料').waitFor({ timeout: 120000 })
    await click('添加资料')
    await page.getByLabel('选择本地文档').setInputFiles([large, receipt])
    await page
      .getByRole('status')
      .filter({ hasText: /已接收 0 份.*续交.pdf/ })
      .waitFor()
  },
  async function partialBatch({ click, button, page }) {
    await click('知识库')
    await button('新建知识库').waitFor({ timeout: 120000 })
    await click('添加资料')
    await page.getByLabel('尚未接收的文件').getByText('收讫.txt', { exact: true }).waitFor()
    await page.getByLabel('选择本地文档').setInputFiles([receipt, large, other, remaining])
    await page
      .getByRole('status')
      .filter({ hasText: /已接收 1 份.*续交.pdf/ })
      .waitFor()
  },
  async function completeBatch({ click, button, page }) {
    await click('知识库')
    await button('查看全部资料').waitFor({ timeout: 120000 })
    await click('查看全部资料')
    await click('打开「收讫.txt」')
    await page
      .locator('.k-reader')
      .getByText(/ORBIT 7199/)
      .first()
      .waitFor()
    await click('查看资料信息')
    await click('整理标签和摘要')
    const draft = page.getByRole('textbox', { name: '摘要', exact: true })
    await draft.fill('保留焦点和草稿')
    await page.waitForTimeout(11000)
    assert(await draft.isVisible())
    assert.equal(await draft.inputValue(), '保留焦点和草稿')
    assert(await draft.evaluate((el) => document.activeElement === el))
    await click('取消并放弃标签改动')
    await click('关闭详情')
    // 关闭详情后，指针可停在原位置下方的筛选按钮上。出现提示后仍能直接点击上方的添加入口。
    await button('筛选标签').hover()
    await page.getByRole('tooltip').filter({ hasText: '筛选标签' }).waitFor()
    await click('添加资料')
    const missing = page.getByLabel('尚未接收的文件')
    await missing.getByText('末项.md', { exact: true }).waitFor()
    assert.equal(await missing.getByText('收讫.txt', { exact: true }).count(), 1)
    await page.getByLabel('选择本地文档').setInputFiles(remaining)
    await click('查看已添加的资料')
    await page
      .locator('.k-reader')
      .getByText(/ALTA 7331/)
      .first()
      .waitFor()
    await click('关闭详情')
    assert.equal(await page.getByRole('button', { name: '打开「收讫.txt」' }).count(), 1)
  },
])
