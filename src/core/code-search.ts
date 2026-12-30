import { codeTerms, codeTokens } from './code-terms.ts'
import type { CodeGraphIndex } from './code-graph.ts'
import type { Store, Row } from './store.ts'
import type { Item } from '../sync/types.ts'
import { scopeFilter, type DocumentScope } from './grants.ts'

const definition =
  /\b(?:class|function|def|fn|interface|type|enum|const|struct|func|public|private|protected|export|async)\b/
const identifiers = /[A-Za-z_]\w*/g
// One posting per distinct term per file. Keep the best line, not every
// occurrence. Raw code is also in the normal local full text index.
export function recordCode(s: Store, item: Item, same: boolean) {
  const { libraryId: l, id, sourceId, revision, code: c } = item
  if (!c) return
  s.run(
    'INSERT INTO kb_code_files VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(libraryId,id) DO UPDATE SET revision=excluded.revision,path=excluded.path,language=excluded.language,remote=excluded.remote,graph=excluded.graph,semantic=excluded.semantic',
    l,
    id,
    sourceId,
    revision,
    c.path,
    c.language,
    c.remote,
    Number(c.graph),
    Number(c.semantic),
  )
  s.run(
    'INSERT OR IGNORE INTO kb_code_versions VALUES(?,?,?,?,?,?,?)',
    l,
    id,
    revision,
    c.path,
    c.language,
    c.remote,
    sourceId,
  )
  if (same) return
  s.run('DELETE FROM kb_code_terms WHERE libraryId=? AND id=?', l, id)
  const terms = new Map<string, [number, number]>()
  function add(line: string, num: number, w: number) {
    for (const token of [...codeTokens(line), ...(line.match(identifiers) ?? [])]) {
      if (token.length < 2 || token.length > 96) continue
      const term = token.toLowerCase()
      if ((terms.get(term)?.[1] || 0) < w) terms.set(term, [num, w])
    }
  }
  add(c.path, 1, 4)
  const body = item.text.split('\n')
  for (let i = 0; i < body.length && terms.size < 12000; i++) {
    const line = body[i].slice(0, 4096)
    add(line, i + 1, definition.test(line) ? 6 : 2)
  }
  const insert = s.db.prepare('INSERT INTO kb_code_terms VALUES(?,?,?,?,?)')
  for (const [term, [line, weight]] of terms) insert.run(l, id, term, line, weight)
}

export function codeMeta(s: Store, l: string, id: string, revision: string) {
  return (
    s.one(
      'SELECT path,language,remote,sourceId FROM kb_code_files WHERE libraryId=? AND id=? AND revision=?',
      l,
      id,
      revision,
    ) ??
    s.one(
      'SELECT path,language,remote,sourceId FROM kb_code_versions WHERE libraryId=? AND id=? AND revision=?',
      l,
      id,
      revision,
    )
  )
}

export function semanticSegments(text: string, code: Row, symbols: Row[]) {
  const lines = text.split('\n')
  // Partition once at declaration boundaries, so nested methods aren't
  // repeated in a second class-sized chunk and file-level code isn't lost.
  const starts = new Map<number, string>()
  for (const symbol of symbols)
    if (symbol.start >= 1 && symbol.start <= lines.length)
      starts.set(symbol.start, String(symbol.name).slice(0, 120))
  const result: { text: string; location: string }[] = []
  let name = ''
  for (let start = 1; start <= lines.length;) {
    if (starts.has(start)) name = starts.get(start)!
    let end = start
    while (end < lines.length && end - start < 39 && !starts.has(end + 1)) end++
    const body = lines.slice(start - 1, end).join('\n')
    if (body.trim())
      result.push({
        location: '第 ' + start + '–' + end + ' 行',
        text: [code.language, code.path, name].filter(Boolean).join(' ') + '\n' + body,
      })
    start = end + 1
  }
  return result
}

export function candidates(
  s: Store,
  graph: CodeGraphIndex | undefined,
  l: string,
  query: string,
  scope: DocumentScope | undefined,
  limit: number,
) {
  const hints = new Map<string, Row>()
  if (scope && !scope.includeCode) return hints
  const filter = scope ? scopeFilter('p', scope) : { sql: '1', args: [] }
  const visible =
    " FROM kb_code_files f JOIN kb_items p ON f.libraryId=p.libraryId AND f.id=p.id AND f.sourceId=p.sourceId AND f.revision=p.revision JOIN sync_sources a ON a.id=p.sourceId AND a.libraryId=p.libraryId AND a.deleted=0 WHERE p.libraryId=? AND p.status='available' AND p.review=0 AND " +
    filter.sql
  const allowed = new Set<string>(s.all('SELECT p.id' + visible, l, ...filter.args).map((r) => r.id))
  if (!allowed.size) return hints
  const groups = codeTerms(query)
  const terms = groups.flatMap((g, i) => g.map((t) => [i, t]))
  const literal = (query.match(identifiers) || []).map((t) => t.toLowerCase()).filter((t) => t.length >= 3)
  for (const word of literal.slice(0, 10)) terms.push([groups.length, word])
  const minGroups = groups.length >= 4 ? 2 : 1
  const ids = JSON.stringify([...allowed])
  if (terms.length) {
    const matches = s.all(
      "WITH q AS (SELECT json_extract(value,'$[0]') n,json_extract(value,'$[1]') word FROM json_each(?)), hits AS (" +
        'SELECT t.id,q.n,t.line,max(t.weight) w FROM q JOIN kb_code_terms t ON t.term=q.word AND t.libraryId=? WHERE t.id IN (SELECT value FROM json_each(?)) GROUP BY t.id,q.n) ' +
        'SELECT id,line,count(*) matched,max(w) weight,sum(w) total FROM hits GROUP BY id HAVING count(*)>=? ORDER BY matched DESC,total DESC,id LIMIT ?',
      JSON.stringify(terms),
      l,
      ids,
      minGroups,
      limit,
    )
    for (const hit of matches)
      hints.set(hit.id, {
        start: hit.line,
        score: Math.min(87, hit.matched * 13 + hit.total),
        matched: hit.matched,
      })
  }
  if (graph) {
    const structural = /调用|引用|影响|依赖|caller|callee|impact/i.test(query)
    const symbols = graph.hints(l, query, allowed, limit)
    if (!structural && /[\u4e00-\u9fff]/.test(query) && symbols.length && groups.length >= 2) {
      const seed = symbols[0]
      const neighbours = graph.expand(l, seed.id, seed.revision, seed.start, allowed, 3)
      for (const h of neighbours) if (!symbols.some((node) => node.id === h.id)) symbols.push(h)
    }
    for (const [i, h] of symbols.entries()) {
      if (!allowed.has(h.id)) continue
      const prev = hints.get(h.id)
      const exact = literal.includes(h.symbol.toLowerCase())
      const score =
        (h.via ? (structural ? 180 : 28) : exact ? 145 : 63) +
        12 / (1 + i) +
        Math.min(28, (prev?.matched || 0) * 7)
      if (!prev?.symbol || prev.score < score) hints.set(h.id, { ...h, score, matched: prev?.matched })
    }
  }
  return hints
}

// Search can rank generated hints, but the evidence and navigation offset
// must always refer to an exact slice of the stored, authorized version.
export function codePassage(v: Row, query: string, code: Row, hint?: Row, external?: Row) {
  const segments = v.segments as Row[]
  const at = (r: Row) => Number(r.location.match(/\d+/)?.[0] || 1)
  let anchor = hint?.start || Number(external?.location?.match(/\d+/)?.[0]) || 1
  if (!hint && external?.excerpt) {
    // The vector chunk may start hundreds of characters into a long
    // function. Resolve against the same line range, never a generated label.
    const lines = v.text.split('\n')
    const chunk = String(external.excerpt)
    const prefix = code.language + ' ' + code.path
    const raw = chunk.startsWith(prefix) ? chunk.slice(chunk.indexOf('\n') + 1) : chunk
    const block = lines.slice(anchor - 1, anchor + 39).join('\n')
    const at = raw && block.indexOf(raw)
    if (typeof at === 'number' && at >= 0) anchor += block.slice(0, at).split('\n').length - 1
  }
  const exact = query.toLowerCase()
  let segment = Math.max(
    0,
    segments.reduce((last, r, i) => (at(r) <= anchor ? i : last), 0),
  )
  if (!hint?.symbol || (!hint.via && !query.toLowerCase().includes(hint.symbol.toLowerCase()))) {
    const index = segments.findIndex((r) => r.text.toLowerCase().includes(exact))
    if (index >= 0) segment = index
  }
  const part = segments[segment]
  if (!part) return
  const text = String(part.text)
  const start = at(part)
  const lines = text.split('\n')
  const first = Math.min(Math.max(0, anchor - start), lines.length - 1)
  const target = first ? lines.slice(0, first).join('\n').length + 1 : 0
  const literal = text.toLowerCase().indexOf(exact)
  const symbol = hint?.symbol && text.indexOf(hint.symbol, target)
  const focus = typeof symbol === 'number' && symbol >= 0 ? symbol : literal >= 0 ? literal : target
  let offset = Math.max(0, focus - 140)
  const prior = text.lastIndexOf('\n', Math.max(0, offset - 1))
  if (prior >= 0 && focus - prior < 400) offset = prior + 1
  // Keep short declaration citations confined to the named symbol. Long
  // functions and call sites still include nearby context within this segment.
  const declaration =
    hint?.symbol &&
    !hint.via &&
    hint.start >= start &&
    hint.end >= hint.start &&
    hint.start < start + lines.length
  if (declaration) offset = Math.max(offset, target)
  const stop = declaration ? lines.slice(0, hint.end - start + 1).join('\n').length : text.length
  const sample = text.slice(offset, Math.min(stop, offset + 850))
  const quote = sample.trim()
  if (!quote) return
  offset += sample.length - sample.trimStart().length
  const lo = start + text.slice(0, offset).split('\n').length - 1
  const hi = lo + quote.split('\n').length - 1
  const locator = '第 ' + lo + (hi === lo ? '' : '–' + hi) + ' 行'
  const pathMatch = code.path.toLowerCase().includes(exact)
  if (external && !hint && !pathMatch && literal < 0) {
    const tokens = new Set(codeTokens(code.path + ' ' + quote))
    const groups = codeTerms(query)
    const support = groups.filter((group) => group.some((word) => tokens.has(word))).length
    if (!support && !query.match(/[\u4e00-\u9fff]{2,}/g)?.some((t) => quote.includes(t))) return
  }
  const score = Math.max(literal >= 0 ? 120 : pathMatch ? 110 : 0, hint?.score || 0) + (external ? 15 : 0)
  return {
    score,
    locator,
    location: locator,
    segment,
    offset,
    quote,
    excerpt: quote,
    code: { ...code, start: lo, end: hi, symbol: hint?.symbol, via: hint?.via },
    ...(hint?.via ? { hops: 1 } : {}),
  }
}

export function blend(rows: Row[], limit: number) {
  rows.sort((a, b) => b.score - a.score)
  const selected = rows.slice(0, limit)
  if (limit > 1 && selected.length === limit && selected.every((x) => !!x.code === !!selected[0].code)) {
    const other = rows.find((x) => !!x.code !== !!selected[0].code && x.score > 0)
    if (other) selected[limit - 1] = other
  }
  return selected
}
