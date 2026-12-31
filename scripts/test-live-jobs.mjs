// 唯一验收入口为隔离 DSH 主会话及从该会话可达的真实知识库面板。
// 通过断开临时目录模拟离线，仅观察用户能看到的状态和可读原文。
import { runSession } from './dsh-ui-test.mjs'
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

await runSession(async function resumeSource({ page, fixture, click, button, field }) {
  await click('知识库')
  await button('新建知识库').waitFor({ timeout: 120000 })
  await click('新建知识库')
  await field('新建知识库').fill('任务恢复')
  await click('创建')
  const dir = join(fixture.cwd, '挂载点')
  mkdirSync(dir)
  writeFileSync(join(dir, '离线资料.md'), '恢复后可读 5587')
  await click('查看知识源')
  await click('新增知识源')
  await field('来源名称').fill('外置资料')
  await field('目录或文件绝对路径').fill(dir)
  await click('检查来源范围与可读资料')
  await page.locator('.sync-preview').waitFor()
  renameSync(dir, dir + '-offline')
  await click('保存来源并立即同步')
  const result = page.locator('tbody tr').filter({ hasText: '外置资料' }).locator('.sync-result')
  await result.filter({ hasText: '自动等待' }).waitFor()
  renameSync(dir + '-offline', dir)
  await result.filter({ hasText: '1 份变更' }).waitFor({ timeout: 120000 })
  await click('查看全部资料')
  await click('打开「离线资料.md」')
  await page
    .locator('.k-reader')
    .getByText(/恢复后可读 5587/)
    .waitFor()
})
