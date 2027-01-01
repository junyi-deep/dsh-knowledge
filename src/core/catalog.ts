import { modelTarget, saveTarget, type ModelRequest } from './model-access.ts'
import { uncertain } from './media-budget.ts'
import { discardNow } from '../shared/retention.ts'
import { discardCandidate } from './reclaim.ts'
import { stageCandidate } from './candidates.ts'
import { publish } from './lifecycle.ts'
import { intakeExposure } from './selection.ts'
import { extname } from 'node:path'
import { hash } from './store.ts'
import {
  removeDocument,
  removeLibrary,
  lifecycle,
  recordStatus,
  recordUse,
  visibility,
  filterLifecycle,
  expireDue,
} from './lifecycle.ts'
import { formatOf } from '../sync/files.ts'
import { isImage } from '../sync/media.ts'
import { canLaunch } from '../sync/details.ts'
import { relevance, retrievalSettings, saveRetrieval, rerank } from './relevance.ts'
import type { SearchArgs } from '../search/index.ts'
import { recordCode, codeMeta, candidates, codePassage, blend } from './code-search.ts'
import { alternatives, codeTerms } from './code-terms.ts'
import type { CodeGraphIndex } from './code-graph.ts'
import type { Source } from '../sync/types.ts'
import { localRef } from '../search/managed.ts'
import { addDocument } from './mcp.ts'
import {
  actorGrants,
  searchPasses,
  agentHit,
  publicLocator,
  publicOrigin,
  readExcerpt,
  scopeFilter,
  type DocumentScope,
} from './grants.ts'
import type { KnowledgeMap } from './knowledge-map.ts'
import { rankPassages, keywords } from './passages.ts'
import { analyzeTags, applyTags, presets } from './tags.ts'
import { Store, type Row, type Actor, required, guard, uid, pageSize, parse, fail } from './store.ts'
import type { Item } from '../sync/types.ts'
import { explainOldWordError } from '../sync/word.ts'
import { z } from 'zod'

const needsAction = `p.status IN ('error','missing') AND p.error<>'原件已接收，正在提取正文'
  AND NOT EXISTS(SELECT 1 FROM kb_media_jobs j WHERE j.l=p.libraryId AND j.doc=p.id AND j.rev=p.revision
  AND j.state IN ('queued','running','paused','waiting'))`

export const filterSchema = z.object({
  validity: z.enum(['current', 'expired', 'soon', 'replaced']).optional(),
  unused: z.boolean().optional(),
  archive: z.boolean().optional(),
  format: z.string().max(32).optional(),
  ownership: z.enum(['managed', 'synced']).optional(),
  minMB: z.number().nonnegative().optional(),
  updatedSince: z.number().nonnegative().optional(),
  usedBefore: z.number().nonnegative().optional(),
  expiresBefore: z.number().nonnegative().optional(),
  duplicate: z.boolean().optional(),
  conflict: z.boolean().optional(),
  offline: z.boolean().optional(),
  content: z.enum(['code', 'docs']).optional(),
  tags: z.array(z.string()).max(32).default([]),
  all: z.boolean().default(false),
  query: z.string().max(256).default(''),
  projectId: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  sourceId: z.string().optional(),
  kind: z.literal('doc').default('doc'),
  state: z.enum(['all', 'recent', 'untagged']).default('all'),
})
const searchFilter = filterSchema.pick({
  sourceId: true,
  projectId: true,
  content: true,
  format: true,
  updatedSince: true,
  tags: true,
})
type SearchEngine = {
  initialize(id: string): void
  enqueue(item: any): void
  search(
    args: SearchArgs,
    signal?: AbortSignal,
  ): Promise<{ id: string; revision: string; excerpt?: string; location?: string; similarity?: number }[]>
}
export class Catalog {
  askModel?: (value: ModelRequest, signal: AbortSignal) => Promise<string>
  graph?: CodeGraphIndex
  map?: KnowledgeMap
  media?: { record(item: Item): void }
  constructor(
    public s: Store,
    public engine: SearchEngine,
  ) {}
  enqueueCode(l: string, id: string, revision: string, remove = false) {
    const s = this.s
    const enabled = s.one(
      'SELECT semantic FROM kb_code_files WHERE libraryId=? AND id=? AND revision=?',
      l,
      id,
      revision,
    )?.semantic
    if (
      (enabled || remove) &&
      s.one(
        'SELECT 1 FROM kb_xerj WHERE libraryId=? AND enabled AND includeRaw AND credentialRef=?',
        l,
        localRef,
      )
    )
      this.engine.enqueue({ libraryId: l, kind: 'doc', id, revision, deleted: remove })
  }
  sourceSettings(source: Source, cursor?: string, previous?: Source) {
    const { id, libraryId: l, config: c } = source
    if (c.kind === 'wiki') return
    const s = this.s
    if (previous) {
      // A narrower scope or branch switch invalidates old search results
      // immediately, before the next successful (possibly scheduled) fetch.
      const old = previous.config
      const changed =
        old.branch !== c.branch ||
        old.subdir !== c.subdir ||
        old.include !== c.include ||
        old.exclude !== c.exclude ||
        (old.gitignore === false && c.gitignore !== false) ||
        old.recursive !== c.recursive ||
        old.maxMB > c.maxMB
      const narrowed = changed || (c.content !== 'auto' && (old.content || 'docs') !== c.content)
      if (narrowed) {
        const rows = s.all(
          "SELECT p.*,f.id code FROM kb_items p LEFT JOIN kb_code_files f ON p.id=f.id AND p.libraryId=f.libraryId WHERE p.libraryId=? AND p.sourceId=? AND p.status NOT IN ('deleted','excluded','missing')",
          l,
          id,
        )
        for (const row of rows) {
          const image = isImage(formatOf(row.path || ''))
          if (
            !changed &&
            (row.code
              ? c.content === 'code'
              : c.content === 'docs' || c.content === (image ? 'images' : 'documents'))
          )
            continue
          s.run("UPDATE sync_docs SET status='missing' WHERE sourceId=? AND id=?", id, row.id)
          this.ingest({
            libraryId: l,
            sourceId: id,
            id: row.id,
            title: row.title,
            location: row.location,
            revision: row.revision,
            text: '',
            status: 'missing',
          })
        }
      }
    }
    const graph = Number(c.codeGraph !== false && ['auto', 'code'].includes(c.content))
    const semantic = Number(c.codeSemantic === true && ['auto', 'code'].includes(c.content))
    const modified = s.all(
      'SELECT id,revision,semantic FROM kb_code_files WHERE libraryId=? AND sourceId=? AND (graph<>? OR semantic<>?)',
      l,
      id,
      graph,
      semantic,
    )
    if (modified.length) {
      s.run(
        'UPDATE kb_code_files SET graph=?,semantic=? WHERE libraryId=? AND sourceId=? AND (graph<>? OR semantic<>?)',
        graph,
        semantic,
        l,
        id,
        graph,
        semantic,
      )
      for (const f of modified) if (semantic || f.semantic) this.enqueueCode(l, f.id, f.revision, !semantic)
    }
    if (cursor && c.kind === 'git')
      s.run(
        "UPDATE kb_code_files SET remote=? WHERE libraryId=? AND sourceId=? AND remote<>? AND id IN (SELECT id FROM sync_docs WHERE sourceId=? AND status='available')",
        cursor,
        l,
        id,
        cursor,
        id,
      )
    this.graph?.wake()
  }
  // Withdraw only the rights the upstream record no longer carries. New
  // rights belong to the candidate and become usable only with its content.
  restrictUpstream(source: Source, id: string, record: Pick<Item, 'tags' | 'upstreamExpired'>) {
    const s = this.s,
      l = source.libraryId
    const row = s.one(
      "SELECT * FROM kb_items WHERE libraryId=? AND id=? AND sourceId=? AND status NOT IN ('deleted','excluded','missing')",
      l,
      id,
      source.id,
    )
    if (!row) return
    const labels = JSON.stringify(record.tags ?? [])
    const withdrawn = s.run(
      `DELETE FROM kb_marks WHERE libraryId=? AND item=? AND origin='upstream'
         AND tag NOT IN (
           SELECT id FROM kb_tags WHERE libraryId=? AND label IN (SELECT value FROM json_each(?))
           UNION SELECT tag FROM kb_alias WHERE libraryId=? AND label IN (SELECT value FROM json_each(?))
         )`,
      l,
      id,
      l,
      labels,
      l,
      labels,
    ).changes
    const expired =
      record.upstreamExpired &&
      s.run("UPDATE kb_lifecycle SET base='expired' WHERE libraryId=? AND id=? AND base<>'expired'", l, id)
        .changes
    if (expired) publish(this, row, visibility(lifecycle(s, l, id)))
    else if (withdrawn) {
      s.run('UPDATE kb_items SET version=version+1 WHERE libraryId=? AND id=?', l, id)
      s.touch(l, 'source.withdraw', id)
    }
  }
  ingest(item: Item) {
    const { libraryId: l, id, sourceId, title, revision } = item
    const s = this.s
    s.tx(() => {
      s.lib(l)
      const existing = s.one('SELECT * FROM kb_items WHERE libraryId=? AND id=?', l, id)
      if (existing && (existing.kind !== 'doc' || existing.sourceId !== sourceId)) fail('资料标识冲突')
      if (existing?.status === 'excluded') {
        if (
          !item.reincluding ||
          !s.run(
            'DELETE FROM sync_reinclude WHERE sourceId=? AND id=? AND version=?',
            sourceId,
            id,
            existing.version,
          ).changes
        )
          fail('已排除此资料，旧任务已停止')
      }
      if (existing && item.status === 'deleted') {
        const managed = lifecycle(s, l, id).ownership === 'managed'
        removeDocument(this, existing, managed ? Date.now() : discardNow)
        return
      }
      if (
        existing &&
        !item.restoring &&
        item.status === 'error' &&
        ['available', 'expired'].includes(lifecycle(s, l, id).base)
      ) {
        if (item.failedMapping) {
          stageCandidate(s, item, item.failedMapping)
          this.media?.record({
            ...item,
            revision: existing.revision,
            quality: item.pendingImage ? item.quality : undefined,
          })
        }
        s.run(
          'UPDATE kb_items SET error=?,version=version+1 WHERE libraryId=? AND id=?',
          (item.pendingImage ? '新版待识别，暂用上次有效版本。' : '新版提取失败，保留上版供核对。') +
            (item.error || ''),
          l,
          id,
        )
        s.touch(l, 'source.failedUpdate', id)
        return
      }
      if (existing && !item.restoring && existing.revision !== revision) discardCandidate(s, l, id)
      const status = recordStatus(
        s,
        l,
        id,
        sourceId,
        item.upstreamExpired ? 'expired' : item.status || 'available',
      )
      const same = existing?.revision === revision
      if (!same) {
        const meta = s.one('SELECT size,format FROM kb_imports WHERE libraryId=? AND id=?', l, id)
        s.run(
          'UPDATE kb_lifecycle SET digest=?,size=?,format=? WHERE libraryId=? AND id=?',
          item.text ? hash(item.text) : '',
          meta?.size ?? item.originalBytes ?? Buffer.byteLength(item.text),
          meta?.format ||
            extname(item.path || title)
              .slice(1)
              .toLowerCase() ||
            'md',
          l,
          id,
        )
      }
      const saved = s.one('SELECT summary FROM kb_descriptions WHERE libraryId=? AND id=?', l, id)
      const summary =
        saved?.summary ?? (item.description || (same ? existing.summary : '') || item.text.slice(0, 280))
      s.run(
        `INSERT INTO kb_items(libraryId,id,kind,title,sourceId,revision,updated,status,location,path,url,summary,error)
    VALUES(?,?,'doc',?,?,?,?,?,?,?,?,?,?) ON CONFLICT(libraryId,id) DO UPDATE SET
    title=excluded.title,revision=excluded.revision,updated=excluded.updated,status=excluded.status,location=excluded.location,path=excluded.path,url=excluded.url,summary=excluded.summary,error=excluded.error,version=kb_items.version+1`,
        l,
        id,
        title,
        sourceId,
        revision,
        Date.now(),
        status,
        item.location || '',
        item.path || '',
        item.url || '',
        summary,
        item.error || '',
      )
      if (!s.one('SELECT 1 FROM kb_versions WHERE libraryId=? AND id=? AND revision=?', l, id, revision)) {
        s.putVersion(l, id, revision, 'doc', title, item.text, item)
      } else s.index.enqueue(l, id)
      if (item.tags) s.setTags(l, id, item.tags, sourceId === 'manual' ? 'user' : 'upstream')
      if (
        item.parserVersion ||
        item.warning ||
        item.quality ||
        item.emptyPages?.length ||
        item.ocrPages?.length
      )
        s.run(
          'INSERT OR REPLACE INTO kb_extract VALUES(?,?,?,?)',
          l,
          id,
          revision,
          JSON.stringify({
            parserVersion: item.parserVersion,
            warning: item.warning,
            level: item.partial ? 'partial' : undefined,
            emptyPages: item.emptyPages,
            ocrPages: item.ocrPages,
            ...item.quality,
          }),
        )
      const code = item.code || codeMeta(s, l, id, revision)
      if (item.code) recordCode(s, item, same)
      if (code) {
        this.enqueueCode(l, id, revision, status !== 'available')
        s.touch(l, 'source.' + status, id)
        return
      }
      if (!same) this.media?.record(item)
      if (status === 'available' && (!same || existing?.status !== 'available')) this.map?.wake()
      // The search worker reads the latest revision when consuming the
      // queue. Never reopen the file and decode all segments just to queue it.
      this.engine.enqueue({ libraryId: l, kind: 'doc', id, revision, deleted: status !== 'available' })
      s.touch(l, 'source.' + status, id)
    })
  }
  private createLibrary(id: string, name: string) {
    const s = this.s
    s.run('INSERT INTO kb_libraries(id,name,created) VALUES(?,?,?)', id, name, Date.now())
    s.run('INSERT INTO kb_locations VALUES(?,?)', id, s.paths.library(id))
    this.engine.initialize(id)
    s.touch(id, 'library.create', id)
    return s.lib(id)
  }
  // Staging needs a stable path and an identity for source reviews. Reserve
  // only a host-generated ID. The first receipt publishes it in the same
  // transaction as the source or managed original, including session links.
  unfinishedLibrary(session = '') {
    return this.s.one(
      `SELECT f.id FROM kb_first f
      WHERE f.session=? AND EXISTS(SELECT 1 FROM kb_intake_pending p WHERE p.l=f.id AND p.session=f.session)
      ORDER BY f.created LIMIT 1`,
      session,
    )?.id
  }
  reserveLibrary(session = '') {
    const unfinished = this.unfinishedLibrary(session)
    if (unfinished) return { id: unfinished as string }
    const id = uid()
    this.s.run(
      'DELETE FROM kb_first WHERE created<? AND NOT EXISTS(SELECT 1 FROM kb_intake_pending p WHERE p.l=kb_first.id)',
      Date.now() - 86400000,
    )
    this.s.run('INSERT INTO kb_first VALUES(?,?,?)', id, session, Date.now())
    return { id }
  }
  reserved(id: string, session = '') {
    return !!this.s.one('SELECT 1 FROM kb_first WHERE id=? AND session=?', id, session)
  }
  publishLibrary(id: string, session = '') {
    const s = this.s
    if (!this.reserved(id, session)) return s.lib(id)
    if (!session && s.one('SELECT 1 FROM kb_libraries WHERE deleted=0 LIMIT 1'))
      fail('已有知识库，请选择目标库后再添加。')
    let name = '个人资料',
      n = 2
    while (s.one('SELECT 1 FROM kb_libraries WHERE name=?', name)) name = '个人资料 ' + n++
    // A failed first submission belongs to the unpublished personal library.
    // Session uploads and separately created libraries must never claim it.
    if (!session) s.run("UPDATE kb_intake_sources SET l=? WHERE l=''", id)
    s.run('DELETE FROM kb_first WHERE id=?', id)
    return this.createLibrary(id, name)
  }
  tax(op: string, i: Row): any {
    const s = this.s,
      l = i.libraryId
    if (op === 'library.list') {
      if (i.home) {
        const last = s.one(
          'SELECT l.id FROM kb_panel p JOIN kb_libraries l ON l.id=p.libraryId WHERE l.deleted=0',
        )
        if (last) return { items: [last] }
      }
      const q = String(i.query || '').toLowerCase(),
        n = pageSize(i.limit)
      const items = s.all(
        `SELECT id,name,version FROM kb_libraries WHERE deleted=0 AND instr(lower(name),?)>0 AND (name,id)>(?,?) ORDER BY name,id LIMIT ?`,
        q,
        i.after || '',
        i.lastId || '',
        n + 1,
      )
      return { items: items.slice(0, n), more: items.length > n }
    }
    if (op === 'library.create') return this.createLibrary(uid(), required(i.name, 64))
    const lib = s.lib(l)
    if (op === 'retrieval.get') return { ...retrievalSettings(s, l), target: modelTarget(s, l, 'rerank') }
    if (op === 'retrieval.save') return saveRetrieval(s, l, i)
    if (op === 'library.remember') {
      s.run('INSERT OR REPLACE INTO kb_panel VALUES (1,?)', l)
      return { id: l }
    }
    if (op === 'browse.counts') {
      const now = Date.now()
      const source = i.sourceId ? ' AND p.sourceId=?' : ''
      // A pending index refreshes the panel every 2.5s. Start each count
      // at the affected items, not a join of every document and lifecycle.
      // Read both sets now so even a deadline crossed without a write counts.
      const scope = i.sourceId ? [l, i.sourceId] : [l]
      return s.one(
        `SELECT * FROM (
          SELECT count(*) FILTER(WHERE p.status='excluded') excluded,
            count(*) FILTER(WHERE ${needsAction}) issue
          FROM kb_items p CROSS JOIN kb_lifecycle a USING(libraryId,id)
          WHERE p.libraryId=? AND p.kind='doc' AND p.status IN ('excluded','missing','error') ${source}
        ) CROSS JOIN (
          SELECT count(*) FILTER(WHERE a.base='expired' OR (a.expires>0 AND a.expires<=?)) expired,
            count(*) FILTER(WHERE a.base<>'expired' AND a.expires>? AND a.expires<=?) soon
          FROM kb_lifecycle a CROSS JOIN kb_items p USING(libraryId,id)
          WHERE a.libraryId=? AND (a.base='expired' OR a.expires>0)
            AND p.status NOT IN ('deleted','excluded') ${source}
        )`,
        ...scope,
        now,
        now,
        now + 30 * 86400000,
        ...scope,
      )
    }
    if (op === 'library.info') {
      let offline = ''
      try {
        s.paths.require('library', l)
      } catch (e: any) {
        offline = e.message
      }
      const counts = s.one(
        `SELECT (SELECT count(*) FROM kb_items WHERE libraryId=? AND kind='doc' AND status NOT IN ('deleted','excluded')) docs,
        (SELECT count(*) FROM kb_items WHERE libraryId=? AND kind='doc' AND status='available') available,
        (SELECT count(*) FROM kb_tags WHERE libraryId=?) tags`,
        l,
        l,
        l,
      )
      return {
        ...lib,
        ...counts,
        answerTarget: modelTarget(s, l, 'answer'),
        rerankTarget: modelTarget(s, l, 'rerank'),
        hasSources: !!s.one('SELECT 1 FROM sync_sources WHERE libraryId=? AND deleted=0 LIMIT 1', l),
        pendingSources: s.one('SELECT count(*) n FROM kb_intake_sources WHERE l=?', l)!.n,
        pendingFiles: s.one(`SELECT count(*) n FROM kb_intake_pending WHERE l=? AND session=''`, l)!.n,
        intakeExposure: intakeExposure(s, l),
        retrieval: retrievalSettings(s, l).settings,
        codeCount: s.one(
          "SELECT count(*) n FROM kb_code_files c JOIN kb_items p ON p.libraryId=c.libraryId AND p.id=c.id WHERE p.libraryId=? AND p.status NOT IN ('deleted','excluded')",
          l,
        )!.n,
        offline,
        ...this.unavailable(l),
        pendingIndex: s.one('SELECT count(*) n FROM kb_dirty WHERE libraryId=?', l)!.n,
        searchEndpoint: s.one(
          'SELECT url,includeRaw,credentialRef=? AS managed FROM kb_xerj WHERE libraryId=? AND enabled=1',
          localRef,
          l,
        ),
      }
    }
    if (op === 'library.save') {
      guard(lib, i)
      const answerTarget = saveTarget(s, l, 'answer', !!lib.model, !!i.model, i)
      s.run(
        'UPDATE kb_libraries SET name=?,rules=?,model=?,budget=?,version=version+1 WHERE id=?',
        required(i.name, 64),
        String(i.rules || '').slice(0, 5000),
        i.model ? 1 : 0,
        Math.max(1000, Math.min(20000, Number(i.budget) || 6000)),
        l,
      )
      s.touch(l, op, l)
      return { ...s.lib(l), answerTarget }
    }
    if (op === 'library.delete') {
      guard(lib, i)
      if (i.name !== lib.name) fail('请核对库名')
      removeLibrary(this, lib)
      s.run('UPDATE kb_libraries SET deleted=1,name=? WHERE id=?', l + '-archived', l)
      s.run('DELETE FROM kb_panel WHERE libraryId=?', l)
      s.run('DELETE FROM kb_grants WHERE libraryId=?', l)
      s.run('DELETE FROM kb_clients WHERE libraryId=?', l)
      s.touch(l, op, l)
      return { id: l }
    }
    if (op === 'audit.list')
      return {
        items: s.all(
          'SELECT * FROM kb_log WHERE libraryId=? AND id<? ORDER BY id DESC LIMIT ?',
          l,
          i.before || Number.MAX_SAFE_INTEGER,
          pageSize(i.limit),
        ),
      }
    if (op === 'tag.analyze') return analyzeTags(s, i)
    if (op === 'tag.apply') return applyTags(s, i)
    if (op === 'tag.list') {
      const page = s.cursor(i, op, lib.seq),
        after = page.after || {},
        n = pageSize(i.limit)
      const q = String(i.query || '')
        .trim()
        .toLowerCase()
      const rows = s.all(
        `SELECT t.*,t.label name,(SELECT COUNT(DISTINCT m.item) FROM kb_marks m JOIN kb_items p ON p.id=m.item AND p.libraryId=m.libraryId WHERE m.libraryId=t.libraryId AND m.tag=t.id AND p.kind='doc' AND p.status NOT IN ('deleted','excluded')) count,
    (SELECT group_concat(label,'、') FROM kb_alias WHERE libraryId=t.libraryId AND tag=t.id) aliases
    FROM kb_tags t WHERE libraryId=? AND (instr(lower(label),?) OR EXISTS (SELECT 1 FROM kb_alias a WHERE a.libraryId=t.libraryId AND a.tag=t.id AND instr(lower(a.label),?))) AND (-t.pin,t.label,t.id)>(?,?,?) ORDER BY -t.pin,t.label,t.id LIMIT ?`,
        l,
        q,
        q,
        -(after.pin ?? Number.MAX_SAFE_INTEGER),
        after.name || '',
        after.id || '',
        n + 1,
      )
      const last = rows[n - 1]
      return {
        presets,
        items: rows.slice(0, n),
        nextCursor: rows.length > n ? page.next({ id: last.id, name: last.name, pin: last.pin }) : null,
      }
    }
    const id = i.id || uid()
    if (op === 'tag.save' || op === 'tag.merge') {
      const old = s.one('SELECT * FROM kb_tags WHERE libraryId=? AND id=?', l, id)
      guard(old, i)
      const tag = old!
      if (op === 'tag.merge') {
        const to = s.one('SELECT * FROM kb_tags WHERE libraryId=? AND id=?', l, required(i.target))
        if (!to || to.id === tag.id) fail('请选择另一个标签')
        if (
          s.one(
            `SELECT 1 FROM kb_session_scope sc, json_each(sc.scope,'$.tagIds') t WHERE sc.libraryId=? AND t.value=?
          UNION ALL SELECT 1 FROM kb_session_picks k,json_each(k.picks) j WHERE k.libraryId=? AND json_extract(j.value,'$.kind')='tag' AND json_extract(j.value,'$.id')=?
          UNION ALL SELECT 1 FROM kb_client_scope sc JOIN kb_clients c ON c.id=sc.clientId, json_each(sc.scope,'$.tagIds') t WHERE c.libraryId=? AND t.value=? LIMIT 1`,
            l,
            id,
            l,
            id,
            l,
            id,
          )
        )
          fail('该标签正在用于权限控制，请先在使用权限中移除这项授权，再合并。')
        s.run(
          'INSERT OR IGNORE INTO kb_marks SELECT libraryId,item,?,origin FROM kb_marks WHERE libraryId=? AND tag=?',
          to.id,
          l,
          id,
        )
        s.run('DELETE FROM kb_marks WHERE libraryId=? AND tag=?', l, id)
        s.run('UPDATE kb_alias SET tag=? WHERE libraryId=? AND tag=?', to.id, l, id)
        s.run('INSERT OR REPLACE INTO kb_alias VALUES(?,?,?)', l, tag.label, to.id)
        s.run('DELETE FROM kb_tags WHERE libraryId=? AND id=?', l, id)
      } else {
        const label = i.label == null ? tag.label : required(i.label, 64)
        if (label !== tag.label) {
          if (s.one('SELECT 1 FROM kb_alias WHERE libraryId=? AND label=? AND tag<>?', l, label, id))
            fail('别名已存在')
          s.run('DELETE FROM kb_alias WHERE libraryId=? AND label=?', l, label)
          s.run('INSERT OR REPLACE INTO kb_alias VALUES(?,?,?)', l, tag.label, id)
        }
        s.run(
          'UPDATE kb_tags SET label=?,pin=?,version=version+1 WHERE libraryId=? AND id=?',
          label,
          i.pin == null ? tag.pin : i.pin ? Date.now() : 0,
          l,
          id,
        )
      }
    } else if (op === 'item.change') {
      const p = s.row(l, id)
      guard(p, i)
      if (p.kind !== 'doc' || ['deleted', 'excluded'].includes(p.status)) fail('原文已移除', 'NOT_FOUND')
      if (i.tags == null && i.summary == null) fail('请提供标签或摘要')
      if (i.tags) {
        if (p.sourceId === 'manual')
          s.run("DELETE FROM kb_marks WHERE libraryId=? AND item=? AND origin='upstream'", l, id)
        s.setTags(l, id, i.tags)
      }
      if (i.summary != null && i.summary !== p.summary) {
        if (i.summary)
          s.run(
            'INSERT OR REPLACE INTO kb_descriptions VALUES(?,?,?)',
            l,
            id,
            String(i.summary).slice(0, 1000),
          )
        else s.run('DELETE FROM kb_descriptions WHERE libraryId=? AND id=?', l, id)
      }
      s.run(
        'UPDATE kb_items SET summary=?,version=version+1 WHERE libraryId=? AND id=?',
        i.summary == null ? p.summary : String(i.summary).slice(0, 1000),
        l,
        id,
      )
    } else fail('未识别的操作')
    s.touch(l, op, id)
    return { id }
  }
  browse(i: Row) {
    if (!i.nameOnly && typeof i.query === 'string' && i.query.trim()) {
      this.s.lib(i.libraryId)
      return this.s.index.read(i.libraryId, (table, fts) => this.selectRows(i, table, fts))
    }
    return this.selectRows(i, '', false)
  }
  private conditions(i: Row) {
    const l = i.libraryId
    const filter = filterSchema.parse(i)
    const { kind, tags, state, sourceId } = filter
    const where = ['p.libraryId=?', 'p.kind=?'],
      args: any[] = [l, kind]
    if (i.content === 'code' || i.content === 'docs')
      where.push(
        (i.content === 'docs' ? 'NOT ' : '') +
          'EXISTS (SELECT 1 FROM kb_code_files cf WHERE cf.libraryId=p.libraryId AND cf.id=p.id)',
      )
    if (i.onlyAvailable) where.push("p.status='available'")
    else where.push(i.excluded ? "p.status='excluded'" : "p.status NOT IN ('deleted','excluded')")
    filterLifecycle(filter, where, args)
    if (i.verified) where.push('p.review=0')
    if (i.issue) where.push(needsAction)
    if (i.scope) {
      const scope = scopeFilter('p', i.scope)
      where.push(scope.sql)
      args.push(...scope.args)
    }
    if (filter.projectId) {
      where.push(
        'EXISTS(SELECT 1 FROM kb_projects pr WHERE pr.libraryId=p.libraryId AND pr.id=p.id AND pr.sourceId=p.sourceId AND pr.projectId=?)',
      )
      args.push(filter.projectId)
    }
    if (sourceId) {
      where.push('p.sourceId=?')
      args.push(sourceId)
    }
    if (tags.length) {
      where.push(
        `(SELECT count(DISTINCT tag) FROM kb_marks WHERE libraryId=p.libraryId AND item=p.id AND tag IN (${tags.map(() => '?')}))>=?`,
      )
      args.push(...tags, filter.all ? tags.length : 1)
    }
    if (state === 'recent') {
      where.push('p.updated>?')
      args.push(Date.now() - 7 * 86400000)
    }
    if (state === 'untagged')
      where.push('NOT EXISTS(SELECT 1 FROM kb_marks WHERE libraryId=p.libraryId AND item=p.id)')
    if (i.ids) {
      if (!Array.isArray(i.ids) || i.ids.length > 200) fail('超出范围')
      where.push('p.id IN (SELECT value FROM json_each(?))')
      args.push(JSON.stringify(i.ids))
    }
    return { filter, where, args }
  }
  private selectRows(i: Row, table: string, fts: boolean) {
    const s = this.s,
      l = i.libraryId,
      lib = s.lib(l)
    const { filter, where, args } = this.conditions(i)
    const n = i.selection ? 1000 : pageSize(i.limit),
      pg = s.cursor(i, 'browse', lib.seq)
    for (const term of filter.query.trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 12)) {
      if (i.nameOnly) {
        where.push('instr(lower(p.title),?)>0')
        args.push(term)
        continue
      }
      const full = fts && Array.from(term).length >= 3
      const search = full ? 'kb_fts MATCH ?' : '(instr(lower(body),?) OR instr(lower(title),?))'
      where.push(
        `(EXISTS(SELECT 1 FROM kb_code_files cf WHERE cf.libraryId=p.libraryId AND cf.id=p.id AND instr(lower(cf.path),?)) OR p.id IN(SELECT id FROM ${table} WHERE ${search}) OR p.id IN(SELECT item FROM kb_marks m JOIN kb_tags t ON t.id=m.tag WHERE m.libraryId=? AND (instr(lower(t.label),?) OR t.id IN(SELECT tag FROM kb_alias WHERE libraryId=? AND instr(lower(label),?)))))`,
      )
      args.push(term, ...(full ? ['"' + term.replaceAll('"', '""') + '"'] : [term, term]), l, term, l, term)
    }
    if (pg.after) {
      where.push('(p.updated,p.id)<(?,?)')
      args.push(pg.after.ts, pg.after.id)
    }
    const usage = filter.unused || filter.usedBefore ? ',a.used AS expectedUse' : ''
    if (i.selection) {
      const rows = s.all(
        `SELECT p.id,p.version,p.status,a.ownership,p.updated${usage}
        FROM kb_items p JOIN kb_lifecycle a USING(libraryId,id)
        WHERE ${where.join(' AND ')} ORDER BY p.updated DESC,p.id DESC LIMIT ?`,
        ...args,
        n + 1,
      )
      const last = rows[n - 1]
      return {
        items: rows.slice(0, n),
        nextCursor: rows.length > n ? pg.next({ ts: last.updated, id: last.id }) : null,
        revision: lib.seq,
      }
    }
    const rows = s.all(
      `SELECT p.id,p.title,p.kind,p.status,p.revision,p.version,p.updated,p.review,p.error,p.sourceId,a.size,a.digest,a.expires,a.archived,a.ownership${usage},
    (SELECT name FROM sync_sources a WHERE a.id=p.sourceId AND a.libraryId=p.libraryId) source,
    EXISTS(SELECT 1 FROM kb_dirty d WHERE d.libraryId=p.libraryId AND d.id=p.id) indexing,
    (SELECT json_extract(meta,'$.level') FROM kb_extract e WHERE e.libraryId=p.libraryId AND e.id=p.id AND e.revision=p.revision) quality,
    substr(p.summary,1,160) summary FROM kb_items p JOIN kb_lifecycle a USING(libraryId,id) WHERE ${where.join(' AND ')} ORDER BY p.updated DESC,p.id DESC LIMIT ?`,
      ...args,
      n + 1,
    )
    const last = rows[n - 1],
      items = rows.slice(0, n)
    if (items.length) {
      const marks = new Map<string, Row[]>()
      for (const m of s.all(
        `SELECT DISTINCT m.item,t.id,t.label FROM kb_marks m JOIN kb_tags t ON m.tag=t.id AND m.libraryId=t.libraryId WHERE m.libraryId=? AND m.item IN (SELECT value FROM json_each(?))`,
        l,
        JSON.stringify(items.map((r) => r.id)),
      )) {
        if (!marks.has(m.item)) marks.set(m.item, [])
        marks.get(m.item)!.push({ id: m.id, label: m.label })
      }
      const codes = new Map(
        s
          .all(
            'SELECT id,path,language,remote,sourceId FROM kb_code_files WHERE libraryId=? AND id IN (SELECT value FROM json_each(?))',
            l,
            JSON.stringify(items.map((r) => r.id)),
          )
          .map(({ id, ...code }) => [id, code]),
      )
      for (const p of items) {
        if (p.status === 'excluded')
          p.reinclude = s.one(
            `SELECT CASE
          WHEN src.deleted THEN '来源已移除'
          WHEN src.reconnect IS NOT NULL THEN '等待重新连接'
          WHEN NOT src.enabled THEN '来源已停用'
          WHEN EXISTS(SELECT 1 FROM sync_holds WHERE sourceId=q.sourceId) THEN '请核对脚本执行结果'
          WHEN r.status IN ('queued','running') THEN coalesce(nullif(r.message,''),'正在核对原件')
          WHEN r.status='failed' THEN r.message
          ELSE q.message END reason
          FROM sync_reinclude q JOIN sync_sources src ON src.id=q.sourceId LEFT JOIN sync_runs r ON r.id=src.latestId
          WHERE q.sourceId=? AND q.id=?`,
            p.sourceId,
            p.id,
          )?.reason
        if (codes.has(p.id)) p.code = codes.get(p.id)
        Object.assign(p, this.mediaInfo(l, p))
        p.error = explainOldWordError(p.error)
        p.tags = marks.get(p.id) || []
      }
    }
    return {
      items,
      nextCursor: rows.length > n ? pg.next({ ts: last.updated, id: last.id }) : null,
      revision: lib.seq,
    }
  }

  private unavailable(l: string) {
    const issues = this.s.one(
      "SELECT count(*) n FROM kb_items WHERE libraryId=? AND kind='doc' AND status IN ('missing','error')",
      l,
    )!.n
    if (!this.media || !issues) return { issues }
    const counts = this.s.one(
      `SELECT
      count(*) FILTER(WHERE p.error='原件已接收，正在提取正文' OR j.state='waiting' OR (j.state IS NULL AND p.error LIKE '图片已保存%')) waiting,
      count(*) FILTER(WHERE j.state IS NULL AND p.error LIKE '图片已识别%') blank,
      count(*) FILTER(WHERE j.state='queued') queued,
      count(*) FILTER(WHERE j.state='running') running,
      count(*) FILTER(WHERE j.state='paused') paused
      FROM kb_items p LEFT JOIN kb_media_jobs j ON j.l=p.libraryId AND j.doc=p.id AND j.rev=p.revision AND j.state<>'done'
      WHERE p.libraryId=? AND p.kind='doc' AND p.status='error'`,
      l,
    )!
    return {
      issues,
      ...counts,
      failures: issues - counts.waiting - counts.blank - counts.queued - counts.running - counts.paused,
    }
  }
  private mediaInfo(l: string, p: Row) {
    if (!this.media || p.status !== 'error') return {}
    const job = this.s.one(
      "SELECT state AS mediaState,message AS mediaMessage,token AS mediaToken,EXISTS(SELECT 1 FROM kb_media_steps t WHERE t.token=j.token AND t.error=?) AS mediaUncertain FROM kb_media_jobs j WHERE l=? AND doc=? AND rev=? AND state<>'done'",
      uncertain,
      l,
      p.id,
      p.revision,
    )
    return (
      job ||
      (p.error === '原件已接收，正在提取正文'
        ? { mediaState: 'queued', mediaMessage: p.error }
        : undefined) ||
      (p.error?.startsWith('图片已保存')
        ? { mediaState: 'waiting' }
        : p.error?.startsWith('图片已识别')
          ? { mediaState: 'blank' }
          : {})
    )
  }
  detail(l: string, id: string, revision?: string): Row {
    const s = this.s,
      p = s.row(l, id)
    if (p.kind !== 'doc' || ['deleted', 'excluded'].includes(p.status)) fail('原文已移除', 'NOT_FOUND')
    if (
      revision &&
      revision !== p.revision &&
      !s.one('SELECT 1 FROM kb_versions WHERE libraryId=? AND id=? AND revision=?', l, id, revision)
    )
      fail('版本已更新，无法核对原文')
    if (p.status === 'missing') fail('当前收录范围内无法复核原文')
    const v = s.version(l, id, revision || p.revision)
    recordUse(s, l, id)
    const { folderId, star, ...doc } = p
    return {
      ...doc,
      pending: !!s.one('SELECT 1 FROM kb_candidates WHERE libraryId=? AND id=?', l, id),
      lifecycle: lifecycle(s, l, id),
      rollback: !!s.one('SELECT 1 FROM kb_rollback WHERE libraryId=? AND id=?', l, id),
      canOpen: !!p.path && canLaunch(p.path),
      ...this.mediaInfo(l, p),
      code: codeMeta(s, l, id, v.revision),
      error: explainOldWordError(p.error),
      text: v.text,
      segments: v.segments,
      managed: s.one('SELECT size,format FROM kb_imports WHERE libraryId=? AND id=?', l, id),
      extraction: parse(
        s.one('SELECT meta FROM kb_extract WHERE libraryId=? AND id=? AND revision=?', l, id, v.revision)
          ?.meta || '{}',
        {},
      ),
      reading: s.one(
        'SELECT part,top FROM kb_reading WHERE libraryId=? AND id=? AND revision=?',
        l,
        id,
        v.revision,
      ),
      layout: s.one('SELECT layout FROM kb_layout WHERE libraryId=?', l)?.layout || 'auto',
      selectedRevision: v.revision,
      title: v.revision === p.revision ? p.title : v.title,
      location: v.revision === p.revision ? p.location : v.location,
      url: v.revision === p.revision ? p.url : v.url,
      path: v.revision === p.revision ? p.path : v.path,
      tags: s.marks(l, id),
      upstreamTags:
        p.sourceId === 'manual'
          ? []
          : s
              .all(
                "SELECT t.label FROM kb_marks m JOIN kb_tags t ON t.id=m.tag AND t.libraryId=m.libraryId WHERE m.libraryId=? AND m.item=? AND m.origin='upstream' ORDER BY t.label",
                l,
                id,
              )
              .map((t) => t.label),
      userTags: s
        .all(
          "SELECT DISTINCT t.label FROM kb_marks m JOIN kb_tags t ON t.id=m.tag AND t.libraryId=m.libraryId WHERE m.libraryId=? AND m.item=? AND (m.origin='user' OR ?='manual') ORDER BY t.label",
          l,
          id,
          p.sourceId,
        )
        .map((t) => t.label),
      versions: s.all(
        'SELECT revision,ts,title FROM kb_versions WHERE libraryId=? AND id=? ORDER BY ts DESC LIMIT 50',
        l,
        id,
      ),
    }
  }
  grants(actor: Actor): Row[] {
    return actorGrants(this.s, actor)
  }
  private maySearchCode(l: string, scope: DocumentScope) {
    const filter = scopeFilter('p', scope)
    return !!this.s.one(
      `SELECT 1 FROM kb_items p JOIN kb_code_files f USING(libraryId,id,sourceId,revision)
      JOIN sync_sources a ON a.libraryId=p.libraryId AND a.id=p.sourceId AND a.deleted=0
      WHERE p.libraryId=? AND p.status='available' AND p.review=0 AND ${filter.sql} LIMIT 1`,
      l,
      ...filter.args,
    )
  }
  async search(
    l: string,
    query: string,
    n: number,
    signal?: AbortSignal,
    raw = true,
    scope?: DocumentScope,
    localOnly = false,
    blockExternal = false,
    verifyScope?: () => void,
    panel?: { noExternal: boolean; rerankTarget: string; group: boolean; exact?: boolean },
  ) {
    const s = this.s
    s.paths.require('library', l)
    const { settings, version } = retrievalSettings(s, l)
    n = Math.min(n, settings.limit)
    const { coverage, terms } = relevance(query, settings)
    localOnly ||= settings.mode === 'local'
    const requested = settings.mode === 'local' || settings.mode === 'auto' ? undefined : settings.mode
    const config = s.one('SELECT enabled,includeRaw,backend,credentialRef FROM kb_xerj WHERE libraryId=?', l)
    let mode = 'local',
      warning = ''
    const kind = 'doc'
    let remote: Awaited<ReturnType<SearchEngine['search']>> = []
    const hasCode = !!s.one('SELECT 1 FROM kb_code_files WHERE libraryId=? LIMIT 1', l)
    const managed = config?.credentialRef === localRef
    // A symbol, path or error identifier must still exist in this version.
    // Similar-looking words in unrelated files cannot answer such a lookup.
    const precise =
      panel?.exact ||
      (!!panel && /(?:[/\\]|\.[a-z0-9]{1,12}$)/i.test(query) && !/\s/.test(query)) ||
      ((hasCode || !!panel) &&
        /^[A-Za-z_./$][A-Za-z0-9_./:$-]*$/.test(query) &&
        (/[0-9_./:$-]|[a-z][A-Z]/.test(query) || /^[A-Z]{3,}$/.test(query)))
    if (
      !localOnly &&
      config?.enabled &&
      config.includeRaw &&
      !precise &&
      ((!hasCode && !blockExternal && !panel?.noExternal) || managed)
    ) {
      try {
        const engineOptions: SearchArgs = {
          libraryId: l,
          query,
          raw: true,
          limit: Math.min(100, settings.candidates),
          beforeQuery: verifyScope,
          allowed: panel && scope?.docIds ? new Set(scope.docIds) : undefined,
          mode: requested,
          settings,
        }
        verifyScope?.()
        remote = await this.engine.search(engineOptions, signal)
        verifyScope?.()
        if (
          hasCode &&
          managed &&
          (!scope || this.maySearchCode(l, scope)) &&
          /[\u4e00-\u9fff]/.test(query) &&
          s.one('SELECT 1 FROM kb_code_files WHERE libraryId=? AND semantic=1 LIMIT 1', l)
        ) {
          const english = codeTerms(query)
            .map((g) => g[0])
            .join(' ')
          if (english) {
            const translated = await this.engine.search({ ...engineOptions, query: english }, signal)
            for (const r of translated)
              if (!remote.some((h) => h.id === r.id) && codeMeta(s, l, r.id, r.revision)) remote.push(r)
          }
        }
        mode = 'xerj'
      } catch (error: any) {
        if (error?.code === 'REVOKED') throw error
        signal?.throwIfAborted()
        warning = 'XERJ 暂不可用，已回退到本地检索。'
      }
    }
    signal?.throwIfAborted()
    expireDue(this)
    verifyScope?.()
    const filter = {
      libraryId: l,
      limit: Math.min(localOnly && scope ? Math.max(n * 3, 6) : 100, settings.candidates),
      kind,
      onlyAvailable: true,
      verified: true,
      scope,
    }
    const items = new Map<string, Row>()
    const collect = (input: Row) => {
      for (const p of this.browse({ ...filter, ...input }).items) items.set(p.id, p)
    }
    collect({ query })
    const direct = new Set(items.keys())
    if (!precise && !items.size && (hasCode || /[?？]|多久|多少|如何|什么|怎么|为何|哪些|几点/.test(query))) {
      const words = keywords(query)
      if (words.length > 1) collect({ query: words.join(' ') })
      if (!items.size) for (const word of words.slice(0, 5)) collect({ query: word })
    }
    // A multi-term query can have both a full match and partial matches.
    // Query a bounded number of individual terms even when the full phrase matched.
    if (!precise && (terms.length > 1 || (!items.size && terms[0] !== query)) && !/^[\w./:-]+$/.test(query)) {
      for (const term of terms.slice(0, 5)) {
        if (items.size >= settings.candidates) break
        collect({ query: term, limit: Math.min(filter.limit, settings.candidates - items.size) })
      }
    }
    const lexical = new Set(items.keys())
    // Resolve all three channels under the same scope before reading any
    // excerpts. A stale remote or graph ID cannot nominate a new revision.
    const graph = !precise && this.map ? this.map.hits(l, query, Math.min(40, filter.limit), scope) : []
    if (remote.length) collect({ ids: remote.map((r) => r.id).slice(0, 200) })
    if (graph.length) collect({ ids: graph.map((r) => r.id) })
    const codeHints = hasCode
      ? candidates(s, this.graph, l, query, scope, Math.min(40, filter.limit))
      : new Map<string, Row>()
    if (codeHints.size) {
      const ids = [...codeHints]
        .sort((a, b) => b[1].score - a[1].score)
        .slice(0, 60)
        .map(([id]) => id)
      collect({ ids, limit: ids.length })
    }
    const ranked: Row[] = []
    for (const p of items.values()) {
      signal?.throwIfAborted()
      const rank = remote.findIndex((r) => r.id === p.id && r.revision === p.revision)
      const hint =
        rank >= 0
          ? {
              ...remote[rank],
              rank,
              semantic:
                requested !== 'keyword' && (config?.backend === 'proxy' || config?.backend === 'neural'),
            }
          : undefined
      const edge = graph.find((r) => r.id === p.id && r.revision === p.revision)
      if (p.code) {
        const symbol = codeHints.get(p.id)
        if (!symbol && !hint && !lexical.has(p.id)) continue
        if (symbol?.revision && symbol.revision !== p.revision) continue
        if (precise && !lexical.has(p.id)) continue
        const result = codePassage(s.version(l, p.id, p.revision), query, p.code, symbol, hint)
        if (result)
          ranked.push({
            ...result,
            source: p.source,
            libraryId: l,
            kind,
            id: p.id,
            pageId: p.id,
            name: p.title,
            revision: p.revision,
            needsReview: false,
            tags: p.tags.map((m: Row) => m.label),
          })
        continue
      }
      if (!lexical.has(p.id) && !hint && !edge) continue
      const passages = rankPassages(
        s.version(l, p.id, p.revision),
        query,
        Math.min(n, 3),
        hint,
        edge,
        lexical.has(p.id),
      )
      const titleScore = p.title.toLowerCase() === query.toLowerCase() ? 500 : 0
      for (const [j, result] of passages.entries()) {
        ranked.push({
          ...result,
          source: p.source,
          score: result.score + (j === 0 ? titleScore : 0) - j * 2,
          alias: j === 0 && result.score === 0 && direct.has(p.id),
          proxyMatch: config?.backend === 'proxy',
          similarity: hint?.similarity,
          libraryId: l,
          kind,
          id: p.id,
          pageId: p.id,
          name: p.title,
          revision: p.revision,
          needsReview: !!p.review,
          partial: p.quality === 'partial' || p.quality === 'sparse',
          tags: p.tags.map((m: Row) => m.label),
        })
      }
    }

    // A partial text match cannot stand in for a different numbered item.
    const numbers = panel && query.match(/(?<![a-z0-9])\d{2,}(?![a-z0-9])/gi)
    const qualified: Row[] = []
    for (const hit of ranked) {
      if (
        panel?.exact &&
        ![hit.name, hit.quote, hit.code?.path].some((text) =>
          text?.toLowerCase().includes(query.toLowerCase()),
        )
      )
        continue
      if (
        numbers &&
        !numbers.every((number) =>
          new RegExp('(?<![0-9])' + number + '(?![0-9])').test(
            [hit.name, hit.quote, hit.code?.path, ...hit.tags].join(' '),
          ),
        )
      )
        continue
      const support = coverage(hit)
      if (settings.filter && support < settings.minimum) continue
      const { alias, proxyMatch, similarity, semanticMatch, ...publicHit } = hit
      qualified.push({ ...publicHit, score: hit.score + support / 5 })
    }
    const filtered = ranked.length - qualified.length
    const target = settings.rerank && !localOnly && !panel?.noExternal ? modelTarget(s, l, 'rerank') : ''
    // Non-panel tools retain their own grant and scope checks. A panel
    // request additionally pins the target shown when it was submitted.
    const useModel = !!target && (!panel || panel.rerankTarget === target)
    // Group only after resolving the user's current scope. Keep separate
    // passages from one document, and keep source code path-sensitive.
    const groups = new Map<string, Map<string, Row>>()
    const unique = qualified
      .sort((a, b) => b.score - a.score)
      .filter((hit) => {
        const digest = items.get(hit.id)?.digest
        if (hit.code || !digest) return true
        const group = groups.get(digest) ?? new Map<string, Row>()
        groups.set(digest, group)
        group.set(hit.id, { id: hit.id, name: hit.name, revision: hit.revision, source: hit.source })
        return group.keys().next().value === hit.id
      })
    for (const hit of unique) {
      const group = groups.get(items.get(hit.id)?.digest)
      if (!hit.code && group && group.size > 1) hit.origins = [...group.values()]
    }
    // A document occupies one result slot. Preserve distinct passages for
    // local expansion without sending the same material through reranking twice.
    const first = new Map<string, Row>()
    const merged = panel?.group
      ? unique.filter((hit) => {
          const lead = first.get(hit.id)
          if (!lead) {
            first.set(hit.id, hit)
            return true
          }
          ;(lead.more ??= []).push(hit)
          return false
        })
      : unique
    const pool = blend(merged, Math.min(settings.candidates, Math.max(n, useModel ? settings.window : 0)))
    let selected = pool
    let reranked = false
    if (useModel && pool.length && this.askModel) {
      // Re-check scopes before sending excerpts, and never reuse model scores
      // across a change in local authorization, settings or document version.
      verifyScope?.()
      const stable = () => {
        signal?.throwIfAborted()
        if (retrievalSettings(s, l).version !== version) fail('检索设置已更新，请重新搜索')
      }
      stable()
      const seq = s.lib(l).seq
      try {
        const rank = this.askModel
        selected = await rerank(
          pool,
          query,
          settings,
          (prompt, control) => rank({ libraryId: l, purpose: 'rerank', target, seq, prompt }, control),
          signal,
        )
        reranked = true
      } catch (e) {
        const reason =
          e instanceof Error && e.message === 'MODEL_ACCESS'
            ? 'AI 重排已暂停。请在「模型与外发」核对默认模型。'
            : 'AI 重排暂不可用，已使用原检索排序。'
        warning = [warning, reason].filter(Boolean).join(' ')
      }
      stable()
      verifyScope?.()
      if (s.lib(l).seq !== seq) fail('资料已变化，请重新搜索')
    }
    expireDue(this)
    const visible = selected.slice(0, n).filter((hit) => {
      const row = s.row(l, hit.id)
      return row.status === 'available' && !row.review && row.revision === hit.revision
    })
    return { mode, warning, filtered, reranked, items: visible }
  }
  // Panel filters intersect. The resulting document scope is shared by
  // keyword, symbol, graph and semantic candidates before final ranking.
  searchScope(l: string, input: Row, ids?: string[]) {
    const range = searchFilter.parse(input)
    if (
      !ids &&
      !range.sourceId &&
      !range.projectId &&
      !range.content &&
      !range.format &&
      !range.updatedSince &&
      !range.tags.length
    )
      return
    const { where, args } = this.conditions({
      libraryId: l,
      ...range,
      onlyAvailable: true,
      verified: true,
      ids,
    })
    const docIds = this.s
      .all(
        `SELECT p.id FROM kb_items p JOIN kb_lifecycle a USING(libraryId,id) WHERE ${where.join(' AND ')}`,
        ...args,
      )
      .map((p) => p.id as string)
    return { docIds, includeCode: true }
  }
  async lookup(
    l: string,
    query: string,
    n: number,
    signal: AbortSignal,
    docId?: string,
    localOnly = false,
    input: Row = {},
    noExternal = false,
    rerankTarget = '',
  ) {
    expireDue(this)
    const range = searchFilter.parse(input)
    const scope = this.searchScope(l, range, docId ? [docId] : undefined)
    const sequence = this.s.lib(l).seq
    const verify = () => {
      signal.throwIfAborted()
      if (this.s.lib(l).seq !== sequence) fail('资料或设置已变化，请重新搜索', 'REVOKED')
    }
    if (scope && !scope.docIds.length)
      return { items: [], warning: '', mode: 'local', range, emptyScope: true }
    const phrase = query
      .match(/^(?:"(.+)"|“(.+)”|「(.+)」)$/)
      ?.slice(1)
      .find(Boolean)
      ?.trim()
    const panel = { noExternal, rerankTarget, group: !docId, exact: !!phrase }
    const docs = await this.search(
      l,
      phrase || query,
      n,
      signal,
      true,
      scope,
      localOnly,
      !!scope,
      verify,
      panel,
    )
    verify()
    // Fallback never resends the query or pays for a second rerank.
    if (!phrase && !docs.items.length && !docs.reranked && !/^[A-Z0-9_]+$/.test(query)) {
      for (const term of alternatives(query)) {
        const other = await this.search(l, term, n, signal, true, scope, true, true, verify, {
          ...panel,
          exact: true,
        })
        verify()
        if (other.items.length) return { ...other, range, matched: term, warning: docs.warning }
      }
    }
    return { ...docs, range, matched: phrase }
  }
  async agent(op: string, i: Row, actor: Actor, signal?: AbortSignal) {
    expireDue(this)
    const scopes = () => this.grants(actor).filter((g) => !i.libraryId || g.libraryId === i.libraryId)
    const allowed = scopes()
    if (!allowed.length) fail('该调用没有可读知识库', 'FORBIDDEN')
    if (op === 'knowledge_add' && 'clientId' in actor && allowed.length === 1)
      return addDocument(this, actor.clientId, allowed[0], i, signal)
    const n = pageSize(i.limit ?? (op === 'knowledge_search' ? 8 : 20), 20)
    let result: Row = {}
    if (op === 'knowledge_search') {
      const query = required(i.query, 256)
      // The same agent may consult several libraries with a single query.
      // Never relay a possible source identifier to a document-only remote.
      const blockExternal = this.grants(actor).some(
        (g) =>
          g.raw &&
          (g.raw.picks?.length ||
            g.raw.strict ||
            !g.raw.all ||
            (g.raw.includeCode
              ? !!this.s.one('SELECT 1 FROM kb_code_files WHERE libraryId=? LIMIT 1', g.libraryId)
              : this.maySearchCode(g.libraryId, g.raw))),
      )
      const pending: { g: Row; rows: Row[]; priority: boolean; kind: 'doc' }[] = []
      const verify = () => {
        signal?.throwIfAborted()
        if (JSON.stringify(scopes()) !== JSON.stringify(allowed)) fail('访问权限已变更', 'REVOKED')
      }
      for (const { g, scope, priority } of searchPasses(allowed)) {
        verify()
        if (!g.raw) continue
        const { items } = await this.search(
          g.libraryId,
          query,
          n,
          signal,
          true,
          scope,
          false,
          blockExternal,
          verify,
        )
        pending.push({ g, rows: items, priority, kind: 'doc' })
      }
      verify()
      // Issue tickets only for returned matches. The most relevant citation
      // should be the first match visible beside the current composer.
      const selected: (() => Row | undefined)[] = []
      const seen = new Set<string>()
      // Merge the heads of the library rankings. This preserves each
      // library's rerank order, including any explicit legacy priorities.
      for (const first of [true, false]) {
        const queues = pending.filter((p) => p.priority === first && p.rows.length)
        while (queues.length && selected.length < n) {
          queues.sort((a, b) => b.rows[0].score - a.rows[0].score)
          const { g, rows, kind } = queues[0]
          const hit = rows.shift()!
          if (!rows.length) queues.shift()
          const key = JSON.stringify([g.libraryId, hit.id, hit.revision, hit.segment, hit.offset])
          if (seen.has(key)) continue
          seen.add(key)
          selected.push(() => agentHit(this.s, actor, g, hit, kind))
        }
      }
      const results = selected
        .reverse()
        .map((select) => select())
        .filter(Boolean)
        .reverse()
      result = { results, total: results.length }
    } else {
      if (op !== 'knowledge_read') fail('调用未获授权', 'FORBIDDEN')
      signal?.throwIfAborted()
      const ticket = required(i.pageId)
      // A ticket identifies one version in a single library. Multi-library
      // sessions do not need to repeat the library ID when following a hit.
      let fragment
      for (const grant of allowed) {
        if (!grant.raw) continue
        fragment = readExcerpt(this.s, actor, grant, ticket, i)
        if (fragment) {
          recordUse(this.s, grant.libraryId, fragment.page.docId)
          break
        }
      }
      if (!fragment) fail('请重新检索当前授权范围内的原文后再阅读', 'READ_SCOPE')
      result = fragment
    }
    signal?.throwIfAborted()
    if (JSON.stringify(scopes()) !== JSON.stringify(allowed)) fail('访问权限已变更', 'REVOKED')
    return result
  }
  export(l: string) {
    const s = this.s,
      lib = s.lib(l),
      documents: Row[] = []
    s.paths.require('library', l)
    let size = 0
    for (const row of s.db
      .prepare(
        "SELECT id,title,revision,location,sourceId FROM kb_items WHERE libraryId=? AND kind='doc' AND status='available' AND review=0 AND NOT EXISTS(SELECT 1 FROM kb_code_files f WHERE f.libraryId=kb_items.libraryId AND f.id=kb_items.id) ORDER BY id",
      )
      .iterate(l)) {
      const id = String(row.id)
      const entry = {
        id,
        name: row.title,
        revision: row.revision,
        ...publicOrigin(s, l, id, String(row.revision), String(row.sourceId)),
        location: publicLocator(row.location) || row.title,
        text: s.version(l, id, String(row.revision)).text,
        tags: s.marks(l, id).map((t) => t.label),
      }
      size += Buffer.byteLength(JSON.stringify(entry))
      if (size > 10 * 1024 * 1024) fail('快照大于 10 MiB，请改用实时连接')
      documents.push(entry)
    }
    const data = { schemaVersion: 2, library: { id: l, name: lib.name }, documents }
    if (Buffer.byteLength(JSON.stringify(data)) > 10 * 1024 * 1024) fail('快照大于 10 MiB，请改用实时连接')
    return data
  }
}
