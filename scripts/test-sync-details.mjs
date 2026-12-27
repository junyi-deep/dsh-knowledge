import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { createSync } from '../src/sync/index.ts'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-knowledge-files-')))
const folder = join(root, '测试')
const dir = join(root, 'profile')
mkdirSync(dir)
mkdirSync(folder)
const db = new DatabaseSync(join(dir, 'catalog.sqlite'))
db.exec('PRAGMA foreign_keys=ON')
const opened = []
const writes = []
const sync = createSync({
  dir,
  db,
  hasLibrary: (l) => ['a', 'b'].includes(l),
  ingest: (item) => writes.push(item.id),
  openFile: (file) => opened.push(file),
})
const q = (op, input) => sync.call(op, { libraryId: 'a', requestId: crypto.randomUUID(), ...input })
async function add(config) {
  const { token } = await q('source.preview', {
    config: { kind: 'local', name: '资料', location: folder, keep: false, ...config },
  })
  return (await q('source.save', { token, confirmed: true })).id
}
async function run(sourceId, retryErrors = false) {
  const { id } = await q('run.start', { sourceId, retryErrors })
  for (let i = 0; i < 1000; i++) {
    const job = await q('run.get', { id })
    if (job.status === 'success') return job
    assert(['running', 'queued'].includes(job.status), job.message)
    await delay(20)
  }
  throw new Error('同步超时')
}
try {
  sync.start()
  for (let i = 100; i < 205; i++) writeFileSync(join(folder, i + '.md'), '文档' + i)
  writeFileSync(join(folder, 'zz-empty.txt'), '')
  writeFileSync(join(folder, '.DS_Store'), '')
  writeFileSync(join(folder, 'large.pdf'), Buffer.alloc(1024 ** 2 + 1))
  writeFileSync(join(folder, 'example.js'), '')
  writeFileSync(join(folder, 'excluded.txt'), '')
  writeFileSync(join(folder, 'ignore.csv'), '')
  const target = join(folder, '100.md')
  symlinkSync(target, join(folder, 'link.md'))
  const id = await add({ include: '*.md,*.txt,*.pdf', exclude: 'excluded.txt', maxMB: 1 })
  const initial = await run(id)
  assert.equal(initial.diff.examples.length, 100)
  assert.equal(initial.diff.counts['提取失败'], 1)
  assert.equal(initial.diff.counts['新增'], 106)
  assert.equal(initial.diff.counts['跳过'], 6)
  assert.equal(writes.length, 106)
  assert.deepEqual(initial.diff.skipReasons, {
    隐藏文件或目录: 1,
    '超过 1 MiB': 1,
    '不支持的格式 · JS': 1,
    匹配排除规则: 1,
    未匹配包含规则: 1,
    符号链接: 1,
  })
  const changes = (extra) => q('run.files', { id: initial.id, ...extra })
  const documents = (extra) => q('source.files', { id, ...extra })
  const skipped = await changes({ kind: 'skipped', query: 'JS' })
  assert.equal(skipped.total, 1)
  assert.equal(skipped.items[0].canOpen, false)
  assert.match(skipped.items[0].reason, /格式/)
  const changed = await changes({ kind: 'changed', page: 2, limit: 100 })
  assert.equal(changed.items.length, 6)
  const failures = await changes({ kind: 'error' })
  assert.equal(failures.total, 1)
  const empty = (await documents({ status: 'error', query: 'EMPTY' })).items[0]
  assert.equal(empty.id, failures.items[0].docId)
  assert(empty.canOpen && empty.error)
  assert.equal((await documents({ query: empty.error })).total, 1)
  assert.equal((await documents({ status: 'available' })).total, 105)
  assert.equal((await documents({ query: '%' })).total, 0)
  await assert.rejects(documents({ libraryId: 'b' }))
  await assert.rejects(changes({ libraryId: 'b' }))
  const second = await run(id)
  assert.equal(second.diff.unchanged, 106)
  assert.equal(second.diff.unchangedErrors, 1)
  assert.equal(second.diff.counts['跳过'], 6)
  assert.equal(writes.length, 106)
  const retried = await run(id, true)
  assert.equal(retried.diff.counts['重试提取'], 1)
  assert.equal(retried.diff.unchanged, 105)
  assert.equal(retried.diff.unchangedErrors, 0)
  assert.equal(writes.length, 107)
  assert.equal(writes.at(-1), empty.id)
  assert.equal((await documents({})).total, 106)
  const historical = { ...initial.diff }
  delete historical.detailsVersion
  db.prepare('UPDATE sync_runs SET diff=? WHERE id=?').run(JSON.stringify(historical), initial.id)
  const prior = await changes({ kind: 'skipped' })
  assert(prior.legacy)
  assert.equal(prior.total, 0)
  assert.equal((await changes({})).total, 100)
  const inspected = await q('source.inspect', { id, runId: initial.id })
  assert.deepEqual(inspected.skipReasons, initial.diff.skipReasons)
  assert.equal(inspected.unchangedErrors, 1)
  assert.equal(inspected.skippedItems.length, 6)
  assert.equal(writes.length, 107)
  assert.equal((await changes({ kind: 'skipped' })).total, 0)
  db.prepare('UPDATE sync_runs SET diff=NULL WHERE id=?').run(initial.id)
  assert.equal(db.prepare('SELECT count(*) n FROM sync_run_files WHERE runId=?').get(initial.id).n, 0)

  const docId = (await documents({ query: '100.MD' })).items[0].id
  const open = (extra) => q('source.open', { id, docId, ...extra })
  await open({ path: dir })
  assert.deepEqual(opened, [target])
  await assert.rejects(open({ libraryId: 'b' }))
  const managed = await add({ name: '托管', keep: true, location: target })
  await run(managed)
  await assert.rejects(open({ id: managed }))
  const copy = (await q('source.files', { id: managed })).items[0]
  await open({ id: managed, docId: copy.id })
  assert.match(opened[1], /[/\\]raw[/\\]originals[/\\][a-f0-9]{64}\.md$/)
  renameSync(target, join(root, 'moved.md'))
  await assert.rejects(open({}))
  symlinkSync(join(root, 'moved.md'), target)
  await assert.rejects(open({}))
  rmSync(target)
  writeFileSync(target, '替换')
  await assert.rejects(open({}))
  assert.equal(opened.length, 2)
  console.log('多页变更、跳过归因、未重试、单独重试、旧记录核对、跨库隔离与原件打开校验通过')
} finally {
  await sync.close()
  db.close()
  rmSync(root, { recursive: true, force: true })
}
