// Run against the packaged worker and a private temporary profile, without
// contacting an indexer, a model or the user's existing data directory.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { createKnowledge } from '../lib/host/service.mjs'
import { createSync } from '../src/sync/index.ts'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'kb-continuity-')))
const dir = join(root, 'profile')
const location = join(root, 'source')
const start = () =>
  createKnowledge({ dir, profile: 'atomic-saves', resolveCredential: async () => undefined })
const paragraph =
  '本地同步时，扫描器会读取已保存的资料正文，并对比新版内容。用户的文件标注和访问权限需要独立保存。'
const original = (file) => '# ' + file + '\n' + paragraph + '\n记录日期 2026-01-01'
const update = (file) => original(file).replace('2026-01-01', '2026-02-02')
const code =
  'export function reserveInventoryForShipment(quantity: number) {\n  return Math.max(0, quantity)\n}'

// Allocate all new files first. This prevents a just-unlinked inode from
// being assigned to a different fixture in the same batch.
function replace(entries) {
  for (const [name, text] of Object.entries(entries)) writeFileSync(join(location, name + '.tmp'), text)
  for (const name of Object.keys(entries)) renameSync(join(location, name + '.tmp'), join(location, name))
}

// Deterministically interleave an edit between comparison and the commit.
// The production worker above does not expose a hook for pausing extraction.
async function commitChecks() {
  const db = new DatabaseSync(':memory:')
  const home = join(root, 'race')
  mkdirSync(home)
  const key = 'README.md'
  const prior = join(home, 'prior.md')
  let protection, duringPreparation, saved
  let discarded = 0
  const sync = createSync({
    dir: home,
    db,
    hasLibrary: () => true,
    resolveCredential: async () => undefined,
    ingest(item) {
      saved = item
      writeFileSync(prior, item.text)
    },
    continuityPath: () => prior,
    continuityGuards: () => new Map(protection ? [[saved.id, protection]] : []),
    prepareVersion: async () => {
      duringPreparation?.()
      return {
        verify: () => prior,
        discard: async () => {
          discarded++
        },
      }
    },
  })
  sync.start()
  const call = (op, args) => sync.call(op, { libraryId: 'test', requestId: randomUUID(), ...args })
  try {
    const { token } = await call('source.preview', {
      config: { kind: 'local', name: '文档', location: join(location, key) },
    })
    const { id: sourceId } = await call('source.save', { token })
    assert.equal((await call('source.get', { id: sourceId })).config.trustTextPath, true)
    const run = async (pending) => {
      const { id } = pending
        ? await call('run.retry', {
            id: pending.id,
            signature: pending.diff.confirmation.signature,
            link: true,
          })
        : await call('run.start', { sourceId })
      for (let n = 0; n < 500; ++n) {
        const job = await call('run.get', { id })
        if (!['queued', 'running'].includes(job.status)) return job
        await delay(20)
      }
      assert.fail('等待提交超时')
    }
    assert.equal((await run()).status, 'success')
    const first = saved
    replace({ [key]: first.text + '\n再次修订' })
    duringPreparation = () => {
      protection = 'added-tag'
    }
    const raced = await run()
    assert.equal(raced.status, 'failed')
    assert.equal(raced.phase, '提交')
    assert.equal(raced.diff.autoLinked, 1)
    assert.equal(saved, first)
    assert.equal(discarded, 1)
    const pending = await run()
    assert.equal(pending.diff.confirmation.total, 1)
    duringPreparation = () => {
      db.prepare('UPDATE sync_docs SET revision=? WHERE id=?').run(randomUUID(), first.id)
    }
    const stale = await run(pending)
    assert.equal(stale.status, 'failed')
    assert.equal(stale.phase, '提交')
    assert.equal(saved, first)
    assert.equal(discarded, 2)
    duringPreparation = undefined
    const refreshed = await run(pending)
    assert.notEqual(refreshed.diff.confirmation.signature, pending.diff.confirmation.signature)
    assert.equal((await run(refreshed)).status, 'success')
    assert.equal(saved.id, first.id)
    assert.notEqual(saved.revision, first.revision)

    protection = undefined
    const { config, revision } = await call('source.get', { id: sourceId })
    const edit = await call('source.preview', {
      id: sourceId,
      expectedRevision: revision,
      config: { ...config, trustTextPath: true },
    })
    await call('source.save', { token: edit.token })
    const last = saved
    const needsReview = async () => {
      const job = await run()
      assert.equal(job.status, 'failed')
      assert.equal(job.diff.confirmation.total, 1)
      assert.equal(job.diff.autoLinked, 0)
      assert.equal(saved, last)
    }
    replace({ [key]: ' ' })
    for (const invalid of [
      '\n  ',
      Buffer.from([0xff, 0xfe]),
      'binary\0content',
      '\x01\x02',
      'X'.repeat(1024 * 1024 + 1),
    ]) {
      writeFileSync(config.location, invalid)
      await needsReview()
    }
    writeFileSync(config.location, '全新版本')
    rmSync(prior)
    await needsReview()
    writeFileSync(prior, '')
    await needsReview()
    writeFileSync(prior, last.text)
    // Simulate a replaced mount without touching a real device.
    const old = db.prepare('SELECT identity,location FROM sync_docs WHERE id=?').get(first.id)
    const set = db.prepare('UPDATE sync_docs SET identity=?,location=? WHERE id=?')
    set.run('999999999999:42', old.location, first.id)
    await needsReview()
    set.run(old.identity, old.location + '.elsewhere', first.id)
    await needsReview()
    set.run(old.identity, old.location, first.id)
    const trusted = await run()
    assert.equal(trusted.status, 'success')
    assert.equal(trusted.diff.autoLinked, 1)
    assert.equal(saved.id, first.id)
    assert.equal(saved.text, '全新版本')
  } finally {
    await sync.close()
    db.close()
  }
}

let api
try {
  mkdirSync(location)
  const guarded = ['tag.md', 'summary.md', 'session.md', 'client.md']
  const others = Array.from({ length: 5 }, (_, i) => 'replace-' + i + '.md')
  for (const name of ['README.md', ...guarded, ...others]) writeFileSync(join(location, name), original(name))
  writeFileSync(join(location, 'stock.ts'), code)
  api = await start()
  const { id: libraryId } = await api.call('library.create', { name: '文件修订测试' })
  const call = (op, args = {}) => api.call(op, { libraryId, requestId: randomUUID(), ...args })
  const { token } = await call('source.preview', {
    config: { kind: 'local', location, name: '仓库', content: 'auto', codeGraph: false },
  })
  const { id: sourceId } = await call('source.save', { token, codeConfirmed: true })
  const source = () => call('source.get', { id: sourceId })
  const edit = async (patch) => {
    const { revision, config } = await source()
    const { token } = await call('source.preview', {
      id: sourceId,
      expectedRevision: revision,
      config: { ...config, ...patch },
    })
    await call('source.save', { token, codeConfirmed: true })
    return (await source()).config
  }
  assert.equal((await source()).config.trustTextPath, true)
  const files = async () =>
    new Map((await call('source.files', { id: sourceId })).items.map((file) => [file.key, file]))
  const get = (id, revision) => call('item.get', { id, revision })
  const change = async (id, edits) =>
    call('item.change', { id, expectedRevision: (await get(id)).version, ...edits })
  async function run(status = 'success', previous, link) {
    const { id } = previous
      ? await call('run.retry', { id: previous.id, signature: previous.diff.confirmation.signature, link })
      : await call('run.start', { sourceId })
    const deadline = Date.now() + 20000
    while (Date.now() < deadline) {
      const job = await call('run.get', { id })
      if (!['running', 'queued'].includes(job.status)) {
        assert.equal(job.status, status, JSON.stringify(job))
        return job
      }
      await delay(20)
    }
    assert.fail('同步超时')
  }
  await run()
  const initial = await files()
  const name = 'README.md'
  const readme = initial.get(name)
  // An opt-out only changes the handling of major rewrites.
  assert.equal((await edit({ trustTextPath: false })).trustTextPath, false)
  replace({ [name]: update(name), 'stock.ts': code.replace('Math.max(0', 'Math.max(1') })
  const edited = await run()
  assert.equal(edited.diff.autoLinked, 2)
  assert.equal(edited.diff.counts['更新'], 2)
  const current = await files()
  for (const key of [name, 'stock.ts']) {
    assert.equal(current.get(key).id, initial.get(key).id)
    assert.notEqual(current.get(key).revision, initial.get(key).revision)
  }
  assert.equal((await get(readme.id, readme.revision)).text, original(name))
  assert.equal((await get(readme.id)).text, update(name))
  assert.equal((await run()).diff.autoLinked, 0)

  await change(initial.get('tag.md').id, { tags: ['内部材料'] })
  const summary = initial.get('summary.md').id
  await change(summary, { summary: 'PRIVATE_OWNER_SUMMARY' })
  await call('grant.set', { sessionId: 'old', expectedRevision: 0, raw: { all: true } })
  const { createdId } = await call('connection.create', {
    name: '旧 MCP',
    raw: { all: true },
    access: 'read',
  })
  await api.close()
  // The current API does not create legacy per-document scopes. Reproduce
  // previously granted scopes only in this synthetic, stopped profile.
  const db = new DatabaseSync(join(dir, 'catalog.sqlite'))
  try {
    db.prepare("UPDATE sync_sources SET config=json_remove(config,'$.trustTextPath') WHERE id=?").run(
      sourceId,
    )
    const scope = (key) => JSON.stringify({ docIds: [initial.get(key).id], deep: false })
    assert.equal(
      db.prepare("UPDATE kb_session_scope SET scope=? WHERE session='old'").run(scope('session.md')).changes,
      1,
    )
    assert.equal(
      db.prepare('UPDATE kb_client_scope SET scope=? WHERE clientId=?').run(scope('client.md'), createdId)
        .changes,
      1,
    )
  } finally {
    db.close()
  }
  api = await start()
  replace({
    [name]: update(name) + '\n补充说明',
    'stock.ts': 'export const capacity = 42',
    ...Object.fromEntries(guarded.map((key) => [key, update(key)])),
    ...Object.fromEntries(others.map((key) => [key, '采用另一种方式重新编写手册'])),
  })
  assert.equal((await source()).config.trustTextPath, true)
  const review = await run('failed')
  assert.equal(review.diff.confirmation.total, 4)
  assert.equal(review.diff.confirmation.reasons.length, 4)
  assert(review.diff.confirmation.reasons.every((r) => !r.includes(' → ')))
  assert(!JSON.stringify(review.diff).includes('PRIVATE_OWNER_SUMMARY'))
  assert.equal(review.diff.autoLinked, 7)
  assert.equal((await get(readme.id)).text, update(name))
  const pending = await call('run.files', { id: review.id, kind: 'review' })
  assert.equal(pending.total, 4)
  assert(pending.items.every((row) => row.note && !row.reason))
  assert.equal((await call('run.files', { id: review.id, kind: 'error' })).total, 0)
  assert.equal((await call('run.files', { id: review.id, kind: 'review', query: 'client' })).total, 1)

  // The old decision cannot be reused after metadata changes, even with
  // the same set of protected files and exactly the same incoming bytes.
  await change(summary, { summary: 'PRIVATE_SUMMARY_CHANGED' })
  const changed = await run('failed', review, true)
  assert.notEqual(changed.diff.confirmation.signature, review.diff.confirmation.signature)
  await change(readme.id, { tags: ['新关联标签'] })
  const extra = await run('failed', changed, true)
  assert.equal(extra.diff.confirmation.total, 5)
  assert.equal(extra.diff.autoLinked, 6)

  // Sources saved before the option was introduced use the same default
  // before and after the first edit. Explicit opt-outs survive restarts.
  const upgraded = await edit({})
  assert.equal(upgraded.trustTextPath, true)
  assert.equal(upgraded.content, 'auto')
  assert.equal(upgraded.codeGraph, false)
  assert.equal((await run('failed')).diff.confirmation.total, 5)
  await edit({ trustTextPath: false })
  await api.close()
  api = await start()
  assert.equal((await source()).config.trustTextPath, false)
  assert.equal((await edit({ trustTextPath: undefined })).trustTextPath, false)
  const conservative = await run('failed')
  assert.equal(conservative.diff.confirmation.total, 11)
  assert.equal(conservative.diff.confirmation.reasons.length, 8)
  assert.equal(conservative.diff.autoLinked, 0)
  assert.equal((await edit({ trustTextPath: true })).trustTextPath, true)
  await api.close()
  api = await start()
  const trusted = await run('failed')
  assert.equal(trusted.diff.autoLinked, 6)
  assert.equal(trusted.diff.confirmation.total, 5)
  const protectedFiles = await call('run.files', { id: trusted.id, kind: 'review' })
  assert.deepEqual(protectedFiles.items.map((f) => f.to).sort(), [name, ...guarded].sort())
  const accepted = await run('success', trusted, false)
  assert.equal(accepted.diff.autoLinked, 6)
  const fresh = await files()
  for (const key of [name, ...guarded]) {
    const id = fresh.get(key).id
    assert.notEqual(id, initial.get(key).id)
    assert.equal((await get(id)).tags.length, 0)
  }
  for (const key of ['stock.ts', ...others]) {
    assert.equal(fresh.get(key).id, current.get(key).id)
    assert.notEqual(fresh.get(key).revision, current.get(key).revision)
  }
  assert(!JSON.stringify(await get(fresh.get('summary.md').id)).includes('PRIVATE_SUMMARY_CHANGED'))
  await assert.rejects(get(readme.id, readme.revision), /资料不存在/)
  for (const actor of [{ sessionId: 'old' }, { clientId: createdId }]) {
    const hits = await api.call('knowledge_search', { libraryId, query: '扫描器' }, actor)
    assert.equal(hits.total, 0)
  }
  // The original is unambiguously identifiable elsewhere in the same scan.
  // Its history and tags must not follow the new occupant of the old path.
  const prior = fresh.get('stock.ts')
  await change(prior.id, { tags: ['库存模块'] })
  renameSync(join(location, 'stock.ts'), join(location, 'z-moved-stock.ts'))
  writeFileSync(join(location, 'stock.ts'), 'export const receiving = false')
  const swapped = await run()
  assert.equal(swapped.diff.counts['移动'], 1)
  assert.equal(swapped.diff.counts['新增'], 1)
  assert.equal(swapped.diff.autoLinked, 0)
  const moved = await files()
  assert.equal(moved.get('z-moved-stock.ts').id, prior.id)
  assert.equal((await get(prior.id)).tags.length, 1)
  assert.notEqual(moved.get('stock.ts').id, prior.id)
  assert.equal((await get(moved.get('stock.ts').id)).tags.length, 0)
  assert.equal((await run()).diff.unchanged, moved.size)
  // Duplicate links and a simultaneously edited original both defeat a
  // unique match. Neither case can silently bind history to a replacement.
  const relocated = join(location, 'receiver.ts')
  const duplicate = join(location, 'another-receiver.ts')
  renameSync(join(location, 'stock.ts'), relocated)
  linkSync(relocated, duplicate)
  writeFileSync(join(location, 'stock.ts'), 'export const delivery = 13')
  assert.equal((await run('failed')).diff.confirmation.total, 1)
  unlinkSync(duplicate)
  writeFileSync(relocated, 'export const receiving = true')
  assert.equal((await run('failed')).diff.confirmation.total, 1)
  assert.equal((await files()).get('stock.ts').id, moved.get('stock.ts').id)
  await commitChecks()
  console.log(
    '同路径文本与源码自动修订、按来源信任路径、旧配置升级、换件与设备保护、标签、说明和历史授权、确认签名、核对筛选及提交前复核通过',
  )
} finally {
  await api?.close()
  rmSync(root, { recursive: true, force: true })
}
