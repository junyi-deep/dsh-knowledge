import { hash, pageSize, required, type Row, type Store } from './store.ts'

const path = "CASE WHEN src.kind IN ('local','git') THEN json_extract(src.config,'$.location') ELSE '' END"
const match = `(instr(lower(src.name),?) OR instr(lower(${path}),?))`
function term(input: Row) {
  return String(input.query || '')
    .trim()
    .toLowerCase()
    .slice(0, 256)
}

// One flattened list keeps the 8-row viewport stable when a library has
// thousands of sources. The cursor belongs to this query + expansion state.
export function treeChoices(s: Store, input: Row) {
  const query = term(input)
  const expanded = JSON.stringify(input.expanded || [])
  const scope = input.libraryId ? required(input.libraryId) : ''
  const cursor = Math.max(0, Math.trunc(Number(input.cursor) || 0))
  const limit = pageSize(input.limit)
  const recent = JSON.stringify(input.recent || [])
  const from = `WITH books AS (
    SELECT l.id,l.name,l.version,r.key recent FROM kb_libraries l
    LEFT JOIN json_each(?) r ON r.value=l.id WHERE l.deleted=0 AND (?='' OR l.id=?)
  ), matching AS (
    SELECT src.id,src.name,src.libraryId,src.revision,${path} location
    FROM sync_sources src JOIN books b ON b.id=src.libraryId
    WHERE src.deleted=0 AND (${match} OR instr(lower(b.name),?))
  ), groups AS (
    SELECT b.*,count(m.id) matches FROM books b LEFT JOIN matching m ON b.id=m.libraryId
    GROUP BY b.id HAVING instr(lower(b.name),?) OR count(m.id)>0
  ), displayed AS (
    SELECT 'library' kind,b.id,b.name,b.id libraryId,b.name libraryName,b.version revision,b.recent,b.matches,'' location
    FROM groups b
    UNION ALL
    SELECT 'source',m.id,m.name,b.id,b.name,m.revision,b.recent,0,m.location
    FROM matching m JOIN groups b ON b.id=m.libraryId
    WHERE (?<>'' AND b.id NOT IN (SELECT value FROM json_each(?))) OR b.id IN (SELECT value FROM json_each(?))
  )`
  const params = [
    recent,
    scope,
    scope,
    query,
    query,
    query,
    query,
    query,
    JSON.stringify(input.collapsed || []),
    expanded,
  ]
  const items = s.all(
    `${from} SELECT *,1 code,count(*) OVER() total FROM displayed
    ORDER BY recent IS NULL,recent,libraryName,libraryId,kind,name,id LIMIT ? OFFSET ?`,
    ...params,
    limit,
    cursor,
  )
  for (const row of items)
    if (row.kind === 'library' && row.matches)
      row.signature = matchedSources(s, { libraryId: row.libraryId, query }).signature
  return { items, total: items[0]?.total || 0 }
}
export function matchedSources(s: Store, input: Row) {
  const query = term(input)
  const l = required(input.libraryId)
  const { name } = s.lib(l)
  const items = s.all(
    `SELECT src.id,'source' kind,src.libraryId,src.name,src.revision,1 code
    FROM sync_sources src WHERE src.libraryId=? AND src.deleted=0 AND (${match} OR instr(lower(?),?)) ORDER BY src.id`,
    l,
    query,
    query,
    name,
    query,
  )
  return { items, signature: hash(JSON.stringify(items)) }
}
