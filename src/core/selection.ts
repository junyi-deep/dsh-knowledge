import { z } from 'zod'
import { localRef } from '../search/managed.ts'
import { hash, uid, fail, guard, required, type Row, type Store } from './store.ts'
import type { Catalog } from './catalog.ts'

export function initSelection(s: Store) {
  s.db.exec(`
    CREATE TABLE IF NOT EXISTS kb_picker_recent(
      libraryId TEXT,kind TEXT,id TEXT,used INTEGER,PRIMARY KEY(libraryId,kind,id));
    CREATE TABLE IF NOT EXISTS kb_session_picks(
      session TEXT NOT NULL,libraryId TEXT NOT NULL,picks TEXT NOT NULL,PRIMARY KEY(session,libraryId),
      FOREIGN KEY(session,libraryId) REFERENCES kb_grants(session,libraryId) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS kb_session_docs_only(
      session TEXT,libraryId TEXT,kind TEXT,id TEXT,PRIMARY KEY(session,libraryId,kind,id),
      FOREIGN KEY(session,libraryId) REFERENCES kb_grants(session,libraryId) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS kb_session_options(
      session TEXT PRIMARY KEY,version INTEGER NOT NULL,strict INTEGER NOT NULL DEFAULT 0,target TEXT);
    CREATE TRIGGER IF NOT EXISTS kb_forget_grant AFTER DELETE ON kb_grants
      BEGIN UPDATE kb_session_options SET version=version+1 WHERE session=OLD.session; END;`)
}
export function sessionOptions(s: Store, session: string) {
  return s.one('SELECT * FROM kb_session_options WHERE session=?', session) || { version: 0, strict: 0 }
}
export function bumpSession(s: Store, session: string) {
  s.run(
    `INSERT INTO kb_session_options(session,version) VALUES(?,1)
    ON CONFLICT(session) DO UPDATE SET version=version+1`,
    session,
  )
}
export function targets(s: Store, session: string) {
  // Whole-library sharing is dynamic. Even if the new file has no tags it
  // would immediately become visible to every such reader.
  const libraries = s.all(
    `SELECT l.id,l.name FROM kb_libraries l WHERE l.deleted=0
    AND NOT EXISTS(SELECT 1 FROM kb_session_scope a WHERE a.session<>? AND a.libraryId=l.id AND json_extract(a.scope,'$.all'))
    AND NOT EXISTS(SELECT 1 FROM kb_session_picks a,json_each(a.picks) p WHERE a.session<>? AND a.libraryId=l.id AND json_extract(p.value,'$.kind')='library' AND json_extract(p.value,'$.added'))
    AND NOT EXISTS(SELECT 1 FROM kb_client_scope a JOIN kb_clients c ON c.id=a.clientId WHERE c.libraryId=l.id AND c.expires IS NULL AND json_extract(a.scope,'$.all'))
    AND NOT EXISTS(SELECT 1 FROM kb_xerj x WHERE x.libraryId=l.id AND x.enabled=1 AND x.includeRaw AND coalesce(x.credentialRef,'')<>?)
    AND NOT EXISTS(SELECT 1 FROM kb_media_policy m WHERE m.l=l.id AND m.source='manual' AND json_extract(m.config,'$.autoVision') AND json_extract(m.config,'$.vision')<>'off')
    ORDER BY l.name`,
    session,
    session,
    localRef,
  )
  const target =
    sessionOptions(s, session).target ||
    s.one("SELECT libraryId FROM kb_picker_recent WHERE kind='target' ORDER BY used DESC LIMIT 1")?.libraryId
  const chosen =
    libraries.find((r) => r.id === target) ||
    (libraries.length === 1 ? libraries[0] : libraries.find((r) => r.name === '个人资料'))
  return { libraries, target: chosen?.id }
}

export function uploadTarget(c: Catalog, i: Row) {
  const s = c.s,
    session = required(i.sessionId, 256)
  guard(sessionOptions(s, session), i)
  const { libraries, target } = targets(s, session)
  const id = i.libraryId || target
  if (id && c.reserved(id, session)) {
    if (libraries.length) fail('保存位置已变化，请重新选择私有库')
    return { id }
  }
  if (id) {
    const library = libraries.find((r) => r.id === id)
    if (!library) fail('资料库的共享或处理设置已变更，请重新选择私有库')
    if (i.explicit) {
      s.run('INSERT OR IGNORE INTO kb_session_options(session,version) VALUES(?,0)', session)
      s.run("DELETE FROM kb_picker_recent WHERE kind='target'")
      s.run("INSERT INTO kb_picker_recent VALUES(?,'target',?,?)", id, id, Date.now())
      s.run('UPDATE kb_session_options SET target=? WHERE session=?', id, session)
    }
    return library
  }
  if (libraries.length) fail('请选择保存资料的知识库')
  return c.reserveLibrary(session)
}

const idSchema = z.string().min(1).max(512)
const choice = z.strictObject({
  id: idSchema,
  kind: z.enum(['doc', 'project', 'source', 'library', 'tag']),
  sourceId: idSchema.optional(),
  sourceRevision: z.number().int().optional(),
  revision: idSchema,
  code: z.boolean().default(false),
})
export type Picked = z.infer<typeof choice> & { added: boolean; focus: boolean }
type Item = z.infer<typeof choice>
export function picksFilter(alias: string, picks: Picked[]) {
  const terms: string[] = [],
    args: string[] = []
  for (const code of [false, true]) {
    const group = picks.filter((p) => p.code === code)
    if (!group.length) continue
    const conditions: string[] = []
    if (group.some((p) => p.kind === 'library')) conditions.push('1')
    else {
      for (const kind of ['doc', 'source', 'project', 'tag'] as const) {
        const selected = group.filter((p) => p.kind === kind)
        if (!selected.length) continue
        if (kind === 'doc') {
          conditions.push(
            `(${alias}.id,${alias}.sourceId) IN (SELECT json_extract(value,'$.id'),json_extract(value,'$.sourceId') FROM json_each(?))`,
          )
          args.push(JSON.stringify(selected))
        } else if (kind === 'tag') {
          conditions.push(`EXISTS (SELECT 1 FROM kb_marks m WHERE m.libraryId=${alias}.libraryId AND m.item=${alias}.id
            AND m.tag IN (SELECT value FROM json_each(?)))`)
          args.push(JSON.stringify(selected.map((p) => p.id)))
        } else if (kind === 'source') {
          conditions.push(`${alias}.sourceId IN (SELECT value FROM json_each(?))`)
          args.push(JSON.stringify(selected.map((p) => p.id)))
        } else {
          conditions.push(
            `EXISTS(SELECT 1 FROM kb_projects pr WHERE pr.libraryId=${alias}.libraryId AND pr.id=${alias}.id AND pr.sourceId=${alias}.sourceId AND pr.projectId IN (SELECT value FROM json_each(?)))`,
          )
          args.push(JSON.stringify(selected.map((p) => p.id)))
        }
      }
    }
    const allowed = code
      ? '1'
      : `NOT EXISTS(SELECT 1 FROM kb_code_files cf WHERE cf.libraryId=${alias}.libraryId AND cf.id=${alias}.id)`
    terms.push('(' + allowed + ' AND (' + conditions.join(' OR ') + '))')
  }
  const live = `(${alias}.sourceId='manual' OR EXISTS(SELECT 1 FROM sync_sources src WHERE src.libraryId=${alias}.libraryId AND src.id=${alias}.sourceId AND src.deleted=0))`
  return { sql: terms.length ? '(' + live + ' AND (' + terms.join(' OR ') + '))' : '0', args }
}
const title = "CASE WHEN a.kind IN ('local','git') THEN coalesce(d.key,p.title) ELSE p.title END"
const joinSource = ` LEFT JOIN sync_sources a ON a.libraryId=p.libraryId AND a.id=p.sourceId AND a.deleted=0
  LEFT JOIN sync_docs d ON d.id=p.id AND d.sourceId=p.sourceId `
const projectTitle = "CASE WHEN pr.root='.' THEN a.name ELSE a.name||' · '||pr.root END"
function detail(s: Store, l: string, p: Item) {
  if (p.kind === 'tag')
    return s.one('SELECT label name,version revision FROM kb_tags WHERE libraryId=? AND id=?', l, p.id)
  if (p.kind === 'library')
    return s.one('SELECT name,version revision FROM kb_libraries WHERE id=? AND deleted=0 AND id=?', l, p.id)
  if (p.kind === 'source')
    return s.one('SELECT name,revision FROM sync_sources WHERE libraryId=? AND deleted=0 AND id=?', l, p.id)
  if (p.kind === 'project')
    return s.one(
      `SELECT ${projectTitle} name,a.revision FROM kb_projects pr JOIN sync_sources a ON a.id=pr.sourceId AND a.libraryId=pr.libraryId AND a.deleted=0 WHERE pr.libraryId=? AND pr.projectId=? AND pr.sourceId=? LIMIT 1`,
      l,
      p.id,
      p.sourceId || '',
    )
  return s.one(
    `SELECT ${title} name,p.status,p.revision,p.review,p.kind,a.revision AS sourceRevision,
    EXISTS(SELECT 1 FROM kb_code_files c WHERE c.libraryId=p.libraryId AND c.id=p.id) code
    FROM kb_items p ${joinSource} WHERE p.libraryId=? AND p.id=? AND p.sourceId=? AND (p.sourceId='manual' OR a.id IS NOT NULL)`,
    l,
    p.id,
    p.sourceId || '',
  )
}
export function pickedDetails(s: Store, libraryId: string, picks: Picked[]) {
  return picks.map((p) => {
    const sourceId =
      p.kind === 'doc' && !p.sourceId
        ? s.one('SELECT sourceId FROM kb_items WHERE libraryId=? AND id=?', libraryId, p.id)?.sourceId
        : p.sourceId
    const row = detail(s, libraryId, { ...p, sourceId })
    return {
      ...p,
      sourceId,
      libraryId,
      name: row?.name || '已移除',
      status: row?.status || (row ? 'available' : 'deleted'),
      revision: String(row?.revision ?? p.revision),
      sourceRevision: row?.sourceRevision ?? undefined,
    }
  })
}

const edit = z.object({
  libraryId: idSchema,
  changes: z.array(
    z.object({
      item: choice,
      add: z.boolean(),
      focus: z.boolean().default(true),
      action: z.enum(['choose', 'focus', 'code', 'exclude']).default('choose'),
    }),
  ),
})

type LibraryGrant = { libraryId: string; scope?: string; picks?: string }
type Undo = {
  expires: number
  version: number
  libraries: LibraryGrant[]
  strict: number
  mode?: string
  stamp: string
  token: string
}
const reversals = new WeakMap<Store, Map<string, Undo>>()

function checkpoint(s: Store, libraries: LibraryGrant[]) {
  return JSON.stringify(
    libraries.map(({ libraryId }) => {
      const { version, seq } = s.lib(libraryId)
      const sync = s.one('SELECT revision FROM sync_meta WHERE libraryId=?', libraryId)
      return [libraryId, version, seq, sync?.revision]
    }),
  )
}

function replace(s: Store, session: string, { libraryId: l, scope, picks }: LibraryGrant) {
  s.run(
    `INSERT INTO kb_grants VALUES(?,?,'off',1) ON CONFLICT(session,libraryId) DO UPDATE SET version=version+1`,
    session,
    l,
  )
  for (const [table, value] of [
    ['kb_session_scope', scope],
    ['kb_session_picks', picks],
  ] as const) {
    if (value) s.run('INSERT OR REPLACE INTO ' + table + ' VALUES(?,?,?)', session, l, value)
    else s.run('DELETE FROM ' + table + ' WHERE session=? AND libraryId=?', session, l)
  }
  s.touch(l, 'grant.selection', session)
}

function scopeItems(l: string, scope?: string): Item[] {
  if (!scope) return []
  const raw = JSON.parse(scope)
  const result: Item[] = []
  function add(kind: Item['kind'], id: string) {
    result.push({ kind, id, revision: 'legacy', code: raw.includeCode === true })
  }
  if (raw.all) add('library', l)
  for (const id of raw.sourceIds || []) add('source', id)
  for (const id of raw.tagIds || []) add('tag', id)
  for (const id of raw.docIds || []) add('doc', id)
  return result
}

function same(a: Item, b: Item) {
  return a.kind === b.kind && a.id === b.id
}

// Legacy focus-only rows are never independent access. Keep them as separate
// metadata when reconstructing a mixed settings + conversation scope.
export function sessionChoices(row: LibraryGrant) {
  const raw: Picked[] = scopeItems(row.libraryId, row.scope).map((p) => ({ ...p, focus: false, added: true }))
  const picks: Picked[] = row.picks ? JSON.parse(row.picks) : []
  const seen = new Map(raw.map((p) => [JSON.stringify([p.kind, p.id]), p]))
  for (const p of picks) {
    const key = JSON.stringify([p.kind, p.id])
    const old = seen.get(key)
    seen.set(key, old ? { ...p, added: true, code: old.code || (p.added && p.code) } : p)
  }
  return [...seen.values()]
}

function detach(scope: Row, p: Item) {
  if (p.kind === 'library') scope.all = false
  else if (p.kind !== 'project') {
    const key = p.kind + 'Ids'
    if (scope[key]) scope[key] = scope[key].filter((id: string) => id !== p.id)
  }
}

function restrictions(s: Store, session: string, l: string) {
  return new Set(
    s
      .all('SELECT kind,id FROM kb_session_docs_only WHERE session=? AND libraryId=?', session, l)
      .map((r) => JSON.stringify([r.kind, r.id])),
  )
}

function rememberLimit(s: Store, session: string, l: string, p: Item) {
  if (p.kind === 'doc') return
  if (p.code)
    s.run(
      'DELETE FROM kb_session_docs_only WHERE session=? AND libraryId=? AND kind=? AND id=?',
      session,
      l,
      p.kind,
      p.id,
    )
  else s.run('INSERT OR IGNORE INTO kb_session_docs_only VALUES(?,?,?,?)', session, l, p.kind, p.id)
}

function valid(s: Store, l: string, p: Item) {
  const row = detail(s, l, p)
  return (
    !!row &&
    String(row.revision) === p.revision &&
    (p.kind !== 'doc' ||
      ((p.sourceId === 'manual' || row.sourceRevision === p.sourceRevision) &&
        row.kind === 'doc' &&
        !row.review &&
        !!row.code === p.code &&
        ['available', 'error'].includes(row.status)))
  )
}

// Called in one worker transaction. Read the complete current source list
// here, so narrowing cannot depend on the browser's filter or loaded pages.
export function recordSelection(s: Store, session: string, i: Row) {
  const options = sessionOptions(s, session)
  guard(options, i)
  const undos = reversals.get(s) ?? new Map<string, Undo>()
  reversals.set(s, undos)
  const previous = undos.get(session)
  const mode = s.one('SELECT mode FROM kb_session_retrieval WHERE session=?', session)?.mode
  let undo = false,
    strict = !!options.strict
  const before: LibraryGrant[] = []
  if (i.undo) {
    if (
      !previous ||
      i.undo !== previous.token ||
      previous.version !== options.version ||
      previous.expires < Date.now() ||
      previous.stamp !== checkpoint(s, previous.libraries)
    )
      fail('读取范围或资料已变化，无法撤销，请重新选择')
    for (const row of previous.libraries) {
      s.paths.require('library', row.libraryId)
      replace(s, session, row)
    }
    strict = !!previous.strict
    if (previous.mode)
      s.run('INSERT OR REPLACE INTO kb_session_retrieval VALUES(?,?)', session, previous.mode)
  } else {
    if (typeof i.strict === 'boolean') strict = i.strict
    const rows = s.all(
      `SELECT g.libraryId,a.scope,k.picks FROM kb_grants g
      JOIN kb_libraries l ON g.libraryId=l.id AND l.deleted=0
      LEFT JOIN kb_session_scope a USING(session,libraryId)
      LEFT JOIN kb_session_picks k USING(session,libraryId)
      WHERE g.session=? AND (a.scope IS NOT NULL OR k.picks IS NOT NULL)`,
      session,
    ) as LibraryGrant[]
    if (i.clear === true) {
      for (const row of rows) {
        for (const p of sessionChoices(row))
          if (p.added && !p.code) rememberLimit(s, session, row.libraryId, p)
        before.push(row)
        replace(s, session, { libraryId: row.libraryId })
      }
      s.run('DELETE FROM kb_session_retrieval WHERE session=?', session)
      strict = false
      undo = true
    } else {
      const groups = z
        .array(edit)
        .parse(
          i.groups ?? (i.item ? [{ libraryId: i.libraryId, changes: [{ item: i.item, add: true }] }] : []),
        )
      if (new Set(groups.map((g) => g.libraryId)).size !== groups.length) fail('请选择唯一的库')
      for (const { libraryId: l, changes } of groups) {
        s.lib(l)
        const row = rows.find((r) => r.libraryId === l) || { libraryId: l }
        before.push(row)
        const scope = row.scope ? JSON.parse(row.scope) : {}
        const initial = sessionChoices(row)
        const limits = restrictions(s, session, l)
        const keys = (p: Item) => JSON.stringify([p.kind, p.id])
        for (const p of initial) if (p.added && !p.code && p.kind !== 'doc') limits.add(keys(p))
        const picks = new Map<string, Picked>(
          (row.picks ? JSON.parse(row.picks) : []).map((p: Picked) => [keys(p), p]),
        )
        const inherited = initial.find((p) => p.kind === 'library' && p.added)
        const exclusions = changes.filter((c) => c.action === 'exclude' && !c.add)
        if (exclusions.length) {
          if (!inherited) fail('整库授权已变化，请重新选择')
          const excluded = new Set(exclusions.map((c) => c.item.id))
          const sources = s.all('SELECT id,revision FROM sync_sources WHERE libraryId=? AND deleted=0', l)
          for (const c of exclusions)
            if (c.item.kind !== 'source' || !valid(s, l, c.item)) fail('来源已变化，请重新选择')
          detach(scope, inherited)
          picks.delete(keys(inherited))
          rememberLimit(s, session, l, inherited)
          for (const source of sources) {
            const p: Picked = {
              id: source.id,
              kind: 'source',
              code: inherited.code,
              revision: String(source.revision),
              added: true,
              focus: inherited.focus,
            }
            if (excluded.has(p.id)) continue
            const old = picks.get(keys(p))
            if (old?.added || scope.sourceIds?.includes(p.id)) continue
            if (limits.has(keys(p))) p.code = false
            picks.set(keys(p), p)
          }
          undo = true
        }
        for (const { item: p, add, focus, action } of changes) {
          if (action === 'exclude') continue
          const key = keys(p)
          const current = picks.get(key)
          const base = initial.find((q) => same(q, p))
          if (!add) {
            if (base?.added) rememberLimit(s, session, l, base)
            detach(scope, p)
            picks.delete(key)
            continue
          }
          if (action === 'focus') {
            if (!base) fail('该选择已移除')
            if (current) current.focus = focus
            else picks.set(key, { ...p, added: false, focus })
            continue
          }
          if (!valid(s, l, p)) fail('资料已变化，请重新选择')
          if (action === 'code') {
            if (!base?.added || p.kind === 'doc') fail('请先确认读取范围')
            detach(scope, p)
            rememberLimit(s, session, l, p)
          } else {
            if (base?.added) continue
            const limited =
              limits.has(key) ||
              limits.has(keys({ kind: 'library', id: l, code: false, revision: '' })) ||
              (p.sourceId && limits.has(JSON.stringify(['source', p.sourceId]))) ||
              (p.kind === 'library' && limits.size > 0)
            if (limited && p.code) {
              if (p.kind === 'doc') fail('此范围仅允许文档，请先在已选详情中允许源码')
              p.code = false
            }
          }
          picks.set(key, { ...p, added: true, focus })
          s.run('INSERT OR REPLACE INTO kb_picker_recent VALUES(?,?,?,?)', l, p.kind, p.id, Date.now())
        }
        replace(s, session, {
          libraryId: l,
          scope:
            scope.all || scope.sourceIds?.length || scope.docIds?.length || scope.tagIds?.length
              ? JSON.stringify(scope)
              : undefined,
          picks: picks.size ? JSON.stringify([...picks.values()]) : undefined,
        })
      }
    }
  }
  s.run(
    "DELETE FROM kb_picker_recent WHERE rowid IN (SELECT rowid FROM kb_picker_recent WHERE kind<>'target' ORDER BY used DESC LIMIT -1 OFFSET 50)",
  )
  bumpSession(s, session)
  s.run('UPDATE kb_session_options SET strict=? WHERE session=?', Number(strict), session)
  undos.delete(session)
  if (undo && before.length) {
    const token = uid()
    undos.set(session, {
      token,
      expires: Date.now() + 15000,
      version: options.version + 1,
      libraries: before,
      strict: options.strict,
      mode,
      stamp: checkpoint(s, before),
    })
    for (const [id, u] of undos) if (u.expires < Date.now() || undos.size > 64) undos.delete(id)
    return token
  }
}
export function recentChoice(kind: string, id: string) {
  return `(SELECT used FROM kb_picker_recent h WHERE h.libraryId=l.id AND h.kind='${kind}' AND h.id=${id}) AS recent`
}
export function documentChoices(s: Store, i: Row) {
  const offset = Math.max(0, Math.trunc(Number(i.cursor) || 0))
  const term = String(i.query || '')
    .trim()
    .toLowerCase()
    .slice(0, 256)
  const project = i.kind === 'project'
  let where = project
    ? `FROM kb_projects pr JOIN kb_items p USING(libraryId,id,sourceId)
    JOIN kb_libraries l ON l.id=p.libraryId AND l.deleted=0
    JOIN sync_sources a ON a.libraryId=l.id AND a.id=p.sourceId AND a.deleted=0
    WHERE p.status='available' AND p.review=0 AND (instr(lower(pr.root),?) OR instr(lower(l.name),?) OR instr(lower(a.name),?))`
    : `FROM kb_items p JOIN kb_libraries l ON l.id=p.libraryId AND l.deleted=0 ${joinSource}
    WHERE p.kind='doc' AND p.review=0 AND p.status IN ('available','error')
      AND (p.sourceId='manual' OR a.id IS NOT NULL)
      AND (instr(lower(${title}),?) OR instr(lower(l.name),?) OR instr(lower(a.name),?))`
  const args = [term, term, term]
  if (i.id) {
    where += ' AND p.libraryId=? AND ' + (project ? 'pr.projectId' : 'p.id') + '=?'
    args.push(required(i.libraryId), required(i.id))
  }
  const total = s.one(
    'SELECT ' + (project ? 'count(DISTINCT pr.projectId)' : 'count(*)') + ' n ' + where,
    ...args,
  )!.n
  const items = project
    ? s.all(
        `SELECT pr.projectId id,'project' kind,p.libraryId,${projectTitle} name,p.sourceId,a.revision,
    l.name libraryName,${recentChoice('project', 'pr.projectId')},count(*) count,1 code ${where} GROUP BY pr.projectId ORDER BY recent DESC,l.name,name,pr.projectId LIMIT 25 OFFSET ?`,
        ...args,
        offset,
      )
    : s.all(
        `SELECT p.id,'doc' kind,p.libraryId,${title} name,p.sourceId,p.revision,p.status,a.revision sourceRevision,
    l.name libraryName,${recentChoice('doc', 'p.id')},a.name source,EXISTS(SELECT 1 FROM kb_code_files c WHERE c.libraryId=l.id AND c.id=p.id) code
    ${where} ORDER BY recent DESC,p.updated DESC,p.libraryId,p.id LIMIT 25 OFFSET ?`,
        ...args,
        offset,
      )
  return { items, total, nextCursor: offset + 25 < total ? String(offset + 25) : undefined }
}

// Replacing the upstream location or branch must not transfer a single-file
// exception to the new material. A rename or schedule edit keeps its identity.
export function forgetReplacedSource(s: Store, l: string, id: string, preview = false) {
  const affected: unknown[] = []
  // Remove direct grants as well as picks. Whole-library and tag scopes
  // continue to follow their own rules. Never promote a narrowed manager.
  const narrow = (serialized: string) => {
    const scope = JSON.parse(serialized)
    const sources: string[] = scope.sourceIds || []
    const docs: string[] = scope.docIds || []
    const sourceIds = sources.filter((source) => source !== id)
    const docIds = docs.filter(
      (doc) => !s.one('SELECT 1 FROM kb_items WHERE libraryId=? AND sourceId=? AND id=?', l, id, doc),
    )
    if (sourceIds.length === sources.length && docIds.length === docs.length) return
    return JSON.stringify({ ...scope, sourceIds, docIds, schema: undefined })
  }
  for (const row of s.all('SELECT * FROM kb_session_scope WHERE libraryId=?', l)) {
    const scope = narrow(row.scope)
    if (!scope) continue
    if (preview) {
      affected.push(['session', row.session, row.scope])
      continue
    }
    s.run('UPDATE kb_session_scope SET scope=? WHERE libraryId=? AND session=?', scope, l, row.session)
    s.run('UPDATE kb_grants SET version=version+1 WHERE libraryId=? AND session=?', l, row.session)
    bumpSession(s, row.session)
  }
  for (const row of s.all(
    'SELECT a.clientId,a.scope FROM kb_client_scope a JOIN kb_clients c ON a.clientId=c.id WHERE c.libraryId=? AND a.scope IS NOT NULL',
    l,
  )) {
    const scope = narrow(row.scope)
    if (preview && scope) affected.push(['client', row.clientId, row.scope])
    else if (scope) s.run('UPDATE kb_client_scope SET scope=? WHERE clientId=?', scope, row.clientId)
  }
  for (const row of s.all('SELECT * FROM kb_session_picks WHERE libraryId=?', l)) {
    const picks: Picked[] = JSON.parse(row.picks)
    const keep = picks.filter((p) => (p.kind === 'source' ? p.id !== id : p.sourceId !== id))
    if (keep.length === picks.length) continue
    if (preview) {
      affected.push(['picks', row.session, row.picks])
      continue
    }
    if (keep.length)
      s.run(
        'UPDATE kb_session_picks SET picks=? WHERE libraryId=? AND session=?',
        JSON.stringify(keep),
        l,
        row.session,
      )
    else s.run('DELETE FROM kb_session_picks WHERE libraryId=? AND session=?', l, row.session)
    s.run('UPDATE kb_grants SET version=version+1 WHERE libraryId=? AND session=?', l, row.session)
    bumpSession(s, row.session)
  }
  return affected.length ? hash(JSON.stringify(affected)) : ''
}

// No readers are added during intake. A dynamic whole-library grant or an
// existing external index can nevertheless receive newly collected content.
export function intakeExposure(s: Store, l: string) {
  const readers = s.all(
    `SELECT '会话' kind, session id, json_extract(scope,'$.includeCode') code FROM kb_session_scope
    WHERE libraryId=? AND json_extract(scope,'$.all')
    UNION SELECT '会话', session,json_extract(p.value,'$.code') FROM kb_session_picks a,json_each(a.picks) p
    WHERE libraryId=? AND json_extract(p.value,'$.kind')='library' AND json_extract(p.value,'$.added')
    UNION SELECT '连接', c.id,json_extract(a.scope,'$.includeCode') FROM kb_client_scope a JOIN kb_clients c ON c.id=a.clientId
    WHERE c.libraryId=? AND c.expires IS NULL AND json_extract(a.scope,'$.all') ORDER BY 1,2,3`,
    l,
    l,
    l,
  )
  const external = s.one(
    "SELECT url FROM kb_xerj WHERE libraryId=? AND enabled AND includeRaw AND coalesce(credentialRef,'')<>?",
    l,
    localRef,
  )
  if (!readers.length && !external) return undefined
  const notice = [
    readers.length
      ? '已有整库授权的会话或连接可读取新增文档' + (readers.some((r) => r.code) ? '及获准的源码' : '') + '。'
      : '',
    external ? '本库会向 ' + external.url + ' 发送新增文档用于索引，不发送源码。' : '',
  ].join('')
  return {
    notice,
    shared: !!readers.length,
    external: !!external,
    signature: hash(JSON.stringify([l, readers, external])),
  }
}

// Derived actions can queue an upload even when the reader itself used
// only local search. Recheck before publication, including after parsing.
export function requireLocalWrite(s: Store, l: string, mediaSource?: string) {
  if (intakeExposure(s, l)?.external) fail('本次禁止外发，此操作会更新外部索引。请在全部资料中单独操作。')
  if (
    mediaSource &&
    s.one(
      "SELECT 1 FROM kb_media_policy WHERE l=? AND source=? AND json_extract(config,'$.autoVision') AND json_extract(config,'$.vision')<>'off'",
      l,
      mediaSource,
    )
  )
    fail('本次禁止外发，此操作可能触发图片模型任务。请在全部资料中单独操作。')
}
