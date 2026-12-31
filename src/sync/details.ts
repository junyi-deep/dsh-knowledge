import { parserFor } from './formats.ts'
import { language } from './code.ts'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { accepts, checkedLocal, extract, formatOf, readStable, scan, skipReasons } from './files.ts'
import { ensure, SyncFailure } from './process.ts'
import { explainOldWordError } from './word.ts'
import { storage } from './storage.ts'
import type { Row, SyncStore } from './store.ts'
import type { Environment } from './types.ts'

const paging = z.object({
  query: z.string().trim().max(512).default(''),
  page: z.int().min(1).max(10000000).default(1),
  limit: z.int().min(1).max(100).default(20),
})
const canOpen = (doc: Row) =>
  !language(doc.key || doc.path || '') && !!doc.path && ['available', 'error'].includes(doc.status)
function selection(x: Row) {
  const { query, page, limit } = paging.parse(x)
  return { q: query.toLowerCase(), page, limit, offset: (page - 1) * limit }
}

export function sourceFiles(db: SyncStore, l: string, x: Row) {
  const source = db.source(l, x.id)
  const { q, page, limit, offset } = selection(x)
  const status = z
    .enum(['', 'available', 'error', 'missing', 'deleted', 'waiting', 'queued', 'running', 'paused', 'blank'])
    .default('')
    .parse(x.status)
  const from = `FROM ${db.mediaDocs()} WHERE sourceId=? AND ${status ? 'displayStatus=?' : "status<>'deleted'"} AND
   (instr(lower(key),?) OR instr(lower(title),?) OR instr(lower(error),?))`
  const params = [source.id, ...(status ? [status] : []), q, q, q]
  const total = db.one('SELECT count(*) n ' + from, ...params)!.n
  const rows = db.rows(
    `SELECT id,key,title,status,displayStatus,mediaState,mediaMessage,error,path,revision ${from}
   ORDER BY CASE status WHEN 'error' THEN 0 WHEN 'missing' THEN 1 ELSE 2 END,key LIMIT ? OFFSET ?`,
    ...params,
    limit,
    offset,
  )
  const meta = db.one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='kb_extract'")
    ? db.db.prepare('SELECT meta FROM kb_extract WHERE libraryId=? AND id=? AND revision=?')
    : undefined
  const items = rows.map(({ path, ...row }) => {
    const record = meta?.get(l, row.id, row.revision)
    const {
      emptyPages,
      ocrPages,
      level,
      pageCount,
      textPages,
      repairedChars,
      recoverable,
      visionPages,
      restricted,
    } = record ? JSON.parse(String(record.meta)) : {}
    const ocr =
      formatOf(path || '') === 'pdf' &&
      !restricted &&
      !recoverable &&
      !ocrPages?.length &&
      ((row.status === 'error' && !/加密|损坏|超[过限]|文件为空/.test(row.error)) ||
        (row.status === 'available' && !!emptyPages?.length))
    return {
      ...row,
      status: row.displayStatus,
      error:
        row.mediaMessage ||
        (['running', 'queued', 'paused'].includes(row.displayStatus) ? '' : explainOldWordError(row.error)),
      code: !!language(row.key),
      canOpen: !!path && canLaunch(path) && canOpen({ ...row, path }),
      ocr:
        (!row.mediaState && ocr) ||
        (row.status === 'error' &&
          !row.mediaState &&
          row.displayStatus !== 'blank' &&
          parserFor(formatOf(path || ''))?.kind === 'image'),
      level,
      pageCount,
      textPages,
      repairedChars,
      recoverable,
      visionPages: visionPages?.length,
      restricted,
      emptyPages: emptyPages?.length,
      ocrPages: ocrPages?.length,
    }
  })
  return { items, total, page, limit }
}

export function runFiles(db: SyncStore, l: string, x: Row) {
  const run = db.job(l, x.id)
  const { q, page, limit, offset } = selection(x)
  const kind = z.enum(['', 'changed', 'skipped', 'error', 'review']).default('').parse(x.kind)
  const legacy = run.diff?.detailsVersion !== 1
  if (legacy) {
    // Old runs contain at most 100 examples. Never fill in omissions using a
    // newer scan: filenames, filters and the disk itself might have changed.
    const entries: Row[] = (run.diff?.examples ?? []).filter(
      (r: Row) =>
        kind !== 'skipped' &&
        kind !== 'review' &&
        (kind !== 'error' || !!r.reason) &&
        [r.to, r.from, r.reason].some((v) => v?.toLowerCase().includes(q)),
    )
    const items = entries.slice(offset, offset + limit).map((row) => {
      const doc = db.one(
        'SELECT id,path,status FROM sync_docs WHERE sourceId=? AND key=?',
        run.sourceId,
        row.to,
      )
      return {
        ...row,
        reason: explainOldWordError(row.reason, true),
        docId: doc?.id,
        canOpen: !!doc && !!doc.path && canLaunch(doc.path) && canOpen(doc),
      }
    })
    return { items, total: entries.length, page, limit, legacy }
  }
  // Review stops the job before extraction. In such a run, the reason on a
  // changed file is an identity note, never an extraction error.
  const review = !!run.diff?.confirmation
  const explained = "f.kind<>'跳过' AND f.reason IS NOT NULL"
  const types = {
    changed: "f.kind<>'跳过'",
    skipped: "f.kind='跳过'",
    error: review ? '0' : explained + " AND f.reason NOT LIKE '图片已保存%'",
    review: review ? explained : '0',
    '': '1',
  }
  const where = `WHERE f.runId=? AND ${types[kind]} AND
  (instr(lower(f.filename),?) OR instr(lower(f.original),?) OR instr(lower(f.reason),?))`
  const params = [run.id, q, q, q]
  const total = db.one('SELECT count(*) n FROM sync_run_files f ' + where, ...params)!.n
  const rows = db.rows(
    `SELECT f.kind,f.filename AS "to",f.original AS "from",f.reason,f.docId,d.path,d.status
  FROM sync_run_files f LEFT JOIN sync_docs d ON d.sourceId=? AND d.id=f.docId
  ${where} ORDER BY f.ordinal LIMIT ? OFFSET ?`,
    run.sourceId,
    ...params,
    limit,
    offset,
  )
  return {
    items: rows.map(({ path, status, ...row }) => ({
      ...row,
      ...((review || row.reason?.startsWith('图片已保存')) && row.kind !== '跳过' && row.reason
        ? { note: row.reason, reason: undefined }
        : { reason: explainOldWordError(row.reason, true) }),
      code: !!language(row.to),
      canOpen: !!path && canLaunch(path) && canOpen({ path, status, key: row.to }),
    })),
    total,
    page,
    limit,
    legacy,
  }
}

export async function inspectLocal(db: SyncStore, env: Environment, l: string, x: Row, signal: AbortSignal) {
  const source = db.source(l, x.id)
  const run = db.job(l, x.runId)
  ensure(run.sourceId === source.id && source.config.kind === 'local', '只能核对本库的本地来源')
  const snapshot = await scan({ source, signal, preview: true, ...(await storage(env, l)) })
  ensure(db.source(l, x.id).revision === source.revision, '来源已更改，请重新核对')
  const errors = new Set(
    db
      .rows('SELECT key FROM ' + db.mediaDocs() + " WHERE sourceId=? AND displayStatus='error'", source.id)
      .map((r) => r.key),
  )
  return {
    matched: snapshot.rows.length,
    skipped: snapshot.skipped,
    skipReasons: skipReasons(snapshot),
    unchangedErrors: snapshot.rows.filter((r) => errors.has(r.key)).length,
    skippedItems: snapshot.skippedItems,
  }
}

const exec = promisify(execFile)
// Being able to extract an archive never authorizes launching active content.
export function canLaunch(file: string) {
  return (
    /\.(?:pdf|docx?|txt|mdx?|markdown|rst|csv|html?|png|jpe?g|webp)$/i.test(file) ||
    /^readme$/i.test(basename(file))
  )
}
export async function systemOpen(file: string, signal: AbortSignal) {
  ensure(canLaunch(file), '请在资料页核对原文，此格式不使用系统默认应用打开')
  const [command, ...args] =
    process.platform === 'darwin'
      ? ['/usr/bin/open', file]
      : process.platform === 'win32'
        ? [
            join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'rundll32.exe'),
            'url.dll,FileProtocolHandler',
            file,
          ]
        : ['/usr/bin/xdg-open', file]
  try {
    await exec(command, args, { signal, timeout: 15000, windowsHide: true, shell: false })
  } catch {
    throw new SyncFailure('系统无法打开文件，请检查文件权限和默认应用')
  }
}
// The UI sends only a library, source and stable document ID. Never launch a
// client-provided path, a directory, a link or a source script.
export async function checkedDocument(
  db: SyncStore,
  env: Environment,
  l: string,
  x: Row,
  signal: AbortSignal,
  candidate?: Row,
) {
  const source = db.source(l, x.id)
  const head = db.one('SELECT * FROM sync_docs WHERE sourceId=? AND id=?', source.id, x.docId)
  const doc = head && { ...head, ...candidate }
  if (!doc || !canOpen(doc)) throw new SyncFailure('文件已失联或移除，请重新同步')
  const paths = await storage(env, l)
  const file = doc.path
  const stat = await lstat(file, { bigint: true }).catch((error) => {
    if (error.code === 'ENOENT') throw new SyncFailure('原件已移走或存储离线，请检查来源并重新同步')
    throw error
  })
  ensure(stat.isFile() && (await realpath(file)) === file, '文件位置已改变，请重新同步')
  const config = source.config
  if (config.kind === 'local' && !config.keep) {
    const { canonical, isFile } = await checkedLocal(config.location, paths.privateRoots)
    ensure(
      canonical === source.proof &&
        accepts(config, doc.key) &&
        (isFile
          ? canonical === file && basename(file) === doc.key
          : join(canonical, doc.key) === file && !doc.key.split('/').includes('..')) &&
        doc.identity === stat.dev + ':' + stat.ino,
      '文件已移动、替换或不在来源内，请重新同步',
    )
  } else {
    const ext = extname(file)
    ensure(
      accepts({ ...config, include: '', exclude: '' }, 'document' + ext) &&
        /^[a-f0-9]{64}$/.test(doc.hash) &&
        file === join(paths.libraryDir, 'raw', 'originals', doc.hash + ext),
      '无法核实托管原件的位置',
    )
  }
  signal.throwIfAborted()
  ensure(
    db.source(l, source.id).revision === source.revision &&
      db.one(
        "SELECT 1 FROM sync_docs WHERE sourceId=? AND id=? AND revision=? AND path=? AND status IN ('available','error')",
        source.id,
        doc.id,
        doc.revision,
        head!.path,
      ),
    '来源已变化，请刷新列表',
  )
  return { file, doc, source, libraryDir: paths.libraryDir }
}
export async function openDocument(db: SyncStore, env: Environment, l: string, x: Row, signal: AbortSignal) {
  const { file } = await checkedDocument(db, env, l, x, signal)
  ensure(canLaunch(file), '此格式仅在资料页显示正文')
  await (env.openFile || systemOpen)(file, signal)
  return { ok: true }
}

// Recognition is opt-in per revision. A source scan may replace a file or
// update its identity while Vision is running. Revalidate before ingestion.
export async function recognizeDocument(
  db: SyncStore,
  env: Environment,
  l: string,
  x: Row,
  signal: AbortSignal,
) {
  ensure(x.confirmed === true, '请先确认在本机运行 OCR')
  const { file, doc, source, libraryDir } = await checkedDocument(db, env, l, x, signal)
  ensure(doc.revision === x.revision, '资料已更新，请刷新后重新选择')
  ensure(formatOf(file) === 'pdf', '仅支持 PDF 文件')
  ensure(
    !db.one("SELECT 1 FROM sync_runs WHERE sourceId=? AND status IN ('running','queued')", source.id),
    '来源同步中，请稍后重试',
  )
  const read = async () => {
    const stable = await readStable(file, 100 * 1024 * 1024, signal)
    ensure(stable.hash === doc.hash, '文件内容已变更，请先重新同步')
    return stable
  }
  const { bytes } = await read()
  const result = await extract(
    { key: doc.key, title: doc.title, location: doc.location, hash: doc.hash, format: 'pdf' },
    bytes,
    libraryDir,
    signal,
    { ocr: true },
  )
  ensure(result.ocrPages?.length, '该 PDF 已有可用文字层，请刷新后重试')
  const current = await checkedDocument(db, env, l, x, signal)
  ensure(
    current.file === file && current.doc.revision === doc.revision && current.libraryDir === libraryDir,
    '资料已经变化，请刷新后重新选择',
  )
  await read()
  signal.throwIfAborted()
  return db.tx(() => {
    const latest = db.source(l, source.id)
    ensure(
      latest.revision === source.revision && latest.lease === source.lease && env.hasLibrary(l),
      '来源已变化，请刷新后重试',
    )
    const revision = randomUUID()
    const updated = db.run(
      "UPDATE sync_docs SET status='available',revision=?,error='' WHERE sourceId=? AND id=? AND revision=?",
      revision,
      source.id,
      doc.id,
      doc.revision,
    )
    ensure(updated.changes === 1, '文档已发生变化，请刷新后重试')
    env.ingest({
      id: doc.id,
      sourceId: source.id,
      libraryId: l,
      title: doc.title,
      location: doc.location,
      revision,
      status: 'available',
      path: file,
      url: doc.url,
      ...result,
    })
    db.bump(l)
    return {
      ok: true,
      id: doc.id,
      revision,
      pages: result.ocrPages?.length,
      emptyPages: result.emptyPages?.length || 0,
    }
  })
}
