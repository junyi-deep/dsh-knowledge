// Sole seam is an isolated DSH main conversation and its real picker.
// Interrupted batch contains two same-name, same-size files with distinct bytes.
import { runSession } from './dsh-ui-test.mjs'
import assert from 'node:assert/strict'
const access = '配置当前会话的知识库'
const file = (body) => ({ name: '记录.txt', mimeType: 'text/plain', buffer: Buffer.from(body) })
const tail = file('ALTA 2211')
await runSession([
  async function interrupted({ page, click }) {
    await page.locator('[data-composer-input=true]').first().fill('备忘录')
    await click('Send message')
    await page.getByText('Synthetic fixture', { exact: true }).first().waitFor()
    await click(access)
    await page
      .getByLabel('添加文件到本会话')
      .setInputFiles(
        [
          { name: '开头.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(16 * 1024 * 1024, 32) },
          file('BETA 0183'),
        ],
        { timeout: 60000 },
      )
    await page.getByText(/1\/2 · \d+%/).waitFor()
  },
  async function beforeFirstReceipt({ page, click }) {
    await page.getByText('Synthetic fixture', { exact: true }).last().click()
    await click(access)
    await page
      .getByLabel('会话尚未接收的文件')
      .getByText(/开头.pdf/)
      .waitFor()
    await page
      .getByLabel('添加文件到本会话')
      .setInputFiles(
        [
          file('BETA 0183'),
          { name: '大文件.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(16 * 1024 * 1024, 32) },
          tail,
        ],
        { timeout: 60000 },
      )
    await page.getByText(/2\/3 · \d+%/).waitFor()
  },
  async function resumeUpload({ page, click }) {
    await page.getByText('Synthetic fixture', { exact: true }).last().click()
    await click(access)
    const pending = page.getByLabel('会话尚未接收的文件')
    await pending.getByText(/记录.txt/).waitFor({ timeout: 60000 })
    assert.equal(await pending.getByText(/记录.txt/).count(), 1)
    await pending.getByText(/大文件.pdf/).waitFor()
    await page.getByLabel('添加文件到本会话').setInputFiles(tail)
    await click('查看当前会话的读取范围')
    await page.getByText('2 份可用', { exact: true }).waitFor()
    await pending.getByText(/大文件.pdf/).waitFor()
    assert.equal(await pending.getByText(/记录.txt/).count(), 0)
    await page.keyboard.press('Escape')
    await page.getByText('New Session', { exact: true }).first().click()
    await page.getByText('New Session', { exact: true }).nth(1).waitFor()
    await click(access)
    await page.getByText('未选择资料', { exact: true }).waitFor()
    assert.equal(await pending.count(), 0)
  },
])
