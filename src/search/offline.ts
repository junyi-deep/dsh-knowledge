import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  createWriteStream,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdtempSync,
  openSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { openPromise } from 'yauzl'
import { assets, manifest, platform, platforms, previousEngine, distribution } from './manifest.ts'
import { IndexError } from './xerj.ts'
import { syncDirectory } from '../core/paths.ts'

// Accept bytes only from the owner. No browser-supplied path is used for
// reading, staging or unpacking. An unfinished upload expires independently
// of a verified download, which can be resumed across host restarts.
export class OfflinePackage {
  private active?: { token: string; offset: number; size: number; fd: number; at: number }
  private part: string
  private bundle: string
  constructor(private root: string) {
    this.part = join(root, 'upload.part')
    this.bundle = join(root, 'offline.zip')
  }
  get progress() {
    const t = this.active
    if (t && Date.now() - t.at > 120000) this.cancel()
    return this.active && { bytes: this.active.offset, total: this.active.size }
  }
  begin(size: number) {
    if (this.active) throw new IndexError('正在接收离线包')
    if (!Number.isSafeInteger(size) || size < 1 || size > 256 * 1024 ** 2)
      throw new IndexError('请选择不超过 256 MiB 的离线包')
    const token = randomUUID()
    this.active = { token, size, fd: openSync(this.part, 'wx', 0o600), offset: 0, at: Date.now() }
    return { token }
  }
  append({ token, offset, data }: { token: string; offset: number; data: string }) {
    const t = this.active
    if (!t || token !== t.token || offset !== t.offset || typeof data !== 'string' || data.length > 262144)
      throw new IndexError('离线包传输中断，请重新选择')
    const bytes = Buffer.from(data, 'base64')
    if (!bytes.length || offset + bytes.length > t.size) throw new IndexError('离线包大小不符')
    try {
      if (writeSync(t.fd, bytes) !== bytes.length) throw Error()
      t.at = Date.now()
      t.offset += bytes.length
      if (t.offset < t.size) return false
      fsyncSync(t.fd)
      closeSync(t.fd)
      this.active = undefined
      renameSync(this.part, this.bundle)
      syncDirectory(this.root)
      return true
    } catch {
      this.cancel()
      throw new IndexError('无法保存离线包，请检查磁盘空间和写入权限')
    }
  }
  cancel() {
    if (this.active) {
      closeSync(this.active.fd)
      this.active = undefined
      rmSync(this.part, { force: true })
    }
  }
  get pending() {
    return existsSync(this.bundle)
  }
  async extract(signal: AbortSignal) {
    if (!this.active) rmSync(this.part, { force: true })
    if (!assets || !this.pending) return
    const dir = mkdtempSync(join(this.root, '.stage-'))
    try {
      if (!lstatSync(this.bundle).isFile()) throw Error()
      const zip = await openPromise(this.bundle, {
        autoClose: false,
        validateEntrySizes: true,
        strictFileNames: true,
      })
      const items = [assets.engine, ...assets.model, assets.graph]
      const required = new Map(items.map((item) => [item.name, item]))
      try {
        if (zip.entryCount > 32) throw Error()
        for await (const entry of zip.eachEntry()) {
          signal.throwIfAborted()
          if (['NOTICE.txt', 'manifest.json'].includes(entry.fileName)) continue
          const item = required.get(entry.fileName)
          if (!item) {
            if (entry.fileName === previousEngine?.name)
              throw new IndexError(
                '此离线包使用旧版 Linux 构建，请重新准备 ' + distribution + '-' + platform + '.zip。',
              )
            const other = platforms.find((key) => {
              const target = manifest(key)!
              return key !== platform && [target.engine.name, target.graph.name].includes(entry.fileName)
            })
            if (other)
              throw new IndexError('离线包中含有 ' + other + ' 组件，请选择 ' + platform + ' 离线包。')
            throw Error()
          }
          if (entry.isEncrypted() || entry.uncompressedSize !== item.bytes) throw Error()
          required.delete(item.name)
          const stream = await zip.openReadStreamPromise(entry)
          let n = 0
          const hash = createHash('sha256')
          async function* checked() {
            for await (const chunk of stream) {
              n += chunk.length
              if (n > entry.uncompressedSize) throw Error()
              hash.update(chunk)
              yield chunk
            }
          }
          await pipeline(
            checked(),
            createWriteStream(join(dir, item.digest), { flags: 'wx', mode: 0o600, flush: true }),
            { signal },
          )
          if (n !== item.bytes || hash.digest('hex') !== item.digest) throw Error()
        }
        if (required.size) throw Error()
      } finally {
        zip.close()
      }
      for (const item of items) renameSync(join(dir, item.digest), join(this.root, item.digest + '.part'))
      syncDirectory(this.root)
    } catch (e: any) {
      signal.throwIfAborted()
      if (e instanceof IndexError || ['ENOSPC', 'EACCES', 'EPERM'].includes(e.code)) throw e
      throw new IndexError('离线包不完整或校验失败，请选择本平台的匹配版本。')
    } finally {
      rmSync(dir, { recursive: true, force: true })
      if (!signal.aborted) rmSync(this.bundle, { force: true })
    }
  }
}
