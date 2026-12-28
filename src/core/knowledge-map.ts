import { conceptCall, conceptHits, initConcepts, pendingConcepts } from './concepts.ts'
import {
  advanceConcepts,
  conceptInput,
  conceptProgress,
  pauseConcepts,
  type ConceptInput,
} from './concept-index.ts'
import { fail, type Row, type Store } from './store.ts'

// Hold the decoded text of at most one revision between batches. The durable
// cursor lives in SQLite and is rechecked in the same transaction as writes.
export class KnowledgeMap {
  private timer?: ReturnType<typeof setTimeout>
  private input?: ConceptInput
  constructor(private s: Store) {
    s.tx(() => initConcepts(s))
  }
  wake(delay = 25) {
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      try {
        const rows = this.input ? [this.input] : pendingConcepts(this.s, undefined, 12)
        if (!rows.length) return
        const deadline = Date.now() + 14
        for (const { libraryId: l, id, revision } of rows) {
          try {
            const input = this.input ?? conceptInput(this.s, l, id, revision)
            const step = advanceConcepts(this.s, input, deadline)
            this.input = step.done || step.paused ? undefined : input
            if (this.input) break
          } catch (error) {
            this.input = undefined
            if ((error as Row).code === 'STALE') continue
            this.s.run(
              'INSERT OR REPLACE INTO kb_concept_failures(libraryId,doc,rev,reason) VALUES(?,?,?,?)',
              l,
              id,
              revision,
              '请检查资料和存储位置后重试',
            )
          }
          if (Date.now() >= deadline) break
        }
        this.wake(10)
      } catch {
        this.wake(5000)
      }
    }, delay)
  }
  stop() {
    clearTimeout(this.timer)
    this.timer = undefined
    this.input = undefined
  }
  hits(l: string, q: string, n: number, scope?: { docIds?: string[]; sourceIds?: string[] }): Row[] {
    return conceptHits(this.s, l, q, n, scope)
  }
  call(op: string, i: Row) {
    const s = this.s,
      l = i.libraryId
    s.lib(l)
    s.paths.require('library', l)
    if (op === 'concept.retry') {
      s.run('DELETE FROM kb_concept_failures WHERE libraryId=?', l)
      this.wake()
      return { ok: true }
    }
    if (op === 'concept.pause') {
      const state = pauseConcepts(s, l, i)
      this.wake()
      return state
    }
    if (op === 'concept.progress') {
      const data = conceptProgress(s, l, i)
      if (data.pending) this.wake()
      return data
    }
    if (op === 'concept.resolve') return s.tx(() => conceptCall(s, op, i))
    if (op !== 'concept.graph') fail('未知图谱操作')
    const data = conceptCall(s, op, i)
    const { pending, failed } = data.progress
    if (pending) this.wake()
    return { ...data, pending, failed }
  }
}
