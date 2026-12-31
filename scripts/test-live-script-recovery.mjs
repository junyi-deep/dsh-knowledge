// 唯一验收入口为隔离 DSH 主会话及可达的真实插件面板。
// 脚本写出外部收据后阻塞，宿主退出时无法确认副作用是否完成。
import assert from 'node:assert/strict'
import { runSession } from './dsh-ui-test.mjs'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
let log
await runSession([
  async function startScript({ page, fixture, click, button, field, until }) {
    await click('知识库')
    await button('新建知识库').waitFor({ timeout: 120000 })
    await click('新建知识库')
    await field('新建知识库').fill('执行记录')
    await click('创建')
    const script = join(fixture.cwd, '收据.mjs')
    log = join(fixture.cwd, 'receipt.txt')
    writeFileSync(
      script,
      `import {appendFileSync, existsSync} from 'node:fs'
const file=new URL('receipt.txt',import.meta.url)
const second=existsSync(file)
appendFileSync(file,'receipt\\n')
if(!second) setTimeout(()=>process.exit(1),30000)
else {
console.log(JSON.stringify({type:'begin',schemaVersion:1,batchId:'batch',mode:'full'}))
console.log(JSON.stringify({type:'end',complete:true,count:0}))
}`,
    )
    await click('查看知识源')
    await click('新增知识源')
    await click('接入拉取脚本')
    await field('来源名称').fill('账单')
    await field('脚本绝对路径').fill(script)
    await click('仅检查脚本配置，不执行脚本')
    await page.getByRole('checkbox', { name: '同意使用本机账号权限执行此脚本' }).check()
    assert(!existsSync(log))
    await click('保存来源并立即同步')
    await until(() => existsSync(log), '未取得脚本收据')
  },
  async function checkScript({ page, click, button }) {
    await click('知识库')
    await button('查看知识源').waitFor({ timeout: 120000 })
    await click('查看知识源')
    const result = page.locator('tbody tr').filter({ hasText: '账单' }).locator('.sync-result')
    await result.filter({ hasText: '执行结果不明' }).waitFor()
    await click('立即同步 账单')
    await page
      .getByText(/可能重复写入/)
      .first()
      .waitFor()
    assert.equal(readFileSync(log, 'utf8'), 'receipt\n')
    await click('已核对，重新执行')
    await result.filter({ hasText: '无变更' }).waitFor()
    assert.equal(readFileSync(log, 'utf8'), 'receipt\nreceipt\n')
  },
])
