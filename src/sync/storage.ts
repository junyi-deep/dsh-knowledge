import { lstatSync, mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs'
import { realpath, rm } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { ensure, SyncFailure } from './process.ts'
import type { Environment } from './types.ts'

function cacheRoot(env: Environment) {
  try {
    const dir = env.checkedCache ? env.checkedCache() : (env.cacheDir ?? env.dir)
    if (isAbsolute(dir) && (!env.cacheDir || dir === env.cacheDir)) return dir
  } catch {}
  throw new SyncFailure('缓存目录不可用，请检查存储设备和目录标识')
}

// A volume may have been replaced since the job began. Check its ownership
// immediately before every cleanup and refuse redirected staging subfolders.
function cachePath(env: Environment, area: 'staging' | 'repos', id?: string, expectedRoot?: string) {
  let dir = cacheRoot(env)
  ensure(!expectedRoot || dir === expectedRoot, '缓存位置已更改，请重新同步')
  ensure(id === undefined || /^[\w-]+$/.test(id), '无效的缓存标识')
  const parts = area === 'staging' ? ['staging', 'sync'] : ['repos']
  if (id) parts.push(area === 'repos' ? id + '.git' : id)
  for (const part of parts) {
    dir = join(dir, part)
    const info = lstatSync(dir, { throwIfNoEntry: false })
    ensure(!info || info.isDirectory(), '缓存路径包含符号链接或特殊文件，已停止访问')
  }
  return dir
}

// A directory name alone never proves ownership. A private marker ties a
// disposable staging directory to a run in this writer's catalog.
function owns(dir: string, id: string) {
  const file = join(dir, '.dsh-run')
  return lstatSync(file, { throwIfNoEntry: false })?.isFile() && readFileSync(file, 'utf8') === id
}
export function stageFor(env: Environment, id: string, expected: string) {
  const dir = cachePath(env, 'staging', id)
  ensure(dir === expected, '缓存位置已更改')
  if (!lstatSync(dir, { throwIfNoEntry: false })) {
    mkdirSync(dirname(dir), { recursive: true, mode: 0o700 })
    mkdirSync(dir, { mode: 0o700 })
    writeFileSync(join(dir, '.dsh-run'), id, { mode: 0o600, flag: 'wx', flush: true })
  }
  ensure(owns(dir, id), '无法确认同步暂存归属，已保留现有文件')
  return dir
}
export async function clearStage(env: Environment, id?: string, original?: string) {
  const dir = cachePath(env, 'staging', id)
  ensure(!original || dir === original, '缓存位置已更改，已跳过清理')
  if (!lstatSync(dir, { throwIfNoEntry: false })) return
  if (!id) {
    for (const entry of readdirSync(dir, { withFileTypes: true }))
      if (
        entry.isDirectory() &&
        /^[a-f0-9-]{36}$/.test(entry.name) &&
        env.db.prepare('SELECT 1 FROM sync_runs WHERE id=?').get(entry.name)
      ) {
        await clearStage(env, entry.name, join(dir, entry.name)).catch(() => {})
      }
  } else if (owns(dir, id)) await rm(dir, { recursive: true, force: true })
}

// The host validates the mount when resolving a library. Never reinterpret a
// failed lookup as permission to create another library in the default profile.
export function libraryRoot(env: Environment, id: string) {
  try {
    const dir = env.libraryDir ? env.libraryDir(id) : join(env.dir, 'libraries', id)
    if (isAbsolute(dir)) return dir
  } catch {}
  throw new SyncFailure('知识库目录不可用，请检查存储设备和访问权限')
}

const key = (path: string) =>
  process.platform === 'darwin' || process.platform === 'win32' ? path.normalize('NFC').toLowerCase() : path

// Resolve as much of an offline or not-yet-created path as possible. Keeping
// both spellings covers paths such as /var and /private/var on macOS.
async function canonicalPrefix(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch {
    const parent = dirname(path)
    return parent === path ? path : join(await canonicalPrefix(parent), basename(path))
  }
}

export async function storage(env: Environment, id: string) {
  const libraryDir = libraryRoot(env, id)
  const cacheDir = cacheRoot(env)
  const paths = new Set([env.dir, cacheDir, libraryDir, ...(env.privateDirs?.() ?? [])])
  const privateRoots = new Set<string>()
  await Promise.all(
    [...paths].map(async (path) => {
      ensure(isAbsolute(path), '存储目录配置无效，请检查设置')
      privateRoots.add(key(resolve(path)))
      privateRoots.add(key(await canonicalPrefix(resolve(path))))
    }),
  )
  return {
    libraryDir,
    privateRoots,
    cachePath: (area: 'staging' | 'repos', id: string) => cachePath(env, area, id, cacheDir),
  }
}

export function isPrivate(roots: Set<string>, path: string) {
  for (let current = resolve(path); ; current = dirname(current)) {
    if (roots.has(key(current))) return true
    if (current === dirname(current)) return false
  }
}

export async function externalPath(roots: Set<string>, path: string) {
  const message = '不能导入插件数据、缓存或备份目录'
  ensure(!isPrivate(roots, path), message)
  const canonical = await realpath(path)
  ensure(!isPrivate(roots, canonical), message)
  return canonical
}
