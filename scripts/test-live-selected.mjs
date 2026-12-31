// 唯一验收入口为隔离 DSH 主会话和从该会话打开的面板。观察页面及合成模型实际收到的工具结果。
import { runSession } from './dsh-ui-test.mjs'
import assert from 'node:assert/strict'
const calls = []
const access = '配置当前会话的知识库'
const file = (name, text) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) })
await runSession(
  async function selected({ page, click, until }) {
    const composer = page.locator('[data-composer-input=true]').first()
    const question = '请查询 SyntheticOrbit 的暗号'
    await composer.fill(question)
    await click(access)
    const picker = page.getByRole('dialog').last()
    await picker
      .getByLabel('添加文件到本会话')
      .setInputFiles(
        [
          file('月球.md', '# 月球\n\nSyntheticOrbit 月球暗号 FLIGHT872'),
          file('彗星.txt', 'SyntheticOrbit 彗星 COMET438'),
          file('空文件.txt', ''),
        ],
        { timeout: 30000 },
      )
    await picker.getByText('2 份可用', { exact: true }).waitFor()
    await picker.getByText(/空文件.txt/).waitFor()
    await picker.getByRole('checkbox', { name: /彗星.txt/ }).uncheck()
    await click('保存选择')
    await click(access)
    await picker.getByText('1 份可用', { exact: true }).waitFor()
    await page.keyboard.press('Escape')
    assert.equal(await composer.innerText(), question)
    await click('Send message')
    await until(() => calls.some((t) => t.includes('FLIGHT872')), '没有收到本会话的答案')
    assert.doesNotMatch(JSON.stringify(calls), /COMET438/)
    await click(access)
    await picker.getByRole('checkbox', { name: /彗星.txt/ }).check()
    await click('保存选择')
    await click(access)
    await picker.getByText('2 份可用', { exact: true }).waitFor()
  },
  {
    observe(input) {
      calls.push(...input.results)
    },
  },
)
