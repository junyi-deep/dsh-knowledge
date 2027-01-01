import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  statfsSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { createHash } from 'node:crypto'
import { ancestor, check, syncDirectory } from './paths.ts'
import { uid, required, hash, type Row, type Store } from './store.ts'
import type { Catalog } from './catalog.ts'
import { installLibraries } from './install-libraries.ts'
import { archive, snapshot, validate, type Manifest } from './portable.ts'

// DSHKB1: fixed magic, uint32 BE metadata length, SHA-256 of the UTF-8
// manifest, then the manifest and its ordered, uncompressed, hashed blobs.
// No package path, executable, SQL or compressed data is ever interpreted.
const magic = Buffer.from('DSHKB1\r\n')
const prefix = 44
const limit = 64 * 1024 * 1024
function encode(data: Manifest) {
  const json = JSON.stringify(data)
  const length = Buffer.byteLength(json)
  check(length <= limit, '迁移配置过大，请按库分别导出')
  const bytes = Buffer.alloc(prefix + length)
  magic.copy(bytes)
  bytes.writeUInt32BE(length, 8)
  bytes.write(hash(json), 12, 'hex')
  bytes.write(json, prefix)
  return bytes
}
function available(dir: string) {
  const stats = statfsSync(dir)
  return stats.bavail * stats.bsize
}
const reserve = 1048576
function room(dir: string, bytes: number) {
  check(available(dir) > bytes + reserve, '可用空间不足，请释放空间或更换目录')
}
function copy(fd: number, offset: number, size: number, digest: string, dest?: number) {
  const hash = createHash('sha256')
  const buf = Buffer.allocUnsafe(Math.min(size, 1048576))
  for (let pos = 0; pos < size;) {
    const n = readSync(fd, buf, 0, Math.min(size - pos, buf.length), offset + pos)
    check(n, '迁移文件不完整')
    const part = buf.subarray(0, n)
    hash.update(part)
    if (dest !== undefined) writeFileSync(dest, part)
    pos += n
  }
  check(hash.digest('hex') === digest, '文件摘要校验失败，原有资料未更改')
}
function openFile(path: string) {
  const st = lstatSync(path, { throwIfNoEntry: false })
  check(st?.isFile(), '文件不可用，请核对路径和磁盘')
  return openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
}

// The two directories are device preferences. They never travel with a library.
export function transferDirectories(s: Store, reset?: string) {
  if (reset === 'export' || reset === 'import') s.run('DELETE FROM kb_transfer_dirs WHERE kind=?', reset)
  return Object.fromEntries(s.all('SELECT * FROM kb_transfer_dirs').map((r) => [r.kind, r.path]))
}
function remember(s: Store, kind: string, path: string) {
  try {
    s.run('INSERT OR REPLACE INTO kb_transfer_dirs VALUES(?,?)', kind, path)
  } catch {
    // Failure to store a preference must not retry a completed transfer.
  }
}
function destination(s: Store, i: Row, bytes: number) {
  const path = required(i.path, 4096)
  check(isAbsolute(path), '请填写完整的导出目录')
  const dir = realpathSync(path)
  check(
    lstatSync(dir).isDirectory() && !s.paths.protectedDirs().some((root) => ancestor(root, dir)),
    '请选择知识库存储目录以外的文件夹',
  )
  for (const row of s.all("SELECT proof FROM sync_sources WHERE kind='local' AND deleted=0 AND proof<>''"))
    check(!ancestor(row.proof, dir), '请选择同步目录以外的位置，避免迁移文件被同步')
  room(dir, bytes)
  accessSync(dir, constants.W_OK | constants.X_OK)
  return dir
}

export function exportLibrary(s: Store, op: string, i: Row) {
  const { data, paths } = snapshot(s, i.all === true ? undefined : required(i.libraryId))
  validate(data)
  const header = encode(data)
  const bytes = data.files.reduce((n, file) => n + file.size, header.length)
  const stamp = header.subarray(12, prefix).toString('hex')
  if (op === 'transfer.estimate')
    return {
      available: i.path ? available(destination(s, i, bytes)) : undefined,
      bytes,
      stamp,
      libraries: data.libraries.length,
      dependencies: data.libraries.flatMap((l) => l.sources.map((src) => src.config.name)),
    }
  check(stamp === i.stamp, '资料已变更，请重新核对导出范围')
  const dir = destination(s, i, bytes)
  const target = join(dir, '知识库-' + new Date().toISOString().slice(0, 10) + '-' + uid() + '.dshkb')
  const temp = target + '.part'
  const fd = openSync(temp, 'wx+', 0o600)
  try {
    try {
      writeFileSync(fd, header)
      for (const file of data.files) {
        const src = openFile(paths.get(file.hash)!)
        try {
          check(fstatSync(src).size === file.size, '托管资料已更改')
          copy(src, 0, file.size, file.hash, fd)
        } finally {
          closeSync(src)
        }
      }
      fsyncSync(fd)
      check(fstatSync(fd).size === bytes, '迁移文件写入不完整')
      copy(fd, 0, header.length, createHash('sha256').update(header).digest('hex'))
      let offset = header.length
      for (const file of data.files) {
        copy(fd, offset, file.size, file.hash)
        offset += file.size
      }
    } finally {
      closeSync(fd)
    }
    linkSync(temp, target)
    syncDirectory(dir)
    remember(s, 'export', required(i.path, 4096))
    return { path: target, bytes }
  } finally {
    unlinkSync(temp)
  }
}

function readBytes(fd: number, pos: number, length: number) {
  const bytes = Buffer.allocUnsafe(length)
  for (let n = 0; n < length;) {
    const count = readSync(fd, bytes, n, length - n, pos + n)
    check(count, '迁移文件不完整')
    n += count
  }
  return bytes
}
function decode(fd: number) {
  const pre = readBytes(fd, 0, prefix)
  const size = pre.readUInt32BE(8)
  check(pre.subarray(0, 8).equals(magic) && size <= limit, '迁移文件格式或版本不兼容')
  const raw = readBytes(fd, prefix, size)
  const stamp = pre.subarray(12, prefix).toString('hex')
  check(createHash('sha256').update(raw).digest('hex') === stamp, '文件摘要校验失败')
  let data: Manifest
  try {
    data = archive.parse(JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(raw)))
  } catch {
    throw Error('迁移文件版本或记录格式不兼容')
  }
  validate(data)
  let offset = prefix + size
  const offsets = new Map<string, number>()
  const length = fstatSync(fd).size
  for (const file of data.files) {
    check(offset + file.size <= length, '迁移文件不完整')
    copy(fd, offset, file.size, file.hash)
    offsets.set(file.hash, offset)
    offset += file.size
  }
  check(offset === length, '迁移文件大小与清单不一致')
  return { data, offsets, stamp }
}

// Each destination library owns its own tree. An identical payload can
// occur only once in the package but consume space on every selected tree.
function estimate(lib: Manifest['libraries'][number]) {
  const files = new Map<string, number>()
  for (const { content, pending } of lib.documents) {
    if (pending) files.set(pending.hash + '.' + pending.format, pending.size)
    if (content.kind !== 'external')
      files.set(content.hash + (content.kind === 'original' ? '.' + content.format : ''), content.size)
  }
  return [...files.values()].reduce((n, size) => n + size, 4096 * lib.documents.length)
}
export function importLibrary(c: Catalog, op: string, i: Row) {
  const path = required(i.path, 4096)
  check(isAbsolute(path), '请填写完整路径')
  if (op === 'transfer.list')
    return readdirSync(path, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.dshkb'))
      .map((e) => join(path, e.name))
  check(path.endsWith('.dshkb'), '请选择 .dshkb 迁移文件')
  const fd = openFile(path)
  try {
    const { data, offsets, stamp } = decode(fd)
    accessSync(c.s.paths.require('root'), constants.W_OK | constants.X_OK)
    if (op === 'transfer.check')
      return {
        stamp,
        available: available(c.s.paths.root),
        reserve,
        libraries: data.libraries.map((l) => ({
          id: l.id,
          name: l.name,
          documents: l.documents.length,
          bytes: estimate(l),
          sources: l.sources.map((r) => r.config.name),
        })),
      }
    check(i.stamp === stamp && i.confirmed === true, '文件已更改，请重新检查')
    const libraries = data.libraries.filter((l) => !i.selected || i.selected === l.id)
    check(libraries.length, '请选择要导入的知识库')
    const bytes = libraries.reduce((n, l) => n + estimate(l), 0)
    room(c.s.paths.root, bytes)
    const installed = installLibraries(c, libraries, (file) => {
      const value = readBytes(fd, offsets.get(file.hash)!, file.size)
      check(createHash('sha256').update(value).digest('hex') === file.hash, '导入期间文件已更改')
      return value
    })
    remember(c.s, 'import', dirname(path))
    return installed
  } finally {
    closeSync(fd)
  }
}
