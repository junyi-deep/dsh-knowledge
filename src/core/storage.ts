import {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  statfsSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import {
  ancestor,
  assertDir,
  check,
  loadPaths,
  Paths,
  signature,
  section,
  syncDirectory,
  writeJSON,
  type Section,
  type Layout,
} from './paths.ts'
import { safeFile, type Store, type Row } from './store.ts'

type Ticket = { scope: Section; id: string; revision: string; path: string; expires: number; stamp: string }
type Move = {
  scope: Section
  id: string
  previous: Layout
  next: Layout
  entries: Entry[]
  ready?: boolean
  verified?: boolean
}
type Entry = { name: string; size: number; mode: number; digest?: string }
const oldDb = /^pre-restore-[0-9a-f-]{36}\.sqlite$/
const keyPattern = /^[0-9a-f-]{36}$/
const available = (dir: string) => {
  const stat = statfsSync(existsSync(dir) ? dir : dirname(dir))
  return stat.bavail * stat.bsize
}
const data = Buffer.allocUnsafe(1024 * 1024)
function digest(file: string) {
  const hash = createHash('sha256')
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    for (;;) {
      const bytes = readSync(fd, data)
      if (!bytes) break
      hash.update(data.subarray(0, bytes))
    }
    return hash.digest('hex')
  } finally {
    closeSync(fd)
  }
}
function count(entries: Entry[]) {
  return entries.reduce((sum, f) => sum + f.size, 0)
}
function collect(root: string, part: string, items: Entry[]) {
  const file = safeFile(root, part)
  const st = lstatSync(file, { throwIfNoEntry: false })
  if (!st) return
  if (st.isDirectory()) {
    assertDir(file)
    for (const name of readdirSync(file)) collect(root, join(part, name), items)
  } else {
    check(st.isFile(), '存储目录包含符号链接或特殊文件，无法迁移 · ' + file)
    items.push({ name: part, size: st.size, mode: st.mode & 0o700 })
  }
}
const parts = [
  'wiki',
  'excerpts',
  'raw',
  'index.sqlite',
  'index.sqlite-journal',
  'index.sqlite-wal',
  'index.sqlite-shm',
]
function inventory(dir: string, scope: Section, ids: string[], paths: Paths) {
  const entries: Entry[] = []
  const add = (name: string) => collect(dir, name, entries)
  if (scope === 'root') {
    add('catalog.sqlite')
    for (const name of readdirSync(dir)) if (oldDb.test(name)) add(name)
    if (!paths.config.cache) {
      paths.require('cache')
      add(join('cache', 'repos'))
      add(join('cache', 'staging'))
    }
    if (!paths.config.backup) {
      const backup = paths.require('backup')
      if (existsSync(backup))
        for (const name of readdirSync(backup)) if (keyPattern.test(name)) add(join('backups', name))
    }
    for (const id of ids)
      if (!paths.config.libraries[id]) {
        const sub = join('libraries', id)
        if (existsSync(join(dir, sub))) assertDir(join(dir, sub))
        for (const part of parts) add(join(sub, part))
      }
  } else if (scope === 'library') parts.forEach(add)
  else if (scope === 'cache') {
    add('repos')
    add('staging')
  } else if (existsSync(dir)) for (const name of readdirSync(dir)) if (keyPattern.test(name)) add(name)
  return entries
}
function free(dir: string) {
  try {
    return available(dir)
  } catch {
    return 0
  }
}
function isEmpty(dir: string, allowEmptyFolders = false): boolean {
  return readdirSync(dir, { withFileTypes: true }).every(
    (n) =>
      n.name === '.DS_Store' || (allowEmptyFolders && n.isDirectory() && isEmpty(join(dir, n.name), true)),
  )
}
function vacant(to: string, entries: Entry[]) {
  for (const entry of entries) {
    check(
      !lstatSync(filePath(to, entry.name), { throwIfNoEntry: false }),
      '目标已有同名文件，不会覆盖已有文件',
    )
  }
}
function validTarget(paths: Paths, scope: Section, id: string, path: string) {
  const next = paths.with(scope, id, path)
  const target = next.directory(scope, id)
  const from = paths.require(scope, id)
  check(target !== from, '存储目录没有变化')
  if (path) {
    for (const dir of paths.protectedDirs()) {
      check(!ancestor(dir, path) && !ancestor(path, dir), '新目录不能与现有存储目录重叠')
    }
  }
  if (lstatSync(target, { throwIfNoEntry: false })) {
    assertDir(target)
    if (scope === 'root' && !path) {
      const reserved = [
        'catalog.sqlite',
        'catalog.sqlite-shm',
        'catalog.sqlite-wal',
        'catalog.sqlite-journal',
      ]
      check(!reserved.some((n) => existsSync(join(target, n))), '原默认位置已有数据库，无法覆盖')
    } else check(isEmpty(target, !path), '目标必须是空目录，不会覆盖已有文件')
    accessSync(target, constants.W_OK | constants.X_OK)
  } else {
    const parent = dirname(target)
    if (!existsSync(parent) && !path && scope === 'library') mkdirSync(parent, { mode: 0o700 })
    assertDir(parent)
    accessSync(parent, constants.W_OK | constants.X_OK)
  }
  return next
}
function normalized(input: unknown) {
  check(typeof input === 'string', '请输入目标目录')
  const raw = input.trim()
  if (!raw) return ''
  check(
    isAbsolute(raw) && !raw.includes('\\0') && !/[\u0000-\u001f]/.test(raw) && !raw.includes('://'),
    '请输入本机绝对目录',
  )
  const path = resolve(raw)
  check(dirname(path) !== path, '请选择独立的空目录')
  check(existsSync(dirname(path)), '目标上级目录不存在，请先创建或接入磁盘')
  const result = join(realpathSync(dirname(path)), basename(path))
  if (lstatSync(result, { throwIfNoEntry: false })) assertDir(result)
  return result
}
function describe(s: Store, scope: Section, id: string, path: string) {
  const paths = s.paths
  paths.require('root')
  check(!existsSync(paths.restoreFile), '当前已有待恢复的备份，请先完成或取消恢复')
  if (scope === 'library') s.lib(id)
  const next = validTarget(paths, scope, id, path)
  const from = paths.directory(scope, id),
    to = next.directory(scope, id)
  if (path)
    for (const row of s.all("SELECT config,proof FROM sync_sources WHERE deleted=0 AND kind='local'")) {
      const { location } = JSON.parse(row.config)
      const root = row.proof || location
      check(!ancestor(root, to) && !ancestor(to, root), '新目录不能与本地知识源重叠')
    }
  const ids = s.all('SELECT id FROM kb_libraries ORDER BY id').map((r) => String(r.id))
  const affected =
    scope === 'library'
      ? 1
      : scope === 'root'
        ? ids.filter((key) => !paths.config.libraries[key]).length
        : ids.length
  const freeBytes = available(to)
  const entries = inventory(from, scope, ids, paths)
  vacant(to, entries)
  const wal = scope === 'root' ? lstatSync(paths.db + '-wal', { throwIfNoEntry: false })?.size || 0 : 0
  const bytes = count(entries) + wal
  check(freeBytes > bytes + 1024 * 1024, '目标磁盘可用空间不足，请释放空间或选择其他目录')
  const stamp = JSON.stringify([
    ids,
    s.one('SELECT max(id) n FROM kb_log')?.n,
    s.one('SELECT count(*) n FROM sync_sources')?.n,
  ])
  return { next, stamp, ids, summary: { from, to, files: entries.length, bytes, affected, freeBytes } }
}
function dropEmptyParents(file: string, limit: string) {
  let parent = dirname(file)
  while (parent !== limit && ancestor(limit, parent)) {
    try {
      rmdirSync(parent)
    } catch {
      break
    }
    parent = dirname(parent)
  }
}
function filePath(base: string, name: string) {
  const path = safeFile(base, name)
  const parts = relative(base, path).split(sep)
  let dir = base
  for (const part of parts.slice(0, -1)) {
    dir = join(dir, part)
    if (lstatSync(dir, { throwIfNoEntry: false })) assertDir(dir)
  }
  return path
}
// The staging area is unique to this migration and on the target volume. An
// unfinished copy can be removed without relying on the destination's contents.
function stagePath(to: string, move: Move) {
  return join(to, '.dsh-move-' + move.next.revision)
}
function rollback(paths: Paths, move: Move, to: string) {
  const stage = stagePath(to, move)
  if (!existsSync(stage)) return
  assertDir(stage)
  if (move.ready) {
    // Publication is by rename. A file still in staging never occupied its target.
    for (const [n, entry] of move.entries.entries()) {
      const temp = join(stage, String(n))
      if (existsSync(temp)) continue
      const target = filePath(to, entry.name)
      check(lstatSync(target).isFile() && digest(target) === entry.digest, '迁移中断，请核对新目录的文件')
      renameSync(target, temp)
      dropEmptyParents(target, to)
    }
    move.ready = false
    writeJSON(paths.journalFile, move)
  }
  for (const n of move.entries.keys()) {
    const temp = join(stage, String(n))
    if (lstatSync(temp, { throwIfNoEntry: false })?.isFile()) unlinkSync(temp)
  }
  rmdirSync(stage)
}
// Only remove verified plugin files. Never recursively delete a user-selected directory.
function clean(paths: Paths, move: Move, committed: boolean) {
  const { scope, id, entries } = move
  const side = new Paths(paths.home, committed ? move.previous : move.next)
  const base = side.directory(scope, id)
  const marker = side.entry(scope, id)
  if (!existsSync(base)) {
    check(!marker || !committed, '原磁盘不可用，待清理旧副本')
    return
  }
  assertDir(base)
  if (marker) {
    const tag = join(base, signature)
    if (!existsSync(tag)) return
    check(readFileSync(tag, 'utf8') === marker.key, '目录标识不符，旧数据已保留')
  }
  if (!committed) rollback(paths, move, base)
  else
    for (const entry of entries) {
      const file = filePath(base, entry.name)
      const st = lstatSync(file, { throwIfNoEntry: false })
      if (!st) continue
      check(
        st.isFile() && entry.size === st.size && digest(file) === entry.digest,
        '发现不一致的文件，已保留源文件以便手动核对',
      )
      unlinkSync(file)
      dropEmptyParents(file, base)
    }
  if (marker) unlinkSync(join(base, signature))
}
function verifyDb(file: string) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    check(db.prepare('PRAGMA quick_check').get()?.quick_check === 'ok', '迁移后 SQLite 完整性校验失败')
  } finally {
    db.close()
  }
}
function install(paths: Paths, move: Move) {
  const { scope, id, entries } = move
  const next = new Paths(paths.home, move.next)
  const from = paths.directory(scope, id),
    to = next.directory(scope, id)
  const marker = next.entry(scope, id)
  if (!existsSync(to)) mkdirSync(to, { mode: 0o700 })
  assertDir(to)
  if (marker) writeFileSync(join(to, signature), marker.key, { flag: 'wx', mode: 0o600, flush: true })
  const stage = stagePath(to, move)
  mkdirSync(stage, { mode: 0o700 })
  for (const [n, entry] of entries.entries()) {
    const source = filePath(from, entry.name),
      temp = join(stage, String(n))
    copyFileSync(source, temp, constants.COPYFILE_EXCL)
    chmodSync(temp, entry.mode || 0o600)
    // FlushFileBuffers requires a writable handle on Windows.
    const fd = openSync(temp, process.platform === 'win32' ? 'r+' : 'r')
    try {
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    check(digest(temp) === entry.digest, '迁移文件校验失败，已保留源文件')
    if (
      entry.name === 'catalog.sqlite' ||
      ((scope === 'library' || scope === 'root') && basename(entry.name) === 'index.sqlite')
    )
      verifyDb(temp)
  }
  syncDirectory(stage)
  vacant(to, entries)
  move.ready = true
  writeJSON(paths.journalFile, move)
  for (const [n, entry] of entries.entries()) {
    const target = filePath(to, entry.name)
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
    check(!lstatSync(target, { throwIfNoEntry: false }), '目标文件已存在')
    renameSync(join(stage, String(n)), target)
    syncDirectory(dirname(target))
  }
  syncDirectory(stage)
  syncDirectory(to)
  syncDirectory(dirname(to))
  next.require(scope, id)
  // The atomic pointer change is the only commit point.
  writeJSON(paths.configFile, move.next)
}
export class Storage {
  private tickets = new Map<string, Ticket>()
  warning = ''
  constructor(public paths: Paths) {
    paths.require('root')
    // The original release stored repos and staging directly under the profile.
    if (!paths.config.cache) {
      for (const part of ['repos', 'staging']) {
        const old = join(paths.root, part)
        if (existsSync(old)) {
          assertDir(old)
          const dir = paths.require('cache')
          mkdirSync(dir, { recursive: true, mode: 0o700 })
          check(!existsSync(join(dir, part)), '检测到两份旧缓存，请检查后再启动')
          renameSync(old, join(dir, part))
        }
      }
    }
  }
  // Called after the catalog, plugins and agent socket have reopened successfully.
  finish() {
    const { paths } = this
    if (!existsSync(paths.journalFile)) return
    const move: Move = JSON.parse(readFileSync(paths.journalFile, 'utf8'))
    const committed = move.next.revision === paths.config.revision
    check(committed || move.previous.revision === paths.config.revision, '迁移记录和当前目录配置不一致')
    try {
      // A restarted process must not clean the only remaining copy on a missing drive.
      if (committed) {
        paths.require('root')
        paths.require(move.scope, move.id)
        const to = paths.directory(move.scope, move.id)
        if (!move.verified) {
          for (const entry of move.entries) {
            const path = filePath(to, entry.name)
            // Reopening SQLite updates its journal mode and stored absolute paths.
            check(
              lstatSync(path).isFile() && (entry.name === 'catalog.sqlite' || digest(path) === entry.digest),
              '迁移目标已更改，保留原副本',
            )
          }
          // Future cleanup attempts may happen after new writes to the active database.
          move.verified = true
          writeJSON(paths.journalFile, move)
        }
        const stage = stagePath(to, move)
        if (existsSync(stage)) rmdirSync(stage)
      }
      clean(paths, move, committed)
      unlinkSync(paths.journalFile)
      this.warning = ''
    } catch {
      this.warning = '未能安全清理的副本已保留。请核对磁盘和文件权限后重启 DSH 重试。清理前不能再次迁移。'
    }
  }
  status(s: Store) {
    const paths = this.paths,
      { root, cache, backup, home, config } = paths
    const libraries = s
      .all('SELECT id,name,deleted FROM kb_libraries ORDER BY name')
      .map(({ id, name, deleted }) => {
        const path = paths.library(id)
        try {
          paths.require('library', id)
          return {
            id,
            name,
            deleted,
            path,
            custom: !!config.libraries[id],
            bytes: count(inventory(path, 'library', [], paths)),
            offline: false,
          }
        } catch {
          return { id, name, deleted, path, custom: !!config.libraries[id], bytes: 0, offline: true }
        }
      })
    const sharedBytes = [
      paths.db,
      paths.db + '-wal',
      paths.db + '-shm',
      ...readdirSync(root)
        .filter((n) => oldDb.test(n))
        .map((n) => join(root, n)),
    ].reduce((n, f) => n + (lstatSync(f, { throwIfNoEntry: false })?.size || 0), 0)
    const problems: string[] = []
    function size(scope: 'backup' | 'cache') {
      try {
        return count(inventory(paths.require(scope), scope, [], paths))
      } catch {
        problems.push(scope === 'backup' ? '备份目录不可用' : '缓存目录不可用')
        return 0
      }
    }
    const backupBytes = size('backup'),
      cacheBytes = size('cache')
    const total = sharedBytes + backupBytes + cacheBytes + libraries.reduce((n, r) => n + r.bytes, 0)
    return {
      revision: config.revision,
      root,
      cache,
      backup,
      home,
      custom: { root: config.root?.path, backup: config.backup?.path, cache: config.cache?.path },
      libraries: libraries.filter((r) => !r.deleted),
      total,
      sharedBytes,
      backupBytes,
      cacheBytes,
      freeBytes: free(root),
      issue: [this.warning, ...problems].filter(Boolean).join(' '),
    }
  }
  preview(s: Store, i: Row) {
    const scope = section.parse(i.scope),
      id = scope === 'library' ? String(i.libraryId) : ''
    check(i.revision === this.paths.config.revision, '存储配置已变化，请刷新后再试')
    check(!this.warning, this.warning)
    const path = normalized(i.path)
    const { stamp, summary } = describe(s, scope, id, path)
    const token = randomUUID()
    for (const [k, t] of this.tickets)
      if (t.expires < Date.now() || this.tickets.size >= 32) this.tickets.delete(k)
    this.tickets.set(token, { scope, id, path, revision: i.revision, stamp, expires: Date.now() + 300000 })
    return { ...summary, token }
  }
  prepare(s: Store, i: Row) {
    const ticket = this.tickets.get(i.token)
    check(
      ticket && ticket.expires > Date.now() && ticket.revision === this.paths.config.revision,
      '迁移预览已失效，请重新检查',
    )
    check(i.confirmed === true, '请先核对并确认迁移')
    this.tickets.delete(i.token)
    const { scope, id, path } = ticket
    const plan = describe(s, scope, id, path)
    check(plan.stamp === ticket.stamp, '资料已有变动，请重新预览')
    return { scope, id, path, ids: plan.ids, next: plan.next }
  }
  // The caller holds the permanent per-profile lock and closes every data handle first.
  move(plan: ReturnType<Storage['prepare']>) {
    const { scope, id, path, ids, next } = plan
    const paths = this.paths
    const from = paths.require(scope, id)
    validTarget(paths, scope, id, path)
    if (scope === 'root') {
      // Seal the WAL into a standalone, portable database before copying it.
      const db = new DatabaseSync(paths.db)
      try {
        check(db.prepare('PRAGMA journal_mode=DELETE').get()?.journal_mode === 'delete', '数据文件仍在使用')
      } finally {
        db.close()
      }
    }
    const entries = inventory(from, scope, ids, paths)
    vacant(next.directory(scope, id), entries)
    for (const entry of entries) entry.digest = digest(filePath(from, entry.name))
    const move = { scope, id, entries, previous: paths.config, next: next.config }
    check(!existsSync(paths.journalFile), '存在未完成的迁移')
    writeJSON(paths.journalFile, move)
    try {
      install(paths, move)
    } finally {
      this.paths = loadPaths(paths.originalHome)
    }
    this.tickets.clear()
  }
}
