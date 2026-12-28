// Offline worker integration. The model selects original quotes and relation
// endpoints; the plugin must re-check, group and update them in the real store.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { createKnowledge } from '../lib/host/service.mjs'
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-topics-')))
const calls = []
let offline = false
const start = () =>
  createKnowledge({
    dir,
    profile: 'test',
    resolveCredential: async () => undefined,
    askModel: async (prompt) => {
      const { title, segments } = JSON.parse(prompt.split('\n').at(-1))
      const t = segments[0]
      calls.push({ title, first: t.segment, size: prompt.length })
      if (offline && t.segment > 0) throw Error('offline')
      const names =
        title === '双主题'
          ? ['智能指针', '引用计数']
          : title === '长文'
            ? ['长文规则']
            : title === '碰撞'
              ? ['计时策略']
              : ['智能指针']
      return JSON.stringify({
        topics: names.map((name) => ({ name, quotes: [{ segment: t.segment, quote: t.text }] })),
        relations:
          title === '甲'
            ? [{ from: '智能指针', type: '依赖', to: '引用计数', segment: 0, quote: t.text }]
            : [],
        complete: true,
      })
    },
  })
let api = await start(),
  libraryId
const call = (op, i = {}) => api.call(op, { libraryId, ...i })
const library = async (name) => (libraryId = (await api.call('library.create', { name })).id)
const policy = (mode = 'auto', config = {}) =>
  call('publish.save', {
    sourceId: 'manual',
    expectedRevision: 0,
    enabled: true,
    authorized: true,
    confirmed: true,
    config: { mode, fusion: true, ...config },
  })
const doc = (title, text) => call('doc.add', { title, text })
const pages = async () => (await call('browse.list', { kind: 'page' })).items
const get = (id) => call('item.get', { id })
const batch = async (id) => {
  for (let j = 0; j < 200; j++) {
    const batchId = id || (await call('publish.list')).items[0]?.batchId
    if (batchId) {
      const { items } = await call('publish.list', { batchId })
      if (items.length && items.every((t) => !['queued', 'running'].includes(t.state))) return items
    }
    await wait(30)
  }
  throw Error('未完成整理')
}
const add = async (title, text, expected = 'published') => {
  const { id } = await doc(title, text)
  const items = await batch()
  for (const j of items) {
    assert.equal(j.doc, id)
    assert.equal(j.state, expected, j.reason)
  }
  return items[0]
}
try {
  await library('主题')
  await policy()
  const first = await add('甲', '智能指针依赖引用计数。')
  const b = await add('乙', '智能指针可用于资源管理。')
  assert.equal(b.page, first.page)
  const c = await add('丙', '智能指针依赖引用计数。')
  const p = await get(c.page)
  assert.equal(p.refs.length, 3)
  assert.equal((p.text.match(/智能指针依赖引用计数/g) || []).length, 1)
  assert.match(p.text, /资源管理/)
  assert.equal((await pages()).length, 1)
  assert.equal((await call('concept.graph')).documents, 3)
  assert(
    (await call('concept.graph')).edges.some((r) => r.fromName === '智能指针' && r.toName === '引用计数'),
  )
  const saved = await add('双主题', '智能指针中的引用计数用于共享所有权。')
  assert.equal((await batch(saved.batchId)).length, 2)
  assert.equal((await pages()).length, 2)
  const existing = await get(c.page)
  const revised = await call('draft.create', {
    pageId: existing.id,
    baseVersion: existing.version,
    title: existing.title,
    body: '人工补充',
    refs: existing.refs,
  })
  await call('draft.decide', { id: revised.id, state: 'approved', expectedRevision: 1 })
  const protect = await add('丁', '智能指针可以避免悬空指针。', 'pending')
  assert.match(protect.reason, /人工/)
  assert.equal((await get(c.page)).text, '人工补充')
  console.log('合并同名主题、同句多源、原文图谱、单文多主题和人工内容保护通过')
  await library('冲突')
  await policy()
  const one = await add('碰撞', '计时策略要求等待 20 分钟。')
  const two = await add('碰撞', '计时策略要求等待 35 分钟。', 'pending')
  assert.match(two.reason, /数值/)
  assert.equal((await call('draft.get', { id: two.draft })).refs.length, 2)
  assert.doesNotMatch((await get(one.page)).text, /35/)
  await library('属性冲突')
  await policy()
  await add('端口甲', '智能指针服务的默认端口为 8443。')
  const port = await add('端口乙', '智能指针服务的默认端口为 9443。', 'pending')
  assert.match(port.reason, /冲突/)
  await library('分段')
  await policy('auto', { limit: 750, daily: 30000 })
  const text = Array.from(
    { length: 14 },
    (_, i) => '长文规则第' + i + '条要求' + '在验收环节核对'.repeat(12) + '。',
  ).join('\n')
  offline = true
  const paused = await add('长文', text, 'failed')
  assert.equal((await pages()).length, 0)
  offline = false
  await api.close()
  api = await start()
  await call('publish.action', { batchId: paused.batchId, action: 'retry' })
  const final = (await batch(paused.batchId))[0]
  assert.equal(final.state, 'published', final.reason)
  assert(calls.filter((r) => r.title === '长文').every((r) => r.size <= 750))
  assert.equal(calls.filter((r) => r.title === '长文' && r.first === 0).length, 1)
  assert((await get(final.page)).refs.length > 1)
  await library('需审核')
  await policy('review')
  await add('甲', '智能指针依赖引用计数。', 'pending')
  assert.equal((await pages()).length, 0)
  console.log('数值冲突隔离、分段上限、重启后的断点重试和审核策略通过')
} finally {
  await api.close()
  rmSync(dir, { recursive: true, force: true })
}
