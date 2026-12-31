import { existsSync, lstatSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { check } from './paths.ts'
import { hash, hashData, type Store, type Row } from './store.ts'

export function initCleanup(s: Store) {
  s.db.exec(`
    CREATE INDEX IF NOT EXISTS kb_body_refs ON kb_versions(file);
    CREATE INDEX IF NOT EXISTS kb_original_refs ON kb_versions(path) WHERE path<>'';
    CREATE TABLE IF NOT EXISTS kb_retired_files(
      file TEXT PRIMARY KEY,revision TEXT NOT NULL,stamp TEXT NOT NULL, retry INTEGER DEFAULT 0);
  `)
}

// A cleanup ticket is written before detaching the last catalog reference.
// File removal is a separate, retryable step after the catalog commit.
export function track(s: Store, file: string, revision = '', observed = file) {
  const path = s.paths.file(observed)
  const st = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (!st) return
  check(st.isFile(), '存储文件已更换')
  s.run(
    'INSERT OR IGNORE INTO kb_retired_files(file,revision,stamp) VALUES(?,?,?)',
    file,
    revision,
    st.dev + ':' + st.ino,
  )
}
export function originalKey(s: Store, l: string, path: string) {
  if (!path || !/^[a-f0-9]{64}\.[a-z0-9]{1,16}$/.test(basename(path))) return
  const sub = join('raw', 'originals', basename(path))
  if (join(s.paths.library(l), sub) === path) return join('libraries', l, sub)
}
export function retained(s: Store, file: string) {
  const [, l, kind] = file.split(/[\\/]/)
  if (kind === 'raw') {
    const [digest, format] = basename(file).split('.')
    return !!(
      s.one("SELECT 1 FROM kb_versions WHERE path<>'' AND path=? LIMIT 1", s.paths.file(file)) ||
      s.one('SELECT 1 FROM kb_imports WHERE libraryId=? AND hash=? AND format=?', l, digest, format) ||
      s.one('SELECT 1 FROM kb_rollback WHERE libraryId=? AND hash=? AND format=?', l, digest, format)
    )
  }
  return !!s.one('SELECT 1 FROM kb_versions WHERE file=? LIMIT 1', file)
}

function verify(s: Store, row: Row) {
  const { file, stamp, revision } = row
  const path = s.paths.file(file)
  const st = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (!st) return
  check(st.isFile() && st.nlink === 1n && st.dev + ':' + st.ino === stamp, '待清理文件已更换或仍有共享链接')
  const [, l, kind, sub, name] = file.split(/[\\/]/)
  const raw = kind === 'raw' && sub === 'originals' && /^[a-f0-9]{64}\.[a-z0-9]{1,16}$/.test(name)
  const body = kind === 'excerpts' && /^[a-f0-9]{64}\.md$/.test(basename(path))
  const temp = kind === 'excerpts' && /^[a-f0-9]{64}\.md\.[0-9a-f-]{36}$/.test(sub)
  check(raw || body || temp, '文件用途未知')
  if (!temp) {
    const digest = body && name ? hash(revision + '\n' + readFileSync(path, 'utf8')) : hashData(path)
    check(digest === basename(path).slice(0, 64), '待清理文件内容已改变')
  }
  const after = lstatSync(s.paths.file(file), { bigint: true })
  check(st.ino === after.ino && st.dev === after.dev && after.ctimeNs === st.ctimeNs, '清理期间文件发生变化')
  return {
    path,
    bytes: Number(st.blocks) * 512,
    dropParent: body && !!name && dirname(path) !== s.paths.library(l),
  }
}

// A failed replacement leaves the catalog head untouched. Protect both the
// current revision and its one explicit rollback, including while in trash.
// Older deleted rows have no removal time and require a separate decision.
function candidates(s: Store, now: number, limit: number) {
  return s.all(
    `WITH revisions AS (
 SELECT v.libraryId,v.id,v.revision,v.file,v.path,p.revision head,r.revision rollback,
  (a.ownership='synced' AND p.status='excluded' OR
   p.status='deleted' AND a.removed>0 AND
   (a.ownership='managed' AND a.removed<=? OR a.ownership='synced' AND a.removed<=?)) purge
 FROM kb_versions v JOIN kb_items p USING(libraryId,id)
 JOIN kb_lifecycle a USING(libraryId,id)
 LEFT JOIN kb_rollback r USING(libraryId,id)
 WHERE p.kind='doc' AND NOT (p.status='deleted' AND a.removed=0)
 AND NOT EXISTS(SELECT 1 FROM kb_media_jobs j WHERE j.l=v.libraryId AND j.doc=v.id AND j.state<>'done' AND j.rev=v.revision)
 )
 SELECT * FROM revisions WHERE purge OR
 (revision<>head AND revision IS NOT rollback AND EXISTS (SELECT 1 FROM kb_versions h WHERE
 h.libraryId=revisions.libraryId AND h.id=revisions.id AND h.revision=head)) LIMIT ?`,
    now - 30 * 86400000,
    now - 300000,
    limit,
  )
}
function detach(s: Store, r: Row) {
  const { libraryId: l, id, revision } = r
  if (!r.purge) {
    const head = s.one(
      'SELECT file FROM kb_versions WHERE libraryId=? AND id=? AND revision=?',
      l,
      id,
      r.head,
    )
    check(head && lstatSync(s.paths.file(head.file)).isFile(), '新版文件不可用')
  }
  track(s, r.file, revision)
  const original = originalKey(s, l, r.path)
  if (original) track(s, original)
  s.run('DELETE FROM kb_extract WHERE libraryId=? AND id=? AND revision=?', l, id, revision)
  s.run('DELETE FROM kb_concept_failures WHERE libraryId=? AND doc=? AND rev=?', l, id, revision)
  s.run('DELETE FROM kb_versions WHERE libraryId=? AND id=? AND revision=?', l, id, revision)
  if (r.purge && r.head === revision) {
    s.run('DELETE FROM kb_imports WHERE libraryId=? AND id=?', l, id)
    s.run('DELETE FROM kb_rollback WHERE libraryId=? AND id=?', l, id)
    s.run('DELETE FROM kb_code_files WHERE libraryId=? AND id=?', l, id)
    s.run('DELETE FROM kb_concept_parts WHERE libraryId=? AND doc=?', l, id)
    s.run("DELETE FROM kb_media_jobs WHERE l=? AND doc=? AND state='done'", l, id)
    s.run("UPDATE kb_items SET path='',summary='',error='' WHERE libraryId=? AND id=?", l, id)
  }
}

export function protectedOperation(s: Store) {
  return existsSync(s.paths.journalFile) || existsSync(s.paths.restoreFile)
}
export class Reclaimer {
  warning = ''
  private last = -1
  private next = 0
  constructor(private s: Store) {
    initCleanup(s)
  }
  run(force = false) {
    const s = this.s,
      now = Date.now()
    let removed = 0
    if (protectedOperation(s)) return removed
    try {
      s.paths.require('root')
      const latest = s.one('SELECT max(id) n FROM kb_log')?.n || 0
      if (!force && latest === this.last && this.next > now) return removed
      this.last = latest
      this.warning = ''
      this.next = now + 60000
      const rows = candidates(s, now, 128)
      if (rows.length === 128) this.next = 0
      if (rows.length)
        s.tx(() => {
          for (const row of rows) {
            s.db.exec('SAVEPOINT retire')
            try {
              s.paths.require('library', row.libraryId)
              detach(s, row)
            } catch {
              s.db.exec('ROLLBACK TO retire')
              this.warning = '离线或文件异常的资料已保留。请核对磁盘与文件权限后重试。'
            } finally {
              s.db.exec('RELEASE retire')
            }
          }
        })
      const queue = s.all(
        'SELECT * FROM kb_retired_files WHERE retry<=? ORDER BY retry LIMIT 192',
        force ? Number.MAX_SAFE_INTEGER : now,
      )
      if (queue.length === 192) this.next = 0
      // No asynchronous operation is allowed between reference check and
      // unlink. The single profile writer excludes other catalogs.
      if (queue.length)
        s.tx(() => {
          for (const row of queue)
            try {
              if (!retained(s, row.file)) {
                const stale = verify(s, row)
                if (stale) {
                  unlinkSync(stale.path)
                  removed += stale.bytes
                  if (stale.dropParent)
                    try {
                      rmdirSync(dirname(stale.path))
                    } catch {}
                }
              }
              s.run('DELETE FROM kb_retired_files WHERE file=?', row.file)
            } catch {
              this.warning = '部分待清理文件不可用或已更改，已保留。请核对磁盘与文件权限后重试。'
              s.run('UPDATE kb_retired_files SET retry=? WHERE file=?', now + 60000, row.file)
            }
        })
    } catch {
      this.warning = '清理未完成，已保留进度。请检查磁盘空间和文件权限，稍后自动重试。'
    }
    return removed
  }
}
