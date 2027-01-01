// Verify document revisions only through the isolated DSH conversation panel.
// Files submitted here are synthetic, including one intentionally invalid update.
import { runSession } from './dsh-ui-test.mjs'
import assert from 'node:assert/strict'
const file = (buffer) => ({ name: '结算.txt', mimeType: 'text/plain', buffer })
await runSession([
  async function versions({ page, button, click, field }) {
    await click('知识库')
    await button('新建知识库').waitFor({ timeout: 30000 })
    await click('新建知识库')
    await field('新建知识库').fill('托管版本')
    await click('创建')
    await click('添加资料')
    await page.getByLabel('选择本地文档').setInputFiles(file(Buffer.from('首版 NOVA701')))
    await click('查看已添加的资料')
    const reader = page.locator('.k-reader')
    await reader.getByText(/NOVA701/).waitFor()
    const replace = async (bytes) => {
      await click('管理资料有效性与收录')
      await page.getByRole('menuitem', { name: '更新托管原件' }).click()
      await page.getByLabel('选择新版原件').setInputFiles(file(bytes))
      await click('验证并更新原件')
    }
    await replace(Buffer.from([255, 255, 255]))
    await page.getByRole('alert').last().waitFor()
    await click('关闭窗口')
    await reader.getByText(/NOVA701/).waitFor()
    await replace(Buffer.from('新版 NOVA782'))
    await reader.getByText(/NOVA782/).waitFor()
    assert.doesNotMatch(await reader.innerText(), /NOVA701/)
    await click('关闭详情')
    await click('添加资料')
    await page.getByLabel('选择本地文档').setInputFiles({
      ...file(Buffer.from('首版 NOVA701')),
      name: '留档.txt',
    })
    await click('查看已添加的资料')
    await reader.getByText(/NOVA701/).waitFor()
    await click('关闭详情')
    await click('打开「结算.txt」')
    await reader.getByText(/NOVA782/).waitFor()
    await click('管理资料有效性与收录')
    await page.getByRole('menuitem', { name: '恢复上一版' }).click()
    await reader.getByText(/NOVA701/).waitFor()
  },
  async function restart({ page, click, button }) {
    await click('知识库')
    await button('查看全部资料').waitFor({ timeout: 30000 })
    await click('查看全部资料')
    await button('打开「结算.txt」').waitFor()
    await button('打开「留档.txt」').waitFor()
    await click('打开「结算.txt」')
    await page
      .locator('.k-reader')
      .getByText(/NOVA701/)
      .waitFor()
  },
])
