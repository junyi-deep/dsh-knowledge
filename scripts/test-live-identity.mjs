// Only the main DSH conversation, its source inspector and real synthetic files.
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runSession } from './dsh-ui-test.mjs'
import assert from 'node:assert/strict'

await runSession(async function identity({ click, button, field, page, fixture }) {
  await click('知识库')
  await button('新建知识库').waitFor({ timeout: 120000 })
  await click('新建知识库')
  await field('新建知识库').fill('身份复核')
  await click('创建')
  await click('查看知识源')
  const dir = join(fixture.cwd, '原件')
  mkdirSync(dir)
  const files = ['甲.md', '乙.md']
  for (const name of files) writeFileSync(join(dir, name), '初稿 ' + name)
  await click('新增知识源')
  await field('来源名称').fill('说明')
  await field('目录或文件绝对路径').fill(dir)
  await click('检查来源范围与可读资料')
  await click('保存来源并立即同步')
  await page
    .getByRole('row')
    .filter({ hasText: /2 份变更/ })
    .waitFor({ timeout: 60000 })
  await click('查看全部资料')
  await page.getByRole('checkbox', { name: '选择本页资料' }).check()
  await click('归档所选资料')
  await page.getByText(/归档成功 2 份/).waitFor()
  await click('查看知识源')
  for (const name of files) writeFileSync(join(dir, name + '.tmp'), '更新 ' + name)
  for (const name of files) renameSync(join(dir, name + '.tmp'), join(dir, name))
  await click('立即同步 说明')
  await click('查看待确认差异 说明')
  await click('只看需要核对身份的文件')
  await page.getByLabel('核对 甲.md').selectOption('same')
  await click('采用建议并同步')
  await page.locator('.sync-overview').getByText('成功', { exact: true }).waitFor()
  await click('查看全部资料')
  await page.getByText('1 份可用', { exact: true }).waitFor()
  await button('打开「甲.md」').getByText('已归档').waitFor()
  assert.doesNotMatch(await button('打开「乙.md」').innerText(), /已归档/)
})
