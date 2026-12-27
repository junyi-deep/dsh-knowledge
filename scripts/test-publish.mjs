// No external services. Exercise the real worker and its database, with an
// in-memory deterministic responder to control model failures and timing.
import { createKnowledge } from '../lib/host/service.mjs'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'

const temp = mkdtempSync(join(tmpdir(), 'dsh-knowledge-publish-'))
let behavior = 'normal'
let blocker
const requests = []
const start = () =>
  createKnowledge({
    dir: join(temp, 'db'),
    profile: 'test',
    resolveCredential: async () => undefined,
    askModel: async (prompt) => {
      requests.push(prompt)
      if (behavior === 'offline') throw Error('private response')
      if (behavior === 'block') await blocker.promise
      const { title, segments } = JSON.parse(prompt.split('\n').at(-1))
      const quote = segments.at(-1).text
      return JSON.stringify({
        title,
        body: behavior === 'invented' ? '缺少证据的内容' : quote,
        complete: true,
        quotes: [{ segment: segments.length - 1, quote: behavior === 'mismatch' ? '不存在的声称' : quote }],
      })
    },
  })
let api = await start()
let libraryId
const call = (op, args = {}) => api.call(op, { libraryId, requestId: crypto.randomUUID(), ...args })
const fresh = async (name) => {
  libraryId = (await call('library.create', { name })).id
}
const config = (data = {}, extra = {}) =>
  call('publish.save', {
    sourceId: 'manual',
    expectedRevision: 0,
    authorized: true,
    enabled: true,
    confirmed: true,
    config: { mode: 'auto', ...data },
    ...extra,
  })
const doc = (title, text) => call('doc.add', { title, text })
const pages = async () => (await call('browse.list', { kind: 'page' })).items
const drafts = async () => (await call('draft.list')).items
const batches = async () => (await call('publish.list')).items
const rows = async (batchId) => (await call('publish.list', { batchId })).items
const act = (batchId, action, id) => call('publish.action', { batchId, action, id, confirmed: true })
async function until(fn, description) {
  for (let n = 0; n < 200; n++) {
    const v = await fn()
    if (v) return v
    await wait(30)
  }
  throw Error('未等到 ' + description)
}
const state = async (expected, batchId) =>
  until(async () => {
    const batch = batchId || (await batches())[0]?.batchId
    if (!batch) return
    return (await rows(batch)).find((j) => j.state === expected)
  }, expected)
try {
  await fresh('手动来源')
  const one = await doc('预存甲', '预存甲需要先核对。')
  await doc('预存乙', '预存乙可直接阅读。')
  await assert.rejects(config({}, { authorized: false }), /确认/)
  await assert.rejects(config({}, { confirmed: false }), /确认/)
  await assert.rejects(config({}, { trial: true }), /试跑/)
  assert.equal(requests.length, 0)
  await config()
  assert.equal((await batches()).length, 0)
  const args = { sourceId: 'manual', ids: [one.id], expectedRevision: 1, authorized: true, confirmed: true }
  const job = await call('publish.run', args)
  const published = await state('published', job.batchId)
  assert.equal((await call('publish.run', args)).added, 0)
  assert.equal((await pages()).length, 1)
  assert.equal(requests.length, 1)
  assert(!requests[0].includes('预存乙'))
  const target = await call('item.get', { id: published.page })
  const draft = await call('draft.create', {
    pageId: target.id,
    baseVersion: target.version,
    title: target.title,
    body: '人工更新',
  })
  await call('draft.decide', { id: draft.id, expectedRevision: 1, state: 'approved' })
  assert.equal((await act(job.batchId, 'rollback')).skipped, 1)
  assert.equal((await call('item.get', { id: target.id })).text, '人工更新')
  console.log('手动来源授权、按选中资料补处理、输入幂等和批次撤回时保护后续修改通过')

  await fresh('预算')
  await config({ limit: 500, daily: 500 })
  const count = requests.length
  await doc('过长', '大'.repeat(900))
  assert.match((await state('failed')).reason, /单次上限/)
  assert.equal(requests.length, count)
  await doc('第一份', '短内容。')
  await state('published')
  await doc('第二份', '第二份资料。')
  assert.match((await state('failed')).reason, /今日发送预算/)
  assert.equal(requests.length, count + 1)
  console.log('超出单次和每日字符上限时没有继续发出模型请求')

  await fresh('失败与证据')
  await config()
  behavior = 'offline'
  await doc('临时离线', '保留全部原始资料。')
  const failure = await state('failed')
  assert(!failure.reason.includes('private response'))
  assert.equal((await pages()).length, 0)
  behavior = 'normal'
  await act(failure.batchId, 'retry', failure.id)
  await state('published', failure.batchId)
  behavior = 'invented'
  await doc('捏造', '仅有这句原文。')
  const invented = await state('pending')
  assert.match(invented.reason, /非原文/)
  behavior = 'mismatch'
  await doc('不匹配', '应当拦截错误引文。')
  const mismatch = await state('pending')
  assert.match(mismatch.reason, /证据不完整/)
  await assert.rejects(
    call('draft.decide', { id: mismatch.draft, state: 'approved', expectedRevision: 1 }),
    /补充资料/,
  )
  assert.equal((await pages()).length, 1)
  console.log('模型失败可重试，错误引文与擅自改写的结论仅进入审核')

  await fresh('暂停与恢复')
  await config()
  behavior = 'block'
  blocker = Promise.withResolvers()
  await doc('暂停', '暂停后才能再继续。')
  const pausing = await state('running')
  await act(pausing.batchId, 'pause')
  blocker.resolve()
  await state('paused', pausing.batchId)
  await api.close()
  behavior = 'normal'
  api = await start()
  assert.equal((await pages()).length, 0)
  await act(pausing.batchId, 'resume')
  await state('published', pausing.batchId)
  assert.equal((await pages()).length, 1)
  behavior = 'block'
  blocker = Promise.withResolvers()
  await doc('撤销', '不得进入发布或草稿。')
  const revoke = await state('running')
  await config({ mode: 'collect' }, { expectedRevision: 1 })
  blocker.resolve()
  await state('canceled', revoke.batchId)
  await wait(150)
  assert.equal((await pages()).length, 1)
  assert.equal((await drafts()).length, 0)
  console.log('暂停、重启恢复和发送期间撤销后台处理权限通过')

  await fresh('停用来源')
  const dir = join(temp, 'source')
  mkdirSync(dir)
  writeFileSync(join(dir, '资料.md'), '来源停用后阻止写入。')
  const { token } = await call('source.preview', { config: { name: '演练源', kind: 'local', location: dir } })
  const { id } = await call('source.save', { token, confirmed: true })
  await config({}, { sourceId: id })
  blocker = Promise.withResolvers()
  const run = await call('run.start', { sourceId: id })
  await state('running', run.id)
  await call('source.change', { id, action: 'disable', expectedRevision: 1 })
  blocker.resolve()
  await state('canceled', run.id)
  assert.equal((await call('publish.policy', { sourceId: id })).enabled, false)
  assert.equal((await drafts()).length + (await pages()).length, 0)
  console.log('已停用来源的在途模型结果被丢弃，原文与整理状态独立')
} finally {
  blocker?.resolve()
  await api.close()
  rmSync(temp, { recursive: true, force: true })
}
