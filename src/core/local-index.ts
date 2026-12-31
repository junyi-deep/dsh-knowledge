import { existsSync, chmodSync, mkdirSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { check } from './paths.ts'
import type { Store, Row } from './store.ts'

// The catalog is authoritative. Index work is enqueued in its write transaction.
// Commit the index before acknowledging its queue so an interruption is replayable.
export class LocalIndex {
  private pending = new Set<string>()
  private task?: ReturnType<typeof setImmediate>
  constructor(private store: Store) {}
  stop() {
    if (this.task) clearImmediate(this.task)
    this.pending.clear()
  }
  enqueue(l: string, id: string) {
    this.store.run('INSERT OR IGNORE INTO kb_dirty VALUES(?,?)', l, id)
    this.schedule(l)
  }
  schedule(l: string) {
    this.pending.add(l)
    if (this.task) return
    this.task = setImmediate(() => {
      this.task = undefined
      const id = this.pending.values().next().value
      if (!id || !this.store.db.isOpen) return
      this.pending.delete(id)
      // Offline drives retain their durable queue. A query retries and surfaces the error.
      try {
        if (this.store.one('SELECT 1 FROM kb_libraries WHERE id=? AND deleted=0', id))
          this.read(id, () => {}, true)
      } catch {}
      const next = this.pending.values().next().value
      if (next) this.schedule(next)
    })
  }
  read<T>(l: string, fn: (table: string, fts: boolean) => T, background = false) {
    const s = this.store
    const folder = s.paths.require('library', l)
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    const file = join(folder, 'index.sqlite')
    if (existsSync(file)) check(lstatSync(file).isFile(), '全文索引文件异常')
    s.run('INSERT OR IGNORE INTO kb_index_keys VALUES(?,?)', l, randomUUID())
    const key = s.one('SELECT token FROM kb_index_keys WHERE libraryId=?', l)!.token
    s.run('ATTACH DATABASE ? AS lookup', file)
    try {
      chmodSync(file, 0o600)
      s.db.exec('CREATE TABLE IF NOT EXISTS lookup.state(token TEXT,fts INTEGER)')
      const old = s.one('SELECT token,fts FROM lookup.state')
      const reset = old?.token !== key
      let fts = !!old?.fts
      if (reset || s.one('SELECT 1 FROM kb_dirty WHERE libraryId=? LIMIT 1', l)) {
        // Persist the complete rebuild list before replacing the attached
        // index. A restart between the two commits can only repeat work.
        if (reset)
          s.run(
            "INSERT OR IGNORE INTO kb_dirty SELECT libraryId,id FROM kb_items WHERE libraryId=? AND kind='doc'",
            l,
          )
        const completed: string[] = []
        s.tx(() => {
          if (reset) {
            s.db.exec(
              'DROP TABLE IF EXISTS lookup.kb_fts; DROP TABLE IF EXISTS lookup.kb_terms; DROP TABLE IF EXISTS lookup.refs; DELETE FROM lookup.state',
            )
            try {
              s.db.exec(
                "CREATE VIRTUAL TABLE lookup.kb_fts USING fts5(id UNINDEXED,title,body,tokenize='trigram')",
              )
              fts = true
            } catch (e) {
              if (!/no such (module|tokenizer)/i.test(String(e))) throw e
              s.db.exec('CREATE TABLE lookup.kb_terms(id TEXT PRIMARY KEY,title TEXT,body TEXT)')
              fts = false
            }
            s.run('INSERT INTO lookup.state VALUES(?,?)', key, +fts)
            s.db.exec('CREATE TABLE lookup.refs(id TEXT PRIMARY KEY,r INTEGER)')
          }
          // Drive the lookup by pending IDs. A correlated IN over the entire
          // library can otherwise rescan the dirty list once per document.
          const rows = s.db.prepare(`SELECT q.id,p.title,p.status,v.file FROM kb_dirty q
            LEFT JOIN kb_items p ON p.libraryId=q.libraryId AND p.id=q.id AND p.kind='doc'
            LEFT JOIN kb_versions v ON v.libraryId=p.libraryId AND v.id=p.id AND v.revision=p.revision
            WHERE q.libraryId=? ORDER BY q.id LIMIT ?`)
          const deadline = Date.now() + 12
          for (const r of rows.iterate(l, background ? 128 : -1)) {
            this.update(fts, r)
            if (background) {
              completed.push(String(r.id))
              if (Date.now() >= deadline) break
            }
          }
        })
        if (background) {
          s.run(
            'DELETE FROM kb_dirty WHERE libraryId=? AND id IN (SELECT value FROM json_each(?))',
            l,
            JSON.stringify(completed),
          )
          if (s.one('SELECT 1 FROM kb_dirty WHERE libraryId=? LIMIT 1', l)) this.pending.add(l)
        } else {
          // An explicit search must also find the tail of a just-synced batch.
          s.run('DELETE FROM kb_dirty WHERE libraryId=?', l)
        }
      }
      return fn(fts ? 'lookup.kb_fts' : 'lookup.kb_terms', fts)
    } finally {
      s.db.exec('DETACH DATABASE lookup')
    }
  }
  private update(fts: boolean, r: Row) {
    const s = this.store
    if (fts) {
      const old = s.one('SELECT r FROM lookup.refs WHERE id=?', r.id)
      if (old) {
        s.run('DELETE FROM lookup.kb_fts WHERE rowid=?', old.r)
        s.run('DELETE FROM lookup.refs WHERE id=?', r.id)
      }
    } else s.run('DELETE FROM lookup.kb_terms WHERE id=?', r.id)
    if (r.status !== 'available') return
    const body = s.read(r.file)
    if (fts) {
      const res = s.run('INSERT INTO lookup.kb_fts VALUES(?,?,?)', r.id, r.title, body)
      s.run('INSERT INTO lookup.refs VALUES(?,?)', r.id, res.lastInsertRowid)
    } else s.run('INSERT INTO lookup.kb_terms VALUES(?,?,?)', r.id, r.title, body)
  }
}
