// Built-in retrieval only. Neither an external model nor a vector engine is
// needed. Exercises the actual worker, including independent scope checks.
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createKnowledge } from '../lib/host/service.mjs'

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kb-retrieval-')))
const start = () => createKnowledge({ dir, profile: 'test', resolveCredential: async () => undefined })
let core = await start()
try {
  const session = { sessionId: 'primary' }
  const other = { sessionId: 'sibling' }
  const { id: libraryId } = await core.call('library.create', { name: '资料库' })
  const write = (op, input) => core.call(op, { libraryId, ...input })
  const check = (question, actor = session) => core.call('knowledge_preflight', { question }, actor)
  const status = (actor = session) => core.call('grant.session', actor)
  const mode = (mode) => core.call('grant.mode', { ...session, mode })
  const grant = (expectedRevision, access = 'off', raw) =>
    write('grant.set', { ...session, expectedRevision, access, raw })
  const answer = 'SyntheticOrbit 的交付代号为 ORBIT-417。每批观察 20 分钟。'
  const { id: doc } = await write('doc.add', { title: '合成交付手册', text: answer })
  await write('doc.add', { title: '未授权的资料', text: 'Donotexpose-907 内部资料' })
  await assert.rejects(check('交付代号？'))
  await assert.rejects(mode('smart'))
  await grant(0, 'off', { all: true })
  assert.equal((await check('SyntheticOrbit 的交付代号是什么？')).state, 'matched')
  await write('doc.add', { title: '烹饪教程', text: '切菜步骤：先去皮，再拍蒜。' })
  await write('doc.add', { title: 'Node 运行时设置', text: '设置 Node.js 版本支持' })
  for (const question of ['发版回滚步骤是什么？', 'C++ 如何设置支持?']) {
    assert.equal((await check(question)).state, 'empty')
    assert.equal((await core.call('knowledge_search', { query: question }, session)).results.length, 0)
    assert.deepEqual((await status()).localHits, [])
  }
  await write('doc.add', { title: '发布手册', text: '发版回滚步骤先撤回再恢复。' })
  assert.equal((await check('发版回滚步骤是什么？')).state, 'matched')
  await write('item.change', { id: doc, expectedRevision: 1, tags: ['合成交付专用标签'] })
  const [tag] = (await write('tag.list', { query: '合成交付专用标签' })).items
  await grant(1, 'off', { tagIds: [tag.id] })
  await assert.rejects(check('SyntheticOrbit', other))
  await assert.rejects(mode('admin'))
  assert.equal((await check('AquilaRoadmap')).state, 'empty')
  assert.equal((await check('Donotexpose-907')).state, 'empty')
  const checked = await check('What is the SyntheticOrbit code?')
  assert.deepEqual(checked, { mode: 'smart', state: 'matched', hits: 1, at: checked.at })
  const { hits, localHits } = await status()
  assert.deepEqual(hits, [])
  assert.equal(localHits.length, 1)
  assert.equal(localHits[0].id, doc)
  const { ticket } = localHits[0]
  assert.equal((await write('grant.citation', { ...session, ticket })).quote, answer)
  await assert.rejects(core.call('knowledge_read', { libraryId, pageId: ticket }, session))
  await assert.rejects(write('grant.citation', { ...other, ticket }))
  const tool = await core.call('knowledge_search', { query: 'SyntheticOrbit' }, session)
  assert.equal(tool.results.length, 1)
  assert.equal((await status()).hits.length, 1)
  assert.equal((await check('那它的编号呢？')).state, 'matched')
  assert.deepEqual((await status()).hits, [])
  assert.equal((await check('每批观察多久？')).state, 'matched')
  assert.equal((await check('What is the capital of Iceland?')).state, 'empty')
  assert.equal((await check('谢谢！')).state, 'skipped')
  assert.deepEqual((await status()).localHits, [])
  await mode('priority')
  assert.equal((await check('请勿使用外部模型，问 SyntheticOrbit')).state, 'matched')
  assert.equal((await check('不用查知识库，复述一下 SyntheticOrbit')).state, 'skipped')
  assert.equal((await check("Don't search my files for SyntheticOrbit.")).state, 'skipped')
  assert.equal((await check('What is the color of Mars?')).mode, 'priority')
  await mode('manual')
  assert.equal((await check('交付代号是什么？')).state, 'manual')
  assert.deepEqual((await status()).localHits, [])
  assert.equal((await core.call('knowledge_search', { query: 'SyntheticOrbit' }, session)).results.length, 1)
  assert.equal((await status(other)).mode, 'smart')
  await core.close()
  core = await start()
  assert.equal((await status()).mode, 'manual')
  assert.deepEqual((await status()).hits, [])
  await mode('smart')
  assert.equal((await check('交付代号是什么？')).state, 'matched')
  await grant(2)
  assert.deepEqual((await status()).localHits, [])
  await assert.rejects(check('交付代号是什么？'))
  await assert.rejects(write('grant.citation', { ...session, ticket }))
  console.log(
    'Session retrieval OK · local candidates, isolated citations, follow-up, unrelated, opt-out, manual and priority, restart, revoke',
  )
} finally {
  await core.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 4 })
}
