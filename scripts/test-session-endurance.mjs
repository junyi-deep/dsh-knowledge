// Only the installed DSH conversation and knowledge panel drive behavior.
// The pull script and loopback model record external effects, including duplicates.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync, existsSync, readdirSync, unlinkSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { runSession } from './dsh-ui-test.mjs'

function resources(fixture, stage) {
  const root = join(fixture.root, 'home', '.dsh', 'knowledge')
  const ps = execFileSync('ps', ['-axo', 'pid=,ppid=,rss='], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map((line) => line.trim().split(/\s+/).map(Number))
  const rss = (parent) =>
    ps.filter(([, p]) => p === parent).reduce((sum, [pid, , kb]) => sum + kb + rss(pid), 0)
  const diskKiB = Number(execFileSync('du', ['-sk', root], { encoding: 'utf8' }).split(/\s+/)[0])
  const paths = readdirSync(root, { recursive: true })
  const temp = paths.filter(
    (path) =>
      /\/staging\/|\.tmp$|\.md\.[\da-f-]{36}$/.test(path) &&
      lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile(),
  )
  const bodies = paths.filter((path) => /\/excerpts\/[^/]+\.md$/.test(path))
  const result = { diskKiB, rssKiB: rss(process.pid), staged: temp.length, bodies: bodies.length }
  console.log(stage, result)
  return result
}

const observed = []
const access = '配置当前会话的知识库'
const marker = (i) => 'SHIFT' + String(1000 + i)
const runs = 52
await runSession(
  async function endurance({ page, fixture, field, button, click, until, shot }) {
    const started = performance.now()
    await click('知识库')
    await button('新建知识库').waitFor({ timeout: 120000 })
    await click('新建知识库')
    await field('新建知识库').fill('值班资料')
    await click('创建')
    await click('查看知识源')
    const file = (name) => join(fixture.cwd, name)
    const script = file('shift.mjs')
    writeFileSync(
      script,
      `import {appendFileSync,existsSync,readFileSync} from 'node:fs'
import {setTimeout as wait} from 'node:timers/promises'
const path=name=>new URL(name,import.meta.url)
const n=Number(readFileSync(path('turn'),'utf8'))
appendFileSync(path('runs'), n+'\\n')
while(existsSync(path('hold'))) await wait(50)
const send=r=>console.log(JSON.stringify(r))
send({type:'begin',schemaVersion:1,batchId:String(n),mode:'full'})
const doc=(externalId,content)=>send({type:'upsert',externalId,title:externalId,revision:String(n),format:'text',content})
doc('交接','SyntheticOrbit SHIFT'+(1000+n))
if(n%2) doc('临时','WEEKLY'+n)
send({type:'end',complete:true,count:1+n%2})`,
    )
    const receipts = () =>
      existsSync(file('runs')) ? readFileSync(file('runs'), 'utf8').trim().split('\n').map(Number) : []
    await click('新增知识源')
    await click('接入拉取脚本')
    await field('来源名称').fill('排班表')
    await field('脚本绝对路径').fill(script)
    await click('仅检查脚本配置，不执行脚本')
    await page.getByRole('checkbox', { name: '同意使用本机账号权限执行此脚本' }).check()
    writeFileSync(file('turn'), '0')
    await click('保存来源并立即同步')
    const result = page.locator('tbody .sync-result')
    await result.filter({ hasText: '1 份变更' }).waitFor({ timeout: 45000 })
    const other = await page.context().newPage()
    other.setDefaultTimeout(15000)
    await other.goto(page.url())
    await other.locator('[data-composer-input=true]').first().waitFor()
    const press = (name) => other.getByRole('button', { name, exact: true }).first().click()
    const searchTimes = []
    const modelTurns = []
    const read = async (n) => {
      await press('知识搜索 · ⌘ K / Ctrl K')
      const input = other.getByRole('textbox', { name: '搜索知识' })
      await input.fill(marker(n))
      const from = performance.now()
      await input.press('Enter')
      const hit = other
        .locator('.k-hits .k-result')
        .filter({ hasText: marker(n) })
        .first()
      await hit.click()
      await other
        .locator('.k-reading')
        .filter({ hasText: marker(n) })
        .first()
        .waitFor()
      searchTimes.push(Math.round(performance.now() - from))
      await press('关闭详情')
    }
    const exchange = async () => {
      const draft = other.locator('[data-composer-input=true]').first()
      const ask = async (question) => {
        await draft.fill(question + ' SyntheticOrbit')
        await press('Send message')
      }
      await press(access)
      await other.getByRole('checkbox', { name: '值班资料' }).check()
      await other.keyboard.press('Escape')
      let sent = performance.now()
      await ask('授权核对')
      await until(
        () => observed.some((r) => r.results.some((t) => t.includes(marker(0)))),
        '授权后未得到旧版有效原文',
      )
      modelTurns.push(Math.round(performance.now() - sent))
      await other.getByText('Synthetic fixture', { exact: true }).first().waitFor()
      await press(access)
      await press('查看当前会话的读取范围')
      await press('清空当前会话的全部知识库选择')
      await other.getByRole('button', { name: '撤销清空选择' }).waitFor()
      await other.keyboard.press('Escape')
      sent = performance.now()
      await ask('撤权核对')
      const denied = await until(
        () => observed.find((r) => r.kind === 'agent' && r.prompt.includes('撤权核对')),
        '未收到撤权请求',
      )
      modelTurns.push(Math.round(performance.now() - sent))
      assert.deepEqual(denied.tools, [])
      await other
        .getByText(/Synthetic result — no knowledge access/)
        .last()
        .waitFor()
      await other.getByText('New Session', { exact: true }).first().click()
      await other.getByText('New Session', { exact: true }).nth(1).waitFor()
      await press(access)
      await other.getByText('未选择资料', { exact: true }).waitFor()
      await other.keyboard.press('Escape')
      await press('知识库')
    }
    resources(fixture, 'ready')
    const timings = []
    for (let i = 1; i < runs; i++) {
      writeFileSync(file('turn'), String(i))
      const inspect = i % 10 === 1
      if (inspect) writeFileSync(file('hold'), '')
      const begin = performance.now()
      await click('立即同步 排班表')
      await until(() => receipts().length >= i + 1, '未收到脚本收据 ' + i)
      try {
        if (inspect) {
          await click('立即同步 排班表')
          if (i === 1) await exchange()
          await read(i - 1)
          resources(fixture, 'during ' + i)
        }
      } finally {
        if (inspect) unlinkSync(file('hold'))
      }
      await page
        .locator('tbody .sync-rate')
        .filter({ hasText: 1 + (i % 2) + ' 份' })
        .waitFor({ timeout: 25000 })
      await page.locator('tbody .sync-state').filter({ hasText: '可用' }).waitFor({ timeout: 25000 })
      assert.equal(receipts().length, i + 1)
      if (i % 10 === 0) console.log('Committed', i)
      if (!inspect) timings.push(Math.round(performance.now() - begin))
    }
    await read(runs - 1)
    await other.close()
    await click('查看知识源详情 排班表')
    await click('查看运行记录')
    await page.getByLabel('选择每页数量').selectOption('25')
    const rows = page.locator('tbody tr')
    for (let n = 1; n <= 3; n++) {
      await page
        .locator('.sync-footer')
        .getByText('第 ' + n + ' 页 · ' + (n === 3 ? 2 : 25) + ' 条')
        .waitFor()
      assert.equal(await rows.count(), n === 3 ? 2 : 25)
      if (n < 3) await click('查看下一页')
    }
    await rows.filter({ hasText: '首次同步' }).waitFor()
    await shot('endurance-history')
    assert.deepEqual(
      receipts(),
      Array.from({ length: runs }, (_, i) => i),
    )
    console.log({ duration: Math.round(performance.now() - started), searchTimes, timings, modelTurns })
    resources(fixture, 'after')
    await page.waitForTimeout(15000)
    const end = resources(fixture, 'idle')
    assert.equal(end.staged, 0)
    assert.equal(end.bodies, 2, '结束后应只剩当前交接正文和临时正文')
  },
  { observe: (r) => observed.push(r) },
)
