// Only real DSH main conversation, accessible panel and actual requests to the isolated model.
import { runSession } from './dsh-ui-test.mjs'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
const access = '配置当前会话的知识库'
const calls = []
await runSession(
  async function coverage({ page, click, until }) {
    const file = (name, text) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) })
    await click(access)
    await page
      .getByLabel('添加文件到本会话')
      .setInputFiles(
        [
          file('手册.md', '# 规则\nSyntheticOrbit SCOPE410\n# 实例\nFOLLOWUP673'),
          file('内部.md', 'SyntheticOrbit OTHER493'),
        ],
        { timeout: 45000 },
      )
    await page.getByText('2 份可用', { exact: true }).waitFor()
    await page.keyboard.press('Escape')
    async function ask(q, expected) {
      await page.locator('[data-composer-input=true]').first().fill(q)
      await click('Send message')
      await page.getByText(expected).first().waitFor({ timeout: 30000 })
    }
    await ask('请查 SyntheticOrbit', /来自 .*〔资料/)
    await page.getByText('New Session', { exact: true }).first().click()
    // DSH mounts the new composer asynchronously. Wait for its sidebar row
    // before using the conversation-scoped button in the replacement slot.
    await page.getByText('New Session', { exact: true }).nth(1).waitFor()
    await page.getByText('Synthetic fixture', { exact: true }).first().waitFor()
    await click(access)
    const picker = page.getByRole('dialog', { name: '会话知识库', exact: true })
    const box = (name) => picker.getByRole('checkbox', { name })
    await picker
      .getByText(/最近使用/)
      .first()
      .waitFor()
    assert(!(await box(/手册.md/).isChecked()))
    await picker.getByRole('tab', { name: '知识库' }).click()
    await box(/个人资料/).check()
    await click('保存选择')
    await click(access)
    await box(/手册.md/).check()
    await box('仅参考所选资料').check()
    await click('保存选择')
    await ask('只查 SyntheticOrbit 手册', /来自 手册.md .*〔资料/)
    const result = await until(
      () => calls.find((c) => c.prompt.includes('只查') && c.results.length),
      '没有工具结果',
    )
    assert.match(JSON.stringify(result), /SCOPE410/)
    assert.doesNotMatch(JSON.stringify(result), /OTHER493/)
    await click(access)
    await click('查看本轮引用')
    const citations = page.getByRole('dialog', { name: '本轮引用', exact: true })
    await citations
      .getByText(/回答引用/)
      .first()
      .waitFor()
    // Restoring focus to the picker can open a tooltip that consumes Escape.
    await citations.getByRole('button', { name: '关闭窗口', exact: true }).click()
    await citations.waitFor({ state: 'hidden' })
    await picker.getByRole('button', { name: '取消更改', exact: true }).click()
    await picker.waitFor({ state: 'hidden' })
    await ask('下一节讲了什么？', '已核对后续章节')
    const next = await until(
      () => calls.find((c) => c.prompt.includes('下一节') && c.results.length === 2),
      '没有续读',
    )
    assert.match(JSON.stringify(next), /FOLLOWUP673/)
    assert.doesNotMatch(JSON.stringify(next), /OTHER493/)
    await click(access)
    await click('从会话移除「手册.md」')
    assert.equal(await box(/手册.md/).isChecked(), false)
    await box('仅参考所选资料').uncheck()
    await picker.getByText(/仍可通过/).waitFor()
    await click('保存选择')
    await click(access)
    await picker.getByText('2 份可用', { exact: true }).waitFor()
    // Replace the entire library by a single explicit choice in one commit.
    await picker.getByRole('tab', { name: '知识库' }).click()
    await click('从会话移除「个人资料」')
    await picker.getByRole('tab', { name: '资料', exact: true }).click()
    await box(/手册.md/).check()
    await click('保存选择')
    await ask('缩小范围后查 SyntheticOrbit', /来自 手册.md .*〔资料/)
    const limited = await until(
      () => calls.find((c) => c.prompt.includes('缩小范围') && c.results.length),
      '缩小范围后未能读取明确选择的资料',
    )
    assert.match(JSON.stringify(limited), /SCOPE410/)
    assert.doesNotMatch(JSON.stringify(limited), /OTHER493/)
  },
  {
    generator: fileURLToPath(new URL('./fixtures/selected-model.mjs', import.meta.url)),
    observe(c) {
      calls.push(c)
    },
  },
)
