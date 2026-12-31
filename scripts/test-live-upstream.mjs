// Public seam: isolated DSH main conversation and the real panel opened from it.
// Repository, delta provider and availability failures are external fixtures.
import { runSession } from './dsh-ui-test.mjs'
import { execFileSync } from 'node:child_process'
import { writeFileSync, renameSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'

await runSession(async function upstream({ page, click, field, button, until, fixture }) {
  await click('知识库')
  await button('新建知识库').waitFor({ timeout: 60000 })
  await click('新建知识库')
  await field('新建知识库').fill('上游有效性')
  await click('创建')
  const result = async (name, pattern) => {
    const row = page.locator('tbody tr').filter({ hasText: name }).locator('.sync-result')
    await until(async () => pattern.test(await row.innerText()), '未收到预期同步结果 ' + pattern)
    await click('查看全部资料')
  }
  const input = join(fixture.cwd, 'batch.json'),
    script = join(fixture.cwd, 'delta.mjs')
  writeFileSync(
    script,
    `import{readFileSync}from'node:fs'
const rows=JSON.parse(readFileSync(new URL('batch.json',import.meta.url),'utf8'))
const emit=row=>console.log(JSON.stringify(row))
emit({type:'begin',schemaVersion:1,batchId:'b',mode:'delta'})
for(const row of rows)emit(row)
emit({type:'end',complete:true,count:rows.length,nextCursor:String(rows.length)})`,
  )
  const doc = {
    type: 'upsert',
    externalId: 'ref',
    revision: '1',
    title: '上游资料',
    format: 'text',
    content: '证据 ALTA883',
  }
  writeFileSync(input, JSON.stringify([doc]))
  await click('查看知识源')
  await click('新增知识源')
  await click('接入拉取脚本')
  await field('来源名称').fill('变更流')
  await field('脚本绝对路径').fill(script)
  await page.getByLabel('同步模式', { exact: true }).selectOption('delta')
  await click('仅检查脚本配置，不执行脚本')
  await page.getByRole('checkbox', { name: '同意使用本机账号权限执行此脚本' }).check()
  await click('保存来源并立即同步')
  await result('变更流', /1 份变更/)
  writeFileSync(input, '[]')
  await click('查看知识源')
  await click('立即同步 变更流')
  await result('变更流', /无变更/)
  await click('打开「上游资料」')
  await page
    .locator('.k-reader')
    .getByText(/ALTA883/)
    .waitFor()
  await click('关闭详情')
  writeFileSync(input, JSON.stringify([{ ...doc, revision: '2', expired: true }]))
  await click('查看知识源')
  await click('立即同步 变更流')
  await result('变更流', /1 份变更|格式无效/)
  await click('打开「上游资料」')
  await page.locator('.k-reader').getByText('已过期', { exact: true }).waitFor()
  await click('关闭详情')
  const repo = join(fixture.cwd, '库')
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.email=fixture@example.invalid',
        '-c',
        'user.name=fixture',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: fixture.cwd, env: { ...fixture.env, GIT_CONFIG_GLOBAL: '/dev/null' } },
    )
  git('init', '-b', 'main', repo)
  const file = join(repo, '说明.md')
  writeFileSync(file, '旧版资料')
  writeFileSync(join(repo, '留存.md'), '继续可见')
  git('-C', repo, 'add', '.')
  git('-C', repo, 'commit', '-m', 'v1')
  await click('查看知识源')
  await click('新增知识源')
  await click('接入Git 仓库')
  await field('来源名称').fill('远端分支')
  await field('仓库地址').fill(repo)
  await click('检查来源范围与可读资料')
  await page.locator('.sync-preview').waitFor()
  await click('保存来源并立即同步')
  await result('远端分支', /2 份变更/)
  renameSync(repo, repo + '离线')
  await click('查看知识源')
  await click('立即同步 远端分支')
  await result('远端分支', /检查|失败|无法|不可用/)
  await button('打开「说明.md」').waitFor()
  renameSync(repo + '离线', repo)
  unlinkSync(file)
  git('-C', repo, 'commit', '-am', 'v2')
  await click('查看知识源')
  await click('立即同步 远端分支')
  await result('远端分支', /1 份变更/)
  await button('打开「留存.md」').waitFor()
  assert.equal(await button('打开「说明.md」').count(), 0)
})
