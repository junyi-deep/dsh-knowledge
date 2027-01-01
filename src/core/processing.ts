import { modelTarget } from './model-access.ts'
import { candidate, promoteCandidate } from './candidates.ts'
import { createHash } from 'node:crypto'
import { preferences, saveChoice } from '../sync/preferences.ts'
import { coversVision } from '../shared/vision-consent.ts'
import { localRef } from '../search/managed.ts'
import { retrievalSettings } from './relevance.ts'
import { priority } from '../core/demand.ts'
import { limits, setLimits, reserve, uncertain } from './media-budget.ts'
import { join } from 'node:path'
import { z } from 'zod'
import { type Store, type Row, fail, uid, required, parse } from './store.ts'
import type { Catalog } from './catalog.ts'
import type { Item, Source } from '../sync/types.ts'
import type { createSync } from '../sync/index.ts'
import { readStable, formatOf } from '../sync/files.ts'
import { mediaLevel, scanMedia, renderMedia, isImage, type MediaQuality } from '../sync/media.ts'
import { recognizeMedia, ocrStatus } from '../sync/ocr.ts'
import { check } from './paths.ts'
import type { VisionInput } from './service.ts'

type Vision = (input: VisionInput, signal: AbortSignal) => Promise<string | undefined>
const configSchema = z.object({
  ocr: z.boolean().default(false),
  autoVision: z.boolean().default(false),
  vision: z.enum(['off', 'missing', 'figures']).default('off'),
  provider: z.string().trim().max(200).default(''),
  model: z.string().trim().max(256).default(''),
  daily: z.int().min(1).max(10000).nullable().default(null),
})
type Config = z.infer<typeof configSchema>
type Quality = MediaQuality & {
  visionPages?: number[]
  visionModel?: string
  visionModels?: Record<number, string>
  blankPages?: number[]
  recoverable?: boolean
}
type Part = { location: string; text: string }
const pageOf = (p: Part) => Number(p.location.match(/^(?:第 |图片 )(\d+)/)?.[1]) || 0
const mediaFile = (path: string) => formatOf(path) === 'pdf' || isImage(formatOf(path))
const unique = (pages: number[]) => [...new Set(pages)].sort((a, b) => a - b)
const label = (fmt: string, p: number) => (isImage(fmt) ? '图片 1' : '第 ' + p + ' 页')
function matches(rows: Row[], input: Row) {
  const term = String(input.query || '').toLowerCase()
  return rows.filter(
    (r) =>
      (!input.issue || r.level !== 'complete' || r.state === 'failed') &&
      (!term || r.title.toLowerCase().includes(term)),
  )
}

// Bind an explicit all-pages selection to exactly the versions the user saw.
// Progress alone may change without invalidating a task's identity.
function fingerprint(rows: Row[]) {
  const ids = rows.map((r) => JSON.stringify([r.id, r.revision, r.token])).sort()
  return createHash('sha256').update(JSON.stringify(ids)).digest('hex')
}
function selectedMedia(rows: Row[], selection: Row) {
  const changed = '所选资料或任务已更新，请重新选择。'
  if (selection.all) {
    const current = matches(rows, selection)
    check(current.length === selection.count && fingerprint(current) === selection.all, changed)
    return current
  }
  check(Array.isArray(selection.items) && selection.items.length > 0, '请先勾选资料。')
  const byId = new Map(rows.map((r) => [r.id, r]))
  const selected: Row[] = []
  for (const { id, revision, token } of selection.items) {
    const row = byId.get(id)
    if (!row || row.revision !== revision || row.token !== token) fail(changed)
    selected.push(row)
    byId.delete(id)
  }
  return selected
}

const currentSQL = "p.kind='doc' AND p.status IN ('available','error') AND p.path<>''"
// Batch and automatic processing share one deduplicated set. The broader
// policy also supports explicit single-page requests (e.g. vector diagrams).
function visionCandidates(q: Quality, cfg: Config, format: string) {
  if (cfg.vision === 'off') return []
  if (isImage(format)) return [1]
  return unique([
    ...q.emptyPages,
    ...(q.sparsePages || []),
    ...(cfg.vision === 'figures' ? q.imagePages || [] : []),
  ])
}
function parsedBy(q: Quality, cfg: Config, page: number) {
  return (
    q.visionPages?.includes(page) &&
    (q.visionModels?.[page] || q.visionModel) === cfg.provider + '/' + cfg.model
  )
}
function cleanAnalysis(output: string | undefined) {
  let result
  try {
    result = z
      .object({
        text: z.string().max(30000).default(''),
        description: z.string().max(20000).default(''),
        uncertain: z.string().max(3000).default(''),
      })
      .parse(
        JSON.parse(
          (output || '')
            .trim()
            .replace(/^\x60{3}(?:json)?\s*/i, '')
            .replace(/\s*\x60{3}$/, ''),
        ),
      )
  } catch {
    fail('模型没有返回有效的文字和图像说明，请重试或更换视觉模型')
  }
  const rows: Part[] = []
  for (const [field, location] of [
    ['text', '模型转写'],
    ['description', '视觉解析'],
    ['uncertain', '待核对'],
  ] as const) {
    const text = result[field].replaceAll('\0', ' ').trim()
    if (text) rows.push({ location, text })
  }
  if (!rows.some((r) => r.location !== '待核对')) fail('视觉模型未识别出可读内容')
  return rows
}

export class Processing {
  private s: Store
  private running = new Map<
    string,
    { id: string; ctrl: AbortController; source: string; lib: string; work: Promise<void> }
  >()
  private timer?: NodeJS.Timeout
  private clock?: NodeJS.Timeout
  private lastLibrary = ''
  private stopped = false
  private saving = false
  constructor(
    private catalog: Catalog,
    private sync: ReturnType<typeof createSync>,
    private vision: Vision,
  ) {
    const s = (this.s = catalog.s)
    const legacy = !s.one("SELECT 1 FROM sqlite_master WHERE name='kb_media_legacy'")
    s.db.exec(`
      CREATE TABLE IF NOT EXISTS kb_media_limits(l TEXT PRIMARY KEY,daily INTEGER,version INTEGER);
      CREATE TABLE IF NOT EXISTS kb_media_legacy(l TEXT,source TEXT,PRIMARY KEY(l,source));
      CREATE TABLE IF NOT EXISTS kb_media_model(id INTEGER PRIMARY KEY,provider TEXT,model TEXT);

      CREATE TABLE IF NOT EXISTS kb_media_policy(l TEXT,source TEXT,version INTEGER,config TEXT,PRIMARY KEY(l,source));
      CREATE TABLE IF NOT EXISTS kb_media_jobs(
        l TEXT,doc TEXT,rev TEXT,source TEXT,token TEXT UNIQUE,mode TEXT,state TEXT,config TEXT,version INTEGER,
        page INTEGER DEFAULT 0,total INTEGER DEFAULT 0,done INTEGER DEFAULT 0,errors INTEGER DEFAULT 0,
        message TEXT DEFAULT '',at INTEGER,PRIMARY KEY(l,doc));
      CREATE INDEX IF NOT EXISTS kb_media_source ON kb_media_jobs(source,doc,rev);
      CREATE INDEX IF NOT EXISTS kb_media_queue ON kb_media_jobs(state,at);
      CREATE TABLE IF NOT EXISTS kb_media_steps(
        token TEXT,kind TEXT,page INTEGER,body TEXT,error TEXT,PRIMARY KEY(token,kind,page));
      CREATE TABLE IF NOT EXISTS kb_media_usage(l TEXT,source TEXT,day TEXT,n INTEGER,PRIMARY KEY(l,source,day));
      CREATE TRIGGER IF NOT EXISTS media_drop AFTER DELETE ON kb_media_jobs
        BEGIN DELETE FROM kb_media_steps WHERE token=OLD.token; END;
      DROP TRIGGER IF EXISTS media_source_change;
      CREATE TRIGGER media_source_change AFTER UPDATE OF deleted ON sync_sources
        WHEN NEW.deleted=1 BEGIN
        DELETE FROM kb_media_policy WHERE l=NEW.libraryId AND source=NEW.id;
        DELETE FROM kb_media_jobs WHERE l=NEW.libraryId AND source=NEW.id; END;
      CREATE TRIGGER IF NOT EXISTS media_library_change AFTER UPDATE OF deleted ON kb_libraries WHEN NEW.deleted=1 BEGIN
        DELETE FROM kb_media_policy WHERE l=NEW.id;
        DELETE FROM kb_media_jobs WHERE l=NEW.id; END;
      UPDATE kb_media_jobs SET state='queued' WHERE state='running';
    `)
    if (legacy)
      s.db.exec(`INSERT OR IGNORE INTO kb_media_legacy SELECT id,'manual' FROM kb_libraries;
      INSERT OR IGNORE INTO kb_media_legacy SELECT libraryId,id FROM sync_sources`)
    if (!s.one("SELECT 1 FROM pragma_table_info('kb_media_jobs') WHERE name='retryAt'"))
      s.tx(() =>
        s.db.exec(`
      ALTER TABLE kb_media_jobs ADD COLUMN retryAt INTEGER DEFAULT 0;
      ALTER TABLE kb_media_jobs ADD COLUMN attempts INTEGER DEFAULT 0;
      ALTER TABLE kb_media_jobs ADD COLUMN reason TEXT DEFAULT '';
      CREATE INDEX IF NOT EXISTS kb_media_wait ON kb_media_jobs(retryAt) WHERE state='waiting';
    `),
      )
    s.run(
      "UPDATE kb_media_jobs SET state='failed',message=? WHERE state='queued' AND token IN (SELECT token FROM kb_media_steps WHERE error=?)",
      uncertain,
      uncertain,
    )
    catalog.media = this
  }
  start() {
    // Legacy PDFs receive only a local coverage audit. No old text, grants or
    // published references change without a repair request.
    const rows = this.s.all(`SELECT p.id,p.revision,p.libraryId,p.sourceId FROM kb_items p
      JOIN kb_libraries l ON l.id=p.libraryId AND l.deleted=0
      LEFT JOIN kb_extract e ON e.libraryId=p.libraryId AND e.id=p.id AND e.revision=p.revision
      LEFT JOIN kb_media_jobs j ON j.l=p.libraryId AND j.doc=p.id
      WHERE ${currentSQL} AND lower(p.path) LIKE '%.pdf' AND j.doc IS NULL AND coalesce(json_extract(e.meta,'$.parserVersion'),'')='' AND json_extract(e.meta,'$.pageCount') IS NULL
      AND (p.sourceId='manual' OR EXISTS (SELECT 1 FROM sync_sources a WHERE a.id=p.sourceId AND a.deleted=0 AND a.enabled=1))`)
    this.s.tx(() => {
      for (const row of rows) this.queue(row, 'audit')
    })
    this.clock = setInterval(() => {
      if (this.s.one("SELECT 1 FROM kb_media_jobs WHERE state='waiting' AND retryAt<=?", Date.now()))
        this.wake()
    }, 5000)
    this.clock.unref()
    this.wake()
  }
  scopeChanged(source: Source, previous: Source) {
    // A source authorization covers only its selected content. Keep the
    // model preference but ask again before sending newly included images.
    const scope = ({
      name,
      keep,
      codeSemantic,
      codeGraph,
      timeout,
      trustTextPath,
      ...rest
    }: Source['config']) => JSON.stringify(rest)
    if (scope(source.config) === scope(previous.config)) return
    const { id, libraryId } = source
    this.s.run(
      `UPDATE kb_media_policy SET config=json_set(config,'$.autoVision',json('false')),version=version+1
      WHERE l=? AND source=? AND json_extract(config,'$.vision')<>'off'`,
      libraryId,
      id,
    )
  }
  reconcile() {
    for (const job of this.running.values())
      if (
        !this.s.one(
          `SELECT 1 FROM kb_media_jobs j
      JOIN kb_items p ON (p.libraryId,p.id,p.revision)=(j.l,j.doc,j.rev)
      WHERE j.token=? AND ${currentSQL} AND (j.source='manual' OR EXISTS(SELECT 1 FROM sync_sources WHERE id=j.source AND enabled=1 AND deleted=0))`,
          job.id,
        )
      ) {
        job.ctrl.abort()
        this.s.run("UPDATE kb_media_jobs SET state='queued' WHERE token=? AND state='running'", job.id)
      }
    this.wake()
  }
  private policy(l: string, source: string) {
    const row = this.s.one('SELECT * FROM kb_media_policy WHERE l=? AND source=?', l, source)
    const config = configSchema.parse(parse(row?.config, {}))
    if (!row) {
      config.ocr = !this.s.one('SELECT 1 FROM kb_media_legacy WHERE l=? AND source=?', l, source)
      const last = this.s.one('SELECT provider,model FROM kb_media_model WHERE id=1')
      if (last) Object.assign(config, last)
    }
    let visionHeld = false
    if (source !== 'manual') {
      const src = this.s.one('SELECT kind FROM sync_sources WHERE libraryId=? AND id=?', l, source)
      if (src) {
        const ocr = preferences(this.s, l, src.kind, source).effective.ocr
        visionHeld = config.autoVision && config.ocr && !ocr
        if (visionHeld) config.autoVision = false
        config.ocr = ocr
      }
    }
    return { version: row?.version || 0, config, visionHeld }
  }
  private quality(l: string, id: string, rev: string): Quality | undefined {
    const next = candidate(this.s, l, id)
    if (next?.pendingImage) return next.quality
    return parse(
      this.s.one('SELECT meta FROM kb_extract WHERE libraryId=? AND id=? AND revision=?', l, id, rev)?.meta,
      undefined,
    )
  }
  private queue(row: Row, mode: string, page = 0) {
    const { libraryId: l, id, revision, sourceId: source } = row
    const { config, version } = this.policy(l, source)
    const old = this.s.one('SELECT * FROM kb_media_jobs WHERE l=? AND doc=?', l, id)
    if (
      old &&
      old.rev === revision &&
      old.mode === mode &&
      old.page === page &&
      old.version === version &&
      ['running', 'queued', 'paused'].includes(old.state)
    )
      return false
    if (
      old &&
      old.rev === revision &&
      old.mode === mode &&
      old.page === page &&
      old.version === version &&
      old.state === 'failed'
    ) {
      this.resumeFailed(old.token)
      return true
    }
    this.abort(old?.token)
    this.s.run('DELETE FROM kb_media_jobs WHERE l=? AND doc=?', l, id)
    this.s.run(
      `INSERT INTO kb_media_jobs(l,doc,rev,source,token,mode,state,config,version,page,at)
      VALUES(?,?,?,?,?,?,'queued',?,?,?,?)`,
      l,
      id,
      revision,
      source,
      uid(),
      mode,
      JSON.stringify(config),
      version,
      page,
      Date.now(),
    )
    this.wake()
    return true
  }
  private abort(token: string) {
    for (const job of this.running.values()) if (job.id === token) job.ctrl.abort()
  }
  private resumeFailed(token: string) {
    if (this.s.one('SELECT 1 FROM kb_media_steps WHERE token=? AND error=?', token, uncertain)) return
    // Blank OCR pages are normally valid. If there was no readable text at all,
    // retry those pages without repeating any successful recognition.
    this.s.run(
      "DELETE FROM kb_media_steps WHERE token=? AND kind='ocr' AND body='[]' AND error='' AND NOT EXISTS (SELECT 1 FROM kb_media_steps WHERE token=? AND (body<>'[]' OR error<>''))",
      token,
      token,
    )
    this.s.run(
      "UPDATE kb_media_jobs SET state='queued',attempts=0,message='' WHERE token=? AND state='failed'",
      token,
    )
    this.wake()
  }
  retrySource(l: string, source: string) {
    let count = 0
    for (const row of this.list(l, source, '')) {
      if (row.state === 'failed' && row.status === 'error') {
        if (this.s.one('SELECT 1 FROM kb_media_steps WHERE token=? AND error=?', row.token, uncertain))
          continue
        this.resumeFailed(row.token)
        count++
      } else if (
        !row.state &&
        row.status === 'error' &&
        !row.error?.startsWith('图片已识别') &&
        isImage(formatOf(row.path)) &&
        this.queue(row, 'ocr')
      )
        count++
    }
    return count
  }
  record(item: Item) {
    if (this.saving) return
    const old = this.s.one(
      'SELECT token,state FROM kb_media_jobs WHERE l=? AND doc=?',
      item.libraryId,
      item.id,
    )
    if (old) this.abort(old.token)
    this.s.run('DELETE FROM kb_media_jobs WHERE l=? AND doc=?', item.libraryId, item.id)
    if (!item.path || !mediaFile(item.path) || !item.quality || item.quality.restricted) return
    const { config } = this.policy(item.libraryId, item.sourceId)
    const mode = item.requestOCR && !config.ocr ? 'ocr' : 'auto'
    if (this.plan(item.quality, config, mode, 0, formatOf(item.path)).length) {
      this.queue(item, mode)
      if (old?.state === 'paused')
        this.s.run(
          "UPDATE kb_media_jobs SET state='paused',message='手动暂停' WHERE l=? AND doc=?",
          item.libraryId,
          item.id,
        )
    }
  }
  private plan(q: Quality, cfg: Config, mode: string, page: number, format: string) {
    const todo: { kind: 'ocr' | 'vision'; page: number }[] = []
    const missing = unique([...q.emptyPages, ...(q.sparsePages || [])])
    if (mode === 'ocr' || (mode === 'auto' && cfg.ocr)) {
      const seen = new Set([...(q.ocrPages || []), ...(mode === 'auto' ? q.blankPages || [] : [])])
      for (const n of page ? [page] : missing) if (!seen.has(n) || page) todo.push({ kind: 'ocr', page: n })
    }
    if (mode === 'vision' || (mode === 'auto' && cfg.autoVision && cfg.vision !== 'off')) {
      if (page && parsedBy(q, cfg, page)) return todo
      const allowed = visionCandidates(q, cfg, format)
      if (page && cfg.vision !== 'figures')
        check(allowed.includes(page), '授权范围不包含该页，请先更改图片解析范围')
      const candidates = page ? [page] : allowed
      for (const n of candidates) if (!parsedBy(q, cfg, n)) todo.push({ kind: 'vision', page: n })
    }
    return todo
  }
  private async file(row: Row, signal: AbortSignal) {
    const { libraryId: l, id, sourceId: source } = row
    this.s.paths.require('library', l)
    if (source === 'manual') {
      const m = this.s.one('SELECT hash,format FROM kb_imports WHERE libraryId=? AND id=?', l, id)
      check(
        m && /^[a-f0-9]{64}$/.test(m.hash) && (isImage(m.format) || m.format === 'pdf'),
        '没有可核实的图片或 PDF 原件',
      )
      const file = this.s.paths.file(join('libraries', l, 'raw', 'originals', m.hash + '.' + m.format))
      return { file, hash: m.hash }
    }
    const { file, doc } = await this.sync.checkedFile(l, { id: source, docId: id }, signal, row.pending)
    check(doc.revision === row.revision, '资料已更新，请刷新')
    return { file, hash: doc.hash }
  }
  private async read(row: Row, signal: AbortSignal) {
    check(row.kind === 'doc' && mediaFile(row.path), '只支持图片和 PDF 原件')
    const file = await this.file(row, signal)
    const stable = await readStable(file.file, 100 * 1024 * 1024, signal)
    signal.throwIfAborted()
    check(
      file.hash === stable.hash && this.s.row(row.libraryId, row.id).revision === row.revision,
      '原件已变更，请重新同步',
    )
    return stable.bytes
  }
  private validate(j: Row, signal: AbortSignal, savingStep = false) {
    signal.throwIfAborted()
    check(
      this.s.one(
        `SELECT 1 FROM kb_media_jobs j JOIN kb_items p ON p.id=j.doc AND p.libraryId=j.l AND p.revision=j.rev
      WHERE token=? AND state='running' AND (j.source='manual' OR EXISTS (SELECT 1 FROM sync_sources WHERE id=j.source AND enabled=1 AND deleted=0)) AND ${currentSQL}`,
        j.token,
      ),
      '任务或资料已变化',
    )
    if (
      !savingStep &&
      j.source !== 'manual' &&
      this.s.one(
        "SELECT 1 FROM sync_runs WHERE sourceId=? AND (status='running' OR (status='queued' AND readyAt<=?))",
        j.source,
        Date.now(),
      )
    ) {
      this.s.run("UPDATE kb_media_jobs SET state='queued' WHERE token=?", j.token)
      fail('等待来源同步完成')
    }
  }
  private async process(j: Row, signal: AbortSignal) {
    const s = this.s,
      l = j.l,
      id = j.doc
    this.validate(j, signal)
    check(!s.one('SELECT 1 FROM kb_media_steps WHERE token=? AND error=?', j.token, uncertain), uncertain)
    const head = s.row(l, id)
    const next = candidate(s, l, id)
    check(!next || next.pendingImage, '新版尚未通过文件校验')
    const row: Row = next ? { ...head, path: next.path, pending: next } : head
    const format = formatOf(row.path)
    const bytes = await this.read(row, signal)
    this.validate(j, signal)
    const previous = this.quality(l, id, j.rev)
    const cfg = configSchema.parse(JSON.parse(j.config))
    let parts: Part[] = next ? [] : (s.version(l, id, j.rev).segments as Part[])
    let q: Quality
    if (
      !previous?.pageCount ||
      j.mode === 'audit' ||
      j.mode === 'repair' ||
      previous.recoverable ||
      (previous.audit && j.mode === 'vision')
    ) {
      const scanned = await scanMedia(bytes, format, signal, {
        audit: j.mode === 'audit' || j.mode === 'repair',
      })
      this.validate(j, signal)
      q = scanned.quality
      if (q.restricted && j.mode !== 'audit') fail('PDF 限制复制，请换用有权提取的版本')
      if (j.mode === 'audit') {
        if (previous?.pageCount) q = { ...q, ...previous }
        q.recoverable = !!(!q.restricted && scanned.text && row.status === 'error' && q.level !== 'sparse')
        const ocr = previous?.ocrPages || []
        if (ocr.length && !previous?.pageCount) {
          q.ocrPages = ocr
          q.emptyPages = q.emptyPages.filter((p) => !ocr.includes(p))
          q.textPages = q.pageCount - q.emptyPages.length
          q.level = mediaLevel(q)
        }
        s.tx(() => {
          s.run('INSERT OR REPLACE INTO kb_extract VALUES(?,?,?,?)', l, id, j.rev, JSON.stringify(q))
          s.run(
            "UPDATE kb_media_jobs SET state='done',message=? WHERE token=?",
            q.recoverable ? '有可恢复的正文' : '已检查',
            j.token,
          )
          s.touch(l, 'media.audit', id)
        })
        return
      }
      if (!parts.length || row.status === 'error') parts = scanned.segments
      else if (previous?.pageCount)
        q = { ...previous, imagePages: q.imagePages, sparsePages: q.sparsePages, audit: q.audit }
    } else q = previous
    check(!q.restricted, 'PDF 限制复制，请换用有权提取的版本')
    check(j.page <= q.pageCount, '超出文件页数')
    const tasks = this.plan(q, cfg, j.mode, j.page, format)
    const done = new Set(
      s
        .all("SELECT kind,page FROM kb_media_steps WHERE token=? AND error=''", j.token)
        .map((r) => (r.kind === 'skip' ? 'vision' : r.kind) + r.page),
    )
    const todo = tasks.filter((p) => !done.has(p.kind + p.page))
    s.run(
      "UPDATE kb_media_jobs SET total=?,done=?,errors=0,message='' WHERE token=?",
      tasks.length,
      done.size,
      j.token,
    )
    const save = (kind: string, page: number, data: Part[], err = '') => {
      // Retain an in-flight result even when a sync started while we waited.
      // Recheck the source before the next step and before publishing.
      this.validate(j, signal, true)
      s.run(
        'INSERT OR REPLACE INTO kb_media_steps VALUES(?,?,?,?,?)',
        j.token,
        kind,
        page,
        JSON.stringify(data),
        err,
      )
      s.run(
        "UPDATE kb_media_jobs SET done=done+?,errors=errors+?,message=CASE WHEN ?='' THEN message ELSE ? END WHERE token=?",
        +!err,
        +!!err,
        err,
        err,
        j.token,
      )
    }
    const ocr = todo.filter((t) => t.kind === 'ocr').map((t) => t.page)
    if (ocr.length) {
      const info = await ocrStatus(signal)
      if (!info.available) {
        s.run(
          "UPDATE kb_media_jobs SET state='waiting',message='自动等待本机文字识别可用',reason='ocr',retryAt=? WHERE token=? AND state='running'",
          Date.now() + 60000,
          j.token,
        )
        return
      }
      const batch = async (pages: number[]): Promise<void> => {
        this.validate(j, signal)
        let saved = 0
        try {
          await recognizeMedia(bytes, format, pages, signal, (page, value) => {
            const text = value.replaceAll('\0', ' ').trim()
            s.tx(() => save('ocr', page, text ? [{ location: '文字识别', text }] : []))
            saved++
          })
        } catch (e) {
          this.validate(j, signal)
          const remaining = pages.slice(saved)
          if (!remaining.length) return
          if (remaining.length > 1) {
            const split = Math.floor(remaining.length / 2)
            await batch(remaining.slice(0, split))
            return batch(remaining.slice(split))
          }
          return save('ocr', remaining[0], [], '第 ' + remaining[0] + ' 页识别失败，请重试')
        }
      }
      for (let k = 0; k < ocr.length; k += 4) {
        await batch(ocr.slice(k, k + 4))
        if (
          k + 4 < ocr.length &&
          s.one(
            `SELECT 1 FROM kb_media_jobs k WHERE state='queued' AND (l<>? OR ${priority('k.l', 'k.source', 'k.doc')}>0)`,
            j.l,
          )
        ) {
          s.run(
            "UPDATE kb_media_jobs SET state='queued',at=? WHERE token=? AND state='running'",
            Date.now(),
            j.token,
          )
          return
        }
      }
    }
    let quota: ReturnType<typeof reserve> = null
    for (const task of todo) {
      if (task.kind !== 'vision') continue
      if (
        j.mode === 'auto' &&
        cfg.vision === 'missing' &&
        s.one(
          "SELECT 1 FROM kb_media_steps WHERE token=? AND kind='ocr' AND page=? AND body<>'[]'",
          j.token,
          task.page,
        )
      ) {
        s.run('UPDATE kb_media_jobs SET total=total-1 WHERE token=?', j.token)
        continue
      }
      this.validate(j, signal)
      check(cfg.vision !== 'off' && cfg.model && cfg.provider, '请先选择并授权可接收图片的模型')
      const img = await renderMedia(bytes, format, task.page, signal)
      this.validate(j, signal)
      const day = new Date().toISOString().slice(0, 10)
      const live = this.policy(l, j.source)
      const request = { ...cfg, autoVision: j.mode === 'auto' }
      check(
        coversVision(live.config, request) &&
          s.one('SELECT 1 FROM kb_media_jobs WHERE token=? AND version=?', j.token, live.version),
        '图片授权已变化，请核对处理范围',
      )
      quota = reserve(s, j, task.page, live.config.daily)
      if (quota) break
      let received = false
      try {
        const text = await this.vision({ data: img.data, provider: cfg.provider, model: cfg.model }, signal)
        received = true
        save('vision', task.page, cleanAnalysis(text))
      } catch (e) {
        signal.throwIfAborted()
        if (!received && e instanceof Error && e.message === 'VISION_UNAVAILABLE') {
          // The host rejected the request before opening a model stream.
          s.tx(() => {
            s.run("DELETE FROM kb_media_steps WHERE token=? AND kind='vision' AND page=?", j.token, task.page)
            s.run(
              'UPDATE kb_media_usage SET n=max(0,n-1) WHERE l=? AND source=? AND day=?',
              j.l,
              j.source,
              day,
            )
            s.run(
              "UPDATE kb_media_jobs SET state='waiting',reason='model',retryAt=?,message='自动等待所选视觉模型可用' WHERE token=?",
              Date.now() + 60000,
              j.token,
            )
          })
          return
        }
        save('vision', task.page, [], received && e instanceof Error ? e.message : uncertain)
        break
      }
    }
    this.validate(j, signal)
    const errors = s.all(
      "SELECT page,error FROM kb_media_steps WHERE token=? AND error<>'' ORDER BY page",
      j.token,
    )
    const issue = errors.length
      ? (errors.find((e) => e.error === uncertain) || errors[0]).error +
        ' · 待重试页 ' +
        errors
          .slice(0, 8)
          .map((r) => r.page)
          .join('、')
      : ''
    const waitForQuota = () => {
      if (quota)
        s.run(
          "UPDATE kb_media_jobs SET state='waiting',reason='quota',retryAt=?,message=? WHERE token=?",
          quota.retryAt,
          quota.message,
          j.token,
        )
    }
    if (
      (quota || issue) &&
      !s.one("SELECT 1 FROM kb_media_steps WHERE token=? AND error='' AND body<>'[]'", j.token)
    ) {
      if (issue) fail(issue)
      return waitForQuota()
    }
    // A stable hash and the same origin/revision must still hold after long-running model/OCR work.
    await this.read(row, signal)
    this.validate(j, signal)
    const steps = s.all(
      "SELECT kind,page,body FROM kb_media_steps WHERE token=? AND error='' AND kind<>'skip' ORDER BY page,kind",
      j.token,
    )
    const skipped =
      s.one("SELECT count(*) n FROM kb_media_steps WHERE token=? AND kind='skip'", j.token)?.n || 0
    if (skipped && !steps.some((step) => step.body !== '[]')) {
      s.run(
        "UPDATE kb_media_jobs SET state='done',message=? WHERE token=?",
        '已跳过 ' + skipped + ' 页，保留已有结果',
        j.token,
      )
      return
    }
    const ocrPages = new Set(q.ocrPages),
      empty = new Set(q.emptyPages),
      blanks = new Set(q.blankPages),
      visionPages = new Set(q.visionPages)
    const replace = new Set<string>(),
      newParts: Part[] = []
    for (const step of steps) {
      const n = step.page
      const items: Part[] = JSON.parse(step.body)
      if (step.kind === 'ocr') {
        if (!items.length) {
          blanks.add(n)
          continue
        }
        ocrPages.add(n)
        blanks.delete(n)
        empty.delete(n)
      } else {
        visionPages.add(n)
        q.visionModels ??= {}
        q.visionModels[n] = cfg.provider + '/' + cfg.model
        q.visionModel = [...new Set(Object.values(q.visionModels))].join('、')
        if (items.some((a) => a.location === '模型转写')) empty.delete(n)
      }
      replace.add(step.kind + n)
      for (const p of items) newParts.push({ location: label(format, n) + ' · ' + p.location, text: p.text })
    }
    parts = parts.filter(
      (p) =>
        !(
          (/· 文字识别$/.test(p.location) && replace.has('ocr' + pageOf(p))) ||
          (/· (模型转写|视觉解析|待核对)$/.test(p.location) && replace.has('vision' + pageOf(p)))
        ),
    )
    parts.push(...newParts)
    parts.sort((a, b) => pageOf(a) - pageOf(b))
    const text = parts.map((p) => p.text).join('\n\n')
    if (!text.trim() && isImage(format) && blanks.has(1)) {
      if (next) fail('新版未识别出文字，已保留上次有效版本')
      const message = '图片已识别，未检测到文字。图标或插图可按需授权视觉模型解析。'
      s.tx(() => {
        s.run('UPDATE kb_items SET error=? WHERE libraryId=? AND id=? AND revision=?', message, l, id, j.rev)
        if (j.source !== 'manual') {
          s.run(
            'UPDATE sync_docs SET error=? WHERE sourceId=? AND id=? AND revision=?',
            message,
            j.source,
            id,
            j.rev,
          )
          this.sync.bump(l)
        }
        s.run(
          'INSERT OR REPLACE INTO kb_extract VALUES(?,?,?,?)',
          l,
          id,
          j.rev,
          JSON.stringify({ ...q, blankPages: [1] }),
        )
        s.run("UPDATE kb_media_jobs SET state='done',message=? WHERE token=?", message, j.token)
        s.run('DELETE FROM kb_media_steps WHERE token=?', j.token)
        s.touch(l, 'media.blank', id)
      })
      return
    }
    check(text.trim(), '未识别出正文，请检查原件或选用视觉模型')
    check(text.length <= 4000000, '正文超过 400 万字符，请拆分文件')
    q = {
      ...q,
      blankPages: unique([...blanks]),
      recoverable: false,
      ocrPages: unique([...ocrPages]),
      visionPages: unique([...visionPages]),
      textPages: q.pageCount - empty.size,
      emptyPages: unique([...empty]),
      charCount: text.length,
      level:
        empty.size === 0
          ? 'complete'
          : empty.size >= 0.9 * q.pageCount
            ? visionPages.size
              ? 'partial'
              : 'sparse'
            : 'partial',
    }
    q.sparsePages = (q.sparsePages || []).filter((p) => !ocrPages.has(p) && !visionPages.has(p))
    q.level = mediaLevel(q)
    if ((q.level === 'missing' && visionPages.size) || issue || quota) q.level = 'partial'
    const changed =
      !!next || row.status !== 'available' || s.version(l, id, j.rev).text !== text || newParts.length > 0
    const revision = changed ? uid() : j.rev
    this.saving = true
    try {
      s.tx(() => {
        if (changed) {
          const promoted = next ? promoteCandidate(s, head, revision, next) : undefined
          if (promoted) this.sync.bump(l)
          else if (j.source !== 'manual') {
            check(
              s.run(
                "UPDATE sync_docs SET status='available',revision=?,error='' WHERE id=? AND sourceId=? AND revision=?",
                revision,
                id,
                j.source,
                j.rev,
              ).changes === 1,
              '同步记录已变化',
            )
            this.sync.bump(l)
          }
          this.catalog.ingest({
            libraryId: l,
            sourceId: j.source,
            id,
            title: row.title,
            location: row.location,
            path: row.path,
            url: row.url,
            ...promoted,
            revision,
            text,
            segments: parts,
            status: 'available',
            quality: q,
            ocrPages: q.ocrPages,
            emptyPages: q.emptyPages,
          })
        } else s.run('INSERT OR REPLACE INTO kb_extract VALUES(?,?,?,?)', l, id, revision, JSON.stringify(q))
        s.run(
          "UPDATE kb_media_jobs SET state='done',message=?,rev=? WHERE token=?",
          skipped
            ? '已跳过 ' + skipped + ' 页'
            : blanks.size
              ? blanks.size + ' 页未识别出文字，请核对空白页或插图'
              : '已完成',
          revision,
          j.token,
        )
        // A quota wait or a later failure must not make a skipped page billable again.
        s.run("DELETE FROM kb_media_steps WHERE token=? AND error='' AND kind<>'skip'", j.token)
        waitForQuota()
        if (issue) {
          const retry = errors.every((e) => /页识别失败/.test(e.error)) && j.attempts < 3
          s.run(
            "UPDATE kb_media_jobs SET state=?,message=?,reason='partial',attempts=attempts+1,retryAt=? WHERE token=?",
            retry ? 'waiting' : 'failed',
            '部分可用 · ' + issue,
            Date.now() + 2000 * 2 ** Math.min(3, j.attempts),
            j.token,
          )
        }
        s.touch(l, 'media.' + j.mode, id)
      })
    } finally {
      this.saving = false
    }
  }
  private wake() {
    if (this.timer || this.running.size === 2 || this.stopped) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      if (this.stopped) return
      this.s.run(
        "UPDATE kb_media_jobs SET state='queued',reason='' WHERE state='waiting' AND retryAt<=?",
        Date.now(),
      )
      // At most one image and one PDF. Both lanes share transactional quota
      // checks and revision guards, but a long book cannot starve screenshots.
      for (const lane of ['image', 'pdf']) {
        if (this.running.has(lane)) continue
        const row = this.s.one(
          `SELECT j.* FROM kb_media_jobs j JOIN kb_items p ON p.libraryId=j.l AND p.id=j.doc AND p.revision=j.rev
        WHERE j.state='queued' AND (lower(p.path) LIKE '%.pdf')=? AND ${currentSQL}
        AND (j.source='manual' OR EXISTS (SELECT 1 FROM sync_sources WHERE id=j.source AND enabled=1 AND deleted=0))
        AND NOT EXISTS(SELECT 1 FROM sync_runs r WHERE r.sourceId=j.source AND (r.status='running' OR (r.status='queued' AND r.readyAt<=unixepoch()*1000+999)))
        ORDER BY (j.at<?) DESC,${priority('j.l', 'j.source', 'j.doc')} DESC,(j.l=?),(p.status='error') DESC,(j.mode='audit'),j.at,j.rowid LIMIT 1`,
          Number(lane === 'pdf'),
          Date.now() - 60000,
          this.lastLibrary,
        )
        if (!row) continue
        this.lastLibrary = row.l
        const ctrl = new AbortController()
        this.s.run("UPDATE kb_media_jobs SET state='running' WHERE token=?", row.token)
        const work = this.process(row, ctrl.signal)
          .catch((e) => {
            if (this.stopped || ctrl.signal.aborted) return
            const message = String(e?.message || '处理失败').slice(0, 300)
            const offline =
              ['ENOENT', 'EACCES', 'ENOSPC', 'EDQUOT'].includes(e?.code) ||
              /目录不可用|空间不足|设备失联/.test(message)
            const retry = offline || (row.attempts < 3 && /超时|写入或移动|页识别失败/.test(message))
            const delay = row.attempts < 3 ? 2000 * 2 ** row.attempts : 60000
            this.s.run(
              "UPDATE kb_media_jobs SET state=?,reason=?,message=?,attempts=attempts+1,retryAt=? WHERE token=? AND state='running'",
              retry ? 'waiting' : 'failed',
              retry ? 'transient' : '',
              offline ? '自动等待原件或存储恢复' : message,
              Date.now() + Math.trunc(delay * (1 + Math.random() / 3)),
              row.token,
            )
          })
          .finally(() => {
            this.running.delete(lane)
            this.wake()
          })
        this.running.set(lane, { id: row.token, ctrl, lib: row.l, source: row.source, work })
      }
      if (
        this.s.one(
          "SELECT 1 FROM kb_media_jobs j JOIN sync_runs r ON r.sourceId=j.source WHERE j.state='queued' AND (r.status='running' OR (r.status='queued' AND r.readyAt<=unixepoch()*1000+999))",
        )
      )
        this.timer = setTimeout(() => {
          this.timer = undefined
          this.wake()
        }, 1000)
    }, 70)
  }
  busy() {
    return this.running.size > 0
  }
  async stop() {
    this.stopped = true
    clearTimeout(this.timer)
    clearInterval(this.clock)
    const active = [...this.running.values()]
    for (const job of active) job.ctrl.abort()
    await Promise.all(active.map((job) => job.work))
  }
  private list(l: string, source: string, id: string): Row[] {
    const rows = this.s.all(
      `SELECT p.id,p.libraryId,p.revision,p.sourceId,p.title,p.status,p.path,p.error,coalesce(json_extract(a.info,'$.quality'),e.meta) meta,
       j.mode,j.token,j.state,j.done,j.total,j.errors,j.message,
       (SELECT page FROM kb_media_steps WHERE token=j.token AND error=? LIMIT 1) uncertainPage
       FROM kb_items p
       LEFT JOIN kb_candidates a ON a.libraryId=p.libraryId AND a.id=p.id
       LEFT JOIN kb_extract e ON e.libraryId=p.libraryId AND e.id=p.id AND e.revision=p.revision
       LEFT JOIN kb_media_jobs j ON j.l=p.libraryId AND j.doc=p.id AND j.rev=p.revision
       WHERE p.libraryId=? AND p.sourceId=? AND ${currentSQL} AND (?='' OR p.id=?)
       ORDER BY CASE j.state WHEN 'running' THEN 0 WHEN 'failed' THEN 1 WHEN 'paused' THEN 2 WHEN 'queued' THEN 3 ELSE 4 END, p.status DESC,p.title`,
      uncertain,
      l,
      source,
      id,
      id,
    )
    return rows
      .filter((r) => mediaFile(r.path))
      .map((r) => {
        const q = parse<Quality | undefined>(r.meta, undefined)
        delete r.meta
        return {
          ...r,
          image: isImage(formatOf(r.path)),
          level: q?.recoverable ? 'repair' : q?.level || 'unknown',
          restricted: q?.restricted,
          chars: q?.charCount,
          pages: q?.pageCount,
          textPages: q?.textPages,
          images: q?.imagePages?.length,
          missing: q?.emptyPages?.length,
          ocr: q?.ocrPages?.length,
          vision: q?.visionPages?.length,
          repaired: q?.repairedChars,
        }
      })
  }
  async call(op: string, i: Row, signal: AbortSignal) {
    if (op === 'media.total') {
      const s = this.s
      const l = i.libraryId ? required(i.libraryId) : ''
      const library = l ? s.lib(l) : undefined
      const endpoint =
        l && s.one('SELECT credentialRef FROM kb_xerj WHERE libraryId=? AND enabled=1 AND includeRaw=1', l)
      const sources = s
        .all(
          `SELECT m.l, m.source, a.name, a.enabled FROM kb_media_policy m
         LEFT JOIN sync_sources a ON a.libraryId=m.l AND a.id=m.source AND a.deleted=0
         WHERE m.l=? AND (m.source='manual' OR a.id IS NOT NULL)
           AND json_extract(m.config,'$.vision')<>'off'
         ORDER BY a.name, m.source`,
          l,
        )
        .map(({ source, name, enabled }) => {
          const { config } = this.policy(l, source)
          return { source, name: name || '手动资料', enabled: source === 'manual' || !!enabled, ...config }
        })
      const waiting = s.one(
        `SELECT count(*) n, sum(l=?) own FROM kb_media_jobs
         WHERE state='waiting' AND reason='quota'`,
        l,
      )
      return {
        limits: limits(s, l),
        waiting: waiting?.n || 0,
        own: waiting?.own || 0,
        sources,
        answer: !!library?.model,
        answerTarget: l && modelTarget(s, l, 'answer'),
        rerankTarget: l && modelTarget(s, l, 'rerank'),
        retrieval: l ? retrievalSettings(s, l).settings : undefined,
        index: !endpoint
          ? '未开启'
          : endpoint.credentialRef === localRef
            ? '仅本机'
            : '外部服务可接收本库文档正文',
      }
    }
    if (op === 'media.setTotal') {
      setLimits(this.s, '', { version: i.version, total: i.total, library: null })
      this.wake()
      return { limits: limits(this.s, '') }
    }
    const s = this.s,
      l = required(i.libraryId)
    s.lib(l)
    const id = i.docId ? required(i.docId, 512) : ''
    const doc = id ? s.row(l, id) : undefined
    const source = required(i.sourceId || doc?.sourceId)
    if (doc) check(doc.sourceId === source && doc.kind === 'doc', '资料不属于当前来源')
    if (source !== 'manual') {
      const origin = s.one(
        'SELECT enabled FROM sync_sources WHERE id=? AND libraryId=? AND deleted=0',
        source,
        l,
      )
      check(origin, '知识源已移除')
      if (!['media.status', 'media.preview'].includes(op)) check(origin.enabled, '知识源已停用')
    }
    if (op === 'media.preview') {
      check(doc && doc.revision === i.revision, '证据版本已变化，请查看原版本摘录')
      check(Number.isInteger(i.page) && i.page >= 1, '页码无效')
      const bytes = await this.read(doc, signal)
      const result = await renderMedia(bytes, formatOf(doc.path), i.page, signal)
      check(s.row(l, id).revision === i.revision, '原件已更新，请刷新')
      return result
    }
    const current = this.policy(l, source)
    if (op === 'media.policy') return current
    if (op === 'media.limits') {
      const result = setLimits(s, l, i)
      this.wake()
      return result
    }
    if (op === 'media.status') {
      const rows = this.list(l, source, id)
      const count = (fn: (r: Row) => boolean) => rows.filter(fn).length
      const sum = (key: string) => rows.reduce((n, r) => n + (r[key] || 0), 0)
      const totals = s.one(
        `SELECT count(*) AS docs,sum(p.status='available') AS readable,
        sum(EXISTS(SELECT 1 FROM kb_dirty k WHERE p.id=k.id AND k.libraryId=p.libraryId)) AS pendingIndex
        FROM kb_items p WHERE p.libraryId=? AND p.sourceId=? AND p.kind='doc' AND p.status<>'deleted'`,
        l,
        source,
      )
      const graph = this.catalog.map?.call('concept.progress', { libraryId: l, sourceId: source })
      const index = s.one('SELECT enabled,includeRaw,error FROM kb_xerj WHERE libraryId=?', l)
      const filtered = matches(rows, i)
      const offset = Math.max(0, Math.trunc(Number(i.offset) || 0))
      return {
        ...current,
        limits: limits(s, l),
        ...totals,
        graph,
        semantic: !!(index?.enabled && index.includeRaw),
        indexError:
          !!index?.error || !!s.one("SELECT 1 FROM kb_rebuild WHERE libraryId=? AND state='failed'", l),
        media: rows.length,
        blank: count(
          (r) =>
            r.status === 'error' && r.error?.startsWith('图片已识别') && (!r.state || r.state === 'done'),
        ),
        pendingImages: count(
          (r) => r.image && r.status === 'error' && !r.state && !r.error?.startsWith('图片已识别'),
        ),
        waiting: count(
          (r) => r.image && !r.state && r.status === 'error' && r.error?.startsWith('图片已保存'),
        ),
        queued: count((r) => r.state === 'queued'),
        running: count((r) => r.state === 'running'),
        autoWaiting: count((r) => r.state === 'waiting'),
        active: count((r) => ['queued', 'running'].includes(r.state)),
        paused: count((r) => r.state === 'paused'),
        failed: count(
          (r) =>
            r.state === 'failed' || (!r.state && r.status === 'error' && !/^图片已(保存|识别)/.test(r.error)),
        ),
        retryable: count((r) => r.state === 'failed'),
        ready: count((r) => r.level === 'repair'),
        partial: count((r) => r.level === 'partial'),
        sparse: count((r) => r.level === 'sparse'),
        missing: sum('missing'),
        ocr: sum('ocr'),
        vision: sum('vision'),
        total: sum('total'),
        done: sum('done'),
        items: filtered.slice(offset, offset + 20).map(({ path, ...r }) => r),
        matches: filtered.length,
        fingerprint: filtered.length > 20 ? fingerprint(filtered) : undefined,
        usage:
          s.one(
            'SELECT n FROM kb_media_usage WHERE l=? AND source=? AND day=?',
            l,
            source,
            new Date().toISOString().slice(0, 10),
          )?.n || 0,
      }
    }
    if (op === 'media.save') {
      check(current.version === i.version, '配置已改变，请刷新后再保存')
      const checked = configSchema.safeParse(i.config)
      check(checked.success, '请检查图片处理设置和每日额度')
      const cfg = checked.data
      if (JSON.stringify(cfg) === JSON.stringify(current.config)) return { ok: true }
      const sameConsent = coversVision(current.config, cfg)
      if (cfg.vision !== 'off')
        check(
          cfg.provider && cfg.model && (sameConsent || i.allowImages === true),
          '请明确允许向指定视觉模型发送所选图片',
        )
      else cfg.autoVision = false
      if (cfg.ocr) check(i.allowOCR === true, '请确认在本机识别无文字的页面')
      return s.tx(() => {
        s.run(
          'INSERT OR REPLACE INTO kb_media_policy VALUES(?,?,?,?)',
          l,
          source,
          current.version + 1,
          JSON.stringify(cfg),
        )
        if (source !== 'manual' && current.config.ocr !== cfg.ocr) {
          const src = s.one('SELECT kind FROM sync_sources WHERE libraryId=? AND id=?', l, source)
          if (src) saveChoice(s, l, src.kind, source, 'ocr', cfg.ocr)
        }
        if (cfg.vision !== 'off')
          s.run('INSERT OR REPLACE INTO kb_media_model VALUES(1,?,?)', cfg.provider, cfg.model)
        if (JSON.stringify({ ...current.config, daily: cfg.daily }) === JSON.stringify(cfg)) {
          // Never revoke the job or its saved pages for a budget-only edit.
          // A paused job still requires an explicit resume.
          s.run(
            `UPDATE kb_media_jobs SET version=?,config=json_set(config,'$.daily',?),
              retryAt=CASE WHEN reason='quota' THEN 0 ELSE retryAt END
              WHERE l=? AND source=? AND mode<>'audit' AND state<>'done'`,
            current.version + 1,
            cfg.daily,
            l,
            source,
          )
          this.wake()
          s.touch(l, 'media.save', source)
          return { ok: true }
        }
        for (const job of this.running.values())
          if (
            job.source === source &&
            job.lib === l &&
            s.one("SELECT 1 FROM kb_media_jobs WHERE token=? AND mode<>'audit'", job.id)
          )
            job.ctrl.abort()
        // Revoke pending sends before waking anything. Keep local pages and
        // never expand a job's original authorization with a policy edit.
        for (const job of s.all(
          "SELECT * FROM kb_media_jobs WHERE l=? AND source=? AND mode<>'audit' AND state<>'done'",
          l,
          source,
        )) {
          const prior = configSchema.parse(JSON.parse(job.config))
          const allowVision =
            cfg.vision !== 'off' && coversVision(cfg, { ...prior, autoVision: job.mode === 'auto' })
          const next = {
            ...prior,
            ocr: prior.ocr && cfg.ocr,
            autoVision: prior.autoVision && allowVision,
            vision: allowVision ? prior.vision : 'off',
          }
          const stopped =
            (job.mode === 'vision' && !allowVision) || (job.mode === 'auto' && !next.autoVision && !next.ocr)
          s.run(
            "UPDATE kb_media_jobs SET config=?,version=?,state=CASE WHEN ? THEN 'paused' WHEN state='running' THEN 'queued' ELSE state END, message=CASE WHEN ? THEN '设置已变更，请核对处理范围' ELSE message END WHERE token=?",
            JSON.stringify(next),
            current.version + 1,
            +stopped,
            +stopped,
            job.token,
          )
        }
        this.wake()
        s.touch(l, 'media.save', source)
        return { ok: true }
      })
    }
    const available = this.list(l, source, id)
    const rows = i.selection ? selectedMedia(available, i.selection) : available
    if (i.selection) check(!id && i.version === current.version, '处理设置已更改，请重新核对。')
    if (doc && 'token' in i) check(rows[0]?.token === i.token, '任务已更新，请重试。')
    if (doc) check(rows.length && i.revision === doc.revision, '资料已更新，请刷新后重试')
    if (op === 'media.control') {
      check(['pause', 'resume', 'retry', 'cancel', 'skip'].includes(i.action), '无效操作')
      if (i.action === 'skip') check(doc && rows[0].uncertainPage, '该请求已核对')
      let count = 0
      s.tx(() => {
        for (const row of rows) {
          if (!row.token || row.state === 'done') continue
          if (row.uncertainPage && i.action !== 'pause') {
            if (!id) continue
            check(i.reviewed === row.token && ['skip', 'retry'].includes(i.action), uncertain)
            check(['failed', 'paused'].includes(row.state), '任务已更新，请重试')
            // Rotate the token so a second click can never authorize a subsequent lost response.
            const token = uid()
            if (i.action === 'skip') {
              s.run(
                "UPDATE kb_media_steps SET kind='skip',error='' WHERE token=? AND error=?",
                row.token,
                uncertain,
              )
            } else {
              s.run('DELETE FROM kb_media_steps WHERE token=? AND error=?', row.token, uncertain)
            }
            s.run('UPDATE kb_media_steps SET token=? WHERE token=?', token, row.token)
            s.run(
              "UPDATE kb_media_jobs SET token=?,state='queued',attempts=0,message='' WHERE token=?",
              token,
              row.token,
            )
          } else if (i.action === 'cancel') {
            s.run('DELETE FROM kb_media_jobs WHERE token=?', row.token)
          } else {
            const pause = i.action === 'pause'
            if (
              pause
                ? !['queued', 'running', 'waiting'].includes(row.state)
                : row.state !== (i.action === 'retry' ? 'failed' : 'paused')
            )
              continue
            if (i.action === 'retry') {
              this.resumeFailed(row.token)
            } else
              s.run(
                "UPDATE kb_media_jobs SET state=?,message='' WHERE token=?",
                pause ? 'paused' : 'queued',
                row.token,
              )
          }
          this.abort(row.token)
          count++
        }
      })
      this.wake()
      return { count }
    }
    check(op === 'media.start', '未识别的处理操作')
    const mode = required(i.mode)
    check(['repair', 'ocr', 'vision', 'audit'].includes(mode), '处理方式无效')
    check(mode === 'audit' || i.confirmed === true, '请先确认本次处理')
    if (mode === 'vision') {
      check(
        i.version === current.version && current.config.vision !== 'off' && i.allowImages === true,
        '请先核对授权的视觉模型和图片范围',
      )
    }
    if (i.page != null) {
      check(doc && Number.isSafeInteger(i.page) && i.page > 0 && i.page <= 5000, '请选择有效的文档页')
      const q = this.quality(l, id, doc.revision)
      if (q?.pageCount) check(i.page <= q.pageCount, '页码超出有效范围')
      if (mode === 'vision' && q && parsedBy(q, current.config, i.page))
        return { count: 0, queued: false, reused: true }
      if (mode === 'vision' && current.config.vision === 'missing' && q?.pageCount && !q.audit)
        check(
          visionCandidates(q, current.config, formatOf(doc.path)).includes(i.page),
          '授权范围不包含该页，请先更改图片解析范围',
        )
    }
    let count = 0
    s.tx(() => {
      for (const row of rows) {
        if (
          i.imagesOnly &&
          (mode !== 'ocr' ||
            !row.image ||
            row.state ||
            row.status !== 'error' ||
            row.error?.startsWith('图片已识别'))
        )
          continue
        if (
          row.token &&
          s.one('SELECT 1 FROM kb_media_steps WHERE token=? AND error=?', row.token, uncertain)
        ) {
          if (doc) fail(uncertain)
          continue
        }
        if (row.restricted) {
          if (doc) fail('PDF 限制复制，请使用有权提取的版本')
          continue
        }
        if (mode === 'repair' && row.level !== 'repair') continue
        if (
          row.state === 'failed' &&
          s.one("SELECT 1 FROM kb_media_steps WHERE token=? AND error='' AND body<>'[]'", row.token)
        ) {
          if (doc) fail('该任务已有部分结果，请先重试以沿用进度，或取消后重新处理')
          continue
        }
        if (
          ['paused', 'running', 'queued', 'waiting'].includes(row.state) &&
          (mode === 'audit' || row.mode !== 'audit')
        ) {
          if (doc) fail('已有任务在处理或已暂停，请先完成或取消该任务')
          continue
        }
        const q = this.quality(l, row.id, row.revision)
        if (
          q?.pageCount &&
          !(q.audit && mode === 'vision') &&
          ['ocr', 'vision'].includes(mode) &&
          !this.plan(q, current.config, mode, i.page || 0, formatOf(row.path)).length
        )
          continue
        if (this.queue(row, mode, i.page || 0)) count++
      }
    })
    return { count, queued: !!count }
  }
}
