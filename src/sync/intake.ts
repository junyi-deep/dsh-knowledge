import { basename, isAbsolute } from 'node:path'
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
