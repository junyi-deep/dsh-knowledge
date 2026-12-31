import { digest, type Source, type RecordData } from './types.ts'
import type { SyncStore } from './store.ts'
import type { extract } from './files.ts'
import { parserVersion, plainFormat } from './formats.ts'

type Result = Awaited<ReturnType<typeof extract>>

// Keep expensive, successful parser outputs only during a resumable run.
// Input bytes and identity must be re-read before calling get(). In particular,
// no checkpoint substitutes for scanning the newly authorized source scope.
export function progress(db: SyncStore, runId: string, source: Source, total: number) {
  const { name, ...settings } = source.config
  const context = digest(JSON.stringify([source.libraryId, source.id, settings]))
  const key = (file: RecordData) =>
    digest(JSON.stringify([context, file.identity, file.key, file.hash, parserVersion(file.format)]))
  let remaining =
    32 * 1024 * 1024 -
    Number(db.one('SELECT sum(length(body)) n FROM sync_progress WHERE runId=?', runId)?.n || 0)
  let last = 0,
    done = 0,
    reused = 0
  return {
    get reused() {
      return reused
    },
    get(file: RecordData): Result | undefined {
      if (plainFormat(file.format)) return
      const row = db.one(
        'SELECT body,checksum FROM sync_progress WHERE runId=? AND key=? AND fingerprint=?',
        runId,
        file.key,
        key(file),
      )
      if (!row) return
      const encoded = Buffer.from(row.body).toString('utf8')
      if (digest(encoded) !== row.checksum) return
      const { text, segments, warning, partial, quality, emptyPages, ocrPages } = JSON.parse(encoded)
      reused++
      return { text, segments, warning, partial, quality, emptyPages, ocrPages }
    },
    save(file: RecordData, serialized: string) {
      if (remaining <= 0 || plainFormat(file.format) || source.config.kind === 'wiki') return
      const bytes = Buffer.from(serialized)
      if (bytes.length > remaining) return
      db.run(
        `INSERT OR REPLACE INTO sync_progress(runId,key,fingerprint,body,checksum)
      SELECT id,?,?,?,? FROM sync_runs WHERE id=? AND status='running'`,
        file.key,
        key(file),
        bytes,
        digest(bytes),
        runId,
      )
      remaining -= bytes.length
    },
    advance() {
      done++
      if (Date.now() - last < 650) return
      last = Date.now()
      db.run(
        "UPDATE sync_runs SET message=? WHERE id=? AND status='running'",
        '已提取 ' + done + ' / ' + total,
        runId,
      )
      db.bump(source.libraryId)
    },
  }
}
export type Progress = ReturnType<typeof progress>
