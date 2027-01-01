// A full-feed provider records actual executions. The only driver is the main DSH UI.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { runSession } from './dsh-ui-test.mjs'

async function reinclude({ page, click, field, button, fixture }) {
  const log = join(fixture.cwd, 'receipt')
  const script = join(fixture.cwd, 'feed.mjs')
  writeFileSync(
    script,
    `import { appendFileSync } from 'node:fs'
appendFileSync(new URL('receipt',import.meta.url),'run\\n')
const emit=r=>console.log(JSON.stringify(r))
emit({type:'begin',schemaVersion:1,batchId:'b',mode:'full'})
for(const title of ['资料甲','资料乙']) emit({type:'upsert',externalId:title,revision:'1',title,format:'text',content:'ORBIT-'+title})
emit({type:'end',complete:true,count:2})`,
  )
  await click('知识库')
  await button('新建知识库').waitFor({ timeout: 120000 })
  await click('新建知识库')
  await field('新建知识库').fill('重新收录')
  await click('创建')
  await click('查看知识源')
  await click('新增知识源')
  await click('接入拉取脚本')
  await field('来源名称').fill('脚本来源')
  await field('脚本绝对路径').fill(script)
  await click('仅检查脚本配置，不执行脚本')
  await page.getByRole('checkbox', { name: '同意使用本机账号权限执行此脚本' }).check()
  await click('保存来源并立即同步')
  await page
    .getByRole('row')
    .filter({ hasText: /2 份变更/ })
    .waitFor({ timeout: 45000 })
  await click('查看知识源详情 脚本来源')
  await click('查看已收录资料')
  const all = page.getByRole('checkbox', { name: '选择本页资料' })
  await all.check()
  await click('按归属移除所选资料')
  await click('管理排除项')
  await field('按名称查找资料').fill('资料甲')
  await button('重新收录「资料甲」').waitFor()
  assert.equal(await button('重新收录「资料乙」').count(), 0)
  await field('按名称查找资料').fill('')
  await button('重新收录「资料乙」').waitFor()
  await all.check()
  await click('重新收录所选资料')
  await page
    .getByText(/请单独执行脚本核对原件/)
    .first()
    .waitFor()
  assert.equal(readFileSync(log, 'utf8'), 'run\n')
}

async function reincludeAfterRestart({ click, button, page, fixture }) {
  const log = join(fixture.cwd, 'receipt')
  await click('知识库')
  await button('查看知识源').waitFor({ timeout: 120000 })
  await click('查看知识源')
  await click('查看知识源详情 脚本来源')
  await click('查看已收录资料')
  await click('管理排除项')
  for (const name of ['资料甲', '资料乙']) {
    await button('重新收录「' + name + '」').waitFor()
  }
  await page
    .getByText(/请单独执行脚本核对原件/)
    .nth(1)
    .waitFor()
  assert.equal(readFileSync(log, 'utf8'), 'run\n')
  await click('返回知识源详情')
  await click('返回全部知识源')
  await click('立即同步 脚本来源')
  await click('查看全部资料')
  for (const name of ['资料甲', '资料乙']) await button('打开「' + name + '」').waitFor({ timeout: 45000 })
  assert.equal(readFileSync(log, 'utf8'), 'run\nrun\n')
}

await runSession([reinclude, reincludeAfterRestart])
