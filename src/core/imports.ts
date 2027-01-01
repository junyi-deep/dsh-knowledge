import { candidate, promoteCandidate } from './candidates.ts'
import type { createSync } from '../sync/index.ts'
import { trash } from './lifecycle.ts'
import { trashRetention } from '../shared/retention.ts'
import { grantCall } from './grants.ts'
import { requireLocalWrite, intakeExposure, uploadTarget } from './selection.ts'
import { fileLimitBytes } from '../shared/file-limits.ts'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  lstatSync,
  type BigIntStats,
  rmdirSync,
  rmSync,
} from 'node:fs'
import { basename, join } from 'node:path'
import { extract, formatOf, readStable } from '../sync/files.ts'
import { isImage, type MediaQuality } from '../sync/media.ts'
import { systemOpen } from '../sync/details.ts'
import { SyncFailure } from '../sync/process.ts'
import type { Item } from '../sync/types.ts'
import type { Catalog } from './catalog.ts'
import { fail, hashData, required, uid, type Row, type Store } from './store.ts'
import { check } from './paths.ts'

import { parserFor, parserVersion, needsParser, plainFormat } from '../sync/formats.ts'
import { language } from '../sync/code.ts'
const max = fileLimitBytes
type Receipt = { check: () => void; connect: (id: string) => void }
type Transfer = {
  review?: Row
  entryId?: string
  session?: { sessionId: string; expectedRevision: number; reset: boolean }
  s: Store
  identity?: string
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
  clearStage(t.s, t.dir)
}
export function closeUploads() {
  for (const token of uploads.keys()) discard(token)
}
function checkedStage(s: Store, dir: string) {
  const base = s.paths.require('cache')
  check(
    dir === join(base, basename(dir)) && /^kb-upload-[A-Za-z0-9]{6}$/.test(basename(dir)),
    '接收目录已变化',
  )
  const owner = s.one('SELECT identity FROM kb_intake_stage WHERE path=?', dir)
  const info = lstatSync(dir, { bigint: true })
  check(owner && info.isDirectory() && owner.identity === identity(info), '接收目录已变化')
}
const identity = (info: BigIntStats) => [info.dev, info.ino, info.birthtimeNs].join(':')
function clearStage(s: Store, dir: string) {
  try {
    checkedStage(s, dir)
    rmSync(dir, { recursive: true })
    s.run('DELETE FROM kb_intake_stage WHERE path=?', dir)
  } catch {
    // A replaced or offline cache must not be traversed during cleanup.
  }
}
export function initIntake(s: Store) {
  s.tx(() => {
    const legacy =
      s.one("SELECT 1 FROM pragma_table_info('kb_intake_pending') WHERE name='name'") &&
      !s.one("SELECT 1 FROM pragma_table_info('kb_intake_pending') WHERE name='entryId'")
    if (legacy)
      s.db.exec(
        'DROP TRIGGER IF EXISTS intake_drop; ALTER TABLE kb_intake_pending RENAME TO kb_intake_legacy;',
      )
    s.db.exec(`CREATE TEMP TABLE IF NOT EXISTS kb_first(id TEXT PRIMARY KEY,session TEXT,created INTEGER);
      CREATE TABLE IF NOT EXISTS kb_intake_sources(l TEXT,input TEXT,entryId TEXT,error TEXT,PRIMARY KEY(l,input));
      CREATE TRIGGER IF NOT EXISTS intake_source_drop AFTER UPDATE OF deleted ON kb_libraries WHEN NEW.deleted=1
        BEGIN DELETE FROM kb_intake_sources WHERE l=NEW.id; END;
      CREATE TABLE IF NOT EXISTS kb_intake_stage(path TEXT PRIMARY KEY,identity TEXT);
      CREATE TABLE IF NOT EXISTS kb_intake_pending(entryId TEXT PRIMARY KEY,l TEXT,name TEXT,size INTEGER,added INTEGER,session TEXT);
      CREATE INDEX IF NOT EXISTS kb_intake_session ON kb_intake_pending(session,l,added);
      CREATE TRIGGER IF NOT EXISTS intake_drop AFTER UPDATE OF deleted ON kb_libraries WHEN NEW.deleted=1
        BEGIN DELETE FROM kb_intake_pending WHERE l=NEW.id; END;`)
    if (!s.one("SELECT 1 FROM pragma_table_info('kb_intake_sources') WHERE name='stage'"))
      s.db.exec("ALTER TABLE kb_intake_sources ADD COLUMN stage TEXT NOT NULL DEFAULT 'failed'")
    if (legacy)
      s.db
        .exec(`INSERT INTO kb_intake_pending SELECT lower(hex(randomblob(16))),l,name,size,added,'' FROM kb_intake_legacy;
      DROP TABLE kb_intake_legacy;`)
  })
}
export function sweepUploads(s: Store) {
  // Recreate only the reservation, never an empty library or a grant.
  // Session and panel batches cannot adopt each other's unpublished target.
  s.run(`INSERT OR IGNORE INTO kb_first
    SELECT l,session,max(added) FROM kb_intake_pending
    WHERE NOT EXISTS (SELECT 1 FROM kb_libraries WHERE id=kb_intake_pending.l)
    GROUP BY l HAVING count(DISTINCT session)=1`)
  for (const row of s.all('SELECT path FROM kb_intake_stage')) clearStage(s, row.path)
}
function temp(s: Store) {
  const base = s.paths.require('cache')
  mkdirSync(base, { recursive: true, mode: 0o700 })
  const dir = mkdtempSync(join(base, 'kb-upload-'))
  try {
    s.run('INSERT INTO kb_intake_stage VALUES(?,?)', dir, identity(lstatSync(dir, { bigint: true })))
    return dir
  } catch (error) {
    rmdirSync(dir)
    throw error
  }
}
function original(s: Store, l: string, hash: string, format: string) {
  check(/^[a-f0-9]{64}$/.test(hash) && /^[a-z0-9]{1,16}$/.test(format), '托管文件记录有误')
  return s.paths.file(join('libraries', l, 'raw', 'originals', hash + '.' + format))
}
function duplicate(s: Store, l: string, hash: string, format: string) {
  return s.one(
    `SELECT p.id,p.title,p.status,p.version,p.error,json_extract(e.meta,'$.parserVersion') parserVersion, json_extract(e.meta,'$.level') IN ('partial','sparse') partial,1 AS duplicate
    FROM kb_imports f JOIN kb_items p ON f.libraryId=p.libraryId AND f.id=p.id
    LEFT JOIN kb_extract e ON e.libraryId=p.libraryId AND e.id=p.id AND e.revision=p.revision
    JOIN kb_lifecycle a ON a.libraryId=p.libraryId AND a.id=p.id
    WHERE f.libraryId=? AND f.hash=? AND f.format=? AND (p.status<>'deleted' OR a.removed=0 OR a.removed>?) ORDER BY (p.status='deleted'),p.updated DESC,p.id LIMIT 1`,
    l,
    hash,
    format,
    Date.now() - trashRetention,
  )
}
async function collect(
  catalog: Catalog,
  l: string,
  t: {
    name: string
    dir: string
    noExternal?: boolean
    entryId?: string
    session?: { sessionId: string }
    review?: Row
  },
  file: string,
  signal: AbortSignal,
  previous?: Row,
  ocr = false,
  update?: Row,
  receipt?: Receipt,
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
    restoring: previous?.restoring,
    upstreamExpired: previous?.expired,
    parserVersion: parserVersion(format),
    requestOCR: ocr,
    path,
    text: '',
    status: 'available',
  }
  const prior = duplicate(s, l, hash, format)
  if (!previous && prior?.status === 'deleted') {
    if (update) fail('同一托管原件已移除，请先在回收站恢复')
    check(existsSync(path) && hashData(path) === hash, '旧原件不可用，请先核对回收站与磁盘')
    return { ...prior, duplicate: true }
  }
  if (update && prior && prior.id !== id) fail('这份原件已在库中，可直接指定为新版')
  if (!previous && prior && existsSync(path) && hashData(path) === hash) {
    if (prior.parserVersion === 'pending') return { ...prior, duplicate: true }
    // Older Windows builds stored the original, but a duplicate upload used to
    // return the same extraction error indefinitely. Reuse its identity and tags.
    if (
      needsParser(format, prior.parserVersion) ||
      (prior.status === 'error' &&
        ((parserFor(format)?.kind === 'word' && prior.error?.startsWith('本机没有可用的 Word 提取器')) ||
          (plainFormat(format) && prior.error?.startsWith('正文超过 400 万字符')) ||
          (format === 'pdf' && prior.error?.startsWith('没有可提取的文字')) ||
          (isImage(format) && ocr && !s.one('SELECT 1 FROM kb_media_jobs WHERE l=? AND doc=?', l, prior.id))))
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
  function storeOriginal() {
    s.publishFile(join('libraries', l, 'raw', 'originals', hash + '.' + format), bytes, hash)
    s.write(l, id, item.revision, 'doc', item.text)
  }
  if (!previous && !update && !prior) {
    // Commit the verified original and a durable parser intent together.
    // On restart refreshParsers sees a marker that cannot match a parser.
    if (!catalog.reserved(l, t.session?.sessionId)) s.lib(l)
    // This is the final synchronous boundary before publishing the original.
    // A changed grant or a newly shared library must stop the pending upload.
    receipt?.check()
    if (!receipt && t.review) {
      const exposure = intakeExposure(s, l)
      check(
        !exposure || exposure.signature === t.review.signature,
        '本库共享范围已更新，请重新选择并核对文件。',
      )
      if (isImage(format) || format === 'pdf') {
        const policy = s.one(
          `SELECT version FROM kb_media_policy WHERE l=? AND source='manual' AND json_extract(config,'$.autoVision') AND json_extract(config,'$.vision')<>'off'`,
          l,
        )
        check(
          !policy || policy.version === t.review.mediaVersion,
          '图片处理设置已更新，请重新选择并核对文件。',
        )
      }
    }
    storeOriginal()
    previous = s.tx(() => {
      catalog.publishLibrary(l, t.session?.sessionId)
      s.run('INSERT INTO kb_imports VALUES(?,?,?,?,?)', l, id, hash, format, bytes.length)
      catalog.ingest({
        ...item,
        revision: uid(),
        parserVersion: 'pending',
        status: 'error',
        error: '原件已接收，正在提取正文',
      })
      if (t.entryId) s.run('DELETE FROM kb_intake_pending WHERE l=? AND entryId=?', l, t.entryId)
      receipt?.connect(id)
      return { ...s.row(l, id), format, hash }
    })
  }
  try {
    Object.assign(
      item,
      await extract({ key: t.name, title: t.name, location: t.name, hash, format }, bytes, t.dir, signal),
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
  if (t.noExternal) requireLocalWrite(s, l, format === 'pdf' || isImage(format) ? 'manual' : undefined)
  if (update) check(s.row(l, id).version === update.version, '资料已更新，请重新核对')
  if (previous) check(s.row(l, id).version === previous.version, '资料已更改，请刷新后重试')
  storeOriginal()
  return s.tx(() => {
    const old = duplicate(s, l, hash, format)
    if (!previous && old) return { ...old, duplicate: true }
    if (previous?.status === 'available' && prior?.parserVersion === item.parserVersion) {
      const version = s.version(l, id, previous.revision)
      if (item.text === version.text && JSON.stringify(item.segments) === JSON.stringify(version.segments))
        return { id, title: t.name, status: 'available', duplicate: true }
    }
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
      partial: item.partial,
      ...(item.quality ? { quality: item.quality } : {}),
    }
  })
}
// This path never schedules a scan or executes a provider script. A pending
// delta is durable even on a disconnected machine with no provider installed.
export async function retryOne(c: Catalog, sync: ReturnType<typeof createSync>, i: Row, signal: AbortSignal) {
  const s = c.s,
    l = i.libraryId,
    id = required(i.id)
  const row = s.row(l, id)
  const { sourceId } = row
  const pending = candidate(s, l, id)
  check(
    row.version === i.expectedRevision &&
      row.revision === i.revision &&
      !['deleted', 'excluded', 'missing'].includes(row.status),
    '资料已更新，请刷新后重试',
  )
  const head = s.one('SELECT * FROM sync_docs WHERE sourceId=? AND id=?', sourceId, id)
  const input = pending || head
  check(input && !input.pendingImage, '请在图片识别中处理此文件')
  const src =
    sourceId === 'manual'
      ? undefined
      : s.one(
          'SELECT revision,enabled,kind FROM sync_sources WHERE libraryId=? AND id=? AND deleted=0',
          l,
          sourceId,
        )
  check(sourceId === 'manual' || src, '知识源已移除')
  if (src?.kind === 'wiki') {
    const latest = s.one(
      'SELECT revision FROM sync_wiki_versions WHERE sourceId=? AND key=? ORDER BY sequence DESC LIMIT 1',
      sourceId,
      input.key,
    )
    check(!latest || latest.revision === input.remote, '已收到更新的来源版本，请先完成同步')
  }
  const verify = () => {
    signal.throwIfAborted()
    s.lib(l)
    check(
      s.row(l, id).version === row.version &&
        (!src ||
          s.one(
            'SELECT 1 FROM sync_sources WHERE id=? AND revision=? AND deleted=0',
            sourceId,
            src.revision,
          )),
      '资料或来源已更改，请刷新后再试',
    )
    check(!s.one("SELECT 1 FROM sync_runs WHERE sourceId=? AND status='running'", sourceId), '请等待同步完成')
  }
  verify()
  const managed = s.one(
    "SELECT 1 FROM kb_lifecycle WHERE libraryId=? AND id=? AND ownership='managed'",
    l,
    id,
  )
  if (!managed) {
    check(src?.enabled, '知识源已停用')
    await sync.checkedFile(l, { id: sourceId, docId: id }, signal, pending)
  }
  const format = formatOf(input.path)
  if (managed) check(input.path === original(s, l, input.hash, format), '托管原件位置异常')
  const stable = await readStable(input.path, max, signal)
  check(stable.hash === input.hash, '原件发生变化，请在来源中同步新版')
  const dir = temp(s)
  try {
    const result = await extract(
      { key: input.key, title: input.title, location: input.location, hash: input.hash, format },
      stable.bytes,
      dir,
      signal,
    )
    verify()
    if (i.noExternal) requireLocalWrite(s, l, format === 'pdf' || isImage(format) ? sourceId : undefined)
    const revision = uid()
    const metadata = JSON.parse(head?.metadata || '[]')
    const next = {
      ...input,
      format,
      size: stable.bytes.length,
      tags: pending ? (pending.tags ?? []) : Array.isArray(metadata) ? metadata : metadata.tags,
      upstreamExpired: pending ? pending.upstreamExpired : !!metadata.expired,
      parserVersion: parserVersion(format),
    }
    s.tx(() => {
      const data = promoteCandidate(s, row, revision, next)
      c.ingest({ ...data, libraryId: l, sourceId, id, revision, ...result })
      if (src) sync.bump(l)
    })
    return { id, status: 'available' }
  } finally {
    clearStage(s, dir)
  }
}
export async function importCall(
  catalog: Catalog,
  op: string,
  i: Row,
  signal: AbortSignal,
  restore?: { expired: boolean },
) {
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
      check(
        row.path === path && row.status !== 'deleted' && hashData(path) === meta.hash,
        '副本已被更改，请检查存储',
      )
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
      return await collect(
        catalog,
        l,
        { name: row.title, dir, noExternal: i.noExternal },
        path,
        signal,
        { ...row, ...meta, restoring: !!restore, expired: restore?.expired },
        ocr,
      )
    } finally {
      clearStage(s, dir)
    }
  }
  if (op === 'import.restore')
    return s.tx(() => {
      const id = required(i.id)
      const p = s.row(l, id)
      check(
        p.sourceId === 'manual' && s.one('SELECT 1 FROM kb_imports WHERE libraryId=? AND id=?', l, id),
        '请核对托管原件',
      )
      const session = typeof i.sessionId === 'string'
      if (session)
        uploadTarget(catalog, { libraryId: l, sessionId: i.sessionId, expectedRevision: i.expectedSelection })
      else {
        const exposure = intakeExposure(s, l)
        check(!exposure || exposure.signature === i.signature, '本库共享范围已更新，请重新选择并核对文件。')
      }
      trash(catalog, 'trash.restore', i)
      const { title, status, revision } = s.row(l, id)
      if (session) {
        check(status === 'available', '资料尚不可用，请先从回收站恢复并核对状态。')
        grantCall(s, 'grant.pick', {
          libraryId: l,
          sessionId: i.sessionId,
          expectedRevision: i.expectedSelection,
          item: { id, revision, sourceId: 'manual', kind: 'doc' },
        })
      }
      return { id, title, status, duplicate: true }
    })
  if (op === 'import.pending')
    return {
      exposure: intakeExposure(s, l),
      reserved: catalog.reserved(l),
      items: s.all(
        "SELECT entryId,name,size,session<>'' AS conversation FROM kb_intake_pending WHERE l=? ORDER BY added,rowid LIMIT 500",
        l,
      ),
    }
  if (op === 'import.dismiss') {
    s.run('DELETE FROM kb_intake_pending WHERE l=? AND entryId=?', l, required(i.entryId))
    return { ok: true }
  }
  if (op === 'import.batch') {
    check(Array.isArray(i.files) && i.files.length <= 500, '单次最多记录 500 份文件')
    return s.tx(() => {
      const session = i.sessionId === undefined ? '' : required(i.sessionId, 256)
      if (session)
        uploadTarget(catalog, { libraryId: l, sessionId: session, expectedRevision: i.expectedRevision })
      const ids: (string | null)[] = []
      for (const entry of i.files) {
        ids.push(null)
        if (
          typeof entry?.name !== 'string' ||
          !entry.name.trim() ||
          entry.name.length > 256 ||
          !Number.isSafeInteger(entry.size) ||
          entry.size < 1 ||
          entry.size > max ||
          !parserFor(formatOf(entry.name)) ||
          language(entry.name)
        )
          continue
        const existing =
          entry.entryId &&
          s.one(
            'SELECT entryId FROM kb_intake_pending WHERE entryId=? AND l=? AND name=? AND size=? AND session=?',
            entry.entryId,
            l,
            entry.name.trim(),
            entry.size,
            session,
          )
        const id = existing?.entryId || uid()
        if (!existing)
          s.run(
            'INSERT INTO kb_intake_pending VALUES(?,?,?,?,?,?)',
            id,
            l,
            entry.name.trim(),
            entry.size,
            Date.now(),
            session,
          )
        ids[ids.length - 1] = id
      }
      return { ids }
    })
  }
  if (op === 'import.begin') {
    const name = required(i.name, 256)
    check(
      !/[\\/\u0000-\u001f]/.test(name) && !language(name) && parserFor(formatOf(name)),
      '不支持此格式，请选择列表中的文档或图片',
    )
    check(Number.isSafeInteger(i.size) && i.size > 0 && i.size <= max, '请选择非空文件，单份最大 100 MiB')
    check(uploads.size < 8, '导入任务过多，请稍后再试')
    const session =
      i.sessionId === undefined
        ? undefined
        : {
            sessionId: required(i.sessionId, 256),
            expectedRevision: i.expectedRevision,
            reset: i.reset === true,
          }
    if (session) uploadTarget(catalog, { libraryId: l, ...session })
    const token = uid()
    if (i.entryId)
      check(
        s.one(
          'SELECT 1 FROM kb_intake_pending WHERE entryId=? AND l=? AND name=? AND size=? AND session=?',
          i.entryId,
          l,
          name,
          i.size,
          session?.sessionId || '',
        ),
        '接收清单已更改，请重新选择',
      )
    uploads.set(token, {
      entryId: i.entryId,
      review: i.review,
      session,
      s,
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
  checkedStage(s, t.dir)
  const path = join(t.dir, 'file')
  if (t.offset) {
    const info = lstatSync(path, { bigint: true })
    check(
      info.isFile() && info.nlink === 1n && identity(info) === t.identity && Number(info.size) === t.offset,
      '文件接收已中断，请重新选择',
    )
  }
  if (op === 'import.chunk') {
    check(
      i.offset === t.offset && typeof i.data === 'string' && i.data.length <= 262144,
      '上传数据不完整，请重试',
    )
    const bytes = Buffer.from(i.data, 'base64')
    check(bytes.length && t.offset + bytes.length <= t.size, '上传文件大小有误')
    appendFileSync(path, bytes, { mode: 0o600, flag: t.offset ? 'a' : 'wx' })
    if (!t.offset) t.identity = identity(lstatSync(path, { bigint: true }))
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
    const session = t.session
    check(session?.sessionId === i.sessionId && !(session && row), '会话或上传对象已变化')
    let selectionVersion: number | undefined
    const receipt: Receipt | undefined = session
      ? {
          check() {
            signal.throwIfAborted()
            uploadTarget(catalog, { libraryId: l, ...session })
          },
          connect(id) {
            const { revision } = s.row(l, id)
            selectionVersion = grantCall(s, 'grant.pick', {
              libraryId: l,
              ...session,
              item: { id, revision, sourceId: 'manual', kind: 'doc' },
            }).version
          },
        }
      : undefined
    const result = await collect(
      catalog,
      l,
      { ...t, noExternal: i.update?.noExternal },
      path,
      signal,
      undefined,
      ocr,
      row,
      receipt,
    )
    if (receipt && selectionVersion == null && result.status !== 'deleted') {
      // Identical bytes can reuse an already owned document, without
      // re-authorizing a later replacement of the same logical item.
      s.tx(() => {
        receipt.check()
        check(
          s.one(
            'SELECT 1 FROM kb_imports WHERE libraryId=? AND id=? AND hash=? AND format=?',
            l,
            result.id,
            hashData(path),
            formatOf(t.name),
          ),
          '资料已更改，请重新选择',
        )
        receipt.connect(result.id)
      })
    }
    if (selectionVersion != null) result.selectionVersion = selectionVersion
    if (!row && t.entryId) s.run('DELETE FROM kb_intake_pending WHERE l=? AND entryId=?', l, t.entryId)
    return result
  } finally {
    clearStage(t.s, t.dir)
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

// Run after component readiness. A missing reader leaves its managed bytes
// untouched. Refresh only the current, live manual revisions. Use the same
// guard, resource checks and staging cleanup as an explicit retry.
export async function refreshParsers(catalog: Catalog, signal: AbortSignal) {
  const s = catalog.s
  let cursor = 0
  while (!signal.aborted) {
    const rows = s.all(
      `SELECT f.rowid AS cursor,f.libraryId,f.id,f.format,p.revision,
        json_extract(e.meta,'$.parserVersion') AS parserVersion
      FROM kb_imports f JOIN kb_items p USING(libraryId,id)
      JOIN kb_libraries l ON l.id=f.libraryId AND l.deleted=0
      LEFT JOIN kb_extract e ON e.libraryId=p.libraryId AND e.id=p.id AND e.revision=p.revision
      WHERE f.rowid>? AND p.sourceId='manual' AND p.status IN ('available','error')
      ORDER BY f.rowid LIMIT 128`,
      cursor,
    )
    if (!rows.length) break
    for (const row of rows) {
      if (signal.aborted) return
      cursor = row.cursor
      if (!needsParser(row.format, row.parserVersion)) continue
      try {
        if (s.row(row.libraryId, row.id).revision !== row.revision) continue
        await importCall(catalog, 'import.retry', row, signal)
      } catch {
        // Offline storage or a concurrent change: leave the previous result
        // and version marker in place and retry on the next launch.
      }
    }
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}
