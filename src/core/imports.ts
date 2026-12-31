import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { extract, formatOf, isMarkdown, readStable } from '../sync/files.ts'
import { isImage, type MediaQuality } from '../sync/media.ts'
import { systemOpen } from '../sync/details.ts'
import { SyncFailure } from '../sync/process.ts'
import type { Item } from '../sync/types.ts'
import type { Catalog } from './catalog.ts'
import { fail, hashData, required, uid, type Row, type Store } from './store.ts'
import { check } from './paths.ts'

const formats = /^(pdf|docx?|txt|mdx?|markdown|rst|csv|html?|png|jpe?g|webp)$/
const max = 100 * 1024 * 1024
type Transfer = {
  libraryId: string
  dir: string
  name: string
  size: number
  offset: number
  timer: NodeJS.Timeout
}
const uploads = new Map<string, Transfer>()
function discard(token: string) {
  const t = uploads.get(token)
  if (!t) return
  uploads.delete(token)
  clearTimeout(t.timer)
  rmSync(t.dir, { recursive: true, force: true })
}
export function closeUploads() {
  for (const token of uploads.keys()) discard(token)
}
export function sweepUploads(s: Store) {
  // Do not make a disconnected cache a prerequisite for opening the catalog.
  try {
    const base = s.paths.require('cache')
    if (existsSync(base))
      for (const name of readdirSync(base))
        if (/^kb-upload-[A-Za-z0-9]{6}$/.test(name))
          rmSync(join(base, name), { recursive: true, force: true })
  } catch {}
}
function temp(s: Store) {
  const base = s.paths.require('cache')
  mkdirSync(base, { recursive: true, mode: 0o700 })
  return mkdtempSync(join(base, 'kb-upload-'))
}
function original(s: Store, l: string, hash: string, format: string) {
  check(/^[a-f0-9]{64}$/.test(hash) && formats.test(format), '托管文件记录有误')
  return s.paths.file(join('libraries', l, 'raw', 'originals', hash + '.' + format))
}
function duplicate(s: Store, l: string, hash: string) {
  return s.one(
    'SELECT p.id,p.title,p.status,p.error,1 AS duplicate FROM kb_imports f JOIN kb_items p ON f.libraryId=p.libraryId AND f.id=p.id WHERE f.libraryId=? AND f.hash=?',
    l,
    hash,
  )
}
async function collect(
  catalog: Catalog,
  l: string,
  t: { name: string; dir: string },
  file: string,
  signal: AbortSignal,
  previous?: Row,
  ocr = false,
  update?: Row,
): Promise<Row> {
  const s = catalog.s
  const { bytes, hash } = await readStable(file, max, signal)
  const format = previous?.format || formatOf(t.name)
  const path = original(s, l, hash, format)
  if (previous) check(previous.hash === hash && path === file, '原件内容已变化，不能覆盖已有资料')
  const id = update?.id || previous?.id || uid()
  const item: Item = {
    id,
    libraryId: l,
    sourceId: 'manual',
    location: '托管副本 · ' + t.name,
    title: t.name,
    revision: uid(),
    path,
    text: '',
    status: 'available',
  }
  const prior = duplicate(s, l, hash)
  if (!previous && prior?.status === 'deleted') fail('同一托管原件已移除，请先在回收站恢复')
  if (update && prior && prior.id !== id) fail('这份原件已在库中，可直接指定为新版')
  if (!previous && prior && existsSync(path) && hashData(path) === hash) {
    // Older Windows builds stored the original, but a duplicate upload used to
    // return the same extraction error indefinitely. Reuse its identity and tags.
    if (
      prior.status === 'error' &&
      ((/^docx?$/.test(format) && prior.error?.startsWith('本机没有可用的 Word 提取器')) ||
        (isMarkdown(format) && prior.error?.startsWith('正文超过 400 万字符')) ||
        (format === 'pdf' && prior.error?.startsWith('没有可提取的文字')) ||
        (isImage(format) && ocr))
    ) {
      const row = s.row(l, prior.id)
      return collect(
        catalog,
        l,
        { ...t, name: row.title },
        path,
        signal,
        {
          ...row,
          format,
          hash,
        },
        ocr,
      )
    }
    return { ...prior, duplicate: true }
  }
  try {
    Object.assign(
      item,
      await extract({ key: t.name, title: t.name, location: t.name, hash, format }, bytes, t.dir, signal, {
        ocr,
      }),
    )
  } catch (e) {
    signal.throwIfAborted()
    const message = e instanceof SyncFailure ? e.message : '无法解析文件，请检查格式、密码或文件是否完整'
    if (update || previous?.status === 'available') fail(message)
    if (e instanceof SyncFailure && 'quality' in e) {
      item.quality = e.quality as MediaQuality
      item.emptyPages = item.quality.emptyPages
    }
    item.status = 'error'
    item.error = message
  }
  signal.throwIfAborted()
  s.lib(l)
  if (update) check(s.row(l, id).version === update.version, '资料已更新，请重新核对')
  if (previous) check(s.row(l, id).version === previous.version, '资料已更改，请刷新后重试')
  const target = original(s, l, hash, format)
  if (!existsSync(target)) {
    mkdirSync(join(target, '..'), { recursive: true, mode: 0o700 })
    const tmp = target + '.' + uid()
    try {
      writeFileSync(tmp, bytes, { flag: 'wx', mode: 0o600, flush: true })
      renameSync(tmp, target)
    } finally {
      rmSync(tmp, { force: true })
    }
  } else check(hashData(target) === hash, '已有托管副本内容改变，请检查存储')
  return s.tx(() => {
    const old = duplicate(s, l, hash)
    if (!previous && old) return { ...old, duplicate: true }
    if (previous && previous.status === 'available' && item.text === s.version(l, id, previous.revision).text)
      return { id, title: t.name, status: 'available', duplicate: true }
    if (update) {
      rememberPrevious(s, update)
      s.run(
        'UPDATE kb_imports SET hash=?,format=?,size=? WHERE libraryId=? AND id=?',
        hash,
        format,
        bytes.length,
        l,
        id,
      )
    } else if (!previous) s.run('INSERT INTO kb_imports VALUES(?,?,?,?,?)', l, id, hash, format, bytes.length)
    catalog.ingest(item)
    return {
      id,
      title: t.name,
      status: item.status,
      error: item.error,
      ...(item.quality ? { quality: item.quality } : {}),
    }
  })
}
export async function importCall(catalog: Catalog, op: string, i: Row, signal: AbortSignal) {
  const s = catalog.s,
    l = i.libraryId
  s.paths.require('library', l)
  if (op === 'import.retry' || op === 'import.open') {
    const row = s.row(l, required(i.id))
    check(!['deleted', 'excluded'].includes(row.status), '原文已移除')
    const meta =
      s.one('SELECT hash,format FROM kb_imports WHERE libraryId=? AND id=?', l, row.id) ||
      fail('该资料没有托管原件，请在知识源中重试')
    const path = original(s, l, meta.hash, meta.format)
    check(existsSync(path), '原件失联，请重新添加同一文件')
    if (op === 'import.open') {
      check(hashData(path) === meta.hash, '副本已被更改，请检查存储')
      await systemOpen(path, signal)
      return { ok: true }
    }
    const ocr = i.ocr === true
    if (ocr)
      check(
        i.confirmed === true && (meta.format === 'pdf' || isImage(meta.format)),
        '请确认在本机对 PDF 或图片识别文字',
      )
    const dir = temp(s)
    try {
      return await collect(catalog, l, { name: row.title, dir }, path, signal, { ...row, ...meta }, ocr)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  if (op === 'import.begin') {
    const name = required(i.name, 256)
    check(
      !/[\\/\u0000-\u001f]/.test(name) && formats.test(formatOf(name)),
      '请选择 PDF、Word、Markdown、文本或 PNG、JPEG、WebP 图片',
    )
    check(Number.isSafeInteger(i.size) && i.size > 0 && i.size <= max, '请选择非空文件，单份最大 100 MB')
    check(uploads.size < 8, '导入任务过多，请稍后再试')
    const token = uid()
    uploads.set(token, {
      libraryId: l,
      dir: temp(s),
      name,
      size: i.size,
      offset: 0,
      timer: setTimeout(() => discard(token), 300000).unref(),
    })
    return { token }
  }
  const token = required(i.token),
    t = uploads.get(token)
  check(t?.libraryId === l && !!t, '导入已失效，请重新选择文件')
  if (op === 'import.cancel') {
    discard(token)
    return { ok: true }
  }
  const path = join(t.dir, 'file')
  if (op === 'import.chunk') {
    check(
      i.offset === t.offset && typeof i.data === 'string' && i.data.length <= 262144,
      '上传数据不完整，请重试',
    )
    const bytes = Buffer.from(i.data, 'base64')
    check(bytes.length && t.offset + bytes.length <= t.size, '上传文件大小有误')
    appendFileSync(path, bytes, { mode: 0o600, flag: t.offset ? 'a' : 'wx' })
    t.offset += bytes.length
    t.timer.refresh()
    return { offset: t.offset }
  }
  check(op === 'import.finish' && t.offset === t.size, '文件没有传输完成')
  clearTimeout(t.timer)
  uploads.delete(token)
  try {
    const ocr = i.ocr === true
    if (ocr) check(i.confirmed === true && isImage(formatOf(t.name)), '请确认在本机对图片识别文字')
    const row = i.update ? editable(s, l, i.update) : undefined
    if (row) check(s.one('SELECT 1 FROM kb_imports WHERE libraryId=? AND id=?', l, row.id), '请选择托管原件')
    return await collect(catalog, l, t, path, signal, undefined, ocr, row)
  } finally {
    rmSync(t.dir, { recursive: true, force: true })
  }
}

// Only explicit manual updates retain one recoverable revision. The original
// remains in the managed store and is re-verified before switching back.
export function editable(s: Store, l: string, input: Row) {
  const p = s.row(l, input.id)
  check(
    p.kind === 'doc' &&
      p.sourceId === 'manual' &&
      p.version === input.expectedRevision &&
      !['deleted', 'excluded', 'missing'].includes(p.status),
    '托管资料已变更，请刷新后再试',
  )
  return p
}
export function rememberPrevious(s: Store, p: Row) {
  const { libraryId: l, id } = p
  s.run('DELETE FROM kb_rollback WHERE libraryId=? AND id=?', l, id)
  s.run(
    `INSERT INTO kb_rollback SELECT a.libraryId,a.id,?,f.hash,f.format,f.size
    FROM kb_lifecycle a LEFT JOIN kb_imports f USING(libraryId,id)
    WHERE a.libraryId=? AND a.id=? AND a.base='available'`,
    p.revision,
    l,
    id,
  )
}
export function restorePrevious(c: Catalog, i: Row) {
  const s = c.s,
    l = i.libraryId,
    p = editable(s, l, i)
  const prior = s.one('SELECT * FROM kb_rollback WHERE libraryId=? AND id=?', l, p.id)
  if (!prior) fail('没有可恢复的版本')
  const v = s.version(l, p.id, prior.revision)
  if (prior.hash) {
    const path = original(s, l, prior.hash, prior.format)
    check(path === v.path && hashData(path) === prior.hash, '上一版原件缺失或已更改')
    s.run(
      'UPDATE kb_imports SET hash=?,format=?,size=? WHERE libraryId=? AND id=?',
      prior.hash,
      prior.format,
      prior.size,
      l,
      p.id,
    )
  }
  s.run('DELETE FROM kb_rollback WHERE libraryId=? AND id=?', l, p.id)
  c.ingest({
    libraryId: l,
    id: p.id,
    sourceId: 'manual',
    title: v.title,
    location: v.location,
    path: v.path,
    text: v.text,
    segments: v.segments as Item['segments'],
    revision: v.revision,
  })
  return { id: p.id }
}
