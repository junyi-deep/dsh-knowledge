// 唯一验收入口为隔离 DSH 主会话及其真实插件面板。接收途中退出宿主，
// 重启后仅补交尚未收到的文件，并用可见正文和资料列表验证没有重复。
import { runSession } from './dsh-ui-test.mjs'
import assert from 'node:assert/strict'
const receipt = { name: '收讫.txt', mimeType: 'text/plain', buffer: Buffer.from('ORBIT 7199') }
const large = { name: '续交.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(16 * 1024 * 1024, 32) }
const remaining = { name: '末项.md', mimeType: 'text/markdown', buffer: Buffer.from('ALTA 7331') }
await runSession([
  async function partialBatch({ click, button, field, page }) {
    await click('知识库')
    await button('新建知识库').waitFor({ timeout: 120000 })
    await click('新建知识库')
    await field('新建知识库').fill('中断接收')
    await click('创建')
    await click('添加资料')
    await page.getByLabel('选择本地文档').setInputFiles([receipt, large, remaining])
    await click('确认加入本库')
    await page
      .getByRole('status')
      .filter({ hasText: /已接收 1 份.*续交.pdf/ })
      .waitFor()
  },
  async function completeBatch({ click, button, page }) {
    await click('知识库')
    await button('打开「收讫.txt」').waitFor({ timeout: 120000 })
    await click('打开「收讫.txt」')
    await page
      .locator('.k-reader')
      .getByText(/ORBIT 7199/)
      .first()
      .waitFor()
    await click('关闭详情')
    await click('添加资料或配置知识源')
    await page.getByRole('menuitem', { name: '添加文件', exact: true }).click()
    const missing = page.getByLabel('尚未接收的文件')
    await missing.getByText('末项.md', { exact: true }).waitFor()
    assert.doesNotMatch(await missing.innerText(), /收讫.txt/)
    await page.getByLabel('选择本地文档').setInputFiles(remaining)
    await click('确认加入本库')
    await page
      .locator('.k-reader')
      .getByText(/ALTA 7331/)
      .first()
      .waitFor()
    await click('关闭详情')
    assert.equal(await page.getByRole('button', { name: '打开「收讫.txt」' }).count(), 1)
  },
])
