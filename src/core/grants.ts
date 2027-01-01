import { treeChoices, matchedSources } from './picker.ts'
import { accessSync, constants, statSync } from 'node:fs'
import {
  recentChoice,
  documentChoices,
  initSelection,
  pickedDetails,
  picksFilter,
  recordSelection,
  targets,
  bumpSession,
  sessionOptions,
  sessionChoices,
  type Picked,
} from './selection.ts'
import { prefer } from '../core/demand.ts'
import { lifecycle } from './lifecycle.ts'
import { z } from 'zod'
import type { Catalog } from './catalog.ts'
import { relevance, retrievalSettings } from './relevance.ts'
import { retrievalTerms } from './retrieval.ts'
import { positionRequested, readWindow } from './document-read.ts'
import { type Actor, type Row, type Store, fail, guard, required, uid, pageSize, hash } from './store.ts'

// Additional access is opt-in. Existing grants have no row here. Parent keys
// cascade on revocation, library deletion and backup recovery.
export function initGrants(s: Store) {
  initSelection(s)
  s.db.exec(`
    CREATE TABLE IF NOT EXISTS kb_session_evidence(
      session TEXT NOT NULL,ticket TEXT PRIMARY KEY,libraryId TEXT NOT NULL,version INTEGER NOT NULL,
      id TEXT NOT NULL,revision TEXT NOT NULL,segment INTEGER,offset INTEGER NOT NULL,length INTEGER NOT NULL,
      digest TEXT NOT NULL,locator TEXT,label TEXT);
    CREATE INDEX IF NOT EXISTS kb_session_evidence_session ON kb_session_evidence(session);
    CREATE TABLE IF NOT EXISTS kb_session_scope (
      session TEXT NOT NULL, libraryId TEXT NOT NULL, scope TEXT NOT NULL,
      PRIMARY KEY(session,libraryId),
      FOREIGN KEY(session,libraryId) REFERENCES kb_grants(session,libraryId) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS kb_client_scope (
      clientId TEXT PRIMARY KEY REFERENCES kb_clients(id) ON DELETE CASCADE,
      scope TEXT, lastCall INTEGER);
    CREATE TABLE IF NOT EXISTS kb_session_retrieval (
      session TEXT PRIMARY KEY, mode TEXT NOT NULL CHECK (mode IN ('smart','priority','manual')));
    DELETE FROM kb_session_retrieval WHERE NOT EXISTS (
      SELECT 1 FROM kb_grants g JOIN kb_libraries l ON g.libraryId=l.id
      LEFT JOIN kb_session_scope a ON g.session=a.session AND g.libraryId=a.libraryId
      LEFT JOIN kb_session_picks k ON g.session=k.session AND g.libraryId=k.libraryId
      WHERE g.session=kb_session_retrieval.session AND l.deleted=0 AND (a.scope IS NOT NULL OR k.picks IS NOT NULL));
  `)
}
const idList = z.array(z.string().min(1).max(512))
const ids = idList.max(1000).default([])
const scope = z.strictObject({
  includeCode: z.boolean().optional(),
  all: z.boolean().default(false),
  docIds: ids,
  sourceIds: idList.default([]),
  tagIds: ids,
})
const stored = scope.extend({ deep: z.boolean().optional(), schema: z.literal(2).optional() })
export type DocumentScope = Partial<z.infer<typeof scope>> & { picks?: Picked[]; strict?: boolean }

// Explicit full-library access is independent of the old page permission.
// Only opaque identifiers belonging to this library may be selected.
export function rawScope(s: Store, l: string, input: unknown, previous?: string) {
  if (input == null) return undefined
  const raw = scope.parse(input)
  for (const key of ['docIds', 'sourceIds', 'tagIds'] as const) raw[key] = [...new Set(raw[key])]
  if (raw.all && (raw.docIds.length || raw.sourceIds.length || raw.tagIds.length))
    fail('请选择整库或指定范围')
  if (raw.docIds.length) {
    // Historic per-document scopes can be narrowed, never created or extended.
    const retained = new Set(previous ? stored.parse(JSON.parse(previous)).docIds : [])
    if (raw.docIds.some((id) => !retained.has(id))) fail('请选择知识库、知识源或标签')
  }
  if (
    raw.sourceIds.length &&
    s.one(
      'SELECT count(*) n FROM sync_sources WHERE libraryId=? AND deleted=0 AND id IN (SELECT value FROM json_each(?))',
      l,
      JSON.stringify(raw.sourceIds),
    )!.n !== raw.sourceIds.length
  )
    fail('所选知识源已不可用，请重新选择')
  for (const id of raw.tagIds)
    if (!s.one('SELECT 1 FROM kb_tags WHERE libraryId=? AND id=?', l, id))
      fail('所选标签已不可用，请重新选择')
  if (raw.all || raw.docIds.length || raw.sourceIds.length || raw.tagIds.length)
    return JSON.stringify({ ...raw, schema: 2 })
}

// Include sources or tags dynamically, even after a sync. Recheck the scope for
// every read, not only on search, including when a tag is removed from a document.
export function scopeFilter(alias: string, raw: DocumentScope): { sql: string; args: string[] } {
  if (raw.strict) {
    const full = scopeFilter(alias, { ...raw, strict: false })
    const chosen = picksFilter(
      alias,
      (raw.picks || []).filter((p) => p.focus),
    )
    return { sql: '((' + full.sql + ') AND ' + chosen.sql + ')', args: [...full.args, ...chosen.args] }
  }
  if (raw.picks?.length) {
    const { picks, ...rest } = raw
    const base = scopeFilter(alias, rest)
    const added = picksFilter(
      alias,
      picks.filter((p) => p.added),
    )
    return { sql: '((' + base.sql + ') OR ' + added.sql + ')', args: [...base.args, ...added.args] }
  }
  const visible =
    raw.includeCode === true
      ? '1'
      : 'NOT EXISTS(SELECT 1 FROM kb_code_files cf WHERE cf.libraryId=' +
        alias +
        '.libraryId AND cf.id=' +
        alias +
        '.id)'
  if (raw.all === true) return { sql: visible, args: [] as string[] }
  const clauses: string[] = []
  const args: string[] = []
  if (raw.docIds?.length) {
    clauses.push(alias + '.id IN (SELECT value FROM json_each(?))')
    args.push(JSON.stringify(raw.docIds))
  }
  if (raw.sourceIds?.length) {
    clauses.push(`${alias}.sourceId IN (SELECT src.id FROM sync_sources src
     WHERE src.libraryId=${alias}.libraryId AND src.deleted=0 AND src.id IN (SELECT value FROM json_each(?)))`)
    args.push(JSON.stringify(raw.sourceIds))
  }
  if (raw.tagIds?.length) {
    clauses.push(`EXISTS (SELECT 1 FROM kb_marks m WHERE m.libraryId=${alias}.libraryId AND m.item=${alias}.id
     AND m.tag IN (SELECT value FROM json_each(?)))`)
    args.push(JSON.stringify(raw.tagIds))
  }
  return { sql: clauses.length ? visible + ' AND (' + clauses.join(' OR ') + ')' : '0', args }
}

function expand(s: Store, row: Row, describe = false): Row {
  const { scope: serialized, picks, ...grant } = row
  if (picks) {
    const base = expand(s, { ...grant, scope: serialized }, describe)
    const items: Picked[] = JSON.parse(picks)
    const raw = { ...base.raw, picks: items }
    const result: Row = { ...base, raw, access: 'read' }
    if (describe) {
      result.picked = pickedDetails(s, grant.libraryId, items).map((p) => {
        if (p.kind !== 'doc') return p
        const other = { ...raw, picks: items.filter((q) => q.kind !== 'doc') }
        return { ...p, covered: !!eligible(s, { libraryId: grant.libraryId, raw: other }, p.id) }
      })
    }
    return result
  }
  if (!serialized) return { ...grant, access: 'off' }
  const { schema, deep, ...raw } = stored.parse(JSON.parse(serialized))
  const l = grant.libraryId
  // Reading a previously selected document now always includes navigation.
  // A pre-upgrade manager never gains a new document-writing capability.
  const managed = schema === 2 && grant.access === 'manage' && !raw.sourceIds.length && !raw.docIds.length
  // A select-all may span many pages. Check the complete source set in one
  // statement, without treating an empty or removed set as an entire library.
  const sourceRows = raw.sourceIds.length
    ? s.all(
        `SELECT id,name${describe ? ",(SELECT count(*) FROM kb_items p WHERE p.sourceId=src.id AND p.libraryId=src.libraryId AND p.kind='doc' AND p.status='available') AS count" : ''}
       FROM sync_sources src WHERE libraryId=? AND deleted=0 AND id IN (SELECT value FROM json_each(?))`,
        l,
        JSON.stringify(raw.sourceIds),
      )
    : []
  const sources = new Map(sourceRows.map((r) => [r.id, r]))
  if (describe) {
    grant.documents = raw.docIds.map(
      (id) =>
        s.one(
          "SELECT id,title AS name FROM kb_items WHERE id=? AND libraryId=? AND kind='doc' AND status='available'",
          id,
          l,
        ) || { id, name: '资料已不可用' },
    )
    grant.sources = raw.sourceIds.map(
      (id) => sources.get(id) || { id, name: '来源已停用', removed: true, count: 0 },
    )
    grant.tags = raw.tagIds.map(
      (id) =>
        s.one('SELECT id,label AS name FROM kb_tags WHERE libraryId=? AND id=?', l, id) || {
          id,
          name: '标签已移除',
          removed: true,
        },
    )
  }
  raw.sourceIds = raw.sourceIds.filter((id) => sources.has(id))
  raw.tagIds = raw.tagIds.filter((id) => s.one('SELECT 1 FROM kb_tags WHERE libraryId=? AND id=?', l, id))
  if (managed && (raw.all || raw.tagIds.length)) {
    const allowedTags = raw.tagIds.map(
      (id) => s.one('SELECT label FROM kb_tags WHERE libraryId=? AND id=?', l, id)!.label,
    )
    return { ...grant, access: 'manage', raw, allowedTags }
  }
  return { ...grant, access: 'read', raw }
}
export function clientInfo(s: Store, r: Row) {
  return expand(s, r, true)
}
export function actorGrants(s: Store, actor: Actor): Row[] {
  const rows =
    'clientId' in actor
      ? s.all(
          `SELECT c.libraryId,c.id clientId,c.id version,c.access,c.name,a.scope FROM kb_clients c
    JOIN kb_libraries l ON l.id=c.libraryId JOIN kb_client_scope a ON c.id=a.clientId
    WHERE c.id=? AND c.expires IS NULL AND l.deleted=0 AND a.scope IS NOT NULL`,
          actor.clientId,
        )
      : s.all(
          `SELECT g.*,a.scope,k.picks FROM kb_grants g JOIN kb_libraries l ON g.libraryId=l.id
    LEFT JOIN kb_session_scope a ON a.libraryId=g.libraryId AND a.session=g.session
    LEFT JOIN kb_session_picks k ON k.libraryId=g.libraryId AND k.session=g.session
    WHERE g.session=? AND l.deleted=0 AND (a.scope IS NOT NULL OR k.picks IS NOT NULL) ORDER BY g.libraryId`,
          actor.sessionId,
        )
  if ('clientId' in actor) return rows.map((r) => expand(s, r))
  const options = sessionOptions(s, actor.sessionId)
  return rows.map((r) => sessionScope(s, r, options)).filter((r) => !r.raw.strict || r.focus)
}
function sessionScope(s: Store, r: Row, options: Row, describe = false): Row {
  const grant = expand(s, r, describe)
  const raw = { ...grant.raw, strict: !!options.strict }
  const focus = raw.picks?.some((p: Picked) => p.focus) ? { ...raw, strict: true } : undefined
  return { ...grant, raw, focus, generation: options.version }
}
export function eligible(s: Store, g: Row, id: string, revision?: string) {
  if (!g.raw) return
  const { sql, args } = scopeFilter('p', g.raw)
  const row = s.one(
    `SELECT p.id,p.title,p.revision,p.kind,p.sourceId FROM kb_items p
    WHERE p.libraryId=? AND p.id=? AND p.kind='doc' AND p.status='available' AND p.review=0 AND ${sql}`,
    g.libraryId,
    id,
    ...args,
  )
  if (row && (!revision || row.revision === revision)) return row
}
export function visibility(s: Store, g?: Row) {
  if (!g?.raw) return 'empty'
  try {
    s.paths.require('library', g.libraryId)
  } catch {
    return 'offline'
  }
  const { sql, args } = scopeFilter('p', g.raw)
  const readable = s.one(
    `SELECT 1 FROM kb_items p WHERE p.libraryId=? AND p.kind='doc' AND p.status='available' AND p.review=0 AND ${sql} LIMIT 1`,
    g.libraryId,
    ...args,
  )
  return readable ? 'ready' : 'empty'
}

export function publicLocator(value: unknown) {
  if (
    typeof value === 'string' &&
    value.length <= 160 &&
    /^(?:第 [1-9]\d{0,3} 章 · [\p{L}\p{M}\p{N} ._()（）-]{1,96}\.(?:x?html?|svg)|文件 [1-9]\d{0,3} · [\p{L}\p{M}\p{N} ._()（）-]{1,96}\.[a-z]{2,8} · 第 [1-9]\d{0,7}(?:–[1-9]\d{0,7} 行| 段))$/iu.test(
      value,
    )
  )
    return value
  if (typeof value === 'string' && /^第 [1-9]\d{0,5} 个单元格 · 第 [1-9]\d{0,7}–[1-9]\d{0,7} 行$/.test(value))
    return value
  if (
    typeof value === 'string' &&
    /^(?:第 [1-9]\d{0,4} 张幻灯片|工作表 [\p{L}\p{N} ._()（）-]{1,64} · [A-Z]{1,3}[1-9]\d{0,6})$/u.test(value)
  )
    return value
  if (
    typeof value === 'string' &&
    value.length <= 256 &&
    /^主题 [1-9]\d{0,4} · [\p{L}\p{M}\p{N} ._()（）›–·-]+\.x?html?$/iu.test(value)
  )
    return value
  return typeof value === 'string' &&
    value.length <= 80 &&
    /^(?:第 *\d+(?: *[-–—] *\d+)? *(?:页|段|行|节)|图片 *\d+)(?: *· *(?:视觉解析|文字识别|模型转写))?(?: *· *待核对)?$/.test(
      value.trim(),
    )
    ? value.trim()
    : undefined
}
export function publicUrl(value: unknown) {
  if (typeof value !== 'string') return
  const url = URL.parse(value)
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) return
  url.search = ''
  url.hash = ''
  return url.href
}

// Read provenance only after scope and revision validation. The sync key
// is relative for files, but may be an opaque external ID for scripts.
// Never pass kb_items.path/location, credentials or the source root through.
export function publicOrigin(s: Store, libraryId: string, id: string, revision: string, sourceId: string) {
  if (sourceId === 'manual') return { sourceId, source: '手动添加', sourceKind: 'manual' }
  const row = s.one(
    `SELECT a.name,a.kind,d.key,d.remote,d.url FROM sync_sources a JOIN sync_docs d ON d.sourceId=a.id
     WHERE a.libraryId=? AND a.id=? AND a.deleted=0 AND d.id=? AND d.revision=? AND d.status='available'`,
    libraryId,
    sourceId,
    id,
    revision,
  )
  if (!row) return {}
  const source = /^(?:[/\\]|[a-z]:|[\w+.-]+:\/\/)/i.test(row.name) ? '知识源' : row.name
  const base = { sourceId, source, sourceKind: row.kind }
  if (row.kind === 'wiki') {
    const url = publicUrl(row.url)
    return url ? { ...base, url } : base
  }
  const relativePath =
    typeof row.key === 'string' &&
    row.key.length <= 4096 &&
    !/[:\\\p{Cc}]|(?:^|\/)(?:\.{0,2})(?:\/|$)/u.test(row.key)
      ? row.key
      : undefined
  const commit =
    row.kind === 'git' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(row.remote) ? row.remote : undefined
  return { ...base, ...(relativePath ? { relativePath } : {}), ...(commit ? { commit } : {}) }
}

// A reference is an opaque ticket to the excerpt already returned in this
// session. An expansion rechecks the current grant and document revision.
type Ticket = {
  actor: string
  libraryId: string
  version: string | number
  id: string
  revision: string
  quote: string
  locator?: string
  segment?: number
  offset?: number
  kind: string
  label?: string
  local?: boolean
  turn?: string
}
type Turn = { id: string; scope: string; anchor?: string }
const evidenceWindow = 80
const turns = new WeakMap<Store, Map<string, Turn>>()
const recent = new WeakMap<Store, Map<string, Ticket>>()
const key = (a: Actor) => ('sessionId' in a ? 's:' + a.sessionId : 'c:' + a.clientId)
function remember(s: Store, actor: Actor, g: Row, r: Row, kind: string, quote: string, local = false) {
  if (!quote) return
  const records = recent.get(s) ?? new Map<string, Ticket>()
  recent.set(s, records)
  const ticket = uid()
  let label: string | undefined
  if (!local && 'sessionId' in actor && Number.isSafeInteger(r.offset)) {
    const session = actor.sessionId
    const last = s.one(
      'SELECT rowid,label FROM kb_session_evidence WHERE session=? ORDER BY rowid DESC LIMIT 1',
      session,
    )
    label = '〔资料' + (Number(last?.label?.match(/\d+/)?.[0] || 0) + 1) + '〕'
    s.run(
      'INSERT INTO kb_session_evidence VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
      session,
      ticket,
      g.libraryId,
      g.version,
      r.id,
      r.revision,
      r.segment ?? null,
      r.offset,
      quote.length,
      hash(quote),
      publicLocator(r.locator) ?? null,
      label,
    )
    s.run(
      'DELETE FROM kb_session_evidence WHERE rowid IN (SELECT rowid FROM kb_session_evidence WHERE session=? ORDER BY rowid DESC LIMIT -1 OFFSET ?)',
      session,
      evidenceWindow,
    )
  }
  records.set(ticket, {
    label,
    actor: key(actor),
    libraryId: g.libraryId,
    version: g.version,
    id: r.id,
    revision: r.revision,
    quote,
    locator: publicLocator(r.locator),
    segment: r.segment,
    offset: r.offset,
    kind,
    local,
    turn: 'sessionId' in actor ? turns.get(s)?.get(actor.sessionId)?.id : undefined,
  })
  if (records.size > 500) records.delete(records.keys().next().value!)
  return ticket
}
function coverageDetails(s: Store, l: string, id: string, revision: string) {
  const meta = s.one(
    'SELECT meta FROM kb_extract WHERE libraryId=? AND id=? AND revision=?',
    l,
    id,
    revision,
  )?.meta
  if (!meta) return {}
  const quality = JSON.parse(meta)
  if (!['sparse', 'partial'].includes(quality.level)) return {}
  const missing: number[] = quality.emptyPages || []
  const sparse: number[] = quality.sparsePages || []
  const pages = (values: number[]) => values.slice(0, 32).join('、') + (values.length > 32 ? '…' : '')
  const coverage = [
    '仅部分正文可用，不能据此判断全文',
    quality.pageCount ? '有文字 ' + quality.textPages + '/' + quality.pageCount + ' 页' : '',
    missing.length ? '缺少正文页 ' + pages(missing) : '',
    sparse.length ? '文字稀少页 ' + pages(sparse) : '',
  ]
    .filter(Boolean)
    .join(' · ')
  return { partial: true, coverage }
}
export function agentHit(s: Store, actor: Actor, g: Row, r: Row, kind: string) {
  const item = eligible(s, g, r.id, r.revision)
  if (!item || item.kind !== kind) return
  const quote = String(r.quote || r.excerpt || '')
    .trim()
    .slice(0, 1000)
  const locator = publicLocator(r.locator)
  if (!quote) return
  const ticket = remember(s, actor, g, r, kind, quote)
  const origins = r.origins?.flatMap((origin: Row) => {
    const p = eligible(s, g, origin.id, origin.revision)
    return p ? [{ name: p.title, ...publicOrigin(s, g.libraryId, p.id, p.revision, p.sourceId) }] : []
  })
  return {
    libraryId: g.libraryId,
    kind,
    id: item.id,
    docId: item.id,
    ...(r.hops ? { hops: r.hops } : {}),
    pageId: ticket,
    citation: ticket && recent.get(s)?.get(ticket)?.label,
    ...(origins?.length > 1 ? { origins } : {}),
    revision: item.revision,
    name: item.title,
    ...publicOrigin(s, g.libraryId, item.id, item.revision, item.sourceId),
    ...(r.code ? { code: r.code } : {}),
    locator,
    segment: r.segment,
    offset: r.offset,
    deepRead: true,
    ...coverageDetails(s, g.libraryId, item.id, item.revision),
    quote,
    excerpt: quote,
  }
}
function resolveTicket(s: Store, actor: Actor, g: Row, ticket: string) {
  let t = recent.get(s)?.get(ticket)
  if (!t && 'sessionId' in actor) {
    const r = s.one(
      'SELECT * FROM kb_session_evidence WHERE session=? AND ticket=? AND libraryId=? AND version=?',
      actor.sessionId,
      ticket,
      g.libraryId,
      g.version,
    )
    if (r && eligible(s, g, r.id, r.revision)) {
      const v = s.version(g.libraryId, r.id, r.revision)
      const text = r.segment == null ? v.text : v.segments[r.segment]?.text
      const quote = text?.slice(r.offset, r.offset + r.length)
      if (quote && hash(quote) === r.digest) {
        t = { ...r, actor: key(actor), kind: 'doc', quote, segment: r.segment ?? undefined } as Ticket
        const records = recent.get(s) ?? new Map<string, Ticket>()
        records.set(ticket, t)
        if (records.size > 500) records.delete(records.keys().next().value!)
        recent.set(s, records)
      }
    }
  }
  if (!t || t.actor !== key(actor) || t.libraryId !== g.libraryId || t.version !== g.version) return
  s.paths.require('library', g.libraryId)
  const row = eligible(s, g, t.id, t.revision)
  if (row && row.kind === t.kind) return { ...t, title: row.title, sourceId: row.sourceId }
}
export function readExcerpt(s: Store, actor: Actor, g: Row, ticket: string, input: Row) {
  const hit = resolveTicket(s, actor, g, ticket)
  if (!hit || hit.local || hit.kind !== 'doc') return
  const { id, libraryId, title, revision, quote, locator } = hit
  const code = s.one(
    'SELECT path,language,remote,sourceId FROM kb_code_files WHERE libraryId=? AND id=? AND revision=?',
    libraryId,
    id,
    revision,
  )
  const origin = publicOrigin(s, libraryId, id, revision, hit.sourceId)
  const metadata = { ...origin, ...(code ? { code } : {}), ...coverageDetails(s, libraryId, id, revision) }
  if (positionRequested(input)) {
    const { chunks, ...navigation } = readWindow(
      s,
      ticket,
      s.version(libraryId, id, revision),
      hit.segment ?? 0,
      input,
    )
    const records = recent.get(s)!
    // A long sequential read can add many citations. Keep the anchor live
    // without changing the turn in which the initial search occurred.
    const anchor = records.get(ticket)!
    records.delete(ticket)
    records.set(ticket, anchor)
    const sources: Row[] = chunks.map((c) => ({
      doc: id,
      title,
      ...origin,
      locator: publicLocator(c.location) || '第 ' + ((c.segment ?? 0) + 1) + ' 段',
      sourceRev: revision,
      quote: c.quote,
      segment: c.segment,
      offset: c.offset,
      stale: false,
    }))
    let text = ''
    for (const [index, r] of sources.entries()) {
      if (index && r.segment !== sources[index - 1].segment) text += '\n'
      text += r.quote
    }
    if ('sessionId' in actor)
      for (const r of [...sources].reverse())
        if (r.quote.trim()) {
          const ticket = remember(s, actor, g, { ...r, id, revision }, 'doc', r.quote)
          if (ticket) r.citation = recent.get(s)?.get(ticket)?.label
        }
    return {
      page: {
        kind: 'doc',
        id: ticket,
        docId: id,
        libraryId,
        name: title,
        ...metadata,
        revision,
        text,
        tags: [],
      },
      sources,
      ...navigation,
      needsReview: false,
    }
  }
  return {
    page: {
      kind: 'doc',
      id: ticket,
      docId: id,
      libraryId,
      name: title,
      ...metadata,
      revision,
      text: quote,
      tags: [],
    },
    sources: [
      {
        doc: id,
        title,
        ...origin,
        locator,
        segment: hit.segment,
        offset: hit.offset,
        sourceRev: revision,
        citation: hit.label,
        quote,
        stale: false,
      },
    ],
    needsReview: false,
  }
}

// Only the owner's permission dialog gets library-wide counts. They never go
// to a model, MCP client or scoped search result.
function inventory(s: Store, libraryId: string) {
  return s.one(
    `SELECT
       count(*) FILTER (WHERE kind='doc' AND status='available' AND review=0) AS docs,
       count(*) FILTER (WHERE kind='doc' AND status IN ('missing','error')) AS issues
     FROM kb_items WHERE libraryId=?`,
    libraryId,
  )
}

function retrievalMode(s: Store, session: string) {
  return s.one('SELECT mode FROM kb_session_retrieval WHERE session=?', session)?.mode ?? 'smart'
}

// The owner can open local matches. Tool callers only get ordinary tool
// results after approval. A preflight ticket cannot be used by knowledge_read.
export function searchPasses(grants: Row[]) {
  return [
    ...grants.filter((g) => g.focus).map((g) => ({ g, scope: g.focus, priority: true })),
    ...grants
      .filter(
        (g) =>
          !g.focus ||
          (!g.raw.strict &&
            (g.raw.all ||
              g.raw.sourceIds?.length ||
              g.raw.docIds?.length ||
              g.raw.tagIds?.length ||
              g.raw.picks?.some((p: Picked) => !p.focus && p.added))),
      )
      .map((g) => ({ g, scope: g.raw, priority: false })),
  ]
}
export async function sessionPreflight(
  catalog: Catalog,
  actor: { sessionId: string },
  input: Row,
  signal: AbortSignal,
) {
  const s = catalog.s
  const session = required(actor.sessionId, 256)
  const grants = actorGrants(s, actor)
  if (!grants.length) fail('会话未获授权', 'FORBIDDEN')
  const mode = retrievalMode(s, session)
  const records = turns.get(s) ?? new Map<string, Turn>()
  turns.set(s, records)
  s.run('DELETE FROM kb_session_evidence WHERE session=?', session)
  const previous = records.get(session)
  const turn: Turn = { id: uid(), scope: JSON.stringify(grants) }
  records.delete(session)
  records.set(session, turn)
  if (records.size > 500) records.delete(records.keys().next().value!)
  const status = (state: string, hits = 0) => ({ mode, state, hits, at: Date.now() })
  if (mode === 'manual') return status('manual')
  const terms = retrievalTerms(
    typeof input.question === 'string' ? input.question : '',
    previous?.scope === turn.scope ? previous?.anchor : undefined,
    mode === 'priority',
  )
  if (!terms) return status('skipped')
  for (const g of grants) {
    if (!g.raw) continue
    const l = g.libraryId
    if (!g.raw.strict) {
      if (g.raw.all) prefer(s.db, l)
      for (const source of g.raw.sourceIds || []) prefer(s.db, l, source)
    }
    const { sql, args } = scopeFilter('p', g.raw)
    for (const row of s.all(
      `SELECT p.id,p.sourceId FROM kb_items p
      WHERE p.libraryId=? AND p.kind='doc' AND p.status IN ('available','error')
      AND (p.id IN (SELECT value FROM json_each(?)) OR instr(lower(?),lower(p.title))>0)
      AND (${sql}) LIMIT 32`,
      l,
      JSON.stringify([
        ...(g.raw.docIds || []),
        ...(g.raw.picks || []).filter((p: Picked) => p.kind === 'doc' && p.focus).map((p: Picked) => p.id),
      ]),
      String(input.question || '').slice(0, 500),
      ...args,
    ))
      prefer(s.db, l, row.sourceId, row.id)
  }
  // Extracted terms nominate local candidates. Check their support for
  // the question as a whole before signaling a match to a smart session.
  const subject = String(input.question || '')
    .slice(0, 256)
    .split(/[?？。!！\n]/, 1)[0]
  const checks = new Map<string, (row: Row) => boolean>()
  const candidates = new Map<string, { g: Row; row: Row; term: string }>()
  const deadline = Date.now() + 950
  let failed = false
  outer: for (const term of terms) {
    for (const { g, scope } of searchPasses(grants)) {
      if (!g.raw) continue
      if (Date.now() > deadline) {
        failed = true
        break outer
      }
      try {
        const result = await catalog.search(g.libraryId, term, 2, signal, true, scope, true)
        let matches = checks.get(g.libraryId)
        if (!matches) {
          const { settings } = retrievalSettings(s, g.libraryId)
          const { coverage } = relevance(subject, settings)
          matches = (row) => !settings.filter || mode === 'priority' || coverage(row) >= settings.minimum
          checks.set(g.libraryId, matches)
        }
        for (const row of result.items) {
          if (term !== previous?.anchor && !matches(row)) continue
          if (
            !row.quote ||
            (!(row.code && row.score > 0) &&
              !(row.quote.toLowerCase().includes(term) || row.name.toLowerCase().includes(term)))
          )
            continue
          const id = JSON.stringify([g.libraryId, row.id])
          if (!candidates.has(id)) candidates.set(id, { g, row, term })
          if (candidates.size >= 3) break outer
        }
      } catch {
        signal.throwIfAborted()
        failed = true
      }
    }
    if (candidates.size) break
  }
  signal.throwIfAborted()
  if (
    records.get(session) !== turn ||
    JSON.stringify(actorGrants(s, actor)) !== turn.scope ||
    mode !== retrievalMode(s, session)
  )
    fail('访问权限已变更', 'REVOKED')
  let hits = 0,
    partial = 0
  for (const { g, row, term } of [...candidates.values()].reverse()) {
    if (!eligible(s, g, row.id, row.revision)) continue
    remember(s, actor, g, row, row.kind, row.quote, true)
    turn.anchor = term
    if (row.partial) partial++
    hits++
  }
  return { ...status(hits ? 'matched' : failed ? 'failed' : 'empty', hits), partial }
}

function updateGrant(s: Store, session: string, input: Row) {
  const l = required(input.libraryId)
  s.lib(l)
  const current = s.one(
    `SELECT g.version,a.scope FROM kb_grants g LEFT JOIN kb_session_scope a
 ON a.libraryId=g.libraryId AND a.session=g.session WHERE g.libraryId=? AND g.session=?`,
    l,
    session,
  )
  guard(current || { version: 0 }, input)
  if (input.access !== undefined && !['off', 'read'].includes(input.access)) fail('仅支持只读授权')
  if (input.raw === undefined && input.access !== 'off') fail('请选择授权范围或明确撤销授权')
  const serialized = rawScope(s, l, input.raw, current?.scope)
  const version = (current?.version ?? 0) + 1
  // Keep the legacy column off. It never conveys document rights, even if an
  // older plugin version subsequently opens this database.
  s.run(
    "INSERT INTO kb_grants VALUES(?,?, 'off',?) ON CONFLICT(session,libraryId) DO UPDATE SET access='off', version=excluded.version",
    session,
    l,
    version,
  )
  s.run('DELETE FROM kb_session_scope WHERE session=? AND libraryId=?', session, l)
  if (!serialized) s.run('DELETE FROM kb_session_picks WHERE session=? AND libraryId=?', session, l)
  if (serialized) s.run('INSERT INTO kb_session_scope VALUES(?,?,?)', session, l, serialized)
  bumpSession(s, session)
  s.touch(l, serialized ? 'grant.read' : 'grant.off', session)
  return expand(s, { libraryId: l, version, scope: serialized })
}

// The ordinary page and the bulk action share one filter. Bulk selection
// snapshots explicit IDs at click time, never a wildcard over future sources.
function choices(s: Store, i: Row) {
  if (i.kind === 'tree') return treeChoices(s, i)
  if (i.kind === 'doc' || i.kind === 'project') return documentChoices(s, i)
  const kind = z.enum(['source', 'library']).parse(i.kind)
  const query = String(i.query ?? '')
    .trim()
    .toLowerCase()
    .slice(0, 256)
  const scoped = !!i.libraryId
  if (scoped) s.lib(required(i.libraryId))
  const cursor = Math.max(0, Math.trunc(Number(i.cursor) || 0))
  const n = pageSize(i.limit)
  const library = kind === 'library'
  const from = library
    ? 'FROM kb_libraries l WHERE l.deleted=0 AND instr(lower(l.name),?)'
    : `FROM sync_sources src JOIN kb_libraries l ON l.id=src.libraryId
       WHERE l.deleted=0 AND src.deleted=0 AND (instr(lower(src.name),?)${scoped ? '' : ' OR instr(lower(l.name),?)'})`
  const where = from + (scoped ? ' AND l.id=?' : '')
  const args = [query, ...(!library && !scoped ? [query] : []), ...(scoped ? [i.libraryId] : [])]
  const fields = library
    ? "l.id,l.name,l.id libraryId,l.version revision,'library' kind,1 code"
    : "src.id,src.name,src.libraryId,l.name libraryName,src.revision,'source' kind,1 code"
  if (i.all === true) {
    const items = s.all('SELECT ' + fields + ' ' + where, ...args)
    return { items, total: items.length }
  }
  const total = s.one('SELECT count(*) n ' + where, ...args)!.n
  const order = 'recent DESC,' + (library ? 'l.name,l.id' : 'l.name,src.name,src.id')
  const items = s.all(
    `SELECT ${fields},${recentChoice(kind, library ? 'l.id' : 'src.id')} ${where} ORDER BY ${order} LIMIT ? OFFSET ?`,
    ...args,
    n,
    cursor,
  )
  return { items, total, ...(cursor + n < total ? { nextCursor: String(cursor + n) } : {}) }
}

export function grantCall(s: Store, op: string, i: Row): Row {
  if (op === 'grant.preview') {
    const { sql, args } = scopeFilter('p', scope.parse(i.raw))
    return s.one(
      `SELECT count(*) AS count FROM kb_items p WHERE libraryId=? AND kind='doc' AND status='available' AND review=0 AND ${sql}`,
      i.libraryId,
      ...args,
    )!
  }
  if (op === 'grant.choices') return choices(s, i)
  if (op === 'grant.sources') return choices(s, { ...i, kind: 'source', libraryId: undefined, all: false })

  const session = required(i.sessionId, 256),
    actor = { sessionId: session }
  if (op === 'grant.pick') {
    if (i.bulk) {
      const { items, signature } = matchedSources(s, i.bulk)
      if (signature !== i.bulk.signature) fail('匹配的来源已变化，请重新核对')
      i = {
        ...i,
        groups: [
          {
            libraryId: i.bulk.libraryId,
            changes: items.map(({ id, revision }) => ({
              item: { id, revision: String(revision), kind: 'source', code: true },
              add: i.bulk.add === true,
              action: i.bulk.exclude ? 'exclude' : 'choose',
            })),
          },
        ],
      }
    }
    const undo = recordSelection(s, session, i)
    turns.get(s)?.delete(session)
    return { version: sessionOptions(s, session).version, undo }
  }
  if (op === 'grant.check') {
    const grants = actorGrants(s, actor)
    return { read: !!grants.length, version: sessionOptions(s, session).version }
  }
  if (op === 'grant.mode') {
    if (!actorGrants(s, actor).length) fail('请先为当前会话选择知识库资料')
    if (!['smart', 'priority', 'manual'].includes(i.mode)) fail('请选择检索方式')
    s.run('INSERT OR REPLACE INTO kb_session_retrieval VALUES(?,?)', session, i.mode)
    return { mode: i.mode }
  }
  if (op === 'grant.set' || op === 'grant.batch') {
    const changes =
      op === 'grant.set'
        ? [i]
        : z
            .array(
              z.strictObject({
                libraryId: z.string().min(1).max(128),
                expectedRevision: z.number().int().nonnegative(),
                raw: scope.nullable(),
              }),
            )
            .parse(i.changes)
    if (new Set(changes.map((c) => c.libraryId)).size !== changes.length) fail('请勿重复选择同一知识库')
    const values = s.tx(() => {
      const updated = changes.map((c) => updateGrant(s, session, c))
      if (!actorGrants(s, actor).length) s.run('DELETE FROM kb_session_retrieval WHERE session=?', session)
      return updated
    })
    if (changes.length) turns.get(s)?.delete(session)
    if (op === 'grant.set') return values[0]
    return grantCall(s, 'grant.session', { sessionId: session })
  }
  if (op === 'grant.summary') {
    const grants = actorGrants(s, actor)
    return {
      ...availability(s, grants),
      selected: s
        .all(
          `SELECT g.libraryId,a.scope,k.picks FROM kb_grants g JOIN kb_libraries l ON l.id=g.libraryId AND l.deleted=0
        LEFT JOIN kb_session_scope a USING(session,libraryId) LEFT JOIN kb_session_picks k USING(session,libraryId)
        WHERE g.session=? AND (a.scope IS NOT NULL OR k.picks IS NOT NULL)`,
          session,
        )
        .reduce(
          (sum, row) =>
            sum + sessionChoices({ libraryId: row.libraryId, ...row }).filter((p) => p.added).length,
          0,
        ),
      associated: !!s.one(
        'SELECT 1 FROM kb_grants g LEFT JOIN kb_session_scope a USING(session,libraryId) LEFT JOIN kb_session_picks k USING(session,libraryId) WHERE g.session=? AND (a.scope IS NOT NULL OR k.picks IS NOT NULL) LIMIT 1',
        session,
      ),
    }
  }
  if (op === 'grant.session') {
    const rows = s.all(
      `SELECT g.libraryId,l.name,g.version,a.scope,k.picks FROM kb_grants g
      JOIN kb_libraries l ON g.libraryId=l.id LEFT JOIN kb_session_scope a ON a.libraryId=g.libraryId AND a.session=g.session
      LEFT JOIN kb_session_picks k ON k.libraryId=g.libraryId AND k.session=g.session
      WHERE g.session=? AND l.deleted=0 ORDER BY l.name`,
      session,
    )
    const versions = Object.fromEntries(rows.map((row) => [row.libraryId, row.version]))
    const options = sessionOptions(s, session)
    const grants: Row[] = rows
      .filter((row) => row.scope || row.picks)
      .map((row) => {
        const grant = sessionScope(s, row, options)
        const picked = pickedDetails(s, row.libraryId, sessionChoices({ libraryId: row.libraryId, ...row }))
        const overlap: Record<string, number> = {}
        if (picked.some((p) => p.added && ['doc', 'project', 'tag'].includes(p.kind))) {
          const subset = {
            ...grant.raw,
            all: false,
            sourceIds: [],
            picks: (grant.raw.picks || []).filter((p: Picked) => p.kind !== 'source' && p.kind !== 'library'),
          }
          const independent = scopeFilter('p', { ...subset, strict: false })
          const effective = scopeFilter('p', grant.raw)
          for (const r of s.all(
            `SELECT p.sourceId,count(*) n FROM kb_items p
             WHERE p.libraryId=? AND p.review=0 AND p.status='available' AND p.kind='doc'
             AND (${independent.sql}) AND (${effective.sql}) GROUP BY p.sourceId`,
            row.libraryId,
            ...independent.args,
            ...effective.args,
          ))
            overlap[r.sourceId] = r.n
        }
        return { ...grant, picked, overlap, visibility: visibility(s, grant) }
      })
    const hits: Row[] = []
    const localHits: Row[] = []
    const turn = turns.get(s)?.get(session)
    // The last turn survives a restart as offsets and a digest, never as
    // another copy of the original. Expiry exposes no title or document text.
    const stale = new Set<string>()
    for (const r of s.all(
      'SELECT * FROM kb_session_evidence WHERE session=? ORDER BY rowid DESC LIMIT ?',
      session,
      evidenceWindow,
    )) {
      const grant = grants.find((g) => g.libraryId === r.libraryId)
      if (!grant || grant.version !== r.version) {
        stale.add('本轮引用的授权已失效，请重新检索')
        continue
      }
      const now = s.one('SELECT revision,status FROM kb_items WHERE libraryId=? AND id=?', r.libraryId, r.id)
      if (!now || ['excluded', 'deleted'].includes(now.status)) {
        stale.add('引用原文已移除')
        continue
      }
      if (now.status === 'missing') {
        stale.add('引用原件离线，请重新连接知识源')
        continue
      }
      if (now.revision !== r.revision) {
        stale.add('版本已更新，无法核对原文')
        continue
      }
      if (grant.visibility === 'offline') {
        stale.add('引用所在库已离线，请重新连接原磁盘')
        continue
      }
      try {
        const hit = resolveTicket(s, actor, grant, r.ticket)
        if (!hit) {
          stale.add(
            eligible(s, grant, r.id, r.revision)
              ? '原句位置已失效，请重新检索'
              : '本轮引用已不可用或授权已失效',
          )
          continue
        }
        hits.push({
          id: hit.id,
          ticket: r.ticket,
          title: hit.title,
          locator: hit.locator,
          libraryId: hit.libraryId,
          label: r.label,
        })
      } catch {
        stale.add('引用原文暂不可读，请检查存储')
      }
    }
    for (const [ticket, t] of [...(recent.get(s) ?? [])].reverse()) {
      if (!t.local || !turn || t.actor !== key(actor) || t.turn !== turn.id) continue
      const grant = grants.find((g) => g.libraryId === t.libraryId)
      if (!grant || grant.visibility !== 'ready') continue
      const hit = resolveTicket(s, actor, grant, ticket)
      if (hit)
        localHits.push({
          id: hit.id,
          ticket,
          title: hit.title,
          locator: hit.locator,
          libraryId: hit.libraryId,
        })
    }
    return {
      ...targets(s, session),
      recent: s
        .all(
          `SELECT r.libraryId,max(r.used) t FROM kb_picker_recent r JOIN kb_libraries l ON l.id=r.libraryId
           WHERE r.kind<>'target' AND l.deleted=0 GROUP BY r.libraryId ORDER BY t DESC LIMIT 50`,
        )
        .map((r) => r.libraryId),
      unfinished: s.all(
        `SELECT p.l AS libraryId,p.entryId,p.name,p.size,f.id IS NOT NULL AS unpublished
          FROM kb_intake_pending p LEFT JOIN kb_first f ON f.id=p.l AND f.session=p.session
          WHERE p.session=? AND (f.id IS NOT NULL OR EXISTS(SELECT 1 FROM kb_libraries WHERE id=p.l AND deleted=0))
          ORDER BY p.added,p.rowid LIMIT 500`,
        session,
      ),
      ...availability(s, grants),
      strict: !!options.strict,
      version: options.version,
      versions,
      grants,
      hits,
      localHits,
      stale: [...stale],
      mode: retrievalMode(s, session),
    }
  }
  const l = required(i.libraryId)
  if (op === 'grant.citation') {
    const g = actorGrants(s, actor).find((r) => r.libraryId === l)
    const hit = g && resolveTicket(s, actor, g, required(i.ticket))
    if (!hit) {
      const old = recent.get(s)?.get(i.ticket)
      if (g && old && old.actor === key(actor) && old.libraryId === l && old.version === g.version) {
        const now = s.one('SELECT revision,status FROM kb_items WHERE libraryId=? AND id=?', l, old.id)
        if (!now || ['deleted', 'excluded'].includes(now.status)) fail('原文已移除')
        if (now.status === 'missing') fail('引用原件离线，请重新连接知识源')
        if (now.revision !== old.revision) fail('版本已更新，无法核对原文')
      }
      fail('引用已变化或授权已失效，请重新检索')
    }
    const v = s.version(l, hit.id, hit.revision)
    const text = hit.segment == null ? v.text : v.segments[hit.segment]?.text
    const start = hit.offset
    if (typeof text !== 'string' || start == null || start < 0 || !text.startsWith(hit.quote, start))
      fail('原句位置已失效，请重新检索')
    const size = i.expanded === true ? 4000 : 400
    const format = s.one('SELECT format FROM kb_imports WHERE libraryId=? AND id=?', l, hit.id)?.format
    return {
      id: hit.id,
      version: s.row(l, hit.id).version,
      format: format || (hit.sourceId === 'manual' && !v.path ? 'md' : hit.title),
      status: 'available',
      lifecycle: lifecycle(s, l, hit.id),
      ...publicOrigin(s, l, hit.id, hit.revision, hit.sourceId),
      revision: hit.revision,
      segment: hit.segment,
      title: hit.title,
      locator: hit.locator,
      quote: hit.quote,
      before: text.slice(Math.max(0, start - size), start),
      after: text.slice(start + hit.quote.length, start + hit.quote.length + size),
    }
  }
  const row = s.one(
    `SELECT g.libraryId,g.access,g.version,a.scope,k.picks FROM kb_grants g
    LEFT JOIN kb_session_picks k ON k.libraryId=g.libraryId AND k.session=g.session
    LEFT JOIN kb_session_scope a ON a.libraryId=g.libraryId AND a.session=g.session WHERE g.libraryId=? AND g.session=?`,
    l,
    session,
  )
  if (op === 'grant.get') {
    const current = row ? expand(s, row, true) : { access: 'off', version: 0 }
    return { ...current, mode: retrievalMode(s, session), inventory: inventory(s, l) }
  }
  fail('未知授权操作')
}

// A ready index or an available row alone does not establish that the
// evidence can be opened. Inspect only live revisions in the effective scope.
function availability(s: Store, grants: Row[]) {
  let count = 0,
    partial = 0,
    pending = 0,
    offline = 0
  for (const g of grants) {
    try {
      s.paths.require('library', g.libraryId)
    } catch {
      offline++
      continue
    }
    const { sql, args } = scopeFilter('p', g.raw)
    const rows = s.db.prepare(`SELECT p.status,v.file,json_extract(e.meta,'$.level') quality
      FROM kb_items p LEFT JOIN kb_versions v USING(libraryId,id,revision)
      LEFT JOIN kb_extract e USING(libraryId,id,revision)
      WHERE p.libraryId=? AND p.review=0 AND p.kind='doc' AND p.status IN ('available','error') AND ${sql}`)
    for (const row of rows.iterate(g.libraryId, ...args)) {
      if (row.status !== 'available' || !row.file) {
        pending++
        continue
      }
      try {
        const file = s.paths.file(String(row.file))
        accessSync(file, constants.R_OK)
        const stat = statSync(file)
        if (!stat.isFile() || !stat.size) {
          pending++
          continue
        }
        count++
        if (row.quality === 'partial' || row.quality === 'sparse') partial++
      } catch {
        pending++
      }
    }
  }
  return { count, pending, partial, offline }
}
