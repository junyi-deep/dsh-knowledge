import { devNull, tmpdir } from 'node:os'
import { join, relative, resolve, isAbsolute, sep } from 'node:path'
import { mkdtemp, rm, lstat, realpath } from 'node:fs/promises'
import { execute, ensure } from './process.ts'
import { externalPath } from './storage.ts'

type Read = (file: string, max: number, signal: AbortSignal) => Promise<{ bytes: Buffer }>
export type Worktree = { tracked: Set<string>; modules: Set<string>; excludes?: Buffer }

// Never give Git a checkout, project configuration, hooks, filters or credentials.
// Read only the cached paths, through an empty repository with a read-only index.
export async function worktree(
  root: string,
  dir: string,
  key: string,
  privateRoots: Set<string>,
  signal: AbortSignal,
  read: Read,
) {
  const tree: Worktree = { tracked: new Set(), modules: new Set() }
  const marker = join(dir, '.git')
  const info = await lstat(marker)
  let meta = marker
  if (info.isFile()) {
    const match = /^gitdir: ([^\r\n\0]+)\r?\n?$/.exec((await read(marker, 8192, signal)).bytes.toString())
    if (!match) return tree
    meta = resolve(dir, match[1])
    const rel = relative(root, meta)
    if (
      isAbsolute(rel) ||
      rel === '..' ||
      rel.startsWith('..' + sep) ||
      !/[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/.test(meta)
    )
      return tree
  } else if (!info.isDirectory()) return tree
  if ((await externalPath(privateRoots, meta)) !== meta) return tree
  const common = meta === marker ? meta : resolve(meta, '../..')
  const exclude = join(common, 'info', 'exclude')
  const index = join(meta, 'index')
  const ordinary = async (path: string) => {
    try {
      return (await lstat(path)).isFile() && (await realpath(path)) === path
    } catch (e: any) {
      if (e.code === 'ENOENT') return false
      throw e
    }
  }
  if (await ordinary(exclude)) tree.excludes = (await read(exclude, 256 * 1024, signal)).bytes
  if (!(await ordinary(index))) return tree
  const temp = await mkdtemp(join(tmpdir(), 'dsh-index-'))
  try {
    const env = {
      GIT_CONFIG_GLOBAL: devNull,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_OPTIONAL_LOCKS: '0',
      GIT_ALLOW_PROTOCOL: '',
      GIT_TERMINAL_PROMPT: '0',
    }
    const options = { cwd: temp, signal, env, label: '读取已跟踪文件', timeout: 15000 }
    await execute('git', ['init', '--template=', '--quiet'], options)
    const rows = await execute('git', ['ls-files', '--cached', '--stage', '-z'], {
      ...options,
      env: { ...env, GIT_INDEX_FILE: index },
      maxBytes: 32 * 1024 * 1024,
    })
    for (const row of rows.toString().split('\0')) {
      if (!row) continue
      const tab = row.indexOf('\t')
      ensure(tab > 0, 'Git 文件路径无效')
      const path = (key ? key + '/' : '') + row.slice(tab + 1)
      if (row.startsWith('160000 ')) tree.modules.add(path)
      if (!row.startsWith('100')) continue
      tree.tracked.add(path)
      for (let end = path.indexOf('/'); end >= 0; end = path.indexOf('/', end + 1))
        tree.tracked.add(path.slice(0, end))
    }
    return tree
  } finally {
    await rm(temp, { recursive: true })
  }
}
