import { conceptCall, conceptHits, indexConcepts, initConcepts, pendingConcepts } from './concepts.ts'
import { fail, type Row, type Store } from './store.ts'

// Index only committed current revisions. Pending work is derived from the catalog,
// so a crash before or during the pass needs no special recovery procedure.
export class KnowledgeMap {
  private timer?: ReturnType<typeof setTimeout>
  constructor(private s: Store) {
    s.tx(() => initConcepts(s))
  }
  wake(delay = 25) {
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      try {
        const rows = pendingConcepts(this.s, undefined, 12)
        if (!rows.length) return
        const start = Date.now()
        for (const { libraryId: l, id, revision } of rows) {
          try {
            this.s.tx(() => indexConcepts(this.s, l, id, revision))
          } catch {
            this.s.run(
              'INSERT OR REPLACE INTO kb_concept_failures(libraryId,doc,rev,reason) VALUES(?,?,?,?)',
              l,
              id,
              revision,
              '请检查资料和存储位置后重试',
            )
          }
          if (Date.now() - start > 20) break
        }
        this.wake(15)
      } catch {
        this.wake(5000)
      }
    }, delay)
  }
  stop() {
    clearTimeout(this.timer)
  }
  hits(l: string, q: string, n: number, scope?: { docIds?: string[]; sourceIds?: string[] }): Row[] {
    return conceptHits(this.s, l, q, n, scope)
  }
  call(op: string, i: Row) {
    const s = this.s,
      l = i.libraryId
    s.paths.require('library', l)
    if (op === 'concept.retry') {
      s.run('DELETE FROM kb_concept_failures WHERE libraryId=?', l)
      this.wake()
      return { ok: true }
    }
    if (op === 'concept.resolve') return s.tx(() => conceptCall(s, op, i))
    if (op !== 'concept.graph') fail('未知图谱操作')
    const data = conceptCall(s, op, i) as Row
    const failed = s.one(
      `SELECT count(*) n FROM kb_concept_failures f JOIN kb_items d ON d.libraryId=f.libraryId AND d.id=f.doc AND d.revision=f.rev WHERE f.libraryId=? AND d.status='available'`,
      l,
    )!.n
    const count = s.one(
      "SELECT count(*) n FROM kb_items WHERE libraryId=? AND kind='doc' AND status='available' AND review=0",
      l,
    )!.n
    const pending = Math.max(0, count - failed - data.documents)
    if (pending) this.wake()
    return { ...data, pending, failed }
  }
}
