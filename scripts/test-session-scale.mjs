// Opt-in acceptance through the real DSH session. Only synthetic DSHKB1
// input, visible controls and externally observable resources are used.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runSession } from './dsh-ui-test.mjs'

const list = (n, item) => Array.from({ length: n }, (_, i) => item(i))
const label = (i) => String(i).padStart(6, '0')
const digest = (data) => createHash('sha256').update(data).digest()
function sample(dir) {
  const sources = list(2000, (i) => ({
    id: randomUUID(),
    enabled: 0,
    config: { kind: 'local', name: '来源' + label(i), location: join(dir, label(i)) },
  }))
  const schedules = list(10000, (i) => ({
    sourceId: sources[i % sources.length].id,
    name: '任务' + label(i),
    enabled: 0,
    rule: { kind: 'interval' },
  }))
  const tags = list(20000, (i) => ({ id: randomUUID(), label: '标记' + label(i), pin: 0 }))
  const blobs = list(2000, (i) =>
    Buffer.from(list(50, (j) => '组件' + i + 'X' + j + '连接分区' + (i % 100) + 'X' + j + '。').join('\n')),
  )
  blobs.push(Buffer.from('值班手册 SHIFT-712'))
  const files = blobs.map((b) => ({ hash: digest(b).toString('hex'), size: b.length }))
  const documents = list(100000, (i) => ({
    id: randomUUID(),
    sourceId: 'manual',
    title: '资料' + label(i),
    location: '',
    url: '',
    summary: null,
    review: 0,
    archived: 0,
    expires: 0,
    replacement: '',
    expired: false,
    excluded: false,
    key: '',
    fingerprint: '',
    remote: '',
    content: { kind: 'body', ...files[Math.min(i, 2000)] },
  }))
  const marks = tags.map(({ id }, i) => ({ item: documents[i].id, tag: id, origin: 'user' }))
  const library = {
    id: randomUUID(),
    name: '值班中心',
    rules: '',
    budget: 6000,
    localIndex: false,
    sources,
    schedules,
    media: [],
    paused: [],
    daily: null,
    legacy: [],
    pausedMedia: [],
    tags,
    aliases: [],
    marks,
    decisions: [],
    documents,
  }
  const json = Buffer.from(JSON.stringify({ version: 1, libraries: [library], files }))
  const prefix = Buffer.alloc(44)
  prefix.write('DSHKB1\r\n')
  prefix.writeUInt32BE(json.length, 8)
  digest(json).copy(prefix, 12)
  const path = join(dir, 'sample.dshkb')
  writeFileSync(path, Buffer.concat([prefix, json, ...blobs]))
  console.log('Manifest bytes', json.length)
  return path
}

const failures = []
function summarize(name, times, goal) {
  const sorted = times.toSorted((a, b) => a - b)
  const quantile = (p) => sorted[Math.ceil(times.length * p) - 1]
  console.log(
    JSON.stringify({
      name,
      n: times.length,
      p50: quantile(0.5),
      p95: quantile(0.95),
      max: sorted.at(-1),
      ms: times.map(Math.round),
    }),
  )
  if (quantile(0.95) > goal) failures.push(name)
}

async function pages({ page, click }, name, selector, count = 50, next = '查看下一页') {
  const rows = page.locator(selector)
  const samples = []
  const seen = new Set()
  for (let n = 0; n <= 30; n++) {
    const previous = await rows.first().innerText()
    if (!n) for (const title of await rows.allInnerTexts()) seen.add(title)
    const start = performance.now()
    await click(next)
    await page.waitForFunction(
      ({ selector, count, previous }) => {
        const rows = document.querySelectorAll(selector)
        return (
          rows.length === count &&
          rows[0].innerText !== previous &&
          rows[0].getClientRects().length &&
          !rows[0].matches(':disabled,[aria-disabled=true]')
        )
      },
      { selector, count, previous },
      { timeout: 20000 },
    )
    const elapsed = performance.now() - start
    if (n) samples.push(elapsed)
    else console.log(name, 'first turn', elapsed)
    const titles = await rows.allInnerTexts()
    for (const title of titles) {
      assert(!seen.has(title), '页间重复 ' + title)
      seen.add(title)
    }
  }
  summarize(name, samples, 500)
}

async function filterSchedules({ field, page }) {
  const input = field('搜索定时任务')
  const feedback = []
  const results = []
  for (let i = 0; i <= 30; i++) {
    const match = label(8000 + i)
    await input.selectText()
    await page.keyboard.insertText(match.slice(0, -1))
    const start = performance.now()
    await page.keyboard.press(match.at(-1))
    await input.evaluate(async (el, value) => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      if (el.value !== value || el !== document.activeElement) throw Error('输入或焦点丢失')
    }, match)
    if (i) feedback.push(performance.now() - start)
    await page.waitForFunction((expected) => {
      const rows = document.querySelectorAll('.sync-title strong')
      return rows.length === 1 && rows[0].innerText === expected && !rows[0].closest('button').disabled
    }, '任务' + match)
    if (i) results.push(performance.now() - start)
  }
  summarize('input', feedback, 100)
  summarize('filter', results, 500)
}

let cold
await runSession(
  async function scale(ui) {
    const { page, button, click, field, fixture, shot } = ui
    console.log(
      'DSH start to composer',
      performance.now() - cold,
      'Chromium',
      page.context().browser().version(),
    )
    const began = performance.now()
    await click('知识库')
    await button('新建知识库').waitFor({ timeout: 120000 })
    console.log('First ready', performance.now() - began)
    await click('新建知识库')
    await field('新建知识库').fill('接收站')
    await click('创建')
    await click('知识库设置')
    await click('查看数据管理')
    await click('导入知识库')
    await field('迁移文件路径').fill(sample(fixture.cwd))
    await click('检查迁移文件')
    const start = performance.now()
    await button('确认导入').click({ timeout: 30000 })
    const checked = performance.now()
    console.log('Checked', checked - start)
    await button('打开导入的知识库 值班中心').click({ timeout: 900000 })
    const installed = performance.now()
    console.log('Installed', installed - checked)
    await button('查看全部资料').click({ timeout: 45000 })
    await page.getByText('100000 份可用', { exact: true }).waitFor({ timeout: 45000 })
    const docs = '.k-doc-row button.k-result'
    await page.locator(docs).nth(49).waitFor({ timeout: 45000 })
    console.log(
      'Docs ready',
      performance.now() - installed,
      await page.locator('.k-app:visible').boundingBox(),
    )
    await shot('scale-docs')
    async function runPages(...args) {
      try {
        await pages(ui, ...args)
      } catch (error) {
        failures.push(args[0] + ' ' + error.message)
        console.error('Page failed', args[0], error.message)
        await shot('scale-failed-' + args[0])
      }
    }
    await runPages('documents', docs, 50, '下一页')
    await click('筛选标签')
    await click('查看标签管理')
    await button('筛选 标记000000').waitFor()
    await runPages('tags', '.k-settings-list button.nav', 30, '下一页')
    await click('查看知识源')
    await button('查看知识源详情 来源000000').waitFor()
    await shot('scale-sources')
    await runPages('sources', '.sync-title button')
    await click('知识源列表更多操作')
    await page.getByRole('menuitem', { name: '跨来源管理定时任务' }).click()
    await field('搜索定时任务').waitFor()
    await page.locator('.sync-title strong').filter({ hasText: '任务' }).first().waitFor()
    await shot('scale-schedules')
    await runPages('schedules', '.sync-title button')
    try {
      await filterSchedules(ui)
    } catch (error) {
      failures.push('filter ' + error.message)
      console.error('Filter failed', error.message)
      await shot('scale-failed-filter')
    }
    await click('查看全部资料')
    await button('查看知识图谱').click({ timeout: 45000 })
    const meta = page.locator('.kr-meta')
    console.log('Graph', await meta.innerText({ timeout: 45000 }))
    await shot('scale-graph')
    assert((await page.locator('.kr-point').count()) <= 100)
    // Sample both ends of the relationship input. UI coverage counts
    // documents, not the total number of claims produced by extraction.
    for (const [item, region] of [
      ['组件0X0', '分区0X0'],
      ['组件1999X49', '分区99X49'],
    ]) {
      await field('搜索概念或关系').fill(item)
      const edge = button('查看关系证据 ' + item + ' · 连接 · ' + region)
      await edge.waitFor({ timeout: 180000 })
      await edge.press('Enter')
      await page
        .locator('.kr-quote')
        .filter({ hasText: item + '连接' + region })
        .first()
        .waitFor()
      console.log(item, await meta.innerText())
    }
    assert.deepEqual(failures, [], '超过 p95 目标')
  },
  {
    beforeStart() {
      cold = performance.now()
    },
  },
)
