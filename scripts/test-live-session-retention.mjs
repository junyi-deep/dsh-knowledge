// The sole seam is a real isolated DSH main conversation and its reachable knowledge panel.
import assert from 'node:assert/strict'
import { runSession } from './dsh-ui-test.mjs'
const access = '配置当前会话的知识库'
const file = {
  name: '行号.md',
  mimeType: 'text/markdown',
  buffer: Buffer.from('# 第一节\n\nSyntheticOrbit FLOW872\n\n# 第二节\n\nSyntheticOrbit FLOW872'),
}
const calls = []
const composer = (page) => page.locator('[data-composer-input=true]').first()
const original = (page) => page.getByText('Synthetic fixture', { exact: true }).last()
await runSession(
  [
    async function retain({ page, click, button, until, shot }) {
      await click(access)
      await page.getByLabel('添加文件到本会话').setInputFiles(file, { timeout: 45000 })
      await page.getByText('1 份可用', { exact: true }).waitFor()
      await page.keyboard.press('Escape')
      await button(access).getByText('1').waitFor()
      await composer(page).fill('请查 SyntheticOrbit 两个章节')
      await click('Send message')
      await until(() => calls.some((c) => c.results.some((t) => t.includes('FLOW872'))), '缺少工具检索')
      await click(access)
      await click('查看本轮引用')
      await page
        .getByText(/工具命中/)
        .first()
        .waitFor()
      await page.getByText(/行号.md · 第 5–7 行/).click()
      const quote = page.getByRole('dialog').last()
      assert.match(await quote.locator('mark').innerText(), /第二节/)
      // A restored keyboard focus can open a tooltip, which handles Escape.
      // Close the two nested dialogs explicitly before measuring the picker.
      for (const name of ['行号.md', '本轮引用']) {
        const dialog = page.getByRole('dialog', { name, exact: true })
        await dialog.getByRole('button', { name: '关闭窗口' }).click()
        await dialog.waitFor({ state: 'hidden' })
      }
      const picker = page.getByRole('dialog', { name: '会话知识库', exact: true })
      await picker.waitFor()
      await page.setViewportSize({ width: 390, height: 660 })
      await shot('selected-narrow')
      assert(await picker.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      await picker.getByRole('button', { name: '关闭窗口' }).click()
      await picker.waitFor({ state: 'hidden' })
      await page.setViewportSize({ width: 1360, height: 810 })
      await original(page).waitFor()
      await page.getByText('New Session', { exact: true }).first().click()
      // DSH mounts the new composer asynchronously. Wait for its sidebar row
      // before using the conversation-scoped button in the replacement slot.
      await page.getByText('New Session', { exact: true }).nth(1).waitFor()
      await page.getByText('Synthetic fixture', { exact: true }).first().waitFor()
      await click(access)
      await page.getByText('未选择资料', { exact: true }).waitFor()
      assert(!(await page.getByRole('checkbox', { name: /行号.md/ }).isChecked()))
      await page.keyboard.press('Escape')
      await composer(page).fill('另一个会话 SyntheticOrbit')
      await click('Send message')
      await until(
        () => calls.some((c) => c.prompt.includes('另一个会话') && c.kind === 'agent' && !c.tools.length),
        '新会话继承了读取权限',
      )
    },
    async function afterRestart({ page, click }) {
      await original(page).first().click()
      await click(access)
      await page.getByText('1 份可用', { exact: true }).waitFor({ timeout: 45000 })
      await page.getByRole('checkbox', { name: /行号.md/ }).uncheck()
      await click('保存选择')
      await click(access)
      await page.getByText('未选择资料', { exact: true }).waitFor()
      await page.keyboard.press('Escape')
      await click('知识库')
      await click('查看全部资料')
      await click('打开「行号.md」')
    },
  ],
  {
    observe(input) {
      calls.push(input)
    },
  },
)
