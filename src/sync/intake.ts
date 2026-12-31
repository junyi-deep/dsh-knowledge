import { accepts } from './files.ts'
import type { Config, Source, Snapshot } from './types.ts'
import { basename, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Row, SyncStore } from './store.ts'
import { ensure } from './process.ts'
import { configuration } from './types.ts'

// The operating system of the host determines absolute path syntax. A local
// path follows the working copy, a file URL explicitly requests Git commits.
export function intakeConfig(input: Row) {
  let location = String(input.location ?? '').trim()
  const local = isAbsolute(location) && !input.commits
  if (/^file:\/\//i.test(location)) {
    const url = new URL(location)
    ensure(!url.search && !url.hash && !url.host, '请使用本机仓库的文件地址')
    location = fileURLToPath(url)
  }
  const leaf = basename(location.replace(/\/+$/, ''))
  const name = local ? leaf : leaf.replace(/\.git$/i, '')
  return configuration.parse({
    name: (name || (local ? '本地目录' : 'Git 仓库')).slice(0, 100),
    location,
    kind: local ? 'local' : 'git',
    content: 'auto',
    codeSemantic: true,
    branch: local ? undefined : input.branch || '',
    subdir: local ? undefined : input.subdir,
    include: input.include,
    exclude: input.exclude,
  })
}

// Multiple previews can reserve the same suggested name. Resolve collisions
// inside the write transaction, including same-named roots in one batch.
export function distinctName(db: SyncStore, libraryId: string, base: string) {
  let name = base
  for (
    let n = 2;
    db.one('SELECT 1 FROM sync_sources WHERE libraryId=? AND name=? AND deleted=0', libraryId, name);
    n++
  ) {
    const suffix = ' (' + n + ')'
    name = base.slice(0, 100 - suffix.length) + suffix
  }
  return name
}

function gitLocation(path: string) {
  if (isAbsolute(path)) return resolve(path)
  const remote = path.replace(/^git@([\w.-]+):/, 'ssh://git@$1/')
  try {
    const url = new URL(remote)
    if (url.protocol === 'ssh:' && url.port === '22') url.port = ''
    return url.href.replace(/\/+$/, '').replace(/\.git$/, '')
  } catch {
    return path
  }
}

function relativeKey(parent: string, child: string) {
  const path = relative(parent, child)
  return isAbsolute(path) || path === '..' || path.startsWith('..' + sep)
    ? undefined
    : path.split(sep).join('/')
}
function rules(list = '') {
  return [
    ...new Set(
      list
        .split(',')
        .map((v) => v.trim().replaceAll('\\', '/'))
        .filter(Boolean),
    ),
  ].sort()
}
function scope(c: Config) {
  return JSON.stringify([
    c.content || 'docs',
    c.recursive !== false,
    c.gitignore !== false,
    c.maxMB,
    rules(c.include),
    rules(c.exclude),
    [...(c.omitPaths || [])].sort(),
  ])
}

type Existing = { id: string; name: string; enabled: boolean; parent: boolean; count: number }
// Compare source identities within one library. A worktree and its commits
// have different provenance even when a tracked file has identical bytes.
export function coverage(db: SyncStore, src: Source, snapshot?: Snapshot) {
  const config = src.config
  const overlaps: Existing[] = []
  const omit = new Set<string>()
  const rows = snapshot?.rows ?? []
  const result: { existing?: Existing; overlaps: Existing[]; omit: Set<string> } = { overlaps, omit }
  const local = config.kind === 'local'
  if (config.kind === 'wiki') return result
  const root = local ? src.proof : resolve(sep, config.subdir)
  const keys = rows.map((r) => (local ? r.path! : resolve(sep, r.key)))
  for (const record of db.rows(
    'SELECT id,name,enabled,config,proof FROM sync_sources WHERE libraryId=? AND kind=? AND deleted=0 AND id<>?',
    src.libraryId,
    config.kind,
    src.id,
  )) {
    const old: Config = JSON.parse(record.config)
    if (
      !local &&
      (gitLocation(old.location) !== gitLocation(config.location) ||
        old.branch.replace(/^refs\/heads\//, '') !== config.branch.replace(/^refs\/heads\//, ''))
    )
      continue
    const base = local ? record.proof : resolve(sep, old.subdir)
    if (!base) continue
    const parent = relativeKey(base, root)
    const child = relativeKey(root, base)
    if (parent === undefined && child === undefined) continue
    const link: Existing = {
      id: record.id,
      name: record.name,
      enabled: !!record.enabled,
      parent: !!parent,
      count: 0,
    }
    if (base === root && scope(old) === scope(config)) {
      result.existing = link
      break
    }
    if (!rows.length || !record.proof) continue
    // An in-flight initial run may have no catalog rows yet. In that case
    // compare the selected filenames against the saved collection rules.
    const known = new Set(
      db.rows("SELECT key FROM sync_docs WHERE sourceId=? AND status<>'deleted'", link.id).map((r) => r.key),
    )
    const initial =
      !known.size &&
      db.one(
        "SELECT 1 FROM sync_runs WHERE sourceId=? AND reason='initial' AND status IN ('queued','running')",
        link.id,
      )
    const matched: string[] = []
    for (const [i, absolute] of keys.entries()) {
      const path = relativeKey(base, absolute)
      if (path === undefined) continue
      const key = path || basename(absolute)
      const existingKey = local ? key : rows[i].key
      if (
        known.has(existingKey) ||
        (initial && accepts(old, key) && (rows[i].size || 0) <= old.maxMB * 1024 * 1024)
      ) {
        link.count++
        matched.push(local ? rows[i].key : relativeKey(root, absolute)!)
      }
    }
    if (!matched.length) continue
    if (link.count === rows.length && parent !== undefined) {
      result.existing = link
      break
    }
    overlaps.push(link)
    // Reserve an entire nested source for its existing owner only when
    // every selected file below that root belongs to it.
    if (child && link.count === keys.filter((k) => relativeKey(base, k) !== undefined).length) omit.add(child)
    else for (const key of matched) omit.add(key)
  }
  return result
}
