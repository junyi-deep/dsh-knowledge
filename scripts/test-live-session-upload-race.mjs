// Sole seam is two isolated DSH main conversations and their reachable panel.
// A large synthetic file is still in transit when the other user window enables sharing.
import { runSession } from './dsh-ui-test.mjs'
import assert from 'node:assert/strict'
const access = '配置当前会话的知识库'
const file = (name, text) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) })
const calls = []
await runSession(
  async function race({ page, click, until }) {
    await click(access)
    const input = page.getByLabel('添加文件到本会话')
    await input.setInputFiles(file('目录.txt', 'SyntheticOrbit PUBLIC587'), { timeout: 45000 })
    await click('查看当前会话的读取范围')
    await page.getByText('1 份可用', { exact: true }).waitFor()
    await page.keyboard.press('Escape')
    const composer = page.locator('[data-composer-input=true]').first()
    await composer.fill('查询 SyntheticOrbit')
    await click('Send message')
    await until(() => calls.some((c) => c.results.some((t) => t.includes('PUBLIC587'))), '未收到资料')
    await page.getByText('Synthetic fixture', { exact: true }).first().waitFor()
    const other = await page.context().newPage()
    other.setDefaultTimeout(15000)
    await other.goto(page.url())
    await other.getByText('New Session', { exact: true }).first().click()
    await other.getByRole('button', { name: access }).click()
    await other.getByText('未选择资料', { exact: true }).waitFor()
    const library = other.getByRole('checkbox', { name: /个人资料/ })
    await library.waitFor()
    await click(access)
    await input.setInputFiles(file('不共享.txt', 'SyntheticOrbit PRIVATE715\n' + 'a'.repeat(8 * 1024 * 1024)))
    await page.getByText(/1\/1 · \d+%/).waitFor()
    await library.check()
    await other.keyboard.press('Escape')
    await page.getByText(/共享或处理设置已变更/).waitFor({ timeout: 45000 })
    await other.locator('[data-composer-input=true]').first().fill('另外查 SyntheticOrbit')
    await other.getByRole('button', { name: 'Send message' }).click()
    const result = await until(
      () => calls.find((c) => c.prompt.includes('另外查') && c.results.length),
      '没有回答',
    )
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE715/)
    assert.match(JSON.stringify(result), /PUBLIC587/)
    await other.close()
  },
  {
    observe(input) {
      calls.push(input)
    },
  },
)
