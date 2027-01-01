// Public seam: the isolated conversation and its reachable knowledge panel.
import assert from 'node:assert/strict'
import { runSession } from './dsh-ui-test.mjs'

await runSession(async function intakeTrash({ page, click, button, field }) {
  await click('知识库')
  await button('新建知识库').waitFor({ timeout: 90000 })
  await click('新建知识库')
  await field('新建知识库').fill('原件')
  await click('创建')
  const add = async (name) => {
    await click('添加资料')
    await page.getByLabel('选择本地文档').setInputFiles({
      name,
      buffer: Buffer.from('SHARED-496'),
      mimeType: 'text/plain',
    })
  }
  await add('原名.txt')
  await click('查看已添加的资料')
  await click('管理资料有效性与收录')
  await page.getByRole('menuitem', { name: '移除', exact: true }).click()
  await button('关闭详情').waitFor({ state: 'hidden' })
  await add('同一内容.txt')
  await click('从回收站恢复「原名.txt」')
  assert.equal(await page.getByLabel('尚未接收的文件').count(), 0)
  await click('查看已添加的资料')
  await page
    .locator('.k-reader')
    .getByText(/SHARED-496/)
    .waitFor()
  await click('关闭详情')
  await button('打开「原名.txt」').waitFor()
  assert.equal(await button('打开「同一内容.txt」').count(), 0)
})
