// Public seam: the isolated conversation, a second tab on its panel and a disposable disk.
import assert from 'node:assert/strict'
import { realpathSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runSession } from './dsh-ui-test.mjs'

const file = (token) => ({
  name: '核验.txt',
  mimeType: 'text/plain',
  buffer: Buffer.from('SyntheticOrbit ' + token),
})
const access = '配置当前会话的知识库'
await runSession(
  async function citationValidity({ page, click, button, fixture }) {
    await click(access)
    await page.getByLabel('添加文件到本会话').setInputFiles(file('BEFORE781'), { timeout: 90000 })
    await click('查看当前会话的读取范围')
    await page.getByText('1 份可用', { exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await page.locator('[data-composer-input=true]').first().fill('查询 SyntheticOrbit')
    await click('Send message')
    const answer = page.getByText(/来自 核验.txt .*〔资料/).first()
    await answer.waitFor({ timeout: 60000 })
    const original = await answer.innerText()

    const panel = await page.context().newPage()
    await panel.goto(page.url())
    const choose = (name) => panel.getByRole('button', { name, exact: true }).click()
    await choose('知识库')
    await choose('知识库设置')
    await choose('查看全部知识库设置')
    await choose('查看存储空间')
    await choose('查看存储位置与移动目录')
    await choose('更改本库目录')
    const volume = join(realpathSync(fixture.cwd), '临时盘')
    await panel.getByLabel('目标目录', { exact: true }).fill(volume)
    await choose('预览迁移')
    await choose('确认迁移')
    await panel.locator('[data-storage-scope="library"] code').filter({ hasText: volume }).waitFor()

    renameSync(volume, volume + '离线')
    await click(access)
    await page.getByText(/引用.*离线.*重新连接/).waitFor()
    assert.equal(await button('查看本轮引用').count(), 0)
    await page.keyboard.press('Escape')
    renameSync(volume + '离线', volume)
    await click(access)
    await click('查看本轮引用')
    // The disk can disappear between listing a citation and actually opening it.
    const open = '核对引用「核验.txt」'
    await button(open).waitFor()
    renameSync(volume, volume + '离线')
    await click(open)
    const quote = page.getByRole('dialog').last()
    await quote.getByText(/离线/).waitFor()
    assert.doesNotMatch(await quote.innerText(), /BEFORE781/)
    await page.getByRole('dialog', { name: '引用已失效', exact: true }).waitFor()
    renameSync(volume + '离线', volume)
    await quote.locator('mark').filter({ hasText: 'BEFORE781' }).waitFor()
    await page.keyboard.press('Escape')
    await button(open).waitFor()

    // Neither the failed open nor a background refresh should mark a document as read.
    await choose('查看全部资料')
    await choose('筛选与批量管理资料')
    await panel.getByText('更多条件', { exact: true }).click()
    await panel.getByRole('checkbox', { name: '从未使用', exact: true }).check()
    await panel.getByRole('button', { name: '移除条件 从未使用', exact: true }).waitFor()
    await panel.getByRole('button', { name: '打开「核验.txt」', exact: true }).waitFor({ timeout: 8000 })
    await choose('清除所有筛选')
    await click(open)
    await quote.locator('mark').filter({ hasText: 'BEFORE781' }).waitFor()

    // The old quotation must disappear even when another tab replaces the original.
    await choose('打开「核验.txt」')
    await choose('管理资料有效性与收录')
    await panel.getByRole('menuitem', { name: '更新托管原件' }).click()
    await panel.getByLabel('选择新版原件').setInputFiles(file('AFTER992'))
    await choose('验证并更新原件')
    await panel
      .locator('.k-reader')
      .getByText(/AFTER992/)
      .waitFor()
    await panel.close()
    await quote.getByText(/版本已更新，无法核对原文/).waitFor()
    assert.doesNotMatch(await quote.innerText(), /BEFORE781|AFTER992/)
    assert.equal(await button('展开上下文').count(), 0)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    assert.equal(await answer.innerText(), original)
    await click(access)
    await page.getByText(/版本已更新，无法核对原文/).waitFor()
    assert.equal(await button('查看本轮引用').count(), 0)
  },
  { generator: fileURLToPath(new URL('./fixtures/selected-model.mjs', import.meta.url)) },
)
