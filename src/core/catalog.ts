import { actorGrants, agentHit, eligible, publicLocator, publicUrl, readExcerpt } from './grants.ts'
import type { KnowledgeMap } from './knowledge-map.ts'
import { rankPassages, keywords } from './passages.ts'
import { positionRequested } from './document-read.ts'
import { manage } from './mcp.ts'
import { Store, type Row, type Actor, required, guard, uid, pageSize, parse, fail } from './store.ts'
import type { Item } from '../sync/types.ts'
import { explainOldWordError } from '../sync/word.ts'
import { z } from 'zod'

const filterSchema = z.object({
  folderId: z.string().optional(),
  tags: z.array(z.string()).max(32).default([]),
  all: z.boolean().default(false),
  query: z.string().max(256).default(''),
  sourceId: z.string().optional(),
  kind: z.enum(['page', 'doc']).default('page'),
  state: z.enum(['all', 'star', 'recent', 'multiple', 'review', 'untagged', 'orphan']).default('all'),
  relation: z.string().max(60).optional(),
})
type SearchEngine = {
  enqueue(item: any): void
  search(
    args: { libraryId: string; query: string; limit: number; raw: boolean },
    signal?: AbortSignal,
  ): Promise<{ id: string; revision: string; excerpt?: string; location?: string }[]>
  neighbors(
    args: { libraryId: string; pageId: string; limit: number },
    signal?: AbortSignal,
  ): Promise<string[]>
}
export class Catalog {
  map?: KnowledgeMap
  media?: { record(item: Item): void }
  constructor(
    public s: Store,
    public engine: SearchEngine,
  ) {}
  index(l: string, kind: 'page' | 'doc', id: string) {
    const item = this.s.getItem(l, kind, id)
    if (item) this.engine.enqueue(item)
  }
  ingest(item: Item) {
    const { libraryId: l, id, sourceId, title, revision } = item
    const s = this.s
    s.tx(() => {
      s.lib(l)
      const existing = s.one('SELECT * FROM kb_items WHERE libraryId=? AND id=?', l, id)
      if (existing && (existing.kind !== 'doc' || existing.sourceId !== sourceId)) fail('资料标识冲突')
      const status = item.status || 'available'
      const folder =
        item.folderId && s.one('SELECT id FROM kb_folders WHERE libraryId=? AND id=?', l, item.folderId)
          ? item.folderId
          : ''
      const same = existing?.revision === revision
      const saved = s.one('SELECT summary FROM kb_descriptions WHERE libraryId=? AND id=?', l, id)
      const summary =
        saved?.summary ?? (item.description || (same ? existing.summary : '') || item.text.slice(0, 280))
      s.run(
        `INSERT INTO kb_items(libraryId,id,kind,title,folderId,sourceId,revision,updated,status,location,path,url,summary,error)
    VALUES(?,?,'doc',?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(libraryId,id) DO UPDATE SET
    title=excluded.title,revision=excluded.revision,updated=excluded.updated,status=excluded.status,location=excluded.location,path=excluded.path,url=excluded.url,summary=excluded.summary,error=excluded.error,version=kb_items.version+1`,
        l,
        id,
        title,
        folder,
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
      if (item.tags) s.setTags(l, id, item.tags, 'upstream')
      if (!same || status !== 'available') {
        s.run(
          `UPDATE kb_items SET review=1 WHERE libraryId=? AND kind='page' AND EXISTS (SELECT 1 FROM kb_refs r WHERE r.libraryId=kb_items.libraryId AND r.page=kb_items.id AND r.revision=kb_items.revision AND r.doc=? AND (r.sourceRev<>? OR ?<>'available'))`,
          l,
          id,
          revision,
          status,
        )
      }
      if (item.quality || item.emptyPages?.length || item.ocrPages?.length)
        s.run(
          'INSERT OR REPLACE INTO kb_extract VALUES(?,?,?,?)',
          l,
          id,
          revision,
          JSON.stringify({ emptyPages: item.emptyPages, ocrPages: item.ocrPages, ...item.quality }),
        )
      if (!same) this.media?.record(item)
      this.publisher?.record(item, existing)
      if (status === 'available' && (!same || existing?.status !== 'available')) this.map?.wake()
      this.index(l, 'doc', id)
      s.touch(l, 'source.' + status, id)
    })
  }
  tax(op: string, i: Row): any {
    const s = this.s,
      l = i.libraryId
    if (op === 'library.list') {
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
    if (op === 'library.create') {
      const id = uid(),
        name = required(i.name, 64)
      s.run('INSERT INTO kb_libraries(id,name,created) VALUES(?,?,?)', id, name, Date.now())
      s.run('INSERT INTO kb_locations VALUES(?,?)', id, s.paths.library(id))
      s.touch(id, op, id)
      return s.lib(id)
    }
    const lib = s.lib(l)
    if (op === 'library.info') {
      let offline = ''
      try {
        s.paths.require('library', l)
      } catch (e: any) {
        offline = e.message
      }
      const counts = s.one(
        `SELECT (SELECT count(*) FROM kb_items WHERE libraryId=? AND kind='page' AND status='available') pages,
    (SELECT count(*) FROM kb_items WHERE libraryId=? AND kind='doc' AND status<>'deleted') docs,
    (SELECT count(*) FROM kb_drafts WHERE libraryId=? AND state='pending') drafts,
    (SELECT count(*) FROM kb_tags WHERE libraryId=?) tags`,
        l,
        l,
        l,
        l,
      )
      return {
        ...lib,
        ...counts,
        offline,
        issues: s.one(
          "SELECT count(*) n FROM kb_items WHERE libraryId=? AND kind='doc' AND status IN ('missing','error')",
          l,
        )!.n,
        stale: s.one(
          "SELECT count(*) n FROM kb_items WHERE libraryId=? AND kind='page' AND status='available' AND review=1",
          l,
        )!.n,
        pendingIndex: s.one('SELECT count(*) n FROM kb_dirty WHERE libraryId=?', l)!.n,
        failedTasks: this.publisher
          ? s.one("SELECT count(*) n FROM kb_pub_tasks WHERE libraryId=? AND state='failed'", l)!.n
          : 0,
        searchEndpoint: s.one('SELECT url,includeRaw FROM kb_xerj WHERE libraryId=? AND enabled=1', l),
        pins: s.all('SELECT * FROM kb_tags WHERE libraryId=? AND pin>0 ORDER BY pin DESC LIMIT 5', l),
      }
    }
    if (op === 'library.save') {
      guard(lib, i)
      s.run(
        'UPDATE kb_libraries SET name=?,rules=?,model=?,budget=?,version=version+1 WHERE id=?',
        required(i.name, 64),
        String(i.rules || '').slice(0, 5000),
        i.model ? 1 : 0,
        Math.max(1000, Math.min(20000, Number(i.budget) || 6000)),
        l,
      )
      s.touch(l, op, l)
      return s.lib(l)
    }
    if (op === 'library.delete') {
      guard(lib, i)
      if (i.name !== lib.name) fail('请核对库名')
      s.run('UPDATE kb_libraries SET deleted=1,name=? WHERE id=?', l + '-archived', l)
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
    if (op === 'folder.list' || op === 'tag.list' || op === 'collection.list') {
      const page = s.cursor(i, op, lib.seq),
        after = page.after || {},
        n = pageSize(i.limit)
      const q = String(i.query || '')
        .trim()
        .toLowerCase()
      let rows: Row[]
      if (op === 'folder.list') {
        const parent = i.parentId
        rows = s.all(
          `SELECT f.*,EXISTS(SELECT 1 FROM kb_folders c WHERE c.libraryId=f.libraryId AND c.parentId=f.id) hasChildren
     FROM kb_folders f WHERE libraryId=? AND (? OR parentId=?) AND instr(lower(name),?) AND (name,id)>(?,?) ORDER BY name,id LIMIT ?`,
          l,
          q || parent === undefined ? 1 : 0,
          parent || '',
          q,
          after.name || '',
          after.id || '',
          n + 1,
        )
        for (const f of rows) f.path = s.path(l, f.id)
      } else if (op === 'tag.list') {
        rows = s.all(
          `SELECT t.*,t.label name,(SELECT COUNT(DISTINCT item) FROM kb_marks WHERE libraryId=t.libraryId AND tag=t.id) count,
    (SELECT group_concat(label,'、') FROM kb_alias WHERE libraryId=t.libraryId AND tag=t.id) aliases
    FROM kb_tags t WHERE libraryId=? AND (instr(lower(label),?) OR EXISTS (SELECT 1 FROM kb_alias a WHERE a.libraryId=t.libraryId AND a.tag=t.id AND instr(lower(a.label),?))) AND (label,id)>(?,?) ORDER BY label,id LIMIT ?`,
          l,
          q,
          q,
          after.name || '',
          after.id || '',
          n + 1,
        )
      } else {
        rows = s.all(
          'SELECT * FROM kb_rules WHERE libraryId=? AND instr(lower(name),?) AND (name,id)>(?,?) ORDER BY name,id LIMIT ?',
          l,
          q,
          after.name || '',
          after.id || '',
          n + 1,
        )
        rows.forEach((r) => (r.rule = parse(r.rule, {})))
      }
      const last = rows[n - 1]
      return {
        items: rows.slice(0, n),
        nextCursor: rows.length > n ? page.next({ id: last.id, name: last.name }) : null,
      }
    }
    const id = i.id || uid()
    if (op === 'folder.save' || op === 'folder.delete') {
      const f = s.one('SELECT * FROM kb_folders WHERE libraryId=? AND id=?', l, id)
      if (i.id) guard(f, i)
      if (op === 'folder.delete') {
        if (!f) fail('目录不存在')
        if (s.one('SELECT 1 FROM kb_folders WHERE libraryId=? AND parentId=?', l, id))
          fail('请先移动或删除子目录')
        s.run(
          'UPDATE kb_items SET folderId=?,version=version+1 WHERE libraryId=? AND folderId=?',
          f.parentId,
          l,
          id,
        )
        s.run('DELETE FROM kb_ancestors WHERE libraryId=? AND child=?', l, id)
        s.run('DELETE FROM kb_folders WHERE libraryId=? AND id=?', l, id)
      } else {
        const name = required(i.name, 64),
          parent = i.parentId || ''
        if (name.includes('/')) fail('目录名中不能包含斜杠')
        s.folder(l, parent)
        if (
          parent === id ||
          s.one('SELECT 1 FROM kb_ancestors WHERE libraryId=? AND ancestor=? AND child=?', l, id, parent)
        )
          fail('不能移到自身或子目录下')
        if (
          (parent ? s.path(l, parent).split(' / ').length : 0) +
            Number(
              s.one(
                'SELECT coalesce(max(depth),1) n FROM (SELECT count(*) depth FROM kb_ancestors WHERE libraryId=? AND child IN (SELECT child FROM kb_ancestors WHERE libraryId=? AND ancestor=?) AND ancestor IN (SELECT child FROM kb_ancestors WHERE libraryId=? AND ancestor=?) GROUP BY child)',
                l,
                l,
                id,
                l,
                id,
              )?.n,
            ) >
          32
        )
          fail('目录最多支持 32 层')
        if (!f) {
          s.run('INSERT INTO kb_folders VALUES(?,?,?,?,1)', id, l, parent, name)
          s.run('INSERT INTO kb_ancestors VALUES(?,?,?)', l, id, id)
        } else {
          s.run(
            'UPDATE kb_folders SET name=?,parentId=?,version=version+1 WHERE libraryId=? AND id=?',
            name,
            parent,
            l,
            id,
          )
          s.run(
            `DELETE FROM kb_ancestors WHERE libraryId=? AND ancestor IN(SELECT ancestor FROM kb_ancestors WHERE libraryId=? AND child=? AND ancestor<>?) AND child IN (SELECT child FROM kb_ancestors WHERE libraryId=? AND ancestor=?)`,
            l,
            l,
            id,
            id,
            l,
            id,
          )
        }
        if (parent)
          s.run(
            `INSERT INTO kb_ancestors SELECT ?,a.ancestor,b.child FROM kb_ancestors a CROSS JOIN kb_ancestors b WHERE a.libraryId=? AND b.libraryId=? AND a.child=? AND b.ancestor=?`,
            l,
            l,
            l,
            parent,
            id,
          )
      }
    } else if (op === 'tag.save' || op === 'tag.merge') {
      const old = s.one('SELECT * FROM kb_tags WHERE libraryId=? AND id=?', l, id)
      guard(old, i)
      const tag = old!
      if (op === 'tag.merge') {
        const to = s.one('SELECT * FROM kb_tags WHERE libraryId=? AND id=?', l, required(i.target))
        if (!to || to.id === tag.id) fail('请选择另一个标签')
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
        for (const r of s.all('SELECT * FROM kb_rules WHERE libraryId=? AND instr(rule,?)', l, id)) {
          const rule = parse(r.rule, {} as Row)
          rule.tags = [...new Set(rule.tags.map((t: string) => (t === id ? to.id : t)))]
          s.run('UPDATE kb_rules SET rule=?,version=version+1 WHERE id=?', JSON.stringify(rule), r.id)
        }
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
    } else if (op === 'collection.save' || op === 'collection.delete') {
      if (i.id) guard(s.one('SELECT * FROM kb_rules WHERE libraryId=? AND id=?', l, id), i)
      if (op === 'collection.save') {
        const rule = filterSchema.parse(i.rule)
        s.folder(l, rule.folderId || '')
        for (const t of rule.tags)
          if (!s.one('SELECT 1 FROM kb_tags WHERE libraryId=? AND id=?', l, t)) fail('标签已失效')
        s.run(
          'INSERT INTO kb_rules VALUES(?,?,?,?,1) ON CONFLICT(id) DO UPDATE SET name=excluded.name,rule=excluded.rule,version=kb_rules.version+1',
          id,
          l,
          required(i.name, 64),
          JSON.stringify(rule),
        )
      } else s.run('DELETE FROM kb_rules WHERE libraryId=? AND id=?', l, id)
    } else if (op === 'item.change') {
      const p = s.row(l, id)
      guard(p, i)
      const folder = i.folderId ?? p.folderId
      s.folder(l, folder)
      if (i.tags) s.setTags(l, id, i.tags)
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
        'UPDATE kb_items SET folderId=?,star=?,summary=?,version=version+1 WHERE libraryId=? AND id=?',
        folder,
        i.star == null ? p.star : i.star ? 1 : 0,
        i.summary == null ? p.summary : String(i.summary).slice(0, 1000),
        l,
        id,
      )
    } else fail('未识别的操作')
    s.touch(l, op, id)
    return { id }
  }
  browse(i: Row) {
    if (typeof i.query === 'string' && i.query.trim()) {
      this.s.lib(i.libraryId)
      return this.s.index.read(i.libraryId, (table, fts) => this.selectRows(i, table, fts))
    }
    return this.selectRows(i, '', false)
  }
  private selectRows(i: Row, table: string, fts: boolean) {
    const s = this.s,
      l = i.libraryId,
      lib = s.lib(l)
    const filter = filterSchema.parse(i)
    const { kind, tags, folderId, state, sourceId, relation } = filter
    const n = pageSize(i.limit),
      pg = s.cursor(i, 'browse', lib.seq)
    const where = ['p.libraryId=?', 'p.kind=?'],
      args: any[] = [l, kind]
    if (kind === 'page' || i.onlyAvailable) where.push("p.status='available'")
    else where.push("p.status<>'deleted'")
    if (i.verified) where.push('p.review=0')
    if (i.issue) where.push("p.status IN ('missing','error')")
    if (i.scope) {
      where.push(
        '(p.id IN (SELECT value FROM json_each(?)) OR p.sourceId IN (SELECT value FROM json_each(?)))',
      )
      args.push(JSON.stringify(i.scope.docIds || []), JSON.stringify(i.scope.sourceIds || []))
    }
    if (folderId !== undefined) {
      s.folder(l, folderId)
      where.push(
        folderId
          ? 'p.folderId IN (SELECT child FROM kb_ancestors WHERE libraryId=p.libraryId AND ancestor=?)'
          : 'p.folderId=?',
      )
      args.push(folderId)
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
    if (state === 'star') where.push('p.star=1')
    if (state === 'review') where.push('p.review=1')
    if (state === 'recent') {
      where.push('p.updated>?')
      args.push(Date.now() - 7 * 86400000)
    }
    if (state === 'multiple')
      where.push(
        '(SELECT count(DISTINCT doc) FROM kb_refs WHERE libraryId=p.libraryId AND page=p.id AND revision=p.revision)>1',
      )
    if (state === 'untagged')
      where.push('NOT EXISTS(SELECT 1 FROM kb_marks WHERE libraryId=p.libraryId AND item=p.id)')
    if (state === 'orphan')
      where.push(
        'NOT EXISTS(SELECT 1 FROM kb_edges e JOIN kb_items x ON x.id=e.page AND x.libraryId=e.libraryId AND x.revision=e.revision WHERE e.libraryId=p.libraryId AND (e.page=p.id OR e.target=p.id))',
      )
    if (relation) {
      where.push(
        'EXISTS(SELECT 1 FROM kb_edges e WHERE e.libraryId=p.libraryId AND e.page=p.id AND e.revision=p.revision AND e.type=?)',
      )
      args.push(relation)
    }
    if (i.ids) {
      if (!Array.isArray(i.ids) || i.ids.length > 200) fail('超出范围')
      where.push('p.id IN (SELECT value FROM json_each(?))')
      args.push(JSON.stringify(i.ids))
    }
    for (const term of filter.query.trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 12)) {
      const full = fts && Array.from(term).length >= 3
      const search = full ? 'kb_fts MATCH ?' : '(instr(lower(body),?) OR instr(lower(title),?))'
      where.push(
        `(p.id IN(SELECT id FROM ${table} WHERE ${search}) OR p.id IN(SELECT item FROM kb_marks m JOIN kb_tags t ON t.id=m.tag WHERE m.libraryId=? AND (instr(lower(t.label),?) OR t.id IN(SELECT tag FROM kb_alias WHERE libraryId=? AND instr(lower(label),?)))))`,
      )
      args.push(...(full ? ['"' + term.replaceAll('"', '""') + '"'] : [term, term]), l, term, l, term)
    }
    if (pg.after) {
      where.push('(p.updated,p.id)<(?,?)')
      args.push(pg.after.ts, pg.after.id)
    }
    const rows = s.all(
      `SELECT p.id,p.title,p.kind,p.status,p.revision,p.folderId,p.version,p.updated,p.star,p.review,p.error,p.sourceId,
    (SELECT name FROM sync_sources a WHERE a.id=p.sourceId AND a.libraryId=p.libraryId) source,
    EXISTS(SELECT 1 FROM kb_dirty d WHERE d.libraryId=p.libraryId AND d.id=p.id) indexing,
    (SELECT count(DISTINCT r.page) FROM kb_refs r JOIN kb_items k ON k.libraryId=r.libraryId AND r.page=k.id AND r.revision=k.revision WHERE r.libraryId=p.libraryId AND r.doc=p.id AND k.status='available') citations,
    (SELECT json_extract(meta,'$.level') FROM kb_extract e WHERE e.libraryId=p.libraryId AND e.id=p.id AND e.revision=p.revision) quality,
    substr(p.summary,1,160) summary FROM kb_items p WHERE ${where.join(' AND ')} ORDER BY p.updated DESC,p.id DESC LIMIT ?`,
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
      const names = new Map(
        s
          .all(
            'SELECT id,name FROM kb_folders WHERE libraryId=? AND id IN (SELECT value FROM json_each(?))',
            l,
            JSON.stringify(items.map((r) => r.folderId)),
          )
          .map((r) => [r.id, r.name]),
      )
      for (const p of items) {
        p.error = explainOldWordError(p.error)
        p.tags = marks.get(p.id) || []
        p.folder = names.get(p.folderId) || '未分类'
      }
    }
    return {
      items,
      nextCursor: rows.length > n ? pg.next({ ts: last.updated, id: last.id }) : null,
      revision: lib.seq,
    }
  }

  detail(l: string, id: string, revision?: string): Row & { refs: Row[]; links: Row[]; tags: Row[] } {
    const s = this.s,
      p = s.row(l, id),
      v = s.version(l, id, revision || p.revision)
    return {
      ...p,
      error: explainOldWordError(p.error),
      text: v.text,
      segments: v.segments,
      publication: this.publisher?.info(l, id, v.revision),
      ...(p.kind === 'doc'
        ? {
            managed: s.one('SELECT size,format FROM kb_imports WHERE libraryId=? AND id=?', l, id),
            extraction: parse(
              s.one(
                'SELECT meta FROM kb_extract WHERE libraryId=? AND id=? AND revision=?',
                l,
                id,
                v.revision,
              )?.meta || '{}',
              {},
            ),
            citedBy: s.all(
              "SELECT p.id,p.title,p.review,r.quote,r.locator,r.sourceRev FROM kb_items p JOIN kb_refs r ON p.libraryId=r.libraryId AND p.id=r.page AND p.revision=r.revision WHERE p.libraryId=? AND p.status='available' AND r.doc=? LIMIT 100",
              l,
              id,
            ),
          }
        : {}),
      selectedRevision: v.revision,
      title: v.revision === p.revision ? p.title : v.title,
      location: v.revision === p.revision ? p.location : v.location,
      url: v.revision === p.revision ? p.url : v.url,
      path: v.revision === p.revision ? p.path : v.path,
      tags: s.marks(l, id),
      userTags: s
        .all(
          `SELECT t.label FROM kb_marks m JOIN kb_tags t ON t.id=m.tag WHERE m.libraryId=? AND item=? AND origin='user'`,
          l,
          id,
        )
        .map((r) => r.label),
      folder: s.path(l, p.folderId),
      refs: s.refs(l, id, v.revision),
      links: s.links(l, id, v.revision),
      versions: s.all(
        'SELECT revision,ts,title FROM kb_versions WHERE libraryId=? AND id=? ORDER BY ts DESC LIMIT 50',
        l,
        id,
      ),
    }
  }
  neighbors(l: string, id: string, n = 20) {
    const s = this.s,
      p = s.row(l, id)
    if (p.kind !== 'page' || p.status !== 'available') fail('此知识页不可用')
    return s.all(
      `SELECT e.page "from",e.target "to",e.type,e.evidence,o.id,o.title,o.revision,substr(o.summary,1,140) summary
   FROM kb_edges e JOIN kb_items x ON x.libraryId=e.libraryId AND x.id=e.page AND x.revision=e.revision JOIN kb_items o ON o.libraryId=e.libraryId AND o.id=CASE WHEN e.page=? THEN e.target ELSE e.page END
   WHERE e.libraryId=? AND (e.page=? OR e.target=?) AND o.status='available' AND x.status='available' AND o.review=0 AND x.review=0
   ORDER BY o.updated DESC, o.id LIMIT ?`,
      id,
      l,
      id,
      id,
      n,
    )
  }
  graph(i: Row) {
    const s = this.s,
      l = i.libraryId
    const result = this.browse({ ...i, kind: 'page', limit: 100, verified: true })
    const edges = s.all(
      `WITH ids AS (SELECT value id FROM json_each(?)) SELECT e.page,e.target,e.type,e.evidence FROM kb_edges e JOIN kb_items p ON e.libraryId=p.libraryId AND e.page=p.id AND e.revision=p.revision WHERE e.libraryId=? AND e.page IN ids AND e.target IN ids LIMIT 201`,
      JSON.stringify(result.items.map((p) => p.id)),
      l,
    )
    return { ...result, edges: edges.slice(0, 200), truncated: edges.length > 200 }
  }
  publisher?: import('./publish.ts').Publisher
  evidence(l: string, refs: Row[], historical = false) {
    if (!Array.isArray(refs) || refs.length > 64) fail('请检查引用数量')
    return refs.map((r) => {
      const p = this.s.row(l, required(r.doc, 512))
      if (p.kind !== 'doc' || (!historical && (p.status !== 'available' || p.revision !== r.sourceRev)))
        fail('引用的资料已变化，请重新核对', 'CONFLICT')
      const v = this.s.version(l, p.id, required(r.sourceRev, 512))
      const quote = required(r.quote, 1200)
      if (!v.text.includes(quote) && !v.segments.some((c) => c.text.includes(quote)))
        fail('引用必须来自对应原文')
      let segment =
        r.segment ?? v.segments.findIndex((c) => c.location === r.locator && c.text.includes(quote))
      if (
        r.segment !== undefined &&
        (!Number.isInteger(segment) || !v.segments[segment]?.text.includes(quote))
      )
        fail('引文与所选原文位置不匹配')
      if (segment < 0) segment = v.segments.findIndex((c) => c.text.includes(quote))
      const location = v.segments[segment]?.location || v.location
      return {
        doc: p.id,
        title: v.title,
        sourceRev: v.revision,
        locator: location || p.title,
        quote,
        ...(segment >= 0 ? { segment } : {}),
      }
    })
  }
  draft(i: Row, origin = '用户', historical = false) {
    const s = this.s,
      l = i.libraryId,
      p = i.pageId ? s.row(l, i.pageId) : undefined,
      id = uid()
    if (p && (p.kind !== 'page' || p.status !== 'available' || p.version !== i.baseVersion))
      fail('原知识页已更新，请重新对照', 'CONFLICT')
    const refs = this.evidence(l, i.refs || [], historical)
    const links = Array.isArray(i.links) ? i.links : []
    if (links.length > 200) fail('关联超过 200 条')
    for (const edge of links)
      if (edge.target === p?.id || s.row(l, edge.target).kind !== 'page') fail('请选择同库其他知识页')
    const folder = i.folderId ?? p?.folderId ?? ''
    s.folder(l, folder)
    s.run(
      `INSERT INTO kb_drafts(id,libraryId,title,body,folderId,page,baseVersion,refs,links,origin,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      id,
      l,
      required(i.title || p?.title, 256),
      required(i.body, 100000),
      folder,
      p?.id || '',
      p?.version || 0,
      JSON.stringify(refs),
      JSON.stringify(links),
      origin,
      Date.now(),
    )
    this.publisher?.created(id, p?.revision)
    s.touch(l, 'draft.create', id)
    return { id, state: 'pending' }
  }
  review(op: string, i: Row) {
    const s = this.s,
      l = i.libraryId
    if (op === 'draft.create') return this.draft(i)
    if (op === 'draft.list') {
      const pg = s.cursor(i, op, s.lib(l).seq),
        n = pageSize(i.limit)
      const rows = s.all(
        `SELECT id,title,page,version,state,origin,updated,substr(body,1,160) summary FROM kb_drafts
   WHERE libraryId=? AND state=? AND (updated,id)<(?,?) AND instr(lower(title),?) ORDER BY updated DESC,id DESC LIMIT ?`,
        l,
        i.state || 'pending',
        pg.after?.ts || Number.MAX_SAFE_INTEGER,
        pg.after?.id || '',
        String(i.query || '').toLowerCase(),
        n + 1,
      )
      const last = rows[n - 1]
      return {
        items: rows.slice(0, n),
        nextCursor: rows.length > n ? pg.next({ ts: last.updated, id: last.id }) : null,
      }
    }
    if (op === 'page.revert') {
      const p = this.detail(l, i.id, required(i.revision))
      guard(p, i)
      return this.draft(
        {
          libraryId: l,
          title: p.title,
          body: p.text,
          pageId: p.id,
          baseVersion: p.version,
          refs: p.refs,
          links: p.links,
        },
        '版本恢复',
        true,
      )
    }
    const old =
      s.one('SELECT * FROM kb_drafts WHERE libraryId=? AND id=?', l, i.id) || fail('草稿不存在', 'NOT_FOUND')
    const refs = parse(old.refs, [] as Row[]),
      links = parse(old.links, [] as Row[])
    if (op === 'draft.get')
      return {
        ...old,
        folder: s.path(l, old.folderId),
        refs,
        links: links.map((r) => ({ ...r, title: s.row(l, r.target).title })),
        current: old.page ? this.detail(l, old.page) : null,
        ...this.publisher?.describe(old, refs),
      }
    guard(old, i)
    if (old.state !== 'pending') fail('该草稿已经处理', 'CONFLICT')
    const state = required(i.state)
    if (!['pending', 'approved', 'rejected'].includes(state)) fail('不支持的审核操作')
    const body = required(i.body ?? old.body, 100000),
      title = required(i.title ?? old.title, 256)
    const id = old.page || uid(),
      revision = uid()
    const folder = i.folderId ?? old.folderId
    const restoring = old.origin === '版本恢复' && this.publisher?.restoringSnapshot(old.id)
    const citations =
      state === 'rejected' ? refs : this.evidence(l, i.refs ?? refs, state === 'pending' || restoring)
    const edges = z
      .array(
        z.object({
          target: z.string(),
          type: z.string().min(1).max(40),
          evidence: z.string().max(600).default(''),
        }),
      )
      .max(200)
      .parse(i.links ?? links)
    if (state !== 'rejected') s.folder(l, folder)
    if (state === 'approved') {
      if (old.origin === '来源整理' && !citations.length) fail('请先补充资料引用再发布')
      if (old.page) {
        const p = s.row(l, id)
        if (p.status !== 'available') fail('原页面已撤回，请重新核对', 'CONFLICT')
        if (p.version !== old.baseVersion && i.rebase !== p.version)
          fail('页面已修改，请先核对最新版本', 'CONFLICT')
        if (this.publisher && p.version !== old.baseVersion)
          s.run('UPDATE kb_pub_drafts SET base=? WHERE draft=?', p.revision, old.id)
        s.run(
          'UPDATE kb_items SET title=?,folderId=?,revision=?,version=version+1,summary=?,updated=?,review=? WHERE libraryId=? AND id=?',
          title,
          folder,
          revision,
          body.slice(0, 280),
          Date.now(),
          restoring ? 1 : 0,
          l,
          id,
        )
      } else
        s.run(
          `INSERT INTO kb_items(id,libraryId,kind,title,folderId,revision,updated,summary) VALUES(?,?,'page',?,?,?,?,?)`,
          id,
          l,
          title,
          folder,
          revision,
          Date.now(),
          body.slice(0, 280),
        )
      s.putVersion(l, id, revision, 'page', title, body)
      const description = s.one('SELECT summary FROM kb_descriptions WHERE libraryId=? AND id=?', l, id)
      if (description)
        s.run('UPDATE kb_items SET summary=? WHERE libraryId=? AND id=?', description.summary, l, id)
      for (const r of citations)
        s.run(
          'INSERT INTO kb_refs VALUES(?,?,?,?,?,?,?)',
          l,
          id,
          revision,
          r.doc,
          r.sourceRev,
          r.locator,
          r.quote,
        )
      for (const e of edges) {
        const target = s.row(l, e.target)
        if (e.target === id || target.kind !== 'page' || target.status !== 'available')
          fail('请选择同库其他可用知识页')
        s.run('INSERT INTO kb_edges VALUES(?,?,?,?,?,?)', l, id, revision, e.target, e.type, e.evidence)
      }
      this.index(l, 'page', id)
    }
    s.run(
      `UPDATE kb_drafts SET title=?,body=?,refs=?,links=?,folderId=?,state=?,version=version+1,updated=? WHERE id=?`,
      title,
      body,
      JSON.stringify(citations),
      JSON.stringify(edges),
      folder,
      state,
      Date.now(),
      old.id,
    )
    this.publisher?.decided(old, state, id, revision)
    s.touch(l, 'draft.' + state, old.id)
    return { state, id: old.id, pageId: state === 'approved' ? id : null }
  }
  grants(actor: Actor): Row[] {
    return actorGrants(this.s, actor)
  }
  async search(
    l: string,
    query: string,
    n: number,
    signal?: AbortSignal,
    raw = false,
    scope?: { docIds?: string[]; sourceIds?: string[] },
    localOnly = false,
  ) {
    const s = this.s
    s.paths.require('library', l)
    const config = s.one('SELECT enabled,includeRaw,backend FROM kb_xerj WHERE libraryId=?', l)
    let mode = 'local',
      warning = ''
    const kind = raw ? 'doc' : 'page'
    let remote: { id: string; revision: string; excerpt?: string; location?: string }[] = []
    if (!localOnly && config?.enabled && (!raw || config.includeRaw)) {
      try {
        remote = await this.engine.search({ libraryId: l, query, raw, limit: n }, signal)
        mode = 'xerj'
      } catch {
        signal?.throwIfAborted()
        warning = 'XERJ 暂不可用，已回退到本地检索。'
      }
    }
    signal?.throwIfAborted()
    const filter = {
      libraryId: l,
      limit: Math.min(40, n * 2),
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
    if (!items.size && /[?？]|多久|多少|如何|什么|怎么|为何|哪些|几点/.test(query)) {
      const words = keywords(query)
      if (words.length > 1) collect({ query: words.join(' ') })
      if (!items.size) for (const word of words.slice(0, 5)) collect({ query: word })
    }
    const lexical = new Set(items.keys())
    // Resolve all three channels under the same scope before reading any
    // excerpts. A stale remote or graph ID cannot nominate a new revision.
    const graph = raw && this.map ? this.map.hits(l, query, n, scope) : []
    if (remote.length) collect({ ids: remote.map((r) => r.id).slice(0, 200) })
    if (graph.length) collect({ ids: graph.map((r) => r.id) })
    const ranked: Row[] = []
    for (const p of items.values()) {
      signal?.throwIfAborted()
      const rank = remote.findIndex((r) => r.id === p.id && r.revision === p.revision)
      const hint =
        rank >= 0
          ? { ...remote[rank], rank, semantic: config?.backend === 'proxy' || config?.backend === 'neural' }
          : undefined
      const edge = graph.find((r) => r.id === p.id && r.revision === p.revision)
      if (!lexical.has(p.id) && !hint && !edge) continue
      const passages = rankPassages(
        s.version(l, p.id, p.revision),
        query,
        raw ? Math.min(n, 3) : 1,
        hint,
        edge,
        lexical.has(p.id),
      )
      const titleScore = p.title.toLowerCase() === query.toLowerCase() ? 500 : 0
      const sources = raw ? [] : s.refs(l, p.id, p.revision).map((r) => r.doc)
      for (const [j, result] of passages.entries()) {
        ranked.push({
          ...result,
          score: result.score + (j === 0 ? titleScore : 0) - j * 2,
          libraryId: l,
          kind,
          id: p.id,
          pageId: p.id,
          name: p.title,
          revision: p.revision,
          needsReview: !!p.review,
          tags: p.tags.map((m: Row) => m.label),
          sources,
        })
      }
    }

    return { mode, warning, items: ranked.sort((a, b) => b.score - a.score).slice(0, n) }
  }
  async lookup(l: string, query: string, n: number, signal: AbortSignal, docId?: string, localOnly = false) {
    const docs = await this.search(
      l,
      query,
      n,
      signal,
      true,
      docId ? { docIds: [docId] } : undefined,
      localOnly,
    )
    if (docId) return docs
    const pages = await this.search(l, query, n, signal, false, undefined, localOnly)
    return {
      mode: docs.mode === 'xerj' ? docs.mode : pages.mode,
      warning: docs.warning || pages.warning,
      items: [...docs.items, ...pages.items].sort((a, b) => b.score - a.score).slice(0, n),
    }
  }
  async agent(op: string, i: Row, actor: Actor, signal?: AbortSignal) {
    const scopes = () => this.grants(actor).filter((g) => !i.libraryId || g.libraryId === i.libraryId)
    const allowed = scopes()
    if (!allowed.length) fail('该调用没有可读知识库', 'FORBIDDEN')
    const n = pageSize(i.limit ?? (op === 'knowledge_search' ? 8 : 20), 20)
    let result: Row = {}
    if ('clientId' in actor && ['knowledge_folders', 'knowledge_add', 'knowledge_propose'].includes(op)) {
      if (allowed.length !== 1) fail('调用未获授权', 'FORBIDDEN')
      result = manage(this, actor.clientId, allowed[0], op, i, signal)
    } else if (op === 'knowledge_search') {
      const query = required(i.query, 256)
      const pending: { g: Row; rows: Row[]; kind: 'page' | 'doc' }[] = []
      for (const g of allowed) {
        if (g.raw && (g.raw.docIds.length || g.raw.sourceIds.length))
          pending.push({
            g,
            rows: (await this.search(g.libraryId, query, n, signal, true, g.raw)).items,
            kind: 'doc',
          })
        if (g.access !== 'off')
          pending.push({ g, rows: (await this.search(g.libraryId, query, n, signal)).items, kind: 'page' })
      }
      signal?.throwIfAborted()
      if (JSON.stringify(scopes()) !== JSON.stringify(allowed)) fail('访问权限已变更', 'REVOKED')
      // Issue tickets only for returned matches. The most relevant citation
      // should be the first match visible beside the current composer.
      const selected: (() => Row | undefined)[] = []
      for (let j = 0; j < n; j++) {
        for (const { g, rows, kind } of pending) {
          const hit = rows[j]
          if (hit && selected.length < n) selected.push(() => agentHit(this.s, actor, g, hit, kind))
        }
      }
      const results = selected
        .reverse()
        .map((select) => select())
        .filter(Boolean)
        .reverse()
      result = { results, total: results.length }
    } else {
      if (allowed.length !== 1) fail('请指定知识库 ID')
      const { libraryId: l, access } = allowed[0]
      const grant = allowed[0]
      if (op === 'knowledge_read') {
        signal?.throwIfAborted()
        const fragment = grant.raw && readExcerpt(this.s, actor, grant, required(i.pageId), i)
        if (fragment) return fragment
        if (positionRequested(i)) fail('请使用当前授权的原文检索结果进行阅读', 'READ_SCOPE')
      }
      const selected = eligible(this.s, grant, i.pageId)
      if (!selected || selected.kind !== 'page') fail('找不到已发布知识页', 'NOT_FOUND')
      const p = this.s.row(l, i.pageId)
      const page = { id: p.id, libraryId: l, name: p.title, version: p.version, revision: p.revision }
      if (op === 'knowledge_read') {
        const v = this.detail(l, p.id)
        result = {
          page: { ...page, text: v.text, category: v.folder, tags: v.tags.map((t) => t.label) },
          sources: v.refs.map((r) => ({
            doc: r.doc,
            title: r.title,
            locator: publicLocator(r.locator) || r.title,
            sourceRev: r.sourceRev,
            quote: r.quote,
            stale: r.stale,
            url: publicUrl(r.url),
          })),
          needsReview: !!p.review,
        }
      } else if (op === 'knowledge_neighbors') {
        let ids: string[] = []
        try {
          ids = await this.engine.neighbors({ libraryId: l, pageId: p.id, limit: n }, signal)
        } catch {
          signal?.throwIfAborted()
        }
        if (!eligible(this.s, grant, p.id, p.revision)) fail('知识页已变化', 'STALE')
        const results = this.neighbors(l, p.id, 100)
          .filter((row) => eligible(this.s, grant, row.id, row.revision)?.kind === 'page')
          .sort((a, b) => Number(ids.includes(b.id)) - Number(ids.includes(a.id)))
          .slice(0, n)
        result = { page, results, total: results.length }
      } else if (op === 'knowledge_propose' && access === 'propose' && 'sessionId' in actor) {
        const v = this.detail(l, p.id)
        const refs = v.refs.filter((r) => !r.stale)
        if (!refs.length || i.evidence?.some((id: string) => !refs.some((r) => r.doc === id)))
          fail('需提供当前页面可核验的引用')
        result = this.s.tx(() =>
          this.draft(
            {
              libraryId: l,
              pageId: p.id,
              title: p.title,
              baseVersion: i.baseVersion,
              body: i.body,
              refs,
              links: v.links,
            },
            'DSH 会话',
          ),
        )
      } else fail('调用未获授权', 'FORBIDDEN')
    }
    signal?.throwIfAborted()
    if (JSON.stringify(scopes()) !== JSON.stringify(allowed)) fail('访问权限已变更', 'REVOKED')
    return result
  }
  export(l: string) {
    const s = this.s,
      lib = s.lib(l),
      pages: Row[] = [],
      edges: string[][] = [],
      sources = new Map<string, Row>()
    let size = 0
    for (const row of s.db
      .prepare(
        "SELECT id FROM kb_items WHERE libraryId=? AND kind='page' AND status='available' AND review=0",
      )
      .iterate(l)) {
      const p = this.detail(l, String(row.id))
      if (p.refs.some((r) => r.stale)) continue
      const refs = p.refs
      const entry = {
        id: p.id,
        name: p.title,
        text: p.text,
        tags: p.tags.map((t) => t.label),
        category: p.folder,
        sources: [...new Set(refs.map((r) => r.doc))],
      }
      size += Buffer.byteLength(JSON.stringify(entry))
      if (size > 10 * 1024 * 1024) fail('快照大于 10 MiB，请改用实时连接')
      pages.push(entry)
      for (const r of refs)
        sources.set(r.doc, {
          id: r.doc,
          title: r.title,
          location: publicLocator(r.locator) || r.title,
          desc: r.quote,
          url: publicUrl(r.url),
        })
      for (const e of p.links) edges.push([p.id, e.target, e.type])
    }
    const visible = new Set(pages.map((p) => p.id))
    const data = {
      schemaVersion: 1,
      library: { id: l, name: lib.name },
      pages,
      sources: [...sources.values()],
      edges: edges.filter(([, target]) => visible.has(target)),
    }
    if (Buffer.byteLength(JSON.stringify(data)) > 10 * 1024 * 1024) fail('快照过大，请使用实时连接')
    return data
  }
}
