// Opt-in acceptance through the real DSH session. Only synthetic DSHKB1
// input, visible controls and externally observable resources are used.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { loadavg } from 'node:os'
import { existsSync, mkdirSync, readFileSync, renameSync, statfsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { importSample, writeSample } from './fixtures/scale.mjs'
import { runSession } from './dsh-ui-test.mjs'

const list = (n, item) => Array.from({ length: n }, (_, i) => item(i))
const label = (i) => String(i).padStart(6, '0')
const name = '运行记录规模'
const sizes = (process.env.DSH_HISTORY_SIZES || '100').split(',').map(Number)
const rounds = Number(process.env.DSH_HISTORY_ROUNDS || 3)
const active = sizes.at(-1)
assert(sizes.every((n, i) => n % 100 === 0 && n > (sizes[i - 1] || 0) && n <= 2000))
const total = sizes.reduce((sum, n) => sum + rounds * n, active)
assert(Number.isInteger(rounds) && rounds >= 1 && total <= 1000000)

function sample(dir) {
  const sources = list(Math.max(2000, active + 100), (i) => ({
    id: randomUUID(),
    enabled: i < active ? 1 : 0,
    config: { kind: 'local', name: '来源' + label(i), location: join(dir, label(i)) },
  }))
  for (const source of sources.slice(0, active)) mkdirSync(source.config.location)
  const schedules = list(10000, (i) => ({
    sourceId: sources[active + (i % (sources.length - active))].id,
    name: '任务' + label(i),
    enabled: 0,
    rule: { kind: 'interval' },
  }))
  const tags = list(20000, (i) => ({ id: randomUUID(), label: '标记' + label(i), pin: 0 }))
  const blobs = [Buffer.from('值班手册 SHIFT-712')]
  return writeSample(dir, { name, blobs, count: 100000, tags, sources, schedules })
}
function snapshot(fixture, stage) {
  const path = join(fixture.root, 'home', '.dsh', 'knowledge')
  const tree = execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,%cpu='], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map((line) => line.trim().split(/\s+/).map(Number))
  const children = new Set([process.pid])
  let rss = 0,
    cpu = 0
  for (const id of children)
    for (const [pid, parent, kb, load] of tree)
      if (parent === id) {
        children.add(pid)
        rss += kb
        cpu += load
      }
  console.log(
    JSON.stringify({
      stage,
      time: new Date(),
      load: loadavg()[0],
      cpu,
      rss,
      disk: Number(execFileSync('du', ['-sk', path], { encoding: 'utf8' }).split(/\s+/)[0]),
    }),
  )
}

const sync = (n) => '同步筛选结果（' + n + '）'
async function historyCount({ button, page, click }, source) {
  await click('查看知识源详情 ' + source)
  await button('查看运行记录').waitFor()
  const start = performance.now()
  await click('查看运行记录')
  let rowsSeen = 0,
    elapsed
  for (let n = 1; n <= 101; n++) {
    const rows = page.locator('.sync-run[aria-busy=false] tbody tr')
    await page
      .locator('.sync-footer')
      .getByText(new RegExp('^第 ' + n + ' 页 · [1-9]\\d* 条$'))
      .waitFor()
    await rows.first().waitFor()
    if (n === 1) elapsed = performance.now() - start
    const count = await rows.count()
    assert(count > 0 && count <= 100)
    assert.equal(await rows.filter({ hasText: source }).filter({ hasText: '成功' }).count(), count)
    rowsSeen += count
    const last = await button('查看下一页').isDisabled()
    assert.equal(await rows.filter({ hasText: '批量同步' }).count(), count - Number(last))
    if (last) {
      // Reconnecting a previously imported source is a manual sync.
      await rows.last().filter({ hasText: '手动' }).waitFor()
      return { rowsSeen, elapsed }
    }
    assert.equal(count, 100)
    // The page number may advance while the previous page is still mounted.
    const previous = await rows.first().elementHandle()
    await click('查看下一页')
    await previous.waitForElementState('hidden')
    await previous.dispose()
  }
  assert.fail('超出单来源可预期的历史页数')
}

async function audit(ui, expected, all) {
  const { field, button, click, shot } = ui
  const timings = []
  let checked = 0
  for (let group = 0; group < active; group += 100) {
    await field('搜索知识源').fill('来源' + label(group).slice(0, -2))
    await button(sync(100)).waitFor()
    await button('查看知识源详情 来源' + label(group + 99)).waitFor()
    const sampled = group === 0 ? [...list(31, (i) => i), 99] : [group, group + 99]
    for (const i of all ? list(100, (i) => group + i) : sampled) {
      const source = '来源' + label(i)
      const { rowsSeen, elapsed } = await historyCount(ui, source)
      if (i > 0 && i <= 30) timings.push(elapsed)
      checked += rowsSeen
      expected(i, rowsSeen)
      if (i % 100 === 99 || i === 0) await shot('history-' + source)
      await click('返回全部知识源')
    }
    console.log('Checked through', group + 99, 'rows', checked)
  }
  const sorted = timings.toSorted((a, b) => a - b)
  console.log({ checked, p50: sorted[14], p95: sorted[28], timings: timings.map(Math.round) })
  assert.equal(timings.length, 30)
  return { checked, p95: sorted[28] }
}

// Only --installed keeps an isolated profile after the harness stops. A
// checkpoint stores UI acknowledgments beside our inputs, never plugin data.
function checkpoint(fixture) {
  const path = join(fixture.cwd, 'history-progress.json')
  const persist = process.argv[2] === '--installed' && sizes.length === 1
  const last = persist && existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null
  if (last) {
    assert.equal(last.active, active)
    assert(Number.isInteger(last.round) && last.round >= 0 && last.round <= rounds)
  }
  return {
    last,
    save(round, pending = false) {
      if (!persist) return
      writeFileSync(path + '.tmp', JSON.stringify({ active, round, pending }), { flush: true })
      renameSync(path + '.tmp', path)
    },
  }
}
function checkSpace(fixture) {
  const { bavail, bsize } = statfsSync(fixture.root)
  const usedKiB = Number(execFileSync('du', ['-sk', fixture.root], { encoding: 'utf8' }).split(/\s+/)[0])
  console.log('Profile KiB', usedKiB, 'available KiB', Math.floor((bavail * bsize) / 1024))
  assert(usedKiB < 14 * 1024 ** 2 && bavail * bsize > 15 * 1024 ** 3, '隔离目录或剩余空间接近预算，已暂停')
}

await runSession(async function history(ui) {
  const { fixture, page, field, button, click, shot } = ui
  console.log('Start', new Date(), page.context().browser().version())
  const { last, save } = checkpoint(fixture)
  if (last) {
    await click('知识库')
    await button('切换知识库').waitFor({ timeout: 120000 })
    assert.equal(await button('切换知识库').innerText(), name)
  } else await importSample(ui, sample(fixture.cwd), name)
  await button('查看全部资料').click({ timeout: 45000 })
  await page.getByText('100000 份可用', { exact: true }).waitFor({ timeout: 45000 })
  snapshot(fixture, last ? 'restarted' : 'imported')
  await click('查看知识源')
  const input = field('搜索知识源')
  const state = page.getByLabel('筛选状态', { exact: true })
  const banner = page.locator('.sync-banner[role=status]')
  await input.waitFor()
  await page.getByLabel('选择每页数量').selectOption('100')
  let completed = 0
  if (last) {
    await state.selectOption('enabled')
    await button(sync(active)).waitFor()
    const observed = new Set()
    await audit(ui, (i, count) => observed.add(count - 1), last.pending)
    assert.equal(observed.size, 1, '来源历史数不一致，停止同步')
    completed = [...observed][0]
    assert(completed === last.round || (last.pending && completed === last.round + 1))
    console.log('Recovered', completed)
  }
  let connected = last ? active : 0
  for (const size of sizes) {
    await state.selectOption('')
    while (connected < size) {
      const first = '来源' + label(connected)
      await input.fill(first.slice(0, -2))
      await button(sync(100)).waitFor()
      await button('查看知识源详情 来源' + label(connected + 99)).waitFor()
      await click('集中重连本机来源和 Git 仓库')
      await click('确认按原路径重连')
      await page.getByText('已重连 100 个来源', { exact: true }).waitFor({ timeout: 180000 })
      await page
        .locator('tbody .sync-result')
        .filter({ hasText: '无变更' })
        .nth(99)
        .waitFor({ timeout: 120000 })
      connected += 100
      snapshot(fixture, 'connected ' + connected)
    }
    await input.fill('')
    await button('同步全部').waitFor()
    await state.selectOption('enabled')
    await button(sync(size)).waitFor()
    save(completed)
    const start = performance.now()
    for (let i = completed + 1; i <= rounds; i++) {
      if (i === completed + 1 || !(i % 50)) checkSpace(fixture)
      save(i - 1, true)
      const begin = performance.now()
      await click(sync(size))
      await banner
        .getByText('同步完成 ' + size + ' / ' + size + ' · 跳过 0 个来源', { exact: true })
        .waitFor({ timeout: 180000 })
      const ms = Math.round(performance.now() - begin)
      save(i)
      // The batch can finish between the list and summary reads. Refresh
      // the selection by using only the panel filters before another click.
      await state.selectOption('')
      await button('同步全部').waitFor()
      await page.locator('.sync-source[aria-busy=false]').waitFor()
      await state.selectOption('enabled')
      await button(sync(size)).waitFor()
      await page
        .locator('.sync-source[aria-busy=false] .sync-result')
        .filter({ hasText: '无变更' })
        .nth(99)
        .waitFor()
      if (i === 1 || i === rounds || i % 500 === 0) await shot('history-batch-' + size + '-' + i)
      await click('收起本次同步结果')
      await banner.waitFor({ state: 'hidden' })
      console.log(JSON.stringify({ size, round: i, ms, totalMs: Math.round(performance.now() - start) }))
      if (i <= 5 || !(i % 50) || i === rounds) snapshot(fixture, 'batch ' + i)
    }
  }

  checkSpace(fixture)
  const all = total === 1000000
  const { checked, p95 } = await audit(
    ui,
    (i, count) => assert.equal(count, 1 + rounds * sizes.filter((n) => i < n).length, '来源' + label(i)),
    all,
  )
  if (all) assert.equal(checked, total)
  console.log({ total, checked })
  snapshot(fixture, 'end')
  assert(p95 <= 500)
})
