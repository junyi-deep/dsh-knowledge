// Isolated DSH composer and panel only. The original stays outside the library.
import { runSession } from './dsh-ui-test.mjs'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'

await runSession(async function sourceRemoval({ page, click, field, button, fixture }) {
  const dir = join(fixture.cwd, '合同')
  mkdirSync(dir)
  const file = join(dir, '合同.md')
  writeFileSync(file, 'SyntheticOrbit AUTH488')
  await click('知识库')
  await button('新建知识库').waitFor({ timeout: 90000 })
  await click('新建知识库')
  await field('新建知识库').fill('项目')
  await click('创建')
  await click('查看知识源')
  await click('新增知识源')
  await field('来源名称').fill('合同')
  await field('目录或文件绝对路径').fill(dir)
  await click('检查来源范围与可读资料')
  await click('保存来源并立即同步')
  await page
    .getByRole('row')
    .filter({ hasText: /1 份变更/ })
    .waitFor()
  const chat = async () => {
    await page.getByText('New Session', { exact: true }).last().click()
    await click('配置当前会话的知识库')
    await field('搜索知识库、来源或路径').fill('合同')
  }
  const box = page.getByRole('checkbox', { name: '合同 · 项目', exact: true })
  await chat()
  await box.check()
  await click('查看当前会话的读取范围')
  await page.getByText('1 份可用', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await click('知识库')
  await click('查看知识源')
  await click('查看知识源详情 合同')
  await click('移除知识源')
  const dialog = page.getByRole('region', { name: '移除知识源' }).filter({ hasText: /单独授权/ })
  await dialog.waitFor({ timeout: 5000 })
  assert.match(await dialog.innerText(), /撤销.*不会恢复/)
  await click('确认移除来源')
  await click('撤销移除「合同」')
  await click('查看全部资料')
  await button('打开「合同.md」').waitFor()
  await chat()
  await box.waitFor()
  assert.equal(await box.isChecked(), false)
  assert.equal(readFileSync(file, 'utf8'), 'SyntheticOrbit AUTH488')
})
