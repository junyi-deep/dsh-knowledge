import { lstatSync, readdirSync, statfsSync, existsSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { type Store } from './store.ts'
import { snapshots, retiredCaches } from './owned-cache.ts'
import { protectedOperation } from './reclaim.ts'
import { assertDir } from './paths.ts'
import { originalKey, releasableFiles } from './reclaim.ts'

type Detail = {
  library: string
  source: string
  kind: string
  path: string
  bytes: number
  logical: number
  releasable: number
}
type Ref = { sources: Set<string>; refs: number; trash: boolean; rollback: boolean }

// Count allocated blocks by device + inode. Logical size includes each
// reference, but never counts an external original as a local copy.
export function usage(s: Store, busy: boolean) {
  const { paths } = s,
    { root, cache, backup, home, config } = paths
  const problems = new Set<string>(),
    seen = new Set<string>(),
    details = new Map<string, Detail>()
  let total = 0,
    logical = 0,
    releasable = 0,
    freeBytes = 0
  const eligible = busy ? new Set<string>() : releasableFiles(s)
  const indices = new Map(
    s.all('SELECT gen,libraryId FROM kb_managed_indices').map((r) => [r.gen + '-doc', r.libraryId]),
  )
  function add(file: string, kind: string, path: string, library = '', source = '', refs = 1) {
    const st = lstatSync(file, { bigint: true, throwIfNoEntry: false })
    if (!st) return
    if (st.isDirectory()) {
      assertDir(file)
      for (const entry of readdirSync(file)) add(join(file, entry), kind, path, library, source, refs)
      return
    }
    if (!st.isFile()) {
      problems.add('未统计链接和特殊文件。')
      return
    }
    const tag = JSON.stringify([library, source, kind, path])
    const row = details.get(tag) ?? { library, source, kind, path, bytes: 0, logical: 0, releasable: 0 }
    details.set(tag, row)
    row.logical += Number(st.size) * refs
    logical += Number(st.size) * refs
    const identity = st.ino ? st.dev + ':' + st.ino : file
    if (seen.has(identity)) return
    seen.add(identity)
    const n = st.blocks == null ? Number(st.size) : Number(st.blocks) * 512
    row.bytes += n
    total += n
    if (eligible.has(file)) {
      row.releasable += n
      releasable += n
    }
  }
  function safe(label: string, fn: () => void) {
    const before = total
    try {
      fn()
    } catch {
      problems.add(label + '不可用，未统计的空间未知。')
    }
    return total - before
  }
  const sharedBytes = safe('共享目录', () => {
    const disk = statfsSync(paths.require('root'))
    freeBytes = disk.bavail * disk.bsize
    for (const name of readdirSync(root)) {
      if (/^\.dsh-upgrade-[a-f0-9-]{36}\.sqlite$/.test(name)) add(join(root, name), '临时升级保护', root)
      if (/^catalog\.sqlite(?:-(?:journal|shm|wal))?$/.test(name)) add(join(root, name), '数据库', root)
      if (/^pre-restore-[0-9a-f-]{36}\.sqlite$/.test(name)) add(join(root, name), '旧版保护副本', root)
    }
    for (const path of [paths.configFile, paths.restoreFile, join(home, 'writer.lock')])
      add(path, '工作库配置', home)
    add(paths.journalFile, '临时升级保护', home)
    add(paths.upgradeFile, '临时升级保护', home)
  })
  const backupBytes = safe('备份目录', () => {
    paths.require('backup')
    if (existsSync(backup))
      for (const name of readdirSync(backup))
        if (/^[\da-f-]{36}$/.test(name)) add(join(backup, name), '已有备份', backup)
  })
  const libraries = s
    .all(
      'SELECT b.id,coalesce(a.name,b.name) name,b.deleted FROM kb_libraries b LEFT JOIN kb_removed_libraries a ON a.libraryId=b.id ORDER BY name',
    )
    .map(({ id, name, deleted }) => ({
      id,
      name,
      deleted: !!deleted,
      path: paths.library(id),
      offline: false,
      custom: !!config.libraries[id],
      bytes: 0,
    }))
  const names = new Map(libraries.map((l) => [l.id, l.name + (l.deleted ? '（已移除）' : '')]))
  const sources = new Map(s.all('SELECT id,name,libraryId FROM sync_sources').map((r) => [r.id, r]))
  const refs = new Map<string, Ref>()
  for (const r of s.all(`SELECT v.libraryId,v.file,v.path,p.sourceId,
  (p.status='deleted' AND a.ownership='managed') trash, (v.revision=b.revision) rollback
  FROM kb_versions v JOIN kb_items p USING(libraryId,id)
  LEFT JOIN kb_lifecycle a USING(libraryId,id) LEFT JOIN kb_rollback b USING(libraryId,id)`)) {
    const original = originalKey(s, r.libraryId, r.path)
    for (const key of original ? [r.file, original] : [r.file]) {
      const ref = refs.get(key) ?? { sources: new Set<string>(), refs: 0, trash: true, rollback: true }
      ref.sources.add(sources.get(r.sourceId)?.name || '手动资料')
      ref.refs++
      ref.trash &&= !!r.trash
      ref.rollback &&= !!r.rollback
      refs.set(key, ref)
    }
  }
  for (const r of s.all(
    `SELECT a.libraryId,a.hash,a.format,p.sourceId,p.status FROM kb_candidates a JOIN kb_items p USING(libraryId,id) WHERE a.external=''`,
  )) {
    const key = join('libraries', r.libraryId, 'raw', 'originals', r.hash + '.' + r.format)
    const ref = refs.get(key) ?? { sources: new Set<string>(), refs: 0, trash: true, rollback: false }
    ref.sources.add(sources.get(r.sourceId)?.name || '手动资料')
    ref.refs++
    ref.trash &&= r.status === 'deleted'
    ref.rollback = false
    refs.set(key, ref)
  }
  for (const l of libraries) {
    const title = names.get(l.id)!
    l.offline = true
    l.bytes = safe('「' + title + '」目录', () => {
      const dir = paths.require('library', l.id)
      function libraryFile(file: string) {
        const st = lstatSync(file, { throwIfNoEntry: false })
        if (!st) return
        if (st.isDirectory()) {
          assertDir(file)
          for (const entry of readdirSync(file)) libraryFile(join(file, entry))
          return
        }
        const rel = relative(dir, file)
        const ref = refs.get(join('libraries', l.id, rel))
        const kind = rel.startsWith('index.sqlite')
          ? '全文索引'
          : eligible.has(file)
            ? '待清理'
            : ref?.trash
              ? '托管回收站'
              : ref?.rollback
                ? '上一版'
                : !ref
                  ? '待核对'
                  : rel.startsWith('raw' + sep)
                    ? '原件与离线副本'
                    : '正文'
        const source = ref ? [...ref.sources].join('、') + (ref.refs > 1 ? ' · 同库共享' : '') : ''
        add(file, kind, dir, title, source, ref?.refs)
      }
      for (const entry of [
        'excerpts',
        'wiki',
        'raw',
        'index.sqlite',
        'index.sqlite-wal',
        'index.sqlite-journal',
        'index.sqlite-shm',
      ])
        libraryFile(join(dir, entry))
      l.offline = false
    })
  }
  const cacheBytes = safe('缓存目录', () => {
    paths.require('cache')
    if (!existsSync(cache)) return
    const graph = snapshots(s)
    if (!busy && !protectedOperation(s)) for (const file of retiredCaches(s).files) eligible.add(file)
    for (const [part, kind] of [
      ['repos', 'Git 缓存'],
      ['codegraph', '代码快照与索引'],
    ]) {
      const base = join(cache, part)
      if (!existsSync(base)) continue
      assertDir(base)
      for (const name of readdirSync(base)) {
        const src = sources.get(part === 'repos' ? name.replace(/\.git$/, '') : graph.get(name))
        add(join(base, name), kind, base, names.get(src?.libraryId), src?.name)
      }
    }
    add(join(cache, 'staging'), '同步暂存', cache)
    for (const name of readdirSync(cache))
      if (name.startsWith('kb-upload-')) add(join(cache, name), '导入暂存', cache)
  })
  safe('组件目录', () => {
    for (const part of ['local-search', 'local-codegraph', 'components']) {
      const base = join(home, part)
      if (!existsSync(base)) continue
      assertDir(base)
      for (const name of readdirSync(base)) {
        if (part === 'local-search' && name === 'data') {
          const folder = join(base, name)
          assertDir(folder)
          for (const file of readdirSync(folder))
            add(join(folder, file), '语义索引', folder, names.get(indices.get(file)))
          continue
        }
        const kind = name.endsWith('.previous')
          ? '临时升级保护'
          : part === 'components'
            ? '组件暂存'
            : '组件与模型'
        add(join(base, name), kind, base)
      }
    }
  })
  for (const [kind, path] of [
    ['语义索引', join(home, 'local-search', 'data')],
    ['临时升级保护', home],
    ['Git 缓存', join(cache, 'repos')],
    ['代码快照与索引', join(cache, 'codegraph')],
  ]) {
    if (!problems.size && ![...details.values()].some((row) => row.kind === kind))
      details.set(kind, { library: '', source: '', kind, path, bytes: 0, logical: 0, releasable: 0 })
  }
  return {
    revision: config.revision,
    root,
    cache,
    backup,
    home,
    custom: { root: config.root?.path, backup: config.backup?.path, cache: config.cache?.path },
    libraries,
    total,
    logical,
    releasable,
    details: [...details.values()].sort((a, b) => b.bytes - a.bytes),
    sharedBytes,
    backupBytes,
    cacheBytes,
    freeBytes,
    problems: [...problems],
    busy,
  }
}
