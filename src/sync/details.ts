import { execFile } from 'node:child_process'
import { lstat, realpath } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { accepts, checkedLocal, scan, skipReasons } from './files.ts'
import { ensure, SyncFailure } from './process.ts'
import { storage } from './storage.ts'
import type { Row, SyncStore } from './store.ts'
import type { Environment } from './types.ts'

const paging = z.object({
  query: z.string().trim().max(512).default(''),
  page: z.int().min(1).max(10000000).default(1),
  limit: z.int().min(1).max(100).default(20),
})
const canOpen = (doc: Row) => !!doc.path && ['available', 'error'].includes(doc.status)
function selection(x: Row) {
  const { query, page, limit } = paging.parse(x)
  return { q: query.toLowerCase(), page, limit, offset: (page - 1) * limit }
}

export function sourceFiles(db: SyncStore, l: string, x: Row) {
  const source = db.source(l, x.id)
  const { q, page, limit, offset } = selection(x)
  const status = z.enum(['', 'available', 'error', 'missing', 'deleted']).default('').parse(x.status)
  const from = `FROM sync_docs WHERE sourceId=? AND ${status ? 'status=?' : "status<>'deleted'"} AND
   (instr(lower(key),?) OR instr(lower(title),?) OR instr(lower(error),?))`
  const params = [source.id, ...(status ? [status] : []), q, q, q]
  const total = db.one('SELECT count(*) n ' + from, ...params)!.n
  const rows = db.rows(
    `SELECT id,key,title,status,error,path ${from}
   ORDER BY CASE status WHEN 'error' THEN 0 WHEN 'missing' THEN 1 ELSE 2 END,key LIMIT ? OFFSET ?`,
    ...params,
    limit,
    offset,
  )
  const items = rows.map(({ path, ...row }) => ({ ...row, canOpen: canOpen({ ...row, path }) }))
  return { items, total, page, limit }
}

export function runFiles(db: SyncStore, l: string, x: Row) {
  const run = db.job(l, x.id)
  const { q, page, limit, offset } = selection(x)
  const kind = z.enum(['', 'changed', 'skipped', 'error']).default('').parse(x.kind)
  const legacy = run.diff?.detailsVersion !== 1
  if (legacy) {
    // Old runs contain at most 100 examples. Never fill in omissions using a
    // newer scan: filenames, filters and the disk itself might have changed.
    const entries: Row[] = (run.diff?.examples ?? []).filter(
      (r: Row) =>
        kind !== 'skipped' &&
        (kind !== 'error' || !!r.reason) &&
        [r.to, r.from, r.reason].some((v) => v?.toLowerCase().includes(q)),
    )
    const items = entries.slice(offset, offset + limit).map((row) => {
      const doc = db.one(
        'SELECT id,path,status FROM sync_docs WHERE sourceId=? AND key=?',
        run.sourceId,
        row.to,
      )
      return { ...row, docId: doc?.id, canOpen: !!doc && canOpen(doc) }
    })
    return { items, total: entries.length, page, limit, legacy }
  }
  const types = {
    changed: "f.kind<>'跳过'",
    skipped: "f.kind='跳过'",
    error: "f.kind<>'跳过' AND f.reason IS NOT NULL",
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
    items: rows.map(({ path, status, ...row }) => ({ ...row, canOpen: canOpen({ path, status }) })),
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
    db.rows("SELECT key FROM sync_docs WHERE sourceId=? AND status='error'", source.id).map((r) => r.key),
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
async function systemOpen(file: string, signal: AbortSignal) {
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
export async function openDocument(db: SyncStore, env: Environment, l: string, x: Row, signal: AbortSignal) {
  const source = db.source(l, x.id)
  const doc = db.one(
    'SELECT id,key,path,status,hash,identity,revision FROM sync_docs WHERE sourceId=? AND id=?',
    source.id,
    x.docId,
  )
  if (!doc || !canOpen(doc)) throw new SyncFailure('文件已失联或移除，请重新同步')
  const paths = await storage(env, l)
  const file = doc.path
  const stat = await lstat(file, { bigint: true })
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
        file,
      ),
    '来源已变化，请刷新列表',
  )
  await (env.openFile || systemOpen)(file, signal)
  return { ok: true }
}
