// Only the isolated DSH main conversation and its knowledge panel.
import assert from 'node:assert/strict'
import { runSession } from './dsh-ui-test.mjs'

await runSession(async function navigation({ page, button, click, field }) {
  await click('知识库')
  await button('新建知识库').waitFor({ timeout: 120000 })
  await click('新建知识库')
  await field('新建知识库').fill('入门')
  await click('创建')
  await button('查看全部资料').waitFor()
  const rail = page.locator('.k-rail')
  assert.deepEqual(await rail.getByRole('button').allTextContents(), [
    '入门',
    '知识搜索',
    '全部资料',
    '知识源',
    '回收站',
    '知识库设置',
  ])
  assert.equal(await page.getByRole('button', { name: /集合|刷新当前知识库|图谱/ }).count(), 0)
  await click('知识库设置')
  await click('查看使用权限')
  await field('搜索 DSH 会话').waitFor()
  await click('查看全部资料')
  await click('添加资料')
  await click('粘贴文字作为原始资料')
  await field('标题').fill('指南')
  await field('正文').fill('ORBIT 39')
  await click('保存到原始资料')
  await page
    .locator('.k-reader')
    .getByText(/ORBIT 39/)
    .waitFor()
  await click('关闭详情')
  await click('筛选标签')
  await click('查看标签管理')
  await field('搜索标签或别名').waitFor()
  await click('返回全部资料')
  await button('打开「指南」').waitFor()
  await click('筛选内容状态')
  await page.getByRole('menuitem', { name: '无标签' }).click()
  await button('打开「指南」').waitFor()
  await click('清除所有筛选')
  assert.equal(await page.getByRole('button', { name: /集合/ }).count(), 0)
})
