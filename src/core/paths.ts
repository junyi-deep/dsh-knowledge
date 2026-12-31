import {
  realpathSync,
  lstatSync,
  readFileSync,
  writeFileSync,
  renameSync,
  mkdirSync,
  openSync,
  fsyncSync,
  closeSync,
  existsSync,
} from 'node:fs'
import { join, dirname, resolve, relative, isAbsolute, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'

export const section = z.enum(['root', 'library', 'cache', 'backup'])
export type Section = z.infer<typeof section>
const absolute = z
  .string()
  .min(1)
  .refine((p) => isAbsolute(p) && resolve(p) === p)
const location = z.object({ path: absolute, key: z.uuid() })
const schema = z.object({
  version: z.literal(1),
  revision: z.uuid(),
  root: location.optional(),
  backup: location.optional(),
  cache: location.optional(),
  libraries: z.record(z.uuid(), location),
})
export type Layout = z.infer<typeof schema>
export const signature = '.dsh-knowledge-owner'
export function ancestor(parent: string, child: string) {
  const key = (p: string) =>
    ['darwin', 'win32'].includes(process.platform) ? p.normalize('NFC').toLowerCase() : p
  const rel = relative(key(parent), key(child))
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
}
export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Object.assign(new Error(message), { code: 'STORAGE' })
}
export function syncDirectory(path: string) {
  if (process.platform === 'win32') return
  const fd = openSync(path, 'r')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}
export function writeJSON(file: string, data: unknown) {
  const tmp = file + '.' + randomUUID()
  writeFileSync(tmp, JSON.stringify(data), { mode: 0o600, flag: 'wx', flush: true })
  renameSync(tmp, file)
  syncDirectory(dirname(file))
}
export function assertDir(dir: string) {
  const st = lstatSync(dir)
  check(
    st.isDirectory() && !st.isSymbolicLink() && realpathSync(dir) === dir,
    '存储目录已更换或包含符号链接，请检查磁盘',
  )
}
export function loadPaths(home: string) {
  mkdirSync(home, { recursive: true, mode: 0o700 })
  const base = realpathSync(home)
  const file = join(base, 'storage.json')
  if (!existsSync(file)) writeJSON(file, { version: 1, revision: randomUUID(), libraries: {} })
  return new Paths(base, schema.parse(JSON.parse(readFileSync(file, 'utf8'))), resolve(home))
}
export class Paths {
  readonly root: string
  readonly cache: string
  readonly backup: string
  home: string
  config: Layout
  readonly originalHome: string
  constructor(home: string, config: Layout, originalHome = home) {
    this.home = home
    this.config = config
    this.originalHome = originalHome
    this.root = config.root?.path || home
    this.cache = config.cache?.path || join(this.root, 'cache')
    this.backup = config.backup?.path || join(this.root, 'backups')
  }
  get configFile() {
    return join(this.home, 'storage.json')
  }
  get restoreFile() {
    return join(this.home, 'restore.json')
  }
  get upgradeFile() {
    return join(this.home, 'upgrade.json')
  }
  get journalFile() {
    return join(this.home, 'migration.json')
  }
  get db() {
    return join(this.root, 'catalog.sqlite')
  }
  entry(scope: Section, id: string) {
    return scope === 'library' ? this.config.libraries[id] : this.config[scope]
  }
  library(id: string) {
    check(/^[0-9a-f-]{36}$/.test(id), '无效的知识库标识')
    return this.config.libraries[id]?.path || join(this.root, 'libraries', id)
  }
  directory(scope: Section, id: string) {
    return scope === 'library' ? this.library(id) : this[scope]
  }
  with(scope: Section, id: string, path: string) {
    const config = structuredClone(this.config)
    config.revision = randomUUID()
    const next = { path, key: randomUUID() }
    if (scope === 'library') {
      if (path) config.libraries[id] = next
      else delete config.libraries[id]
    } else if (path) config[scope] = next
    else delete config[scope]
    return new Paths(this.home, schema.parse(config), this.originalHome)
  }
  protectedDirs() {
    return [
      ...new Set([
        this.home,
        this.root,
        this.cache,
        this.backup,
        ...Object.values(this.config.libraries).map((v) => v.path),
      ]),
    ]
  }
  require(scope: Section, id = '') {
    const entry = this.entry(scope, id)
    const dir = this.directory(scope, id)
    if (!entry) {
      if (scope !== 'root') this.require('root')
      if (scope === 'library' && existsSync(join(this.root, 'libraries')))
        assertDir(join(this.root, 'libraries'))
      if (existsSync(dir)) assertDir(dir)
      return dir
    }
    try {
      assertDir(dir)
      const tag = join(dir, signature)
      check(lstatSync(tag).isFile() && readFileSync(tag, 'utf8') === entry.key, '存储标识不匹配')
      if (scope === 'root') check(lstatSync(this.db).isFile(), '共享数据库丢失')
    } catch {
      check(false, '存储目录离线、已被替换或无法访问，请重新连接原磁盘后再试 · ' + dir)
    }
    return dir
  }
  // File keys stay relative to the logical library even when its physical disk changes.
  file(key: string) {
    const parts = key.split(/[\\/]/)
    const [root, id, ...rest] = parts
    check(
      root === 'libraries' &&
        rest.length > 0 &&
        parts.every((name) => name && name !== '.' && name !== '..' && !name.includes(':')),
      '无效的知识文件路径',
    )
    const folder = this.require('library', id)
    let result = folder
    for (const part of rest) {
      result = join(result, part)
      const stat = lstatSync(result, { throwIfNoEntry: false })
      check(!stat?.isSymbolicLink(), '知识库文件路径包含符号链接')
    }
    return result
  }
}
