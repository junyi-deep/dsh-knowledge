// Only the isolated main conversation and the knowledge panel it opens.
import assert from 'node:assert/strict'
import { runSession } from './dsh-ui-test.mjs'

await runSession([
  async function remove({ page, click, field, button }) {
    await click('知识库')
    await button('新建知识库').waitFor({ timeout: 90000 })
    await click('新建知识库')
    await field('新建知识库').fill('重名测试')
    await click('创建')
    for (const title of ['先移除', '再移除']) {
      await click('添加资料')
      await click('粘贴文字作为原始资料')
      await field('标题').fill(title)
      await field('正文').fill('UNIQUE ' + title)
      await click('保存到原始资料')
      await click('管理资料有效性与收录')
      await page.getByRole('menuitem', { name: '移除', exact: true }).click()
      await button('关闭详情').waitFor({ state: 'hidden' })
      if (title === '先移除') {
        await click('查看回收站')
        await click('清空回收站')
        const dialog = page.getByRole('dialog', { name: '清空全部知识库的回收站？' })
        await dialog.waitFor()
        assert.match(await dialog.innerText(), /先移除/)
        await dialog.getByRole('button', { name: '关闭窗口' }).click()
        await click('关闭窗口')
      }
    }
    await click('查看回收站')
    const sort = page.getByLabel('按移除时间排序')
    await sort.waitFor({ timeout: 5000 })
    await sort.selectOption('asc')
    const list = page.getByRole('dialog').filter({ hasText: '回收站' })
    await list.locator('.k-choices label').first().filter({ hasText: '先移除' }).waitFor()
    assert.match(await list.innerText(), /先移除[\s\S]*剩余 30 天[\s\S]*再移除/)
    await page.getByRole('checkbox', { name: '选择本页回收站资料' }).check()
    await click('恢复所选资料')
    await list.getByText(/已恢复 2 份/).waitFor()
    await click('关闭窗口')
    await click('查看全部资料')
    await button('打开「先移除」').waitFor()
    await button('打开「再移除」').waitFor()
    await click('知识库设置')
    await click('移除知识库并撤销授权')
    await field('输入库名以确认移除').fill('重名测试')
    await click('移除')
    await button('新建知识库').waitFor({ timeout: 60000 })
    await click('新建知识库')
    await field('新建知识库').fill('重名测试')
    await click('创建')
  },
  async function restore({ page, click, button }) {
    await click('知识库')
    await button('查看回收站').waitFor({ timeout: 60000 })
    await click('查看回收站')
    await click('恢复已移除库「重名测试」的全部托管资料')
    await page.getByText(/已恢复 2 份/).waitFor()
    await click('打开恢复的知识库')
    await click('查看全部资料')
    await button('打开「先移除」').waitFor()
    await click('打开「再移除」')
    await page
      .locator('.k-reader')
      .getByText(/UNIQUE 再移除/)
      .waitFor()
  },
])
