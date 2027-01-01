import { actorGrants, scopeFilter } from './grants.ts'
import { hash, type Row, type Store } from './store.ts'

// Run the actual mutation under a savepoint. This uses the same alias resolution,
// grant overlap and code restrictions as reads, even for multi-tag edits.
export function checkTagAccess<T>(s: Store, op: string, i: Row, apply: () => T) {
  const l = i.libraryId
  const actors = s.all(
    `SELECT DISTINCT session AS id, 'session' kind, session name FROM (
      SELECT session FROM kb_session_scope WHERE libraryId=? AND json_array_length(scope,'$.tagIds')>0
      UNION SELECT session FROM kb_session_picks,json_each(picks) t WHERE libraryId=? AND json_extract(t.value,'$.kind')='tag')
     UNION ALL SELECT c.id, 'client',c.name FROM kb_client_scope a JOIN kb_clients c ON c.id=a.clientId
     WHERE c.libraryId=? AND c.expires IS NULL AND json_array_length(a.scope,'$.tagIds')>0 ORDER BY kind,id`,
    l,
    l,
    l,
  )
  const preview = op === 'item.batch' && i.preview === true
  if (!actors.length) return preview ? { readers: [] } : apply()
  const ids =
    op === 'tag.merge'
      ? s.all('SELECT DISTINCT item FROM kb_marks WHERE libraryId=? AND tag=?', l, i.id).map((r) => r.item)
      : op === 'item.change'
        ? [i.id]
        : (op === 'item.batch' ? i.rows : i.items).map((r: Row) => r.id)
  const keys = JSON.stringify(ids)
  const readers = actors.flatMap(({ id, kind, name }) => {
    const actor = kind === 'session' ? { sessionId: id } : { clientId: id }
    const grant = actorGrants(s, actor).find((g) => g.libraryId === l)
    if (!grant?.raw) return []
    const filter = scopeFilter('p', grant.raw)
    const visible = () =>
      s.all(
        `SELECT p.id,p.version FROM kb_items p WHERE p.libraryId=? AND p.id IN (SELECT value FROM json_each(?))
      AND p.status='available' AND p.review=0 AND ${filter.sql} ORDER BY p.id`,
        l,
        keys,
        ...filter.args,
      )
    return [{ id, kind, name, visible, before: new Set(visible().map((r) => r.id)) }]
  })
  s.db.exec('SAVEPOINT tag_access')
  const result = apply()
  const additions = readers.flatMap(({ id, kind, name, visible, before }) => {
    const rows = visible().filter((r) => !before.has(r.id))
    return rows.length ? [{ id, kind, name, rows }] : []
  })
  const confirmation = hash(JSON.stringify([l, op, i.tag, i.rows, additions]))
  if (preview || (additions.length && i.confirmation !== confirmation)) {
    s.db.exec('ROLLBACK TO tag_access; RELEASE tag_access')
    return {
      confirmation,
      readers: additions.map(({ id, kind, name, rows }) => ({ id, kind, name, count: rows.length })),
    }
  }
  s.db.exec('RELEASE tag_access')
  return result
}
