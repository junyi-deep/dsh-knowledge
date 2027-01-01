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
        { timeout: 120000 },
      )
    await click('查看当前会话的读取范围')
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
    const otherDraft = other.locator('[data-composer-input=true]').first()
    await otherDraft.fill('不应发出的草稿 SyntheticOrbit')
    await other.getByRole('button', { name: access }).click()
    const stale = other.getByRole('checkbox', { name: /个人资料/ })
    await stale.waitFor()
    await click(access)
    await click('查看当前会话的读取范围')
    await click('清空当前会话的全部知识库选择')
    await button('撤销清空选择').waitFor()
    await stale.click()
    await otherDraft.press('Enter')
    await other
      .getByText(/选择未生效/)
      .first()
      .waitFor()
    assert.equal(await otherDraft.innerText(), '不应发出的草稿 SyntheticOrbit')
    await other.close()
    await click('返回会话选择')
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
    assert(!calls.some((c) => c.prompt.includes('不应发出的草稿')))
    await button(access).hover()
    await page.getByRole('tooltip').filter({ hasText: access }).waitFor()
    await page
      .getByText(/Synthetic result — no knowledge access/)
      .last()
      .waitFor()
    await composer.fill('连续勾选 SyntheticOrbit')
    await click(access)
    await click('更多选择')
    await click('精确选择资料')
    const checkFile = (name) => page.getByRole('checkbox', { name })
    await checkFile(/甲.txt/).check()
    await checkFile(/乙.txt/).check()
    await checkFile(/甲.txt/).uncheck()
    await page.keyboard.press('Escape')
    // DSH may briefly block the editor. Send once, as soon as it accepts input.
    await page.locator('[data-composer-input=true][contenteditable=true]').first().press('Enter')
    const sent = () => calls.filter((r) => r.kind === 'agent' && r.prompt.includes('连续勾选'))
    const result = await until(() => sent().find((r) => r.results.length), '未按最后一次勾选读取')
    assert.match(result.results.join(''), /SECOND928/)
    assert.doesNotMatch(result.results.join(''), /FIRST048/)
    assert.equal(sent().filter((r) => !r.results.length).length, 1)
  },
  {
    observe(input) {
      calls.push(input)
    },
  },
)
