// Public seam: isolated DSH main conversation and the real panel opened from it.
// Repository, delta provider and availability failures are external fixtures.
import { runSession } from './dsh-ui-test.mjs'
import { execFileSync } from 'node:child_process'
import { writeFileSync, renameSync, unlinkSync, readdirSync, readFileSync } from 'node:fs'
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
  const broken = '<script>/* pending ALTA912 */</script>'
  writeFileSync(
    input,
    JSON.stringify([{ ...doc, revision: '2', expired: true, format: 'html', content: broken }]),
  )
  await click('查看知识源')
  await click('立即同步 变更流')
  await result('变更流', /1 份提取失败/)
  await click('打开「上游资料」')
  await page.locator('.k-reader').getByText('已过期', { exact: true }).waitFor()
  renameSync(script, script + '.offline')
  await click('重新提取此份资料')
  await page.getByText(/重试后仍无法提取。.*没有可提取的文字/).waitFor()
  renameSync(script + '.offline', script)
  await click('关闭详情')
  writeFileSync(input, '[]')
  await click('查看知识源')
  await click('立即同步 变更流')
  await result('变更流', /无变更/)
  await click('查看知识源')
  await click('查看知识源详情 变更流')
  await click('移除知识源')
  await page.getByText(/脚本停止执行/).waitFor()
  await click('确认移除来源')
  await click('查看回收站')
  await click('恢复「上游资料」')
  await click('打开恢复的知识库')
  await click('查看全部资料')
  await click('打开「上游资料」')
  await page
    .locator('.k-reader')
    .getByText(/ALTA883/)
    .waitFor()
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
  await click('打开「留存.md」')
  await click('管理资料有效性与收录')
  await page.getByRole('menuitem', { name: '移除' }).click()
  await button('打开「留存.md」').waitFor({ state: 'hidden' })
  git('-C', repo, 'mv', '留存.md', '改名.md')
  git('-C', repo, 'commit', '-m', 'rename')
  for (let n = 0; n < 2; n++) {
    await click('查看知识源')
    await click('立即同步 远端分支')
    await result('远端分支', /无变更/)
    await button('打开「说明.md」').waitFor()
    assert.equal(await button('打开「改名.md」').count(), 0)
  }
  writeFileSync(join(repo, '其他.md'), '保留一份')
  git('-C', repo, 'add', '.')
  unlinkSync(file)
  git('-C', repo, 'commit', '-am', 'v2')
  await click('查看知识源')
  await click('立即同步 远端分支')
  await result('远端分支', /2 份变更/)
  await button('打开「其他.md」').waitFor()
  assert.equal(await button('打开「说明.md」').count(), 0)
  await click('查看知识源')
  await click('查看知识源详情 远端分支')
  await click('移除知识源')
  await button('撤销移除「远端分支」').waitFor()
  await click('知识库设置')
  await click('查看数据管理')
  await click('导出知识库')
  await field('导出目录').fill(fixture.cwd)
  await click('生成迁移文件')
  await page
    .getByText(/已导出至/)
    .first()
    .waitFor()
  const pkg = join(
    fixture.cwd,
    readdirSync(fixture.cwd).find((n) => n.endsWith('.dshkb')),
  )
  for (const content of [broken, doc.content]) assert(readFileSync(pkg).includes(content))
  await click('导入知识库')
  await field('迁移文件路径').fill(pkg)
  await click('检查迁移文件')
  await click('确认导入')
  await page
    .getByText(/已导入/)
    .first()
    .waitFor()
  await click('切换知识库')
  await click('上游有效性（副本）')
  await click('查看全部资料')
  await click('打开「上游资料」')
  await page
    .locator('.k-reader')
    .getByText(/ALTA883/)
    .waitFor()
  await page.locator('.k-reader').getByText('已过期', { exact: true }).waitFor()
})
