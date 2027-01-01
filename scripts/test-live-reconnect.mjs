// Import through the public panel, then reconnect only the reviewed local roots.
import assert from 'node:assert/strict'
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runSession } from './dsh-ui-test.mjs'

await runSession(async function reconnect({ page, fixture, click, button, field }) {
  await click('知识库')
  await button('新建知识库').waitFor({ timeout: 90000 })
  await click('新建知识库')
  await field('新建知识库').fill('迁移连接')
  await click('创建')
  await click('查看知识源')
  for (const name of ['北区', '南区']) {
    const dir = join(fixture.cwd, name)
    mkdirSync(dir)
    writeFileSync(join(dir, name + '.txt'), name + ' ORIGINAL')
    await click('新增知识源')
    await field('来源名称').fill(name)
    await field('目录或文件绝对路径').fill(dir)
    await click('检查来源范围与可读资料')
    await click('保存来源并立即同步')
    await page
      .getByRole('row')
      .filter({ hasText: name })
      .filter({ hasText: /1 份变更/ })
      .waitFor()
  }
  await click('知识库设置')
  await click('查看数据管理')
  await click('导出知识库')
  await field('导出目录').fill(fixture.cwd)
  await click('生成迁移文件')
  await page.getByText(/已导出至/).waitFor()
  await click('导入知识库')
  await field('迁移文件路径').fill(
    join(
      fixture.cwd,
      readdirSync(fixture.cwd).find((n) => n.endsWith('.dshkb')),
    ),
  )
  await button('确认导入').waitFor({ timeout: 10000 })
  await click('确认导入')
  await click('打开导入的知识库 迁移连接（副本）')
  await click('查看知识源')
  await button('重新连接 北区').waitFor()
  await button('重新连接 南区').waitFor()
  await click('集中重连本机来源和 Git 仓库')
  const panel = page.getByRole('dialog', { name: '核对本机来源' })
  assert.match(await panel.innerText(), /北区/)
  assert.match(await panel.innerText(), /南区/)
  await click('确认按原路径重连')
  await page.getByText(/已重连 2 个来源/).waitFor({ timeout: 60000 })
  await click('查看全部资料')
  await button('打开「北区.txt」').waitFor({ timeout: 45000 })
  await button('打开「南区.txt」').waitFor({ timeout: 45000 })
})
