import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  renameSync,
  realpathSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as pause } from 'node:timers/promises'
import { createKnowledge } from '../lib/host/service.mjs'

const base = realpathSync(mkdtempSync(join(tmpdir(), 'kb-storage-')))
const home = join(base, 'profile')
const alias = join(base, 'alias')
mkdirSync(home)
symlinkSync(home, alias, 'dir')
const root = join(base, '数据 1'),
  custom = join(base, '独立'),
  cache = join(base, '缓存'),
  backup = join(base, '备份')
const start = () => createKnowledge({ dir: alias, profile: 'test', resolveCredential: async () => undefined })
let api = await start()
let libraryId
const call = (op, input = {}) => api.call(op, { libraryId, ...input })
const status = () => call('storage.status')
const preview = async (scope, path, id = libraryId) =>
  call('storage.preview', { scope, path, libraryId: id, revision: (await status()).revision })
const submit = (token) => call('storage.move', { token, confirmed: true })
async function move(scope, path) {
  const plan = await preview(scope, path)
  const result = await submit(plan.token)
  assert.ok(result.ok)
  assert.equal(result.warning, undefined)
  assert.equal(existsSync(join(home, 'migration.json')), false)
  return plan.to
}
const json = (path) => JSON.parse(readFileSync(path, 'utf8'))
const restart = async () => {
  await api.close()
  api = await start()
  await pause(50)
}
const query = (text, id = libraryId) => call('browse.list', { query: text, libraryId: id, kind: 'doc' })
async function addSource(name, keep) {
  const location = join(base, name)
  mkdirSync(location)
  writeFileSync(join(location, 'doc.md'), name + '-709')
  const { token } = await call('source.preview', { config: { name, location, kind: 'local', keep } })
  const { id: sourceId } = await call('source.save', { token, confirmed: true, requestId: randomUUID() })
  const { id } = await call('run.start', { sourceId, requestId: randomUUID() })
  for (let n = 0; n < 200; n++) {
    const job = await call('run.get', { id })
    if (job.status === 'success') return (await call('browse.list', { sourceId, kind: 'doc' })).items[0].id
    assert.ok(['running', 'queued'].includes(job.status), JSON.stringify(job))
    await pause(25)
  }
  assert.fail('source timed out')
}
try {
  libraryId = (await call('library.create', { name: '主库' })).id
  const { id: other } = await call('library.create', { name: '其他' })
  await call('doc.add', { title: 'other', text: 'Other-490', libraryId: other })
  const kept = await addSource('Managed', true)
  const linked = await addSource('Linked', false)
  const item = (id) => call('item.get', { id })
  const path0 = (await item(kept)).path
  const original = join(base, 'Linked', 'doc.md')
  assert.equal((await item(linked)).path, original)
  assert.ok(path0.startsWith(home))
  const read = (path) => readFileSync(path, 'utf8')
  await api.close()
  // A v1 install can have paths spelled using the profile's original alias.
  const db = new DatabaseSync(join(home, 'catalog.sqlite'))
  for (const table of ['kb_versions', 'kb_items', 'sync_docs']) {
    assert.equal(
      db.prepare('UPDATE ' + table + ' SET path=? WHERE path=?').run(alias + path0.slice(home.length), path0)
        .changes,
      1,
    )
  }
  db.exec('DELETE FROM kb_locations;PRAGMA user_version=1')
  db.close()
  api = await start()
  assert.equal((await item(kept)).path, path0)
  const saved = await call('backup.create')
  await assert.rejects(preview('root', 'relative'), /绝对/)
  await assert.rejects(preview('library', join(home, 'child')), /重叠/)
  await assert.rejects(preview('cache', join(base, 'Linked', 'cache')), /知识源/)
  const invalid = await preview('root', root)
  await assert.rejects(call('storage.move', { token: invalid.token }), /确认/)
  await call('doc.add', { title: 'Later', text: 'Later-709' })
  await assert.rejects(submit(invalid.token), /变动/)
  const again = await preview('root', root)
  mkdirSync(root)
  const occupied = join(root, 'file')
  writeFileSync(occupied, 'mine')
  await assert.rejects(submit(again.token), /空目录/)
  assert.equal(read(occupied), 'mine')
  unlinkSync(occupied)
  assert.equal(await move('root', root), root)
  assert.equal(existsSync(join(home, 'catalog.sqlite')), false)
  assert.equal(existsSync(path0), false)
  assert.equal(read((await item(kept)).path), 'Managed-709')
  // A byte-identical collision must not be removed during rollback.
  mkdirSync(dirname(path0), { recursive: true })
  writeFileSync(path0, 'Managed-709')
  await assert.rejects(preview('root', ''), /已有/)
  assert.equal(read(path0), 'Managed-709')
  unlinkSync(path0)
  await move('library', custom)
  const managed = (await item(kept)).path
  assert.ok(managed.startsWith(custom))
  assert.equal((await item(linked)).path, original)
  assert.equal(read(managed), 'Managed-709')
  assert.equal((await query('Managed-709')).items[0].id, kept)
  const index = join(custom, 'index.sqlite')
  assert.ok(existsSync(index))
  unlinkSync(index)
  assert.equal((await query('Managed-709')).items[0].id, kept)
  assert.ok(existsSync(index))
  renameSync(custom, custom + '-offline')
  assert.equal((await status()).libraries.find((x) => x.id === libraryId).offline, true)
  await assert.rejects(query('Managed-709'), /离线/)
  await assert.rejects(call('doc.add', { title: '禁止', text: '禁止' }), /离线/)
  assert.equal((await query('Other-490', other)).items.length, 1)
  assert.equal(existsSync(custom), false)
  renameSync(custom + '-offline', custom)
  await move('cache', cache)
  await move('backup', backup)
  assert.equal((await call('backup.list')).items[0].id, saved.id)
  await move('root', '')
  assert.equal((await item(kept)).path, managed)
  assert.ok(existsSync(join(home, 'catalog.sqlite')))
  await call('backup.restore', { id: saved.id, confirmed: true })
  await assert.rejects(preview('library', ''), /待恢复/)
  await restart()
  assert.equal((await query('Later-709')).items.length, 0)
  assert.equal((await query('Managed-709')).items[0].id, kept)
  assert.equal((await item(kept)).path, managed)
  assert.equal(read(managed), 'Managed-709')
  assert.equal((await item(linked)).path, original)
  const restored = new DatabaseSync(join(home, 'catalog.sqlite'), { readOnly: true })
  for (const table of ['kb_versions', 'kb_items', 'sync_docs']) {
    assert.ok(restored.prepare('SELECT 1 FROM ' + table + ' WHERE path=?').get(managed))
  }
  restored.close()
  await move('library', '')
  assert.equal((await item(kept)).path, path0)
  assert.equal(read(path0), 'Managed-709')
  await move('cache', '')
  await move('backup', '')
  await api.close()
  // Simulate a crash halfway through publishing a two-file migration. Only the
  // first file belongs to us. The second has an identical pre-existing target.
  const previous = json(join(home, 'storage.json'))
  const next = { ...previous, revision: randomUUID(), cache: { path: cache, key: randomUUID() } }
  const stage = join(cache, '.dsh-move-' + next.revision)
  mkdirSync(stage)
  writeFileSync(join(cache, '.dsh-knowledge-owner'), next.cache.key)
  const entries = ['one', 'two'].map((name) => ({
    name,
    size: 4,
    mode: 0o600,
    digest: createHash('sha256').update('same').digest('hex'),
  }))
  for (const e of entries) writeFileSync(join(cache, e.name), 'same')
  writeFileSync(join(stage, '1'), 'same')
  writeFileSync(
    join(home, 'migration.json'),
    JSON.stringify({ previous, next, scope: 'cache', id: '', entries, ready: true }),
  )
  api = await start()
  assert.equal((await status()).issue, '')
  assert.equal(existsSync(join(cache, 'one')), false)
  assert.equal(read(join(cache, 'two')), 'same')
  assert.equal(existsSync(stage), false)
  assert.equal(read(original), 'Linked-709')
  console.log(
    'Storage OK · alias, migration, restore, index rebuild, offline isolation, collision and interrupted publication',
  )
} finally {
  await api.close()
  rmSync(base, { recursive: true, force: true })
}
