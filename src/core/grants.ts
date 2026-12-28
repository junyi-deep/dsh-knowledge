import { z } from 'zod'
import { type Actor, type Row, type Store, fail, guard, required, uid } from './store.ts'

// Additional access is opt-in. Existing grants have no row here. Parent keys
// cascade on revocation, library deletion and backup recovery.
export function initGrants(s: Store) {
  s.db.exec(`
    CREATE TABLE IF NOT EXISTS kb_session_scope (
      session TEXT NOT NULL, libraryId TEXT NOT NULL, scope TEXT NOT NULL,
      PRIMARY KEY(session,libraryId),
      FOREIGN KEY(session,libraryId) REFERENCES kb_grants(session,libraryId) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS kb_client_scope (
      clientId TEXT PRIMARY KEY REFERENCES kb_clients(id) ON DELETE CASCADE,
      scope TEXT, lastCall INTEGER);
  `)
}
const ids = z.array(z.string().min(1).max(512)).max(100).default([])
const scope = z.strictObject({ docIds: ids, sourceIds: ids })
type Scope = z.infer<typeof scope>
export function rawScope(s: Store, l: string, input: unknown) {
  if (input == null) return undefined
  const raw = scope.parse(input)
  raw.docIds = [...new Set(raw.docIds)]
  raw.sourceIds = [...new Set(raw.sourceIds)]
  for (const id of raw.docIds)
    if (
      !s.one("SELECT 1 FROM kb_items WHERE libraryId=? AND id=? AND kind='doc' AND status='available'", l, id)
    )
      fail('所选资料已不可用，请重新选择')
  for (const id of raw.sourceIds)
    if (!s.one('SELECT 1 FROM sync_sources WHERE libraryId=? AND id=? AND deleted=0', l, id))
      fail('所选知识源已不可用，请重新选择')
  if (raw.docIds.length || raw.sourceIds.length) return JSON.stringify(raw)
}

function expand(s: Store, row: Row, describe = false) {
  const { scope: serialized, ...grant } = row
  if (!serialized) return grant
  const raw = scope.parse(JSON.parse(serialized))
  const l = grant.libraryId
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
      (id) =>
        s.one(
          "SELECT id,name,(SELECT count(*) FROM kb_items WHERE sourceId=? AND libraryId=? AND kind='doc' AND status='available') AS count FROM sync_sources WHERE id=? AND libraryId=? AND deleted=0",
          id,
          l,
          id,
          l,
        ) || { id, name: '来源已停用', count: 0 },
    )
  }
  // A removed source never confers access, including to retained files.
  raw.sourceIds = raw.sourceIds.filter((id) =>
    s.one('SELECT 1 FROM sync_sources WHERE libraryId=? AND id=? AND deleted=0', l, id),
  )
  return { ...grant, raw }
}
export function clientInfo(s: Store, r: Row) {
  return expand(s, r, true)
}
export function actorGrants(s: Store, actor: Actor): Row[] {
  const rows =
    'clientId' in actor
      ? s.all(
          `SELECT c.libraryId,c.access,c.name,c.id version,a.scope FROM kb_clients c
     JOIN kb_libraries l ON l.id=c.libraryId LEFT JOIN kb_client_scope a ON c.id=a.clientId
     WHERE c.id=? AND c.expires IS NULL AND l.deleted=0`,
          actor.clientId,
        )
      : s.all(
          `SELECT g.*,a.scope FROM kb_grants g JOIN kb_libraries l ON g.libraryId=l.id
      LEFT JOIN kb_session_scope a ON a.libraryId=g.libraryId AND a.session=g.session
      WHERE g.session=? AND (g.access<>'off' OR a.scope IS NOT NULL) AND l.deleted=0 ORDER BY g.libraryId`,
          actor.sessionId,
        )
  return rows.map((r) => expand(s, r))
}

function docAllowed(raw: Scope | undefined, doc: Row) {
  return !!raw && (raw.docIds.includes(doc.id) || raw.sourceIds.includes(doc.sourceId))
}

export function eligible(s: Store, g: Row, id: string, revision?: string) {
  const row = s.one(
    "SELECT id,title,revision,kind,sourceId FROM kb_items WHERE libraryId=? AND id=? AND status='available' AND review=0",
    g.libraryId,
    id,
  )
  if (!row || (revision && row.revision !== revision)) return
  if (row.kind === 'doc' ? !docAllowed(g.raw, row) : g.access === 'off') return
  if (row.kind === 'page' && s.refs(g.libraryId, id, row.revision).some((r) => r.stale)) return
  return row
}
// A cached fragment may outlive a library mount. Recheck availability on
// the host, independently of the metadata stored in the shared catalog.
export function visibility(s: Store, g: Row) {
  try {
    s.paths.require('library', g.libraryId)
  } catch {
    return 'offline'
  }
  const readable = s.one(
    `SELECT 1 FROM kb_items WHERE libraryId=? AND status='available' AND review=0
      AND ((kind='page' AND ?) OR (kind='doc' AND (id IN (SELECT value FROM json_each(?)) OR
      sourceId IN (SELECT value FROM json_each(?))))) LIMIT 1`,
    g.libraryId,
    Number(g.access !== 'off'),
    JSON.stringify(g.raw?.docIds || []),
    JSON.stringify(g.raw?.sourceIds || []),
  )
  return readable ? 'ready' : 'empty'
}
export function publicLocator(value: unknown) {
  return typeof value === 'string' && /^第\s*\d+(?:\s*[-–—]\s*\d+)?\s*(?:页|段|行|节)$/.test(value.trim())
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

// A reference is an opaque ticket to the excerpt already returned in this
// session, never a document reader. Keep only recent citations in memory.
type Ticket = {
  actor: string
  libraryId: string
  version: string | number
  id: string
  revision: string
  quote: string
  locator?: string
  segment?: number
  kind: string
}
const recent = new WeakMap<Store, Map<string, Ticket>>()
const key = (a: Actor) => ('sessionId' in a ? 's:' + a.sessionId : 'c:' + a.clientId)
function remember(s: Store, actor: Actor, g: Row, r: Row, kind: string, quote: string) {
  if (!quote) return
  const records = recent.get(s) ?? new Map<string, Ticket>()
  recent.set(s, records)
  const ticket = uid()
  records.set(ticket, {
    actor: key(actor),
    libraryId: g.libraryId,
    version: g.version,
    id: r.id,
    revision: r.revision,
    quote,
    locator: publicLocator(r.locator),
    segment: r.segment,
    kind,
  })
  if (records.size > 500) records.delete(records.keys().next().value!)
  return ticket
}
export function agentHit(s: Store, actor: Actor, g: Row, r: Row, kind: string) {
  const item = eligible(s, g, r.id, r.revision)
  if (!item || item.kind !== kind) return
  const quote = String(r.quote || r.excerpt || '')
    .trim()
    .slice(0, 1000)
  const locator = publicLocator(r.locator)
  if (kind === 'doc') {
    if (!quote) return
    const ticket = remember(s, actor, g, r, kind, quote)
    return {
      libraryId: g.libraryId,
      kind,
      id: item.id,
      docId: item.id,
      pageId: ticket,
      revision: item.revision,
      name: item.title,
      locator,
      quote,
      excerpt: quote,
    }
  }
  if ('sessionId' in actor && quote) remember(s, actor, g, r, kind, quote)
  return {
    kind,
    id: item.id,
    libraryId: g.libraryId,
    pageId: item.id,
    name: item.title,
    revision: item.revision,
    excerpt: quote,
    tags: r.tags,
    sources: r.sources,
    needsReview: false,
  }
}
function resolveTicket(s: Store, actor: Actor, g: Row, ticket: string) {
  const t = recent.get(s)?.get(ticket)
  if (!t || t.actor !== key(actor) || t.libraryId !== g.libraryId || t.version !== g.version) return
  s.paths.require('library', g.libraryId)
  const row = eligible(s, g, t.id, t.revision)
  if (row && row.kind === t.kind) return { ...t, title: row.title }
}
export function readExcerpt(s: Store, actor: Actor, g: Row, ticket: string) {
  const hit = resolveTicket(s, actor, g, ticket)
  if (!hit || hit.kind !== 'doc') return
  const { id, libraryId, title, revision, quote, locator } = hit
  return {
    page: {
      kind: 'doc',
      id: ticket,
      docId: id,
      libraryId,
      name: title,
      revision,
      text: quote,
      tags: [],
      category: '',
    },
    sources: [{ doc: id, title, locator, sourceRev: revision, quote, stale: false }],
    needsReview: false,
  }
}

// Only the owner's permission dialog gets library-wide counts. They never go
// to a model, MCP client or scoped search result.
function inventory(s: Store, libraryId: string) {
  return s.one(
    `SELECT
       count(*) FILTER (WHERE kind='doc' AND status='available' AND review=0) AS docs,
       count(*) FILTER (WHERE kind='doc' AND status IN ('missing','error')) AS issues,
       count(*) FILTER (WHERE kind='page' AND status='available' AND review=0) AS pages,
       count(*) FILTER (WHERE kind='page' AND status='available' AND review=1) AS stale
     FROM kb_items WHERE libraryId=?`,
    libraryId,
  )
}

export function grantCall(s: Store, op: string, i: Row) {
  if (op === 'grant.preview') {
    const raw = scope.parse(i.raw)
    return s.one(
      `SELECT count(*) AS count FROM kb_items WHERE libraryId=? AND kind='doc' AND status='available'
      AND (id IN (SELECT value FROM json_each(?)) OR sourceId IN (SELECT value FROM json_each(?)))`,
      i.libraryId,
      JSON.stringify(raw.docIds),
      JSON.stringify(raw.sourceIds),
    )
  }
  const session = required(i.sessionId, 256),
    actor = { sessionId: session }
  if (op === 'grant.check') {
    const grants = actorGrants(s, actor)
    return { read: !!grants.length, propose: grants.some((r) => r.access === 'propose') }
  }
  if (op === 'grant.session') {
    const grants: Row[] = s
      .all(
        `SELECT g.libraryId,l.name,g.access,g.version,a.scope FROM kb_grants g
        JOIN kb_libraries l ON g.libraryId=l.id LEFT JOIN kb_session_scope a ON a.libraryId=g.libraryId AND a.session=g.session
        WHERE g.session=? AND (g.access<>'off' OR a.scope IS NOT NULL) AND l.deleted=0 ORDER BY l.name`,
        session,
      )
      .map((r) => {
        const g = expand(s, r, true)
        const state = visibility(s, g)
        // Avoid scanning large libraries at every composer refresh.
        const hasDocuments =
          state === 'empty' &&
          !!s.one(
            "SELECT 1 FROM kb_items WHERE libraryId=? AND kind='doc' AND status='available' AND review=0 LIMIT 1",
            g.libraryId,
          )
        const stalePages =
          state === 'empty' &&
          g.access !== 'off' &&
          !!s.one(
            "SELECT 1 FROM kb_items WHERE libraryId=? AND kind='page' AND status='available' AND review=1 LIMIT 1",
            g.libraryId,
          )
        return { ...g, visibility: state, hasDocuments, stalePages }
      })
    const hits: Row[] = []
    for (const [ticket, t] of [...(recent.get(s) ?? [])].reverse()) {
      if (t.actor !== key(actor)) continue
      const grant = grants.find((g) => g.libraryId === t.libraryId)
      if (
        !grant ||
        grant.visibility !== 'ready' ||
        hits.some((r) => r.libraryId === t.libraryId && r.id === t.id && r.quote === t.quote)
      )
        continue
      const hit = resolveTicket(s, actor, grant, ticket)
      if (hit)
        hits.push({
          id: hit.id,
          ticket,
          title: hit.title,
          locator: hit.locator,
          quote: hit.quote,
          libraryId: hit.libraryId,
        })
      if (hits.length === 5) break
    }
    return { grants, hits }
  }
  const l = required(i.libraryId)
  if (op === 'grant.citation') {
    const g = actorGrants(s, actor).find((r) => r.libraryId === l)
    const hit = g && resolveTicket(s, actor, g, required(i.ticket))
    if (!hit) fail('引用已变化或授权已失效，请重新检索')
    const v = s.version(l, hit.id, hit.revision)
    const text = (v.segments?.[hit.segment ?? -1]?.text || v.text) as string
    const start = text.indexOf(hit.quote)
    if (start < 0) fail('未找到对应原句，请重新检索')
    return {
      title: hit.title,
      locator: hit.locator,
      quote: hit.quote,
      before: text.slice(Math.max(0, start - 400), start),
      after: text.slice(start + hit.quote.length, start + hit.quote.length + 400),
    }
  }
  const row = s.one(
    `SELECT g.libraryId,g.access,g.version,a.scope FROM kb_grants g
    LEFT JOIN kb_session_scope a ON a.libraryId=g.libraryId AND a.session=g.session WHERE g.libraryId=? AND g.session=?`,
    l,
    session,
  )
  if (op === 'grant.get') {
    const current = row ? expand(s, row, true) : { access: 'off', version: 0 }
    return { ...current, inventory: inventory(s, l) }
  }
  if (op !== 'grant.set') fail('未知授权操作')
  guard(row || { version: 0 }, i)
  if (!['off', 'read', 'propose'].includes(i.access)) fail('未知权限')
  const serialized = rawScope(s, l, i.raw)
  const version = (row?.version ?? 0) + 1
  s.run('INSERT OR REPLACE INTO kb_grants VALUES(?,?,?,?)', session, l, i.access, version)
  if (serialized) s.run('INSERT INTO kb_session_scope VALUES(?,?,?)', session, l, serialized)
  s.touch(l, 'grant.' + (serialized ? 'raw.' : '') + i.access, session)
  return { access: i.access, version, ...(serialized ? { raw: JSON.parse(serialized) } : {}) }
}
