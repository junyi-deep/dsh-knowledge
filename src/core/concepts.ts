import { extractConcepts, normalize } from './concept-extract.ts'
import { fail, pageSize, required, type Row, type Store } from './store.ts'

// Facts have document-local display names, never a global label learned from
// some other, possibly unauthorized source. The ID spans versions, the verdict
// belongs to the evidence version. Coverage includes docs with zero facts.
export function initConcepts(s: Store) {
  s.db.exec(`
    CREATE TABLE IF NOT EXISTS kb_concept_docs(
      libraryId TEXT, doc TEXT, rev TEXT, indexed INTEGER, clipped INTEGER,
      PRIMARY KEY(libraryId,doc),
      FOREIGN KEY(libraryId,doc,rev) REFERENCES kb_versions(libraryId,id,revision) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS kb_concept_claims(
      libraryId TEXT, doc TEXT, rev TEXT, id TEXT, family TEXT,
      a TEXT, b TEXT, fromName TEXT, toName TEXT, ka TEXT,kb TEXT,type TEXT,
      segment INTEGER, locator TEXT,quote TEXT,method TEXT,decision TEXT DEFAULT '',
      PRIMARY KEY(libraryId,doc,id),
      FOREIGN KEY(libraryId,doc) REFERENCES kb_concept_docs(libraryId,doc) ON DELETE CASCADE);
    CREATE INDEX IF NOT EXISTS kb_concept_left ON kb_concept_claims(libraryId,a);
    CREATE INDEX IF NOT EXISTS kb_concept_right ON kb_concept_claims(libraryId,b);
    CREATE INDEX IF NOT EXISTS kb_concept_family ON kb_concept_claims(libraryId,family,id);
    CREATE INDEX IF NOT EXISTS kb_concept_edge ON kb_concept_claims(libraryId,id);
    CREATE TABLE IF NOT EXISTS kb_concept_failures(
      libraryId TEXT, doc TEXT, rev TEXT, reason TEXT,
      PRIMARY KEY(libraryId,doc,rev));
  `)
}
const current = (d: string) => `${d}.kind='doc' AND ${d}.status='available' AND ${d}.review=0`
export function pendingConcepts(s: Store, libraryId?: string, limit = 10) {
  return s.all(
    `SELECT d.libraryId,d.id,d.revision,d.sourceId FROM kb_items d
    JOIN kb_libraries l ON d.libraryId=l.id AND l.deleted=0
    WHERE ${current('d')} AND (?='' OR d.libraryId=?)
    AND NOT EXISTS (SELECT 1 FROM kb_concept_docs r WHERE r.libraryId=d.libraryId AND r.doc=d.id AND r.rev=d.revision)
    AND NOT EXISTS (SELECT 1 FROM kb_concept_failures f WHERE f.libraryId=d.libraryId AND f.doc=d.id AND f.rev=d.revision)
    LIMIT ?`,
    libraryId || '',
    libraryId || '',
    pageSize(limit),
  ) as { libraryId: string; id: string; revision: string; sourceId: string }[]
}
export function removeConcepts(s: Store, l: string, sourceId: string) {
  s.tx(() => {
    for (const table of ['kb_concept_docs', 'kb_concept_failures']) {
      s.run(
        `DELETE FROM ${table} WHERE libraryId=? AND doc IN
        (SELECT id FROM kb_items WHERE libraryId=? AND sourceId=?)`,
        l,
        l,
        sourceId,
      )
    }
  })
}

export function indexConcepts(s: Store, l: string, id: string, rev: string, model?: unknown) {
  s.lib(l)
  s.paths.require('library', l)
  const item = s.row(l, id)
  if (item.kind !== 'doc' || item.revision !== rev || item.review || item.status !== 'available')
    fail('资料已变化，无法使用旧版图谱', 'STALE')
  const previous = s.one('SELECT * FROM kb_concept_docs WHERE libraryId=? AND doc=?', l, id)
  const reuse = previous?.rev === rev
  const stats = (rejected: number, truncated: boolean) => {
    const rows = s.all('SELECT a,b FROM kb_concept_claims WHERE libraryId=? AND doc=? AND rev=?', l, id, rev)
    return {
      nodes: new Set(rows.flatMap((r) => (r.b ? [r.a, r.b] : [r.a]))).size,
      edges: rows.filter((r) => r.b).length,
      rejected,
      truncated,
    }
  }
  if (reuse && model == null) return stats(0, !!previous.clipped)
  const parsed = extractConcepts(l, s.version(l, id, rev), model)
  return s.tx(() => {
    if (!reuse) {
      s.run('DELETE FROM kb_concept_docs WHERE libraryId=? AND doc=?', l, id)
      s.run('INSERT INTO kb_concept_docs VALUES(?,?,?,?,?)', l, id, rev, Date.now(), Number(parsed.truncated))
    }
    const insert = s.db.prepare(`INSERT OR IGNORE INTO kb_concept_claims
      (libraryId,doc,rev,id,family,a,b,fromName,toName,ka,kb,type,segment,locator,quote,method)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    let changed = 0
    for (const f of parsed.facts) {
      if (reuse && f.method === 'local') continue
      changed += Number(
        insert.run(
          l,
          id,
          rev,
          f.id,
          f.family,
          f.a,
          f.b,
          f.fromName,
          f.toName,
          normalize(f.fromName),
          normalize(f.toName),
          f.type,
          f.segment,
          f.locator,
          f.quote,
          f.method,
        ).changes,
      )
    }
    if (reuse && changed)
      s.run(
        'UPDATE kb_concept_docs SET indexed=?,clipped=max(clipped,?) WHERE libraryId=? AND doc=?',
        Date.now(),
        Number(parsed.truncated),
        l,
        id,
      )
    s.run('DELETE FROM kb_concept_failures WHERE libraryId=? AND doc=?', l, id)
    return stats(parsed.rejected, parsed.truncated)
  })
}

type Scope = { docIds?: string[]; sourceIds?: string[] }
type Query = {
  where?: string
  args?: Record<string, string>
  take?: number
  scope?: Scope
  includeDismissed?: boolean
  conflictsOnly?: boolean
}
const authorized = (d: string, scope?: Scope) =>
  scope === undefined
    ? '1'
    : `${d}.doc IN (SELECT value FROM json_each($docs) UNION ALL
       SELECT i.id FROM kb_items i JOIN sync_sources src
         ON i.libraryId=src.libraryId AND i.sourceId=src.id AND src.deleted=0
       WHERE i.libraryId=$library AND i.sourceId IN (SELECT value FROM json_each($sources)))`

// Apply the access filter to BOTH sides of a contradiction before evaluating it.
// E.g., the existence of a restricted disagreement must not change the results
// for a reader with access only to the original document.
function facts(s: Store, l: string, q: Query = {}): Row[] {
  const limited = q.scope !== undefined
  const decision = `CASE WHEN c.decision='dismiss' THEN 'dismissed'
      WHEN c.decision='confirm' THEN 'confirmed'
      WHEN c.family<>'' AND EXISTS(
       SELECT 1 FROM kb_concept_claims r
       JOIN kb_items x ON x.libraryId=r.libraryId AND x.id=r.doc AND x.revision=r.rev
       WHERE r.libraryId=c.libraryId AND r.family=c.family AND r.id<>c.id
       AND r.decision<>'dismiss' AND ${current('x')} AND ${authorized('r', q.scope)})
       THEN 'conflict' ELSE 'active' END`
  return s.db
    .prepare(
      `SELECT c.*,d.title,d.sourceId,${decision} AS state
    FROM kb_concept_claims c
    JOIN kb_items d ON c.libraryId=d.libraryId AND c.doc=d.id AND c.rev=d.revision
    WHERE c.libraryId=$library AND ${current('d')} AND ${authorized('c', q.scope)}
      AND (${q.where || '1'}) ${q.includeDismissed ? '' : "AND c.decision<>'dismiss'"}
      ${q.conflictsOnly ? "AND state='conflict'" : ''}
    LIMIT $take`,
    )
    .all({
      $library: l,
      $take: q.take ?? 6001,
      ...q.args,
      ...(limited
        ? { $docs: JSON.stringify(q.scope?.docIds || []), $sources: JSON.stringify(q.scope?.sourceIds || []) }
        : {}),
    })
}
const adjacent = (ids: string[]) => ({
  where: 'c.a IN (SELECT value FROM json_each($ids)) OR c.b IN (SELECT value FROM json_each($ids))',
  args: { $ids: JSON.stringify(ids) },
})
const permitted = (r: Row) => r.state === 'active' || r.state === 'confirmed'
const point = (r: Row) => ({
  id: r.doc,
  title: r.title,
  revision: r.rev,
  segment: r.segment,
  locator: r.locator,
  quote: r.quote,
  method: r.method,
})
type Evidence = ReturnType<typeof point>
const identities = (r: Row) => (r.b ? [r.a, r.b] : [r.a])

export function conceptHits(s: Store, l: string, query: string, limit: number, scope?: Scope): Row[] {
  if (scope !== undefined && !scope?.docIds?.length && !scope?.sourceIds?.length) return []
  s.lib(l)
  s.paths.require('library', l)
  const needle = normalize(query.slice(0, 512))
  if (!needle) return []
  // Exact mentions only. A partial word (e.g. "git" in "digital") is not a seed.
  const anchored = (key: string) => {
    if (key.length < 2 && key !== needle) return false
    const i = needle.indexOf(key)
    if (i < 0 || !key) return false
    return (
      !(/[a-z0-9]/.test(key[0]) && /[a-z0-9]/.test(needle[i - 1] || '')) &&
      !(/[a-z0-9]/.test(key.at(-1)!) && /[a-z0-9]/.test(needle[i + key.length] || ''))
    )
  }
  const first = facts(s, l, {
    scope,
    take: 320,
    where: "instr($needle,c.ka)>0 OR (c.b<>'' AND instr($needle,c.kb)>0)",
    args: { $needle: needle },
  })
    .filter((r) => permitted(r) && (anchored(r.ka) || anchored(r.kb)))
    .sort((x, y) => Number(!!y.b) - Number(!!x.b))
  const seen = new Set<string>(),
    next = new Set<string>(),
    results: Row[] = []
  const n = pageSize(limit, 40)
  function collect(rows: Row[], hops: number) {
    for (const r of rows) {
      if (!permitted(r)) continue
      if (hops === 1 && r.b) {
        if (anchored(r.ka)) next.add(r.b)
        if (anchored(r.kb)) next.add(r.a)
      }
      if (seen.has(r.doc)) continue
      seen.add(r.doc)
      results.push({
        ...point(r),
        kind: 'doc',
        libraryId: l,
        pageId: r.doc,
        name: r.title,
        excerpt: r.quote,
        hops,
        score: hops === 1 ? 16 : 5,
        tags: [],
        sources: [],
        needsReview: false,
      })
      if (results.length === n) break
    }
  }
  collect(first, 1)
  if (next.size && results.length < n) collect(facts(s, l, { scope, ...adjacent([...next]), take: 500 }), 2)
  return results
}

type Node = { id: string; name: string; docs: number; mentions: number; evidence: Evidence[] }
function nodesFrom(rows: Row[]) {
  const nodes = new Map<string, Node>()
  const documents = new Map<string, Set<string>>()
  for (const r of rows) {
    for (const id of identities(r)) {
      if (!nodes.has(id)) {
        nodes.set(id, { id, name: id === r.a ? r.fromName : r.toName, docs: 0, mentions: 0, evidence: [] })
        documents.set(id, new Set())
      }
      const node = nodes.get(id)!
      const seen = documents.get(id)!
      node.mentions++
      if (!seen.has(r.doc)) {
        seen.add(r.doc)
        node.docs++
        if (node.evidence.length < 6) node.evidence.push(point(r))
      }
    }
  }
  return [...nodes.values()].sort((a, b) => b.docs - a.docs || b.mentions - a.mentions)
}
export function conceptTopics(s: Store, l: string, docId?: string, limit = 50) {
  s.lib(l)
  s.paths.require('library', l)
  const rows = facts(s, l, docId ? { where: 'c.doc=$doc', args: { $doc: docId } } : {}).filter(permitted)
  return nodesFrom(rows)
    .slice(0, pageSize(limit, 160))
    .map(({ id, name, docs, mentions, evidence }) => ({
      id,
      name,
      docs,
      mentions,
      quote: evidence[0].quote,
      segment: evidence[0].segment,
      locator: evidence[0].locator,
    }))
}

function filesAndNeighbors(s: Store, l: string, rows: Row[], i: Row, limit: number) {
  const ids = new Set<string>(rows.map((r) => r.doc))
  const documentQuery = typeof i.fileQuery === 'string' ? normalize(i.fileQuery.slice(0, 128)) : ''
  const related = new Set<string>()
  // A title/subject search precedes the viewport limit. Keep the matching
  // documents first, then up to one hop of their other supporting documents.
  if (documentQuery) {
    ids.clear()
    const found = s.all(
      `SELECT d.id FROM kb_items d
      LEFT JOIN sync_sources src ON d.libraryId=src.libraryId AND d.sourceId=src.id
      WHERE d.libraryId=? AND ${current('d')} AND (
       instr(lower(d.title),?) OR instr(lower(coalesce(src.name,'手动添加')),?)
       OR EXISTS(SELECT 1 FROM kb_concept_claims c WHERE c.libraryId=d.libraryId AND c.doc=d.id
          AND c.rev=d.revision AND c.decision<>'dismiss' AND (instr(c.ka,?) OR instr(c.kb,?)))
       OR EXISTS(SELECT 1 FROM kb_refs r JOIN kb_items p ON p.libraryId=r.libraryId AND p.id=r.page AND p.revision=r.revision
          WHERE r.libraryId=d.libraryId AND r.doc=d.id AND r.sourceRev=d.revision
          AND p.kind='page' AND p.status='available' AND p.review=0 AND instr(lower(p.title),?)))
       ORDER BY d.updated DESC,d.id LIMIT ?`,
      l,
      documentQuery,
      documentQuery,
      documentQuery,
      documentQuery,
      documentQuery,
      limit + 1,
    )
    for (const r of found) ids.add(r.id)
    if (ids.size && ids.size < limit && !i.docId && !i.sourceId) {
      const keys = facts(s, l, {
        where: 'c.doc IN (SELECT value FROM json_each($docsMatched))',
        args: { $docsMatched: JSON.stringify([...ids]) },
      })
        .filter(permitted)
        .flatMap(identities)
      if (keys.length)
        for (const row of facts(s, l, adjacent([...new Set(keys)].slice(0, 500)))) {
          if (!ids.has(row.doc) && permitted(row)) related.add(row.doc)
          if (related.size >= limit) break
        }
    }
  }
  const query = typeof i.query === 'string' ? i.query.trim().slice(0, 128) : ''
  const filtered = !!(i.center || i.conflictsOnly || documentQuery)
  const docs = s.all(
    `SELECT d.id,d.title,d.revision,d.sourceId,coalesce(src.name,'手动添加') sourceName,
    coalesce(src.kind,'manual') sourceType
    FROM kb_items d LEFT JOIN sync_sources src ON d.sourceId=src.id AND d.libraryId=src.libraryId
    WHERE d.libraryId=? AND ${current('d')} AND (?='' OR d.id=?) AND (?='' OR d.sourceId=?)
      AND (d.id IN (SELECT value FROM json_each(?)) OR
        (?=0 AND (?='' OR instr(lower(d.title),lower(?)) OR instr(lower(src.name),lower(?)))))
    ORDER BY (d.id IN (SELECT value FROM json_each(?))) DESC, d.updated DESC,d.id LIMIT ?`,
    l,
    i.docId || '',
    i.docId || '',
    i.sourceId || '',
    i.sourceId || '',
    JSON.stringify([...ids, ...related]),
    Number(filtered),
    query,
    query,
    query,
    JSON.stringify([...ids]),
    limit + 1,
  )
  const selected = docs.slice(0, limit)
  const selectedIds = JSON.stringify(selected.map((d) => d.id))
  if (documentQuery || rows.length >= 6000) {
    rows = facts(s, l, {
      where: 'c.doc IN (SELECT value FROM json_each($files))',
      args: { $files: selectedIds },
      take: 12000,
    })
  }
  const names = new Map<string, string>()
  const mentions = new Map<string, Map<string, Row>>()
  for (const r of rows) {
    if (!permitted(r)) continue
    if (!mentions.has(r.doc)) mentions.set(r.doc, new Map())
    for (const key of identities(r)) {
      mentions.get(r.doc)!.set(key, r)
      if (!names.has(key)) names.set(key, key === r.a ? r.fromName : r.toName)
    }
  }
  const pages = s.all(
    `SELECT DISTINCT r.doc,p.id,p.title FROM kb_refs r
    JOIN kb_items p ON p.libraryId=r.libraryId AND p.id=r.page AND p.revision=r.revision
    JOIN kb_items d ON d.libraryId=r.libraryId AND d.id=r.doc AND d.revision=r.sourceRev
    WHERE r.libraryId=? AND p.kind='page' AND p.status='available' AND p.review=0
      AND r.doc IN (SELECT value FROM json_each(?)) LIMIT 501`,
    l,
    selectedIds,
  )
  const files = selected.map((d) => ({
    ...d,
    concepts: [...(mentions.get(d.id)?.keys() || [])].map((id) => names.get(id)!),
    pages: pages.filter((p) => p.doc === d.id).map(({ id, title }) => ({ id, title })),
  }))
  // Document similarity is Jaccard overlap, not a factual relation.
  const pairs: Row[] = []
  for (let n = 0; n < selected.length; n++) {
    const a = selected[n],
      left = mentions.get(a.id)
    if (!left) continue
    for (const b of selected.slice(n + 1)) {
      const right = mentions.get(b.id)
      if (!right) continue
      const intersection = [...left.keys()].filter((k) => right.has(k))
      if (!intersection.length) continue
      const score = intersection.length / (left.size + right.size - intersection.length)
      const key = intersection[0]
      pairs.push({
        a: a.id,
        b: b.id,
        aTitle: a.title,
        bTitle: b.title,
        score,
        common: intersection.slice(0, 16).map((k) => names.get(k)),
        evidence: [point(left.get(key)!), point(right.get(key)!)],
      })
    }
  }
  const show = pairs.filter((p) => !documentQuery || ids.has(p.a) || ids.has(p.b))
  const similar = show.sort((a, b) => b.score - a.score).slice(0, limit * 2)
  return {
    files,
    similar,
    partial:
      show.length > similar.length || docs.length > limit || pages.length > 500 || rows.length >= 12000,
  }
}

function graph(s: Store, l: string, i: Row) {
  const limit = pageSize(i.limit ?? 80, 160)
  const query = typeof i.query === 'string' ? normalize(i.query.slice(0, 128)) : ''
  const coverage = s.one(
    `SELECT count(*) n,coalesce(max(r.indexed),0) updated,coalesce(sum(r.clipped),0) clipped
    FROM kb_concept_docs r JOIN kb_items d ON r.libraryId=d.libraryId AND r.doc=d.id AND r.rev=d.revision
    WHERE d.libraryId=? AND ${current('d')}`,
    l,
  )!
  const where: string[] = [],
    args: Record<string, string> = {}
  if (i.docId) {
    where.push('c.doc=$doc')
    args.$doc = required(i.docId, 512)
  }
  if (i.sourceId) {
    where.push('d.sourceId=$source')
    args.$source = required(i.sourceId, 512)
  }
  const read = (filter: string, more: Record<string, string>) =>
    facts(s, l, {
      where: [...where, filter].map((p) => '(' + p + ')').join(' AND '),
      args: { ...args, ...more },
      includeDismissed: i.includeDismissed === true,
      conflictsOnly: i.conflictsOnly === true,
    })
  let rows: Row[]
  if (i.fileQuery) rows = []
  else if (i.center) {
    const center = required(i.center)
    const first = adjacent([center])
    rows = read(first.where, first.args)
    if (i.hops === 2 && rows.length) {
      const more = adjacent([...new Set(rows.flatMap(identities))].slice(0, 160))
      const seen = new Set(rows.map((r) => r.doc + '|' + r.id))
      rows.push(...read(more.where, more.args).filter((r) => !seen.has(r.doc + '|' + r.id)))
    }
  } else if (query)
    rows = read('instr(c.ka,$q) OR instr(c.kb,$q) OR instr(c.type,$q) OR instr(lower(d.title),$q)', {
      $q: query,
    })
  else rows = read('1', {})
  const clipped = rows.length > 6000
  if (clipped) rows = rows.slice(0, 6000)
  const grouped = new Map<string, Row>()
  for (const r of rows) {
    if (!r.b) continue
    if (!grouped.has(r.id))
      grouped.set(r.id, {
        family: r.family,
        id: r.id,
        from: r.a,
        to: r.b,
        fromName: r.fromName,
        toName: r.toName,
        type: r.type,
        status: r.state,
        count: 0,
        evidence: [],
      })
    const e = grouped.get(r.id)!
    if (r.state === 'conflict' || (e.status === 'dismissed' && r.state !== 'dismissed')) e.status = r.state
    if (r.state === 'active' && e.status === 'confirmed') e.status = 'active'
    e.count++
    if (e.evidence.length < 8) e.evidence.push(point(r))
  }
  const links = [...grouped.values()].sort(
    (a, b) => Number(b.status === 'conflict') - Number(a.status === 'conflict') || b.count - a.count,
  )
  const conflicts = links.filter((e) => e.status === 'conflict').length
  const all = nodesFrom(rows)
  const keep = new Set<string>()
  if (i.center && rows.length) keep.add(i.center)
  // Include both endpoints together; sorting isolated nodes by popularity
  // first can otherwise hide every actual edge in a large knowledge base.
  const prioritize = (e: Row) => Number(!!i.center && (e.from === i.center || e.to === i.center))
  if (i.center) links.sort((a, b) => prioritize(b) - prioritize(a))
  for (const { from, to } of links) {
    if (keep.size === limit) break
    if (keep.size + Number(!keep.has(from)) + Number(!keep.has(to)) <= limit) {
      keep.add(from)
      keep.add(to)
    }
  }
  for (const n of all) {
    if (keep.size === limit) break
    keep.add(n.id)
  }
  const nodes = all.filter((n) => keep.has(n.id))
  const edges = links.filter((e) => keep.has(e.from) && keep.has(e.to)).slice(0, limit * 3)
  const { files, similar, partial } = filesAndNeighbors(s, l, rows, i, limit)
  return {
    nodes,
    edges,
    files,
    similar,
    total: all.length,
    documents: coverage.n,
    updated: coverage.updated,
    clipped: coverage.clipped,
    conflicts,
    truncated: clipped || partial || all.length > limit || links.length > edges.length,
  }
}

// Owner RPC only. Sessions and MCP never call this endpoint, and can receive
// only the already scoped document quotations produced by conceptHits.
export function conceptCall(s: Store, op: string, i: Row): Row {
  const l = required(i.libraryId)
  s.lib(l)
  s.paths.require('library', l)
  if (op === 'concept.graph') return graph(s, l, i)
  if (op !== 'concept.resolve') fail('未知图谱操作')
  const id = required(i.id)
  if (!['confirm', 'dismiss', 'reset'].includes(i.decision)) fail('请选择确认、忽略或恢复')
  return s.tx(() => {
    const result = s.run(
      `UPDATE kb_concept_claims AS c SET decision=? WHERE c.libraryId=? AND c.id=? AND c.b<>''
      AND EXISTS (SELECT 1 FROM kb_items d WHERE d.libraryId=c.libraryId AND d.id=c.doc AND d.revision=c.rev AND ${current('d')})`,
      i.decision === 'reset' ? '' : i.decision,
      l,
      id,
    )
    if (!result.changes) fail('这条关系已失效，请刷新图谱', 'STALE')
    s.touch(l, 'concept.' + i.decision, id)
    return { ok: true }
  })
}
