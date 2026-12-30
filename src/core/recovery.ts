import { DatabaseSync } from 'node:sqlite'
import {
  existsSync,
  copyFileSync,
  writeFileSync,
  readFileSync,
  renameSync,
  readdirSync,
  unlinkSync,
  mkdirSync,
} from 'node:fs'
import { join, dirname } from 'node:path'
import { safeFile, hashData, required, fail, uid, type Store } from './store.ts'

import type { Paths } from './paths.ts'
function manifest(dir: string, id: string, check = false) {
  if (!/^[0-9a-f-]{36}$/.test(required(id))) fail('备份编号无效')
  const root = join(dir, id)
  const data = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'))
  if (data.id !== id || !Array.isArray(data.files) || data.files[0]?.file !== 'catalog.sqlite')
    fail('无效的备份目录')
  if (check)
    for (const { file, digest } of data.files) {
      if (
        file !== 'catalog.sqlite' &&
        !/^libraries[\\/][a-f0-9-]{36}[\\/](wiki|excerpts)[\\/][a-f0-9]{64}[\\/][a-f0-9]{64}\.md$/.test(
          file,
        ) &&
        !/^libraries\/[a-f0-9-]{36}\/raw\/originals\/[a-f0-9]{64}\.(pdf|docx?|txt|mdx?|markdown|csv|rst|html?|png|jpe?g|webp)$/.test(
          file,
        )
      )
        fail('备份文件名异常')
      if (hashData(safeFile(root, file)) !== digest) fail('备份校验失败，未更改当前数据')
    }
  return { data, root }
}
export function backups(s: Store, op: string, i: Record<string, any>) {
  const paths = s.paths,
    dir = paths.require('backup'),
    folder = dir
  if (op === 'backup.create') return s.backup()
  if (op === 'backup.list') {
    const items = existsSync(folder)
      ? readdirSync(folder)
          .flatMap((id) => {
            try {
              const { data } = manifest(dir, id)
              return [{ id, ts: Number(data.ts), count: data.files.length }]
            } catch {
              return []
            }
          })
          .sort((a, b) => b.ts - a.ts)
      : []
    return { items: items.slice(0, 100), folder, pending: existsSync(paths.restoreFile) }
  }
  if (op === 'backup.cancel') {
    if (existsSync(paths.restoreFile)) unlinkSync(paths.restoreFile)
    return { pending: false }
  }
  if (op !== 'backup.restore' || i.confirmed !== true) fail('请确认恢复所有库')
  manifest(dir, i.id, true)
  writeFileSync(paths.restoreFile, JSON.stringify({ id: i.id }), { mode: 0o600, flag: 'wx', flush: true })
  return { pending: true }
}
// Exclusively held profile lock. Old data remains readable until the final rename.
export function recover(paths: Paths) {
  if (!existsSync(paths.restoreFile)) return
  const path = paths.db,
    dir = paths.require('backup')
  const id = JSON.parse(readFileSync(paths.restoreFile, 'utf8')).id
  const { data, root } = manifest(dir, id, true)
  const file = path + '.' + uid()
  copyFileSync(join(root, 'catalog.sqlite'), file)
  const db = new DatabaseSync(file)
  try {
    if (
      db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok' ||
      ![1, 2, 3, 4, 5, 6, 7].includes(Number(db.prepare('pragma user_version').get()?.user_version))
    )
      fail('备份版本或完整性不符合要求')
    db.exec(`PRAGMA foreign_keys=ON;
   PRAGMA journal_mode=DELETE;
   BEGIN IMMEDIATE;
   DELETE FROM kb_clients;DELETE FROM kb_grants;DELETE FROM kb_replay;DELETE FROM sync_requests;
   UPDATE kb_libraries SET model=0;
   UPDATE kb_xerj SET enabled=0,active='';
   UPDATE sync_sources SET enabled=0,lease=lease+1,revision=revision+1,proof='';
   UPDATE sync_schedules SET enabled=0,nextAt=NULL;
   UPDATE sync_runs SET status='canceled' WHERE status IN ('queued','running');
   COMMIT;`)
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='kb_retrieval'").get())
      db.exec(
        "UPDATE kb_retrieval SET settings=json_set(settings,'$.rerank',json('false')),version=version+1",
      )
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='kb_media_policy'").get())
      db.exec('DELETE FROM kb_media_policy; DELETE FROM kb_media_jobs; DELETE FROM kb_media_steps;')
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='kb_pub_policy'").get())
      db.exec(
        "UPDATE kb_pub_policy SET enabled=0,version=version+1; UPDATE kb_pub_tasks SET state='canceled' WHERE state IN ('queued','running','paused');",
      )
    if (Number(db.prepare('pragma user_version').get()?.user_version) >= 2) {
      db.exec('DELETE FROM kb_index_keys; INSERT OR IGNORE INTO kb_dirty SELECT libraryId,id FROM kb_items')
    }
    const files = new Set(data.files.map((entry: any) => entry.file))
    for (const version of db.prepare('SELECT file FROM kb_versions').iterate())
      if (!files.has(version.file)) fail('备份缺少知识文件')
  } finally {
    db.close()
  }
  for (const { file, digest } of data.files.slice(1)) {
    const target = paths.file(file)
    if (existsSync(target) && hashData(target) === digest) continue
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
    const tmp = target + '.' + uid()
    copyFileSync(safeFile(root, file), tmp)
    renameSync(tmp, target)
  }
  if (existsSync(path)) {
    const old = new DatabaseSync(path)
    try {
      old.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE')
    } finally {
      old.close()
    }
    copyFileSync(path, join(paths.root, 'pre-restore-' + uid() + '.sqlite'))
  }
  renameSync(file, path)
  unlinkSync(paths.restoreFile)
}
