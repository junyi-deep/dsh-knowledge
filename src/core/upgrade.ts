import { DatabaseSync } from 'node:sqlite'
import {
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  statfsSync,
  unlinkSync,
} from 'node:fs'
import { join, basename } from 'node:path'
import { z } from 'zod'
import { type Paths, check, syncDirectory, writeJSON } from './paths.ts'
import { schemaVersion, type Store, uid } from './store.ts'
import { digest } from './storage.ts'

const journal = z.strictObject({
  id: z.uuid(),
  config: z.uuid(),
  phase: z.enum(['preparing', 'protected', 'verified']),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
})
type State = z.infer<typeof journal>
function saved(paths: Paths, state: State) {
  return join(paths.root, '.dsh-upgrade-' + state.id + '.sqlite')
}
function verify(db: DatabaseSync, paths: Paths) {
  check(db.prepare('PRAGMA quick_check').get()?.quick_check === 'ok', '升级前检查失败，请核对知识库数据库')
  const table = (name: string) =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)
  const seen = new Set<string>()
  const original = (libraryId: string, name: string) => {
    const error = '升级前检查失败，托管原件缺失或已改变。请接回原磁盘或恢复原件后重试。'
    check(/^[a-f0-9]{64}\.[a-z0-9]{1,16}$/.test(name), error)
    const path = paths.file(join('libraries', libraryId, 'raw', 'originals', name))
    if (seen.has(path)) return
    check(lstatSync(path, { throwIfNoEntry: false })?.isFile() && digest(path) === name.slice(0, 64), error)
    seen.add(path)
  }
  for (const t of ['kb_imports', 'kb_rollback', 'kb_candidates']) {
    if (!table(t)) continue
    for (const row of db
      .prepare(
        'SELECT libraryId,hash,format FROM ' +
          t +
          ' WHERE hash IS NOT NULL' +
          (t === 'kb_candidates' ? " AND external=''" : ''),
      )
      .iterate())
      original(String(row.libraryId), row.hash + '.' + row.format)
  }
  if (table('kb_versions') && table('sync_sources')) {
    // Linked sources are independent of the upgrade. Only user-owned content
    // needs to be accessible, including trash and the single rollback revision.
    const rows = db.prepare(`SELECT p.libraryId,v.file,v.path FROM kb_items p
    JOIN kb_versions v USING(libraryId,id,revision)
    LEFT JOIN sync_sources src ON p.sourceId=src.id AND src.libraryId=p.libraryId
    WHERE p.kind='doc' AND (p.sourceId='manual' OR (src.kind='wiki' AND json_extract(src.config,'$.mode')='delta'))`)
    for (const row of rows.iterate()) {
      if (row.path) original(String(row.libraryId), basename(String(row.path)))
      else {
        const path = paths.file(String(row.file))
        check(
          lstatSync(path, { throwIfNoEntry: false })?.isFile(),
          '升级前检查失败，托管正文不可用，请接回原磁盘后重试',
        )
        if (!seen.has(path)) {
          digest(path)
          seen.add(path)
        }
      }
    }
  }
}
function recover(paths: Paths) {
  if (!existsSync(paths.upgradeFile)) return
  const state = journal.parse(JSON.parse(readFileSync(paths.upgradeFile, 'utf8')))
  check(state.config === paths.config.revision, '升级保护与当前目录不一致，请重新连接原磁盘')
  const file = saved(paths, state)
  const st = lstatSync(file, { throwIfNoEntry: false })
  if (st) {
    check(st.isFile(), '升级保护文件已被替换')
    if (state.phase === 'protected') {
      check(digest(file) === state.digest, '临时升级保护文件已改变，请核对磁盘')
      // No handle is open, and the protected copy has a fully checkpointed WAL.
      for (const suffix of ['-wal', '-shm', '-journal']) {
        const side = paths.db + suffix
        if (lstatSync(side, { throwIfNoEntry: false })?.isFile()) unlinkSync(side)
      }
      renameSync(file, paths.db)
    } else unlinkSync(file)
    syncDirectory(paths.root)
  } else if (state.phase === 'protected')
    check(digest(paths.db) === state.digest, '临时升级保护文件不可用，请核对磁盘')
  unlinkSync(paths.upgradeFile)
  syncDirectory(paths.home)
}

// The host validates components first and the profile lock excludes writers.
// Schema conversion mutates only this database. Configuration, immutable
// originals and credentials stay in place until the new catalog is readable.
export function beginUpgrade(paths: Paths) {
  recover(paths)
  if (!existsSync(paths.db)) return
  check(lstatSync(paths.db).isFile(), '数据库文件不安全')
  const db = new DatabaseSync(paths.db)
  try {
    const old = Number(db.prepare('PRAGMA user_version').get()?.user_version)
    check(old <= schemaVersion, '数据库版本更高，请更新插件')
    if (!old || old === schemaVersion) return
    check(!existsSync(paths.journalFile), '请先接回迁移磁盘，完成目录切换后再升级')
    verify(db, paths)
    check(db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()?.busy === 0, '升级前检查失败，数据库仍在使用')
  } finally {
    db.close()
  }
  const { bavail, bsize } = statfsSync(paths.root)
  check(bavail * bsize > lstatSync(paths.db).size + 1048576, '升级临时空间不足，请先清理磁盘')
  const state: State = {
    id: uid(),
    config: paths.config.revision,
    phase: 'preparing',
    digest: digest(paths.db),
  }
  const file = saved(paths, state)
  writeJSON(paths.upgradeFile, state)
  try {
    copyFileSync(paths.db, file, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
    const fd = openSync(file, process.platform === 'win32' ? 'r+' : 'r')
    try {
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    syncDirectory(paths.root)
    check(digest(file) === state.digest, '升级保护未通过校验，已保留原数据')
    state.phase = 'protected'
    writeJSON(paths.upgradeFile, state)
  } catch (error) {
    recover(paths)
    throw error
  }
  return {
    rollback() {
      recover(paths)
    },
    complete(s: Store) {
      check(s.one('PRAGMA user_version')?.user_version === schemaVersion, '升级后数据版本不匹配')
      verify(s.db, paths)
      state.phase = 'verified'
      writeJSON(paths.upgradeFile, state)
      recover(paths)
    },
  }
}
