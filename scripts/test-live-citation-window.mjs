// Only real DSH conversation, visible controls and synthetic provider responses.
import { runSession } from './dsh-ui-test.mjs'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
const results = []
await runSession(
  async function citationWindow({ page, click, button }) {
    await click('配置当前会话的知识库')
    await page.getByLabel('添加文件到本会话').setInputFiles(
      Array.from({ length: 12 }, (_, i) => ({
        name: '手册' + i + '.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('CiteSeriesA CiteSeriesB CiteSeriesC CiteSeriesD CiteSeriesE Method' + i),
      })),
      { timeout: 90000 },
    )
    await click('查看当前会话的读取范围')
    await page.getByText('12 份可用', { exact: true }).waitFor({ timeout: 60000 })
    await page.keyboard.press('Escape')
    await page
      .locator('[data-composer-input=true]')
      .first()
      .fill('分别检索 CiteSeriesA 至 CiteSeriesE 并标注第一条结果')
    await click('Send message')
    await page
      .getByText(/来自 手册\d+.txt .*〔资料/)
      .first()
      .waitFor({ timeout: 60000 })
    const all = results.map((r) => JSON.parse(r).results).flat()
    assert(all.length > 40 && all.length <= 80, '没有生成 41–80 条工具结果，共 ' + all.length + ' 条')
    await click('配置当前会话的知识库')
    assert.match(await button('查看本轮引用').innerText(), /回答引用（1）/)
    await click('查看本轮引用')
    // Keep an existing filtered page open while another window reads a citation.
    const panel = await page.context().newPage()
    await panel.goto(page.url())
    const control = (name) => panel.getByRole('button', { name, exact: true })
    await control('知识库').click()
    await control('查看全部资料').click()
    const names = [...new Set(all.map((hit) => hit.name))]
    assert.equal(names.length, 12)
    const row = (name) => control('打开「' + name + '」')
    await row(all[0].name).waitFor()
    await control('筛选与批量管理资料').click()
    await panel.getByText('更多条件', { exact: true }).click()
    await panel.getByRole('checkbox', { name: '从未使用', exact: true }).check()
    await control('移除条件 从未使用').waitFor()
    for (const name of names.slice(1)) await row(name).waitFor()
    await row(all[0].name).waitFor()
    await panel.getByRole('checkbox', { name: '选择资料 ' + all[0].name, exact: true }).check()
    await click('核对引用「' + all[0].name + '」')
    await page.getByRole('dialog').last().locator('mark').filter({ hasText: 'CiteSeriesA' }).waitFor()
    await click('展开上下文')
    await button('收起上下文').waitFor()

    await row(all[0].name).waitFor({ state: 'hidden', timeout: 10000 })
    assert.equal(await row(all[0].name).count(), 0, '已核对引用仍显示为从未使用')
    await control('按归属移除所选资料').click()
    await panel.getByText(/使用时间已变化/).waitFor()
    await control('移除条件 从未使用').click()
    await row(all[0].name).waitFor()
    await panel.close()

    await click('管理资料有效性与收录')
    await page.getByRole('menuitem', { name: '移除', exact: true }).click()
    await click('撤销移除资料')
    await page.getByText(/已恢复资料/).waitFor()
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await click('知识库')
    await click('查看全部资料')
    await button('打开「' + all[0].name + '」').waitFor()
  },
  {
    generator: fileURLToPath(new URL('./fixtures/selected-model.mjs', import.meta.url)),
    observe(c) {
      if (c.results.length > results.length) results.splice(0, results.length, ...c.results)
    },
  },
)
