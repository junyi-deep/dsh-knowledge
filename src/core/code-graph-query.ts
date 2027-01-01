import { codeTerms } from './code-terms.ts'
import { type Row, type Store, hash, pageSize } from './store.ts'

type Hint = {
  id: string
  revision: string
  start: number
  end: number
  symbol: string
  score: number
  kind: string
  path: string
  signature: string
  via?: string
}
type Edge = { source: string; target: string; kind: string; line: number }
type Neighbour = { next: Row; edge: Edge }
type Status = {
  files: number
  total: number
  indexed: number
  skipped: number
  symbols: number
  edges: number
  pending: number
  busy: boolean
  error: string
  updated: number
}
const restricted = ' AND n.docId IN (SELECT value FROM json_each(?))'

function hint(n: Row, score: number, via?: string): Hint {
  return {
    id: n.docId,
    revision: n.revision,
    start: n.start,
    end: n.end,
    symbol: n.name,
    score,
    kind: n.kind,
    path: n.path,
    signature: n.signature,
    ...(via ? { via } : {}),
  }
}

export class CodeGraphQuery {
  protected active?: { libraryId: string; sourceId: string; projectId: string }
  constructor(protected s: Store) {}

  status(libraryId: string, sourceId = '', projectId = ''): Status {
    const args = [libraryId, sourceId, sourceId, projectId, projectId]
    const { files, total, indexed, skipped } = this.s.one(
      `SELECT count(*) files,count(*) FILTER(WHERE c.graph=1) total,
        count(f.id) FILTER(WHERE c.graph=1 AND d.epoch=d.built) AS "indexed",
        count(*) FILTER(WHERE c.graph=1 AND d.epoch=d.built AND f.id IS NULL) skipped
      FROM kb_cg_available c
      LEFT JOIN kb_cg_state d ON c.libraryId=d.libraryId AND c.projectId=d.projectId
      LEFT JOIN kb_cg_files f ON f.libraryId=c.libraryId AND f.id=c.id AND f.revision=c.revision AND f.projectId=c.projectId
      WHERE c.libraryId=? AND (?='' OR c.sourceId=?) AND (?='' OR c.projectId=?)`,
      ...args,
    )!
    const { symbols, edges, error, updated } = this.s.one(
      `SELECT coalesce(sum(CASE WHEN d.epoch=d.built THEN d.symbols END),0) symbols,
      coalesce(sum(CASE WHEN d.epoch=d.built THEN d.edges END),0) edges,
      coalesce(max(d.error),'') error,coalesce(max(d.updated),0) updated
      FROM kb_cg_state d JOIN sync_sources a ON a.id=d.sourceId AND a.libraryId=d.libraryId
      JOIN kb_libraries b ON b.id=d.libraryId
      WHERE d.libraryId=? AND (?='' OR d.sourceId=?) AND (?='' OR d.projectId=?) AND a.deleted=0 AND b.deleted=0`,
      ...args,
    )!
    const busy =
      this.active?.libraryId === libraryId &&
      (!sourceId || sourceId === this.active.sourceId) &&
      (!projectId || projectId === this.active.projectId)
    return {
      files,
      total,
      indexed,
      skipped,
      symbols,
      edges,
      pending: total - indexed - skipped,
      busy,
      error,
      updated,
    }
  }

  symbols(l: string, id: string, revision: string) {
    return this.s.all(
      `SELECT name,kind,start,end,signature FROM kb_cg_visible
      WHERE libraryId=? AND docId=? AND revision=? AND kind<>'file' ORDER BY start,end DESC`,
      l,
      id,
      revision,
    )
  }

  private find(l: string, query: string, limit: number, sourceId = '', allowed?: string, projectId = '') {
    const groups = codeTerms(query)
    const exact = (query.match(/[a-zA-Z_$][\w$]*/g) ?? []).slice(0, 20).map((t) => t.toLowerCase())
    if (!groups.length && !exact.length) return []
    if (exact.length) {
      const matches = this.s.all(
        `SELECT n.*,1 hits,1 exact FROM kb_cg_terms t CROSS JOIN kb_cg_visible n
        ON n.libraryId=t.libraryId AND n.id=t.id AND lower(n.name)=t.term
        WHERE t.libraryId=? AND t.term IN(SELECT value FROM json_each(?))
        AND (?='' OR n.sourceId=?) AND (?='' OR n.projectId=?)${allowed ? restricted : ''} LIMIT ?`,
        l,
        JSON.stringify(exact),
        sourceId,
        sourceId,
        projectId,
        projectId,
        ...(allowed ? [allowed] : []),
        limit,
      )
      if (matches.length) return matches
    }
    const words = groups.flatMap((group, i) => group.map((t) => [i, t]))
    return this.s.all(
      `WITH matches AS (
          SELECT t.id,count(DISTINCT json_extract(q.value,'$[0]')) hits
          FROM json_each(?) q CROSS JOIN kb_cg_terms t
          WHERE t.libraryId=? AND t.term=json_extract(q.value,'$[1]') GROUP BY t.id
        ) SELECT n.*,matches.hits,0 exact FROM matches
        JOIN kb_cg_visible n ON n.libraryId=? AND n.id=matches.id
        WHERE (?='' OR n.sourceId=?) AND (?='' OR n.projectId=?)${allowed ? restricted : ''}
        ORDER BY hits DESC,n.kind='file',length(n.name),n.path,n.start LIMIT ?`,
      JSON.stringify(words),
      l,
      l,
      sourceId,
      sourceId,
      projectId,
      projectId,
      ...(allowed ? [allowed] : []),
      limit,
    )
  }

  // Seed nodes are revalidated by kb_cg_visible. Only neighbours that pass
  // the same current-document and caller-scope checks can leave SQLite.
  private neighbours(l: string, seeds: Row[], limit: number, allowed?: string, direction = '') {
    const byNode = new Map<string, Neighbour[]>()
    if (!seeds.length) return byNode
    // Walk both edge indexes once per displayed neighbourhood. Keeping the
    // seed list as the outer loop avoids a scan of every edge for each node.
    const select = (from: string, to: string) =>
      `SELECT x.id anchor,e.${to} peer,e.source,e.target,e.kind,e.line,e.projectId
         FROM seeds x CROSS JOIN kb_cg_edges e ${from === 'target' ? 'INDEXED BY kb_cg_target' : ''}
         WHERE e.libraryId=(SELECT lib FROM params) AND e.${from}=x.id AND e.target<>e.source`
    const walks = []
    if (direction !== 'out') walks.push(select('target', 'source'))
    if (direction !== 'in') walks.push(select('source', 'target'))
    const rows = this.s.all(
      `WITH params AS (SELECT ? lib),seeds AS MATERIALIZED
      (SELECT value id FROM json_each(?)), hits AS MATERIALIZED (${walks.join(' UNION ALL ')}),
      ranked AS (
        SELECT e.*,row_number() OVER (PARTITION BY anchor ORDER BY e.kind='calls' DESC,e.kind='contains',e.line) AS rank
        FROM hits e ${
          allowed
            ? `CROSS JOIN kb_cg_nodes n ON n.libraryId=(SELECT lib FROM params)
              AND n.id=e.peer WHERE e.kind<>'contains'${restricted}`
            : ''
        }
      )
      SELECT n.*,e.anchor,e.kind relation,e.line,e.source,e.target FROM ranked e
      CROSS JOIN kb_cg_visible n ON n.libraryId=(SELECT lib FROM params) AND n.id=e.peer AND n.projectId=e.projectId
      WHERE e.rank<=? ORDER BY e.rank`,
      l,
      JSON.stringify(seeds.map((n) => n.id)),
      ...(allowed ? [allowed] : []),
      limit,
    )
    for (const { anchor, relation, line, source, target, ...next } of rows) {
      if (!byNode.has(anchor)) byNode.set(anchor, [])
      byNode.get(anchor)!.push({ next, edge: { source, target, kind: relation, line } })
    }
    return byNode
  }
  private connected(l: string, seed: Row, limit: number, scope: string, direction = '') {
    return (this.neighbours(l, [seed], limit, scope, direction).get(seed.id) ?? []).map(({ next, edge }) => {
      const incoming = edge.target === seed.id
      const via = incoming ? next.name + ' → ' + seed.name : seed.name + ' → ' + next.name
      const result = hint(next, 55, via + ' (' + edge.kind + ')')
      if (incoming && edge.line >= next.start && edge.line <= next.end) result.start = edge.line
      return result
    })
  }
  expand(l: string, id: string, revision: string, start: number, allowed: Set<string>, limit = 8): Hint[] {
    if (!allowed.has(id)) return []
    const node = this.s.one(
      `SELECT * FROM kb_cg_visible WHERE libraryId=? AND docId=? AND revision=?
      AND start<=? AND end>=? ORDER BY kind='file',start DESC,end LIMIT 1`,
      l,
      id,
      revision,
      start,
      start,
    )
    return node ? this.connected(l, node, pageSize(limit), JSON.stringify([...allowed])) : []
  }
  hints(l: string, query: string, allowed: Set<string>, limit: number): Hint[] {
    if (!allowed.size || limit <= 0) return []
    const scope = JSON.stringify([...allowed])
    const direct = this.find(l, query, pageSize(limit, 200), '', scope)
    if (!direct.length) return []
    const structural = /调用|依赖|影响|引用|实现类|继承|caller|callee|impact|reference/i.test(query)
    const direction = /谁调用|被.*调用|哪些.*调用了|caller|影响/i.test(query)
      ? 'in'
      : /调用了|调用哪些|依赖哪些|callee/i.test(query)
        ? 'out'
        : ''
    const rows = direct.map((n) => hint(n, n.exact ? 100 : 60 + Number(n.hits)))
    if (!structural) return rows
    // Expand only best matches. Following every partial hit for a general
    // verb like "create" would swamp an exact identifier and waste work.
    const hops = new Map<string, Hint>()
    for (const n of direct.slice(0, 3)) {
      if (n.exact !== direct[0].exact || n.hits < direct[0].hits) break
      for (const h of this.connected(l, n, pageSize(limit, 20), scope, direction)) {
        const key = h.id + '#' + h.start
        if (!hops.has(key)) hops.set(key, h)
      }
    }
    return [...hops.values(), ...rows].slice(0, limit)
  }

  // The document index is authoritative for references. Match an explicit
  // symbol/path in the same project, never just a shared topic or a translated
  // guess. A document edit therefore needs no CodeGraph re-index.
  private references(l: string, seeds: Row[], max: number) {
    const out: Neighbour[] = []
    if (
      !seeds.length ||
      max <= 0 ||
      !this.s.one(
        `SELECT 1 FROM kb_items i
      WHERE i.libraryId=? AND i.kind='doc' AND i.status='available' AND i.review=0
        AND i.sourceId IN (SELECT value FROM json_each(?))
        AND NOT EXISTS (SELECT 1 FROM kb_code_files f WHERE f.libraryId=i.libraryId AND f.id=i.id)
      LIMIT 1`,
        l,
        JSON.stringify([...new Set(seeds.map((n) => n.sourceId))]),
      )
    )
      return out
    this.s.index.read(l, (table, fts) => {
      const probe = this.s.db.prepare(`SELECT i.id,i.revision,i.title,i.sourceId,
          substr(x.body,max(1,instr(x.body,?)-1),length(?)+2) context
        FROM ${table} x JOIN kb_items i ON i.id=x.id AND i.libraryId=?
        LEFT JOIN kb_projects pr ON pr.libraryId=i.libraryId AND pr.id=i.id AND pr.sourceId=i.sourceId
        WHERE i.kind='doc' AND i.status='available' AND i.review=0 AND coalesce(pr.projectId,i.sourceId)=?
          AND NOT EXISTS (SELECT 1 FROM kb_code_files f WHERE f.libraryId=i.libraryId AND f.id=i.id)
          AND ${fts ? 'x.body MATCH ? AND ' : ''}instr(x.body,?)>0 LIMIT 4`)
      for (const seed of seeds.slice(0, 64)) {
        const token: string = seed.kind === 'file' ? seed.path : seed.name
        if (token.length < 4 || token.length > 240 || !/[A-Za-z]/.test(token)) continue
        const pattern = '"' + token.replaceAll('"', '""') + '"'
        const rows = probe.all(token, token, l, seed.projectId, ...(fts ? [pattern] : []), token)
        for (const r of rows) {
          const context = String(r.context)
          const at = context.indexOf(token)
          if (
            at < 0 ||
            /[A-Za-z0-9_$]/.test(context[at - 1] || '') ||
            /[A-Za-z0-9_$]/.test(context[at + token.length] || '')
          )
            continue
          const id = 'doc:' + hash(String(r.id)).slice(0, 32)
          out.push({
            next: {
              id,
              docId: r.id,
              revision: r.revision,
              sourceId: r.sourceId,
              name: r.title,
              kind: 'doc',
              path: '',
              start: 1,
              end: 1,
              signature: '',
            },
            edge: { source: id, target: seed.id, kind: 'documents', line: 0 },
          })
          if (out.length >= max) return
        }
      }
    })
    return out
  }

  related(l: string, id: string, revision: string, allowed?: string[]) {
    const seeds = this.s.all(
      "SELECT * FROM kb_cg_visible WHERE libraryId=? AND docId=? AND revision=? AND kind<>'file' ORDER BY start LIMIT 80",
      l,
      id,
      revision,
    )
    const neighbours = this.neighbours(l, seeds, 8, allowed && JSON.stringify(allowed))
    const result: Row[] = []
    const seen = new Set<string>()
    for (const seed of seeds)
      for (const { edge, next } of neighbours.get(seed.id) || []) {
        if (edge.kind === 'contains' || seen.has(next.id)) continue
        const incoming = edge.target === seed.id
        const via = incoming ? (edge.kind === 'calls' ? '调用处' : '引用处') : '定义'
        const start = incoming && edge.line > 0 ? edge.line : next.start
        seen.add(next.id)
        result.push({
          id: next.docId,
          revision: next.revision,
          title: next.name,
          via,
          code: { start, end: incoming ? start : next.end },
          locator: next.path + ' · 第 ' + start + ' 行',
        })
        if (result.length === 12) return result
      }
    return result
  }
  relations(l: string, input: Row = {}) {
    const source = String(input.sourceId || '')
    const query = String(input.query || '')
      .trim()
      .replaceAll('\\', '/')
      .slice(0, 512)
    const limit = pageSize(input.limit ?? 120, input.docId ? 500 : 200)
    const project = String(input.projectId || '')
    const status = this.status(l, source, project)
    const args = [l, source, source, project, project]
    const visible = `SELECT * FROM kb_cg_visible WHERE libraryId=? AND (?='' OR sourceId=?) AND (?='' OR projectId=?)`
    if (input.docId) {
      const nodes = this.s.all(
        visible + " AND docId=? AND kind<>'file' ORDER BY start,end DESC LIMIT ?",
        ...args,
        String(input.docId),
        limit + 1,
      )
      return { nodes: nodes.slice(0, limit), edges: [] as Edge[], truncated: nodes.length > limit, status }
    }
    const focus = String(input.focus || '')
    let seeds: Row[]
    if (focus) seeds = this.s.all(visible + ' AND id=?', ...args, focus)
    else if (!query) seeds = this.s.all(visible + ' LIMIT ?', ...args, limit + 1)
    else {
      // A complete path must not return every similarly named file sharing
      // its suffix. For partially typed identifiers keep literal matching.
      const path = query.includes('/') || /\.[a-z\d]{1,12}$/i.test(query)
      seeds = path ? [] : this.find(l, query, limit + 1, source, undefined, project)
      if (!seeds.length)
        seeds = this.s.all(
          visible +
            " AND (instr(lower(name),lower(?))>0 OR (kind='file' AND instr(lower(path),lower(?))>0)) LIMIT ?",
          ...args,
          query,
          query,
          limit + 1,
        )
    }
    // File-level fallback keeps navigation useful before CLI installation and
    // for extensions the installed parser did not index.
    if (!focus && seeds.length < limit) {
      const files = this.s.all(
        `SELECT c.id docId,c.revision,c.sourceId,c.projectId,c.path FROM kb_cg_live c
        WHERE c.libraryId=? AND (?='' OR c.sourceId=?) AND (?='' OR c.projectId=?) AND instr(lower(c.path),lower(?))>0
        AND NOT EXISTS(SELECT 1 FROM kb_cg_visible n WHERE n.libraryId=c.libraryId
          AND n.docId=c.id AND n.kind='file') ORDER BY c.path LIMIT ?`,
        ...args,
        query,
        limit + 1,
      )
      for (const f of files)
        seeds.push({
          ...f,
          id: 'file:' + hash(f.docId).slice(0, 32),
          kind: 'file',
          name: f.path.split('/').pop(),
          start: 1,
          end: 1,
          signature: '',
        })
    }
    const nodes = new Map<string, Row>(),
      edges = new Map<string, Edge>()
    let truncated = seeds.length > limit
    const add = (node: Row) => {
      if (nodes.has(node.id)) return true
      if (nodes.size >= limit) {
        truncated = true
        return false
      }
      nodes.set(node.id, node)
      return true
    }
    const link = ({ next, edge }: Neighbour) => {
      if (edges.size >= limit * 3) {
        truncated = true
        return
      }
      if (add(next)) edges.set(JSON.stringify(edge), edge)
    }
    for (const seed of seeds.slice(0, focus ? 1 : Math.max(1, Math.floor(limit * 0.65)))) add(seed)
    if (input.combined) {
      for (const row of this.references(l, [...nodes.values()], Math.max(1, Math.ceil(limit * 0.2))))
        link(row)
    }
    const perSeed = focus ? limit : Math.min(limit, 16)
    const neighbourhoods = this.neighbours(l, seeds.slice(0, limit), perSeed + 1)
    for (const seed of seeds.slice(0, limit)) {
      if (!add(seed)) continue
      const near = neighbourhoods.get(seed.id) ?? []
      if (near.length > perSeed) truncated = true
      for (const row of near.slice(0, perSeed)) link(row)
    }
    return { nodes: [...nodes.values()], edges: [...edges.values()], truncated, status }
  }
}
