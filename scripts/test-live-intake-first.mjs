// Only use the isolated DSH main conversation and its knowledge panel.
import { runSession } from './dsh-ui-test.mjs'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'

await runSession(async function firstIntake({ page, click, button, field, fixture }) {
  const file = (text) => ({ name: '第一份.txt', mimeType: 'text/plain', buffer: Buffer.from(text) })
  const home = page.getByRole('heading', { name: '添加第一份资料' })
  const empty = async () => {
    await home.waitFor({ timeout: 5000 })
    assert.equal(await button('切换知识库').count(), 0)
  }
  await click('知识库')
  await button('添加资料').waitFor({ timeout: 120000 })
  await empty()
  await click('添加资料')
  await page.getByLabel('选择本地文档').setInputFiles(file(''))
  await page
    .getByRole('alert')
    .filter({ hasText: /非空文件/ })
    .waitFor()
  await click('关闭窗口')
  await empty()
  await click('添加资料')
  const code = join(fixture.cwd, 'example.ts')
  writeFileSync(code, 'export const answer=42')
  await field('本地路径或 Git 地址').fill(code)
  await click('添加来源')
  await button('添加文档和源码').waitFor()
  await click('关闭窗口')
  await empty()
  await click('添加资料')
  await click('更多方式，配置筛选规则、凭据或拉取脚本')
  await field('来源名称').fill('未提交')
  await click('返回上一级')
  await empty()
  await click('添加资料')
  await page.getByLabel('选择本地文档').setInputFiles(file('FIRST123'))
  await click('查看已添加的资料')
  await page
    .locator('.k-reader')
    .getByText(/FIRST123/)
    .first()
    .waitFor()
  assert.equal(await button('切换知识库').innerText(), '个人资料')
})
