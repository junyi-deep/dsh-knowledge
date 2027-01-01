// Opt-in. Count directed concept relations exposed by a packaged DSH session.
import assert from 'node:assert/strict'
import { loadavg } from 'node:os'
import { runSession } from './dsh-ui-test.mjs'
import { importSample, writeSample } from './fixtures/scale.mjs'

const name = '网络拓扑'
const groups = Array.from({ length: 500 }, (_, i) => '网络' + String(i).padStart(3, '0'))
function body(group) {
  const sentences = []
  for (let i = 0; i < 10; i++) {
    for (let j = 0; j < 20; j++) sentences.push(group + '组件' + i + '连接' + group + '分区' + j + '。')
  }
  return Buffer.from(sentences.join('\n'))
}

let start
await runSession(
  async function graph(ui) {
    const { page, button, field, fixture, shot } = ui
    console.log(
      'DSH start to composer',
      performance.now() - start,
      fixture.version,
      'Chromium',
      page.context().browser().version(),
    )
    const file = writeSample(fixture.cwd, { name, blobs: groups.map(body) })
    const installed = await importSample(ui, file, name)
    await button('查看全部资料').click({ timeout: 45000 })
    await button('查看知识图谱').click({ timeout: 45000 })
    const meta = page.locator('.kr-meta')
    console.log(
      'First graph',
      await meta.innerText({ timeout: 45000 }),
      await page.locator('.k-app:visible').boundingBox(),
    )
    await meta.filter({ hasText: '已分析 500 / 500 份' }).waitFor({ timeout: 600000 })
    console.log('Analysis ready', performance.now() - installed, await meta.innerText(), loadavg())
    await shot('graph-scale-ready')
    // The overview is truncated. Enumerate disjoint, bounded subgraphs only
    // after every document is analyzed. Never count quotes as separate edges.
    const edges = page.getByRole('button', { name: /^查看关系证据 / }).filter({ visible: true })
    const observed = new Set()
    const times = []
    const started = performance.now()
    const input = field('搜索概念或关系')
    for (const group of groups) {
      const began = performance.now()
      await input.fill(group)
      const first = button('查看关系证据 ' + group + '组件0 · 连接 · ' + group + '分区0')
      await first.waitFor()
      const elapsed = performance.now() - began
      if (group === groups[0]) console.log('First query', elapsed)
      else times.push(elapsed)
      const status = await meta.innerText()
      assert.match(status, /已分析 500 \/ 500 份 · 100%/)
      assert.match(status, /30 个概念 · 200 条关系/)
      assert.doesNotMatch(status, /仅显示部分节点/)
      const labels = await edges.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')))
      assert.equal(labels.length, 200, group)
      for (const label of labels) {
        const claim = /^查看关系证据 (网络\d{3})组件[0-9] · 连接 · \1分区(?:[0-9]|1[0-9])$/u.exec(label)
        assert.equal(claim?.[1], group, label)
        assert(!observed.has(label), 'Duplicate ' + label)
        observed.add(label)
      }
      if (observed.size % 10000 === 0) console.log('Distinct relations', observed.size, 'load', loadavg()[0])
      if (group === groups[0] || group === groups.at(-1)) {
        const last = group === groups.at(-1)
        const edge = last ? button('查看关系证据 网络499组件9 · 连接 · 网络499分区19') : first
        await edge.press('Enter')
        const quote = last ? '网络499组件9连接网络499分区19' : '网络000组件0连接网络000分区0'
        const evidence = page.locator('.kr-quote').filter({ hasText: quote })
        await evidence.waitFor()
        console.log('Evidence', await evidence.innerText())
        await shot('graph-scale-' + group)
      }
    }
    assert.equal(observed.size, 100000, 'Distinct directed relations')
    times.sort((a, b) => a - b)
    console.log(
      'Enumeration',
      performance.now() - started,
      'Warm queries',
      times.length,
      'p50',
      times[Math.ceil(times.length * 0.5) - 1],
      'p95',
      times[Math.ceil(times.length * 0.95) - 1],
      'max',
      times.at(-1),
    )
  },
  {
    beforeStart() {
      start = performance.now()
    },
  },
)
