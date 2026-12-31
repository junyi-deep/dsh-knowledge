// 唯一验收入口为隔离 DSH 主会话及其真实面板。写入合成目录模拟编辑器连续保存。
import { runSession } from './dsh-ui-test.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'

await runSession(async function automatic({ click, button, field, fixture, page }) {
  await click('知识库')
  await button('新建知识库').waitFor({ timeout: 120000 })
  await click('新建知识库')
  await field('新建知识库').fill('自动处理')
  await click('创建')
  await click('查看知识源')
  const dir = join(fixture.cwd, '收录')
  mkdirSync(dir)
  writeFileSync(join(dir, '报告.md'), '原始版本')
  await click('新增知识源')
  await field('来源名称').fill('研究')
  await field('目录或文件绝对路径').fill(dir)
  await click('检查来源范围与可读资料')
  await page.locator('.sync-preview').waitFor()
  await click('保存来源并立即同步')
  const result = page.locator('tbody tr').filter({ hasText: '研究' }).locator('.sync-result')
  await result.filter({ hasText: '1 份变更' }).waitFor({ timeout: 45000 })
  for (let i = 0; i < 30; i++) {
    writeFileSync(join(dir, '报告.md'), '编辑器写入 ' + i)
    writeFileSync(join(dir, '补充.md'), '补充资料 ' + i)
  }
  await result.filter({ hasText: '2 份变更' }).waitFor({ timeout: 18000 })
  await click('查看运行记录')
  const runs = page.locator('tbody tr').filter({ hasText: '研究' })
  await runs.filter({ hasText: '自动更新' }).waitFor()
  assert.equal(await runs.count(), 2)
  await page.locator('.sync-head').getByRole('button', { name: '查看知识源', exact: true }).click()
  await click('查看知识源详情 研究')
  await page.getByLabel('此来源更新频率').selectOption('off')
  await page.getByText('偏好已保存', { exact: true }).waitFor()
  await click('返回上一级')
  writeFileSync(join(dir, '暂停.md'), '保持停用')
  await page.waitForTimeout(4000)
  await click('查看运行记录')
  await runs.filter({ hasText: '首次同步' }).waitFor()
  assert.equal(await runs.count(), 2)
})
