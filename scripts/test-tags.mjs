// Exercise the owner workflow through the packaged worker. All documents are synthetic.
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { createKnowledge } from '../lib/host/service.mjs'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'kb-labels-')))
const dir = join(root, 'profile')
const start = () => createKnowledge({ dir, profile: 'labels', resolveCredential: async () => undefined })
let api
try {
  api = await start()
  const { id: libraryId } = await api.call('library.create', { name: '标签测试' })
  const { id: other } = await api.call('library.create', { name: '另一个库' })
  const call = (op, data = {}) => api.call(op, { libraryId, ...data })
  const add = async (title, text, tags = []) => (await call('doc.add', { title, text, tags })).id
  const get = (id) => call('item.get', { id })
  const analyze = (input = {}) => call('tag.analyze', input)
  const one = async (id) => (await analyze({ docIds: [id] })).items[0]
  const pick = ({ id, version, revision }, ...tags) => ({ id, version, revision, tags })
  const apply = (items, requestId) => call('tag.apply', { items, requestId })
  const { presets, items } = await call('tag.list')
  assert.equal(items.length, 0)
  assert(presets.includes('技术文档') && presets.includes('会议纪要'))
  const seed = await add('模板', '会前准备。', ['技术文档'])
  const grantTag = (await get(seed)).tags[0].id
  const session = { sessionId: 'agent' }
  await call('grant.set', { ...session, expectedRevision: 0, raw: { tagIds: [grantTag] } })
  const needle = 'OrbitScan'
  const search = () => api.call('knowledge_search', { libraryId, query: needle }, session)
  const a = await add('北港接口文档', needle + ' 数据库接口 #端到端。\n产品需求和里程碑。', ['里程碑'])
  const b = await add('北港专项', '会议纪要。参会人。待办。')
  const c = await add('手册', '甲。'.repeat(7000) + '\n#中间标记 \n' + '乙。'.repeat(7000) + '\n#末尾标记')
  const before = await get(a)
  const first = await one(a)
  assert(first.suggestions.includes('技术文档'))
  assert(first.suggestions.includes('端到端'))
  assert(!first.suggestions.includes('里程碑'))
  assert.equal((await search()).total, 0)
  assert.deepEqual((await get(a)).tags, before.tags)
  assert.equal((await get(a)).version, before.version)
  assert.equal((await analyze({ query: '北港' })).total, 2)
  const left = await analyze({ query: '北港', limit: 1 })
  const right = await analyze({ query: '北港', limit: 1, offset: 1 })
  assert.notEqual(left.items[0].id, right.items[0].id)
  assert.deepEqual(new Set([left.items[0].id, right.items[0].id]), new Set([a, b]))
  assert.equal((await analyze({ libraryId: other, docIds: [a] })).total, 0)
  const long = await one(c)
  assert(long.suggestions.includes('中间标记') && long.suggestions.includes('末尾标记'))
  const second = await one(b)
  assert(second.suggestions.includes('会议纪要'))
  const batch = [pick(first, '技术文档', '技术文档'), pick(second, '会议纪要')]
  await assert.rejects(api.call('tag.apply', { libraryId, items: batch }, session))
  await assert.rejects(api.call('tag.analyze', { libraryId }, session))
  await assert.rejects(call('tag.apply', { libraryId: other, items: batch }))
  await assert.rejects(apply([batch[0], { ...batch[1], revision: 'old-revision' }]), /变化/)
  assert.deepEqual((await get(a)).tags, before.tags)
  await call('item.change', { id: b, expectedRevision: second.version, tags: ['临时记录'] })
  await assert.rejects(apply(batch), /变化/)
  assert.equal((await search()).total, 0)
  batch[1] = pick(await one(b), '会议纪要')
  const requestId = randomUUID()
  assert.equal((await apply(batch, requestId)).updated, 2)
  assert.equal((await apply(batch, requestId)).updated, 2)
  assert.equal((await get(a)).version, before.version + 1)
  assert.deepEqual((await get(a)).userTags.sort(), ['技术文档', '里程碑'].sort())
  assert.deepEqual((await get(b)).userTags.sort(), ['临时记录', '会议纪要'].sort())
  assert(!(await one(a)).suggestions.includes('技术文档'))
  const hit = await search()
  assert.equal(hit.results[0].docId, a)
  await call('item.change', { id: a, expectedRevision: (await get(a)).version, tags: ['里程碑'] })
  assert.equal((await search()).total, 0)
  await assert.rejects(api.call('knowledge_read', { libraryId, pageId: hit.results[0].pageId }, session))
  const tech = (await call('tag.list', { query: '技术文档' })).items[0]
  const staleSelection = pick(await one(a), '技术文档')
  await call('tag.save', { id: tech.id, label: '技术资料', expectedRevision: tech.version })
  await assert.rejects(apply([staleSelection]), /标签已变化/)
  assert.equal((await search()).total, 0)
  assert((await one(a)).suggestions.includes('技术资料'))
  assert(!(await one(a)).suggestions.includes('技术文档'))
  console.log('标签预置、跨页建议、长文采样、按需采纳、批量回滚、跨库隔离、命中授权以及移除后即时撤权通过')

  // A real pull script changes the source labels on its second run.
  const location = join(root, 'pull.mjs')
  writeFileSync(
    location,
    [
      "import {readFileSync} from 'node:fs'",
      "const rev=JSON.parse(readFileSync(0,'utf8')).cursor?'2':'1'",
      "console.log(JSON.stringify({type:'begin',batchId:rev,mode:'delta',schemaVersion:1}))",
      "console.log(JSON.stringify({type:'upsert',externalId:'w',revision:rev,title:'外部笔记',format:'markdown',content:rev==='1'?'读书笔记':'项目计划',tags:['来源'+rev]}))",
      "console.log(JSON.stringify({type:'end',complete:true,count:1,nextCursor:rev}))",
    ].join('\n'),
  )
  const { token } = await call('source.preview', {
    config: { location, name: '上游标签', kind: 'wiki', mode: 'delta' },
  })
  const { id: sourceId } = await call('source.save', { token, confirmed: true, requestId: randomUUID() })
  const sync = async () => {
    const { id } = await call('run.start', { sourceId, requestId: randomUUID() })
    for (let i = 0; i < 1000; i++) {
      const job = await call('run.get', { id })
      if (job.status === 'success') return
      assert(['running', 'queued'].includes(job.status), job.message)
      await delay(20)
    }
    throw Error('同步超时')
  }
  await sync()
  const external = (await analyze({ query: '外部笔记' })).items[0]
  assert.deepEqual(external.tags, ['来源1'])
  assert(external.suggestions.includes('学习笔记'))
  await apply([pick(external, '学习笔记')])
  assert.deepEqual((await get(external.id)).userTags, ['学习笔记'])
  const old = await one(external.id)
  await sync()
  await assert.rejects(apply([pick(old, '待办')]), /变化/)
  await api.close()
  api = await start()
  const latest = await one(external.id)
  assert.deepEqual(latest.tags.sort(), ['学习笔记', '来源2'].sort())
  assert(latest.suggestions.includes('项目管理'))
  assert.deepEqual((await get(external.id)).upstreamTags, ['来源2'])
  console.log('重新同步会刷新建议，用户采纳的标签保留，来源标签独立更新通过')
} finally {
  await api?.close()
  rmSync(root, { recursive: true, force: true })
}
