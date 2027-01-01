// 只使用隔离 DSH 主会话和可达的真实面板。合成脚本的收据和放行文件均在隔离工作区内。
import { runSession } from './dsh-ui-test.mjs'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'

await runSession(async function scriptConsent({ click, field, button, page, fixture, until }) {
  const script = join(fixture.cwd, 'stream.mjs'),
    log = join(fixture.cwd, 'receipt.txt')
  writeFileSync(
    script,
    `import{appendFileSync,existsSync}from 'node:fs'
  appendFileSync(new URL('receipt.txt',import.meta.url),'run\\n')
  while(!existsSync(new URL('continue',import.meta.url)))await new Promise(r=>setTimeout(r,150))
  console.log(JSON.stringify({type:'begin',schemaVersion:1,batchId:'b',mode:'full'}))
  console.log(JSON.stringify({type:'end',complete:true,count:0}))`,
  )
  await click('知识库')
  await button('新建知识库').waitFor({ timeout: 120000 })
  await click('新建知识库')
  await field('新建知识库').fill('同步权限')
  await click('创建')
  await click('查看知识源')
  await click('新增知识源')
  await click('接入拉取脚本')
  await field('来源名称').fill('团队进展')
  await field('脚本绝对路径').fill(script)
  await click('仅检查脚本配置，不执行脚本')
  await page.getByRole('checkbox', { name: '同意使用本机账号权限执行此脚本' }).check()
  assert(!existsSync(log))
  await click('保存来源并立即同步')
  await until(() => existsSync(log), '未收到脚本收据')
  await click('查看知识源详情 团队进展')
  const title = field('修改来源名称')
  await title.fill('修订进展')
  await title.blur()
  await page.getByText('正在保存…', { exact: true }).waitFor({ state: 'hidden' })
  writeFileSync(join(fixture.cwd, 'continue'), 'yes')
  await page
    .locator('.sync-recent')
    .getByText(/无变更/)
    .first()
    .waitFor()
  await click('为此知识源新建计划')
  await field('任务名称').fill('例行检查')
  const permit = page.getByRole('checkbox', { name: '允许按计划执行此脚本' })
  await permit.waitFor()
  assert(!(await permit.isChecked()))
  assert(await button('保存定时任务').isDisabled())
  await permit.check()
  await click('保存定时任务')
  await button('保存定时任务').waitFor({ state: 'hidden' })
  await click('查看全部资料')
  await click('查看知识源')
  await button('查看知识源详情 修订进展').waitFor()
  await click('查看知识源详情 修订进展')
  await click('移除知识源')
  await page.getByText(/脚本停止执行/).waitFor()
  await click('确认移除来源')
  await click('撤销移除「修订进展」')
  await click('重新连接 修订进展')
  await page.getByText(/如需更改同步模式/).waitFor()
  await click('仅检查脚本配置，不执行脚本')
  await page.getByRole('checkbox', { name: /允许现有定时任务/ }).waitFor()
  assert(await button('保存来源并立即同步').isDisabled())
  assert.equal(readFileSync(log, 'utf8'), 'run\n')
})
