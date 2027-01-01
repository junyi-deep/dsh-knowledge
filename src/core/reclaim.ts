import { undoWindow, trashRetention, unknownRemoval } from '../shared/retention.ts'
import { DatabaseSync } from 'node:sqlite'
import { retiredCaches } from './owned-cache.ts'
import { existsSync, lstatSync, readFileSync, rmdirSync, unlinkSync, statfsSync } from 'node:fs'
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
export function discardCandidate(s: Store, l: string, id: string) {
  const old = s.one('SELECT hash,format,external FROM kb_candidates WHERE libraryId=? AND id=?', l, id)
  if (!old) return
  if (!old.external) track(s, join('libraries', l, 'raw', 'originals', old.hash + '.' + old.format))
  s.run('DELETE FROM kb_candidates WHERE libraryId=? AND id=?', l, id)
}
export function retained(s: Store, file: string) {
  const [, l, kind] = file.split(/[\\/]/)
  if (kind === 'raw') {
    if (basename(file).split('.').length !== 2) return false
    const [digest, format] = basename(file).split('.')
    return !!(
      s.one("SELECT 1 FROM kb_versions WHERE path<>'' AND path=? LIMIT 1", s.paths.file(file)) ||
      s.one('SELECT 1 FROM kb_imports WHERE libraryId=? AND hash=? AND format=?', l, digest, format) ||
      s.one('SELECT 1 FROM kb_candidates WHERE libraryId=? AND hash=? AND format=?', l, digest, format) ||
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
  const temp =
    (kind === 'excerpts' && /^[a-f0-9]{64}\.md\.[0-9a-f-]{36}$/.test(sub)) ||
    (kind === 'raw' && sub === 'originals' && /^[a-f0-9]{64}\.[a-z0-9]{1,16}\.[0-9a-f-]{36}$/.test(name))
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
function candidates(s: Store, now: number, limit: number, deferred: string[] = []) {
  return s.all(
    `WITH revisions AS (
 SELECT v.libraryId,v.id,v.revision,v.file,v.path,p.revision head,r.revision rollback,
  (a.ownership='synced' AND p.status='excluded' OR
   p.status='deleted' AND a.removed>${unknownRemoval} AND
   (a.ownership='managed' AND a.removed<=? OR a.ownership='synced' AND a.removed<=?)) purge
 FROM kb_versions v JOIN kb_items p USING(libraryId,id)
 JOIN kb_lifecycle a USING(libraryId,id)
 LEFT JOIN kb_rollback r USING(libraryId,id)
 WHERE v.libraryId NOT IN (SELECT value FROM json_each(?))
 AND p.kind='doc' AND NOT (p.status='deleted' AND a.removed=${unknownRemoval})
 AND NOT EXISTS(SELECT 1 FROM kb_media_jobs j WHERE j.l=v.libraryId AND j.doc=v.id AND j.state<>'done' AND j.rev=v.revision)
 )
 SELECT * FROM revisions WHERE purge OR
 (revision<>head AND revision IS NOT rollback AND EXISTS (SELECT 1 FROM kb_versions h WHERE
 h.libraryId=revisions.libraryId AND h.id=revisions.id AND h.revision=head)) LIMIT ?`,
    now - trashRetention,
    now - undoWindow,
    JSON.stringify(deferred),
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
    discardCandidate(s, l, id)
    s.run('DELETE FROM kb_imports WHERE libraryId=? AND id=?', l, id)
    s.run('DELETE FROM kb_rollback WHERE libraryId=? AND id=?', l, id)
    s.run('DELETE FROM kb_code_files WHERE libraryId=? AND id=?', l, id)
    s.run('DELETE FROM kb_concept_parts WHERE libraryId=? AND doc=?', l, id)
    s.run("DELETE FROM kb_media_jobs WHERE l=? AND doc=? AND state='done'", l, id)
    s.run("UPDATE kb_items SET path='',summary='',error='' WHERE libraryId=? AND id=?", l, id)
  }
}

// A table token ties the derived SQLite file to the deleted library.
// The profile lock and synchronous execution prevent a concurrent attach.
// An interrupted unlink can only leave a stale key, never lose source data.
function retiredIndices(s: Store, remove: boolean) {
  const files = new Set<string>()
  let released = 0
  for (const { id, token } of s.all(
    'SELECT l.id,k.token FROM kb_libraries l JOIN kb_index_keys k ON l.id=k.libraryId WHERE l.deleted=1',
  )) {
    try {
      const dir = s.paths.require('library', id)
      const file = join(dir, 'index.sqlite')
      const before = lstatSync(file, { throwIfNoEntry: false, bigint: true })
      if (before) {
        if (
          !before.isFile() ||
          before.nlink !== 1n ||
          ['-journal', '-wal', '-shm'].some((suffix) => lstatSync(file + suffix, { throwIfNoEntry: false }))
        )
          continue
        const db = new DatabaseSync(file, { readOnly: true })
        try {
          db.exec('PRAGMA trusted_schema=OFF')
          if (db.prepare('SELECT token FROM state').get()?.token !== token) continue
        } finally {
          db.close()
        }
        const after = lstatSync(join(s.paths.require('library', id), 'index.sqlite'), { bigint: true })
        if (after.ino !== before.ino || after.dev !== before.dev || after.ctimeNs !== before.ctimeNs) continue
        files.add(file)
        if (remove) {
          unlinkSync(file)
          released += Number(after.blocks) * 512
        }
      }
      if (remove)
        s.tx(() => {
          s.run('DELETE FROM kb_dirty WHERE libraryId=?', id)
          s.run('DELETE FROM kb_index_keys WHERE libraryId=?', id)
        })
    } catch {
      /* Recheck the original volume and ownership after reconnection. */
    }
  }
  return { files, released }
}
export function protectedOperation(s: Store) {
  return existsSync(s.paths.journalFile) || existsSync(s.paths.upgradeFile)
}
export class Reclaimer {
  warning = ''
  private last = -1
  private next = 0
  // The catalog retains the work. Only retry timing is transient, so a
  // reconnected disk gets an immediate check when the host restarts.
  private deferred = new Map<string, { at: number; delay: number }>()
  constructor(private s: Store) {
    initCleanup(s)
  }
  // A staging copy and the final file may be on different devices.
  // Add requirements only on a shared volume. Always check the catalog too.
  room(l: string, upload: number, canClean: boolean) {
    const enough = () => {
      const needs = new Map<number, number>()
      const paths = this.s.paths
      for (const [dir, n] of [
        [paths.require('cache'), upload],
        [paths.require('library', l), upload],
        [paths.require('root'), 0],
      ] as const) {
        let folder = dir
        while (!existsSync(folder) && folder !== dirname(folder)) folder = dirname(folder)
        const dev = lstatSync(folder).dev
        const reserve = (needs.get(dev) ?? 1048576) + n
        needs.set(dev, reserve)
        const disk = statfsSync(folder)
        if (disk.bavail * disk.bsize < reserve) return false
      }
      return true
    }
    if (enough()) return true
    if (canClean) this.run(true)
    return enough()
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
      try {
        removed += retiredCaches(s, true).released
      } catch {
        this.warning = '缓存目录暂不可用，稍后自动重试。'
      }
      removed += retiredIndices(s, true).released
      // Skip blocked libraries before LIMIT. A single disconnected drive
      // with a full page of candidates must never monopolize every pass.
      for (const [id, retry] of this.deferred) {
        if (!force && now < retry.at) continue
        try {
          s.paths.require('library', id)
          this.deferred.delete(id)
        } catch {
          retry.delay = Math.min(retry.delay * 2, 15 * 60000)
          retry.at = now + retry.delay
        }
      }
      const rows = candidates(s, now, 128, [...this.deferred.keys()])
      if (rows.length === 128) this.next = 0
      if (rows.length)
        s.tx(() => {
          for (const row of rows) {
            if (this.deferred.has(row.libraryId)) continue
            s.db.exec('SAVEPOINT retire')
            try {
              s.paths.require('library', row.libraryId)
              detach(s, row)
            } catch {
              s.db.exec('ROLLBACK TO retire')
              this.deferred.set(row.libraryId, { at: now + 60000, delay: 60000 })
            } finally {
              s.db.exec('RELEASE retire')
            }
          }
        })
      if (this.deferred.size)
        this.warning = this.deferred.size + ' 个库的资料暂时无法清理。请核对磁盘与文件权限，稍后自动重试。'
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

export function releasableFiles(s: Store) {
  const files = new Set<string>()
  if (protectedOperation(s)) return files
  for (const index of retiredIndices(s, false).files) files.add(index)
  const expired = new Set<string>()
  const maybe = new Map<string, Row>()
  for (const row of candidates(s, Date.now(), -1)) {
    expired.add(JSON.stringify([row.libraryId, row.id, row.revision]))
    maybe.set(row.file, row)
    const original = originalKey(s, row.libraryId, row.path)
    if (original) maybe.set(original, row)
  }
  if (expired.size) {
    for (const row of s.all('SELECT libraryId,id,revision,file,path FROM kb_versions')) {
      if (expired.has(JSON.stringify([row.libraryId, row.id, row.revision]))) continue
      maybe.delete(row.file)
      const original = originalKey(s, row.libraryId, row.path)
      if (original) maybe.delete(original)
    }
    for (const [file, row] of maybe)
      try {
        const stat = lstatSync(s.paths.file(file), { bigint: true })
        const candidate = verify(s, { file, revision: row.revision, stamp: stat.dev + ':' + stat.ino })
        if (candidate) files.add(candidate.path)
      } catch {}
  }
  for (const row of s.all('SELECT * FROM kb_retired_files'))
    try {
      if (!retained(s, row.file)) {
        const candidate = verify(s, row)
        if (candidate) files.add(candidate.path)
      }
    } catch {}
  return files
}
