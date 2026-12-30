import { strict as assert } from 'node:assert'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createKnowledge } from '../lib/host/service.mjs'

const dir = mkdtempSync(join(tmpdir(), 'kb-upgrade-'))
const catalog = join(dir, 'catalog.sqlite')
const start = () => createKnowledge({ dir, profile: 'test', resolveCredential: async () => undefined })
let api
try {
  // Use the v5 table definition so the new database never needs relaxed constraints.
  const seed = new DatabaseSync(catalog)
  seed.exec(`CREATE TABLE kb_items(
    id TEXT NOT NULL,libraryId TEXT NOT NULL REFERENCES kb_libraries(id),kind TEXT CHECK(kind IN ('page','doc')),title TEXT NOT NULL,folderId TEXT NOT NULL DEFAULT '',
    sourceId TEXT DEFAULT '',revision TEXT NOT NULL,version INTEGER DEFAULT 1,updated INTEGER,status TEXT DEFAULT 'available',star INTEGER DEFAULT 0,
    location TEXT DEFAULT '',path TEXT DEFAULT '',url TEXT DEFAULT '',summary TEXT DEFAULT '',error TEXT DEFAULT '',review INTEGER DEFAULT 0,PRIMARY KEY(libraryId,id));`)
  seed.close()
  api = await start()
  const { id: libraryId } = await api.call('library.create', { name: '迁移样例' })
  const call = (op, args = {}, actor) => api.call(op, { libraryId, ...args }, actor)
  const { id: doc } = await call('doc.add', { title: '保留资料', text: 'JASMINE481', tags: ['资料'] })
  const { id: archive } = await call('doc.add', { title: '已归档', text: 'CYPRESS129' })
  assert.equal((await call('search', { query: 'CYPRESS129' })).items[0].id, archive)
  await api.close()
  api = undefined
  const db = new DatabaseSync(catalog)
  db.exec(`PRAGMA user_version=5; DROP INDEX kb_docs_only;
    CREATE TABLE kb_folders(id TEXT,name TEXT);
    INSERT INTO kb_folders VALUES('F','旧目录');
    CREATE TABLE kb_drafts(id TEXT,body TEXT);
    INSERT INTO kb_drafts VALUES('D','OLD DRAFT');
    UPDATE kb_items SET folderId='F';
    CREATE TABLE kb_pub_policy(enabled INTEGER,version INTEGER);
    INSERT INTO kb_pub_policy VALUES(1,4);
    CREATE TABLE kb_pub_tasks(state TEXT);
    INSERT INTO kb_pub_tasks VALUES ('queued'),('paused'),('running'),('done');`)
  db.prepare("UPDATE kb_items SET kind='page' WHERE id=?").run(archive)
  db.prepare("INSERT INTO kb_grants VALUES('legacy',?,'read',1)").run(libraryId)
  db.close()
  for (let restart = 0; restart < 2; restart++) {
    api = await start()
    assert.equal((await call('library.info')).docs, 1)
    assert.deepEqual(
      (await call('browse.list')).items.map((d) => d.id),
      [doc],
    )
    assert.equal('folderId' in (await call('item.get', { id: doc })), false)
    assert.equal((await call('search', { query: 'CYPRESS129' })).items.length, 0)
    assert.equal((await call('search', { query: 'JASMINE481' })).items[0].id, doc)
    const snapshot = await call('snapshot')
    assert.equal(snapshot.schemaVersion, 2)
    assert.deepEqual(
      snapshot.documents.map((x) => x.id),
      [doc],
    )
    await assert.rejects(call('item.get', { id: archive }))
    await assert.rejects(call('model.ask', { docId: archive, question: '总结全文' }))
    await assert.rejects(call('knowledge_search', { query: 'JASMINE481' }, { sessionId: 'legacy' }))
    await api.close()
    api = undefined
  }
  const preserved = new DatabaseSync(catalog, { readOnly: true })
  assert.equal(preserved.prepare('PRAGMA user_version').get().user_version, 7)
  assert.equal(preserved.prepare('SELECT name FROM kb_folders').get().name, '旧目录')
  assert.equal(preserved.prepare('SELECT body FROM kb_drafts').get().body, 'OLD DRAFT')
  assert.equal(preserved.prepare("SELECT id FROM kb_items WHERE kind='page'").get().id, archive)
  assert.equal(preserved.prepare('SELECT enabled FROM kb_pub_policy').get().enabled, 0)
  assert.equal(preserved.prepare("SELECT COUNT(*) n FROM kb_pub_tasks WHERE state='canceled'").get().n, 3)
  assert.equal(preserved.prepare("SELECT COUNT(*) n FROM kb_pub_tasks WHERE state='done'").get().n, 1)
  assert.equal(preserved.prepare('PRAGMA quick_check').get().quick_check, 'ok')
  preserved.close()
  console.log(
    'Upgrade OK · old content preserved, old jobs stopped, no grant expansion, document-only search/export across restarts',
  )
} finally {
  await api?.close()
  rmSync(dir, { recursive: true, force: true })
}
