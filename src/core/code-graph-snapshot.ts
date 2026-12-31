import { lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setImmediate as yieldThread } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { assertDir, check } from './paths.ts'
import { hash, type Row, type Store } from './store.ts'
import type { CodeGraphTool } from '../search/codegraph-tool.ts'

function privateDirectory(path: string) {
  if (!lstatSync(path, { throwIfNoEntry: false })) mkdirSync(path, { mode: 0o700 })
  assertDir(path)
  return path
}

// Never pass a local source, git checkout, repository config or symlink to
// CodeGraph. A marker outside the checkout distinguishes our disposable cache.
function checkout(s: Store, libraryId: string, projectId: string) {
  const cache = privateDirectory(s.paths.require('cache'))
  const dir = privateDirectory(join(cache, 'codegraph'))
  const key = hash(JSON.stringify([libraryId, projectId]))
  const root = join(dir, key)
  const marker = join(root, '.dsh-managed')
  if (!lstatSync(root, { throwIfNoEntry: false })) {
    mkdirSync(root, { mode: 0o700 })
    writeFileSync(marker, key, { mode: 0o600, flag: 'wx' })
  }
  assertDir(root)
  check(
    lstatSync(marker).isFile() && readFileSync(marker, 'utf8') === key,
    '请检查 CodeGraph 缓存目录的归属标记',
  )
  return root
}

export function clearCheckout(s: Store, l: string, project: string) {
  rmSync(checkout(s, l, project), { recursive: true, force: true })
}

function validatePath(path: string) {
  check(
    path.length < 4096 &&
      path
        .split('/')
        .every(
          (part) =>
            part &&
            !part.startsWith('.') &&
            !/[\x00-\x1f<>:"|?*\\]|[. ]$/.test(part) &&
            !/^(?:node_modules|codegraph\.json|(?:con|prn|aux|nul|com\d|lpt\d)(?:\..*)?)$/i.test(part),
        ),
    '代码路径无效，无法创建隔离副本',
  )
}

// Inspect the CLI's private directory too, including WAL/SHM files. Do not
// follow links left behind by a previous run or an externally changed cache.
function inspectTree(dir: string, prefix: string, desired: Set<string>) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    const relative = prefix + name
    const st = lstatSync(path)
    if (st.isDirectory()) {
      inspectTree(path, relative + '/', desired)
      if (!relative.startsWith('.codegraph') && readdirSync(path).length === 0)
        rmSync(path, { recursive: true })
    } else {
      check(st.isFile() && st.nlink === 1, 'CodeGraph 缓存中存在链接或非常规文件')
      if (!relative.startsWith('.codegraph/') && !desired.has(relative.normalize('NFC'))) rmSync(path)
    }
  }
}

export type SnapshotFile = { id: string; revision: string; path: string; digest: string; lines: number }
export type Snapshot = { files: Map<string, SnapshotFile>; db: DatabaseSync; incremental: boolean }

export async function codeSnapshot(
  s: Store,
  tool: CodeGraphTool,
  l: string,
  project: string,
  files: Row[],
  signal: AbortSignal,
): Promise<Snapshot> {
  const dir = privateDirectory(join(checkout(s, l, project), 'project'))
  const allowed = new Set<string>()
  const distinct = new Set<string>()
  for (const { path } of files) {
    validatePath(path)
    const key = path.normalize('NFC')
    const unique = process.platform === 'linux' ? key : key.toLowerCase()
    check(!distinct.has(unique), '缓存文件系统无法区分同名代码路径')
    allowed.add(key)
    distinct.add(unique)
  }
  inspectTree(dir, '', allowed)
  const manifest = new Map<string, SnapshotFile>()
  let deadline = Date.now() + 12
  for (const { id, revision, path, oldDigest, oldLines } of files) {
    signal.throwIfAborted()
    const target = join(dir, path)
    const old = lstatSync(target, { throwIfNoEntry: false })
    check(!old || (old.isFile() && old.nlink === 1), 'CodeGraph 缓存文件类型异常')
    const existing = old && hash(readFileSync(target, 'utf8'))
    let digest: string = oldDigest,
      lines: number = oldLines
    if (!existing || existing !== oldDigest) {
      const { text } = s.version(l, id, revision)
      digest = hash(text)
      lines = text.split('\n').length
      if (existing !== digest) {
        let parent = dir
        for (const part of path.split('/').slice(0, -1)) parent = privateDirectory(join(parent, part))
        if (old) rmSync(target)
        writeFileSync(target, text, { mode: 0o600, flag: 'wx' })
      }
    }
    manifest.set(path.normalize('NFC'), { id, revision, path, digest, lines })
    if (Date.now() >= deadline) {
      await yieldThread()
      deadline = Date.now() + 12
    }
  }
  const metadata = join(dir, '.codegraph')
  const file = join(metadata, 'codegraph.db')
  let sync = !!lstatSync(file, { throwIfNoEntry: false })
  for (;;) {
    // A killed init may have created the directory without a usable database.
    if (!sync) rmSync(metadata, { recursive: true, force: true })
    try {
      await tool.run(dir, sync ? ['sync', '--quiet'] : ['init', '--yes'], signal)
      signal.throwIfAborted()
      assertDir(metadata)
      return verifySnapshot(file, manifest, sync)
    } catch (err) {
      // Recover once from a stale/corrupt CLI cache. The published catalog
      // and source copies remain untouched until an exact verification.
      if (!sync || signal.aborted) throw err
      sync = false
    }
  }
}

function verifySnapshot(file: string, manifest: Map<string, SnapshotFile>, sync: boolean): Snapshot {
  check(lstatSync(file).isFile(), 'CodeGraph 未生成可读取的索引')
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    db.exec('PRAGMA trusted_schema=OFF; BEGIN')
    const verified = new Map<string, SnapshotFile>()
    for (const row of db.prepare('SELECT path,content_hash FROM files').iterate()) {
      const key = String(row.path).replaceAll('\\', '/').normalize('NFC')
      const entry = manifest.get(key)
      // A stale incremental index must never label old symbols as a new revision.
      check(entry && entry.digest === row.content_hash, 'CodeGraph 文件校验不一致，请重新同步知识源')
      verified.set(String(row.path), entry)
    }
    return { db, files: verified, incremental: sync }
  } catch (err) {
    db.close()
    throw err
  }
}
