import { crc32 } from 'node:zlib'
import { fromBufferPromise, type Entry } from 'yauzl'
import { protectedName } from '../path-filter.ts'
import { ensure } from '../process.ts'
import { sensitiveKey, sensitiveValue } from './sensitive.ts'
import type { Parsed } from './types.ts'

const invalid = '压缩包损坏或目录无效，请检查原件后重试'
const large = '压缩包展开超限，请拆分为最多 4096 项、每项 8 MiB、共 64 MiB 的文件'
export type Archive = {
  entries: ReadonlyMap<string, Entry>
  read: (path: string) => Promise<Buffer>
}

export function eligible(entry: Entry) {
  const mode = (entry.externalFileAttributes >>> 16) & 0xf000
  const path = entry.fileName.normalize('NFKC')
  return (
    (!mode || mode === 0x8000) &&
    !(entry.externalFileAttributes & 0x16) &&
    !entry.isEncrypted() &&
    !/[\p{Cf}:]/u.test(path) &&
    !path
      .split('/')
      .some((part) => !part || protectedName(part.trim()) || sensitiveKey(part) || sensitiveValue(part))
  )
}

// Entry names are opaque map keys, never filesystem paths. Only open
// explicitly selected documents. Charge actual bytes and validate the CRC.
export async function withArchive(bytes: Buffer, visit: (archive: Archive) => Promise<Parsed>) {
  ensure(bytes.length >= 22 && bytes.readUInt32LE(0) === 0x04034b50, invalid)
  const zip = await fromBufferPromise(bytes, {
    autoClose: false,
    validateEntrySizes: true,
    strictFileNames: true,
  })
  try {
    ensure(zip.entryCount <= 4096, large)
    const entries = new Map<string, Entry>()
    for await (const e of zip.eachEntry()) {
      ensure(e.fileName.length <= 512 && !entries.has(e.fileName), invalid)
      entries.set(e.fileName, e)
    }
    let expanded = 0
    async function read(path: string) {
      const entry = entries.get(path)
      if (!entry || !eligible(entry)) throw Error(invalid)
      ensure(entry.uncompressedSize <= 8 << 20 && expanded + entry.uncompressedSize <= 64 << 20, large)
      const stream = await zip.openReadStreamPromise(entry)
      const chunks: Buffer[] = []
      let size = 0,
        crc = 0
      for await (const chunk of stream) {
        size += chunk.length
        expanded += chunk.length
        ensure(size <= 8 << 20 && expanded <= 64 << 20, large)
        crc = crc32(chunk, crc)
        chunks.push(chunk)
      }
      ensure(size === entry.uncompressedSize && crc === entry.crc32, invalid)
      return Buffer.concat(chunks)
    }
    return await visit({ entries, read })
  } finally {
    zip.close()
  }
}

export function memberName(path: string) {
  return path
    .split('/')
    .at(-1)!
    .replace(/[^\p{L}\p{M}\p{N} ._()（）-]/gu, ' ')
    .trim()
    .slice(-96)
}
