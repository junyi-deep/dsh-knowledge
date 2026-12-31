import type { DatabaseSync } from 'node:sqlite'
import { localRef, type ManagedXerj } from './managed.ts'
import { indexName, IndexError, xerj } from './xerj.ts'

// Record intent before creating a managed index. Even a crash between the
// remote acknowledgement and catalog publication must leave a cleanup ticket.
// Only this privately launched process can receive a generation deletion.
export class Generations {
  private readers = new Map<string, number>()
  private work?: Promise<void>
  private stop = new AbortController()
  private retry = 0
  constructor(
    private db: DatabaseSync,
    private managed: ManagedXerj | undefined,
  ) {
    db.exec('CREATE TABLE IF NOT EXISTS kb_managed_indices(gen TEXT PRIMARY KEY,libraryId TEXT NOT NULL)')
    db.prepare(
      "INSERT OR IGNORE INTO kb_managed_indices SELECT active,libraryId FROM kb_xerj WHERE active<>'' AND credentialRef=?",
    ).run(localRef)
  }
  remember(library: string, gen: string) {
    this.db.prepare('INSERT OR IGNORE INTO kb_managed_indices VALUES(?,?)').run(gen, library)
    if (
      this.db.prepare('SELECT libraryId FROM kb_managed_indices WHERE gen=?').get(gen)?.libraryId !== library
    )
      throw new IndexError('语义索引归属不符')
  }
  lease(gen: string) {
    this.readers.set(gen, (this.readers.get(gen) || 0) + 1)
    return () => {
      const count = this.readers.get(gen)! - 1
      if (count) this.readers.set(gen, count)
      else this.readers.delete(gen)
    }
  }
  sweep(tasks: ReadonlyMap<string, unknown>) {
    if (this.work || !this.managed || this.stop.signal.aborted || this.retry > Date.now()) return
    // The last library's DELETE also needs the running engine. Serialize
    // shutdown with retirement, including retries after a host restart.
    const managed = this.managed
    this.work = this.retire(managed, tasks)
      .finally(async () => {
        if (
          !this.stop.signal.aborted &&
          !tasks.size &&
          !this.readers.size &&
          !this.db.prepare('SELECT 1 FROM kb_xerj WHERE enabled=1 AND credentialRef=? LIMIT 1').get(localRef)
        )
          await managed.idle()
      })
      .catch(() => {
        this.retry = Date.now() + 30000
      })
      .finally(() => {
        this.work = undefined
      })
  }
  private async retire(managed: ManagedXerj, tasks: ReadonlyMap<string, unknown>) {
    const signal = this.stop.signal
    const resumable = this.db.prepare("SELECT 1 FROM pragma_table_info('kb_rebuild') WHERE name='gen'").get()
    const unused =
      'NOT EXISTS(SELECT 1 FROM kb_xerj x WHERE x.active=t.gen)' +
      (resumable
        ? " AND NOT EXISTS(SELECT 1 FROM kb_rebuild b WHERE b.gen=t.gen AND b.state IN ('queued','running','waiting'))"
        : '')
    for (const row of this.db.prepare('SELECT * FROM kb_managed_indices t WHERE ' + unused).all()) {
      const gen = String(row.gen),
        l = String(row.libraryId)
      if (!/^dshkb-[0-9a-f]{24}$/.test(gen) || this.readers.has(gen) || tasks.has(l)) continue
      const { url, key } = await managed.connect(signal)
      signal.throwIfAborted()
      if (
        this.readers.has(gen) ||
        tasks.has(l) ||
        !this.db.prepare('SELECT 1 FROM kb_managed_indices t WHERE gen=? AND ' + unused).get(gen)
      )
        continue
      await xerj(url, key, signal).remove(indexName(gen, 'doc'))
      this.db.prepare('DELETE FROM kb_managed_indices WHERE gen=?').run(gen)
    }
  }
  async close() {
    this.stop.abort()
    await this.work
  }
}
