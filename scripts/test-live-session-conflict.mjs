// Public seam: two browser tabs on the same isolated DSH main session.
// Synthetic input enters by the real composer, model observations leave via loopback.
import { runSession } from './dsh-ui-test.mjs'
import assert from 'node:assert/strict'
const access = '配置当前会话的知识库'
const calls = []
const file = (name, text) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) })
await runSession(
  async function conflict({ page, click, until, button }) {
    const composer = page.locator('[data-composer-input=true]').first()
    await click(access)
    await page
      .getByLabel('添加文件到本会话')
      .setInputFiles(
        [file('甲.txt', 'SyntheticOrbit FIRST048'), file('乙.txt', 'SyntheticOrbit SECOND928')],
        { timeout: 45000 },
      )
    await page.getByText('2 份可用', { exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await composer.fill('请查 SyntheticOrbit')
    await click('Send message')
    await until(() => calls.some((c) => c.results.some((t) => t.includes('FIRST048'))), '未使用资料')
    await page.getByText('Synthetic fixture', { exact: true }).first().waitFor()
    const other = await page.context().newPage()
    other.setDefaultTimeout(12000)
    await other.goto(page.url())
    await other.getByText('Synthetic fixture', { exact: true }).last().click()
    await other.getByRole('button', { name: access }).click()
    await other.getByText('2 份可用', { exact: true }).waitFor()
    await other.getByRole('tab', { name: '知识库' }).click()
    await other.getByRole('checkbox', { name: /个人资料/ }).check()
    await click(access)
    await click('清空当前会话的全部知识库选择')
    await click('保存选择')
    await other.getByRole('button', { name: '保存选择' }).click()
    await other.getByText(/已被其他操作修改|权限已变化/).waitFor()
    await other.close()
    await click(access)
    await page.getByText('未选择资料', { exact: true }).waitFor()
    await page.getByText(/授权已失效/).waitFor()
    await page.keyboard.press('Escape')
    await composer.fill('再次核对 SyntheticOrbit')
    await click('Send message')
    const latest = await until(
      () => calls.find((c) => c.prompt.includes('再次核对') && c.kind === 'agent'),
      '未收到提问',
    )
    assert.deepEqual(latest.tools, [])
    await button(access).hover()
    await page.getByRole('tooltip').filter({ hasText: access }).waitFor()
  },
  {
    observe(input) {
      calls.push(input)
    },
  },
)
