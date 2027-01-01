// Public seam: isolated DSH main conversation and the real panel opened from it.
// Repository, delta provider and availability failures are external fixtures.
import { runSession } from './dsh-ui-test.mjs'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync, renameSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'

await runSession(async function mixedTransfer({ page, click, field, button, until, fixture }) {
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
  await field('脚本参数').fill('sensitive-2274')
  await page.getByLabel('同步模式', { exact: true }).selectOption('delta')
  await click('仅检查脚本配置，不执行脚本')
  await page.getByRole('checkbox', { name: '同意使用本机账号权限执行此脚本' }).check()
  await click('保存来源并立即同步')
  await result('变更流', /1 份变更/)
  const verifyMetadata = async () => {
    const reader = page.locator('.k-reader')
    await reader.getByText(/#巡检/).waitFor()
    await reader.getByText(/确认记录于三月/).waitFor()
  }
  await click('打开「上游资料」')
  await click('查看资料信息')
  await click('整理标签和摘要')
  await field('输入标签').fill('巡检')
  await field('摘要').fill('确认记录于三月')
  await click('保存标签和摘要')
  await verifyMetadata()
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

  const dir = join(fixture.cwd, '目录')
  mkdirSync(dir)
  writeFileSync(join(dir, '大文件.log'), ' '.repeat(3 * 1024 * 1024) + '不导出正文 ENCELADUS')
  writeFileSync(join(dir, '排除.txt'), '排除 VIN108')
  await click('查看知识源')
  await click('新增知识源')
  await field('来源名称').fill('本机资料')
  await field('目录或文件绝对路径').fill(dir)
  await click('检查来源范围与可读资料')
  await page.locator('.sync-preview').waitFor()
  await click('保存来源并立即同步')
  await result('本机资料', /2 份变更/)
  await click('打开「排除.txt」')
  await click('管理资料有效性与收录')
  await page.getByRole('menuitem', { name: '移除' }).click()
  await button('打开「排除.txt」').waitFor({ state: 'hidden' })
  await click('切换知识库')
  await click('新建知识库')
  await field('新建知识库').fill('其他库')
  await click('创建')
  await click('知识库设置')
  await click('查看数据管理')
  await click('导出知识库')
  await page.getByRole('checkbox', { name: '导出全部知识库' }).check()
  await field('导出目录').fill(fixture.cwd)
  await click('生成迁移文件')
  await page
    .getByText(/已导出至/)
    .first()
    .waitFor()
  const fileName = readdirSync(fixture.cwd).find((n) => n.endsWith('.dshkb'))
  const pkg = readFileSync(join(fixture.cwd, fileName))
  assert(pkg.includes('ALTA883'))
  assert(!pkg.includes('sensitive-2274'))
  assert(!pkg.includes('ENCELADUS'))
  assert(!pkg.includes('旧版资料'))
  assert(pkg.length < 100000)
  renameSync(repo, repo + '离线')
  renameSync(script, script + '离线')
  renameSync(dir, dir + '新位置')
  await click('导入知识库')
  await field('迁移文件路径').fill(join(fixture.cwd, fileName))
  await click('检查迁移文件')
  await page.getByLabel('选择导入范围').selectOption({ label: '上游有效性' })
  await click('确认导入')
  await page
    .getByText(/已导入.*3 个来源/)
    .first()
    .waitFor()
  await click('切换知识库')
  await button('上游有效性').waitFor()
  assert.equal(await button('其他库（副本）').count(), 0)
  await click('上游有效性（副本）')
  await click('查看全部资料')
  await click('打开「上游资料」')
  await page
    .locator('.k-reader')
    .getByText(/ALTA883/)
    .waitFor()
  await click('查看资料信息')
  await verifyMetadata()
  await click('关闭详情')
  await click('查看知识源')
  await button('重新连接 变更流').waitFor()
  await button('重新连接 远端分支').waitFor()
  await click('重新连接 本机资料')
  await field('目录或文件绝对路径').fill(dir + '新位置')
  await click('检查来源范围与可读资料')
  await page.locator('.sync-preview').waitFor()
  await click('保存来源并立即同步')
  await result('本机资料', /1 份变更/)
  await button('打开「大文件.log」').waitFor()
  assert.equal(await button('打开「排除.txt」').count(), 0)
  assert.deepEqual(readFileSync(join(fixture.cwd, fileName)), pkg)
})
