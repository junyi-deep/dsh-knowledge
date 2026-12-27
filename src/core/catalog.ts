import { manage } from './mcp.ts'
import { Store, type Row, type Actor, required, guard, uid, pageSize, parse, fail } from './store.ts'
import type { Item } from '../sync/types.ts'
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
    if (op === 'grant.check') {
      const grants = s.all(
        `SELECT access FROM kb_grants g JOIN kb_libraries l ON g.libraryId=l.id WHERE g.session=? AND l.deleted=0 AND g.access<>'off'`,
        required(i.sessionId, 256),
      )
      return { read: !!grants.length, propose: grants.some((g) => g.access === 'propose') }
    }
    const lib = s.lib(l)
    if (op === 'library.info') {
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
    if (op === 'grant.get' || op === 'grant.set') {
      const session = required(i.sessionId, 256)
      const old = s.one(
        'SELECT access,version FROM kb_grants WHERE libraryId=? AND session=?',
        l,
        session,
      ) || { access: 'off', version: 0 }
      if (op === 'grant.get') return old
      guard(old, i)
      if (!['off', 'read', 'propose'].includes(i.access)) fail('未知权限')
      s.run('INSERT OR REPLACE INTO kb_grants VALUES(?,?,?,?)', session, l, i.access, old.version + 1)
      s.touch(l, 'grant.' + i.access, session)
      return { access: i.access, version: old.version + 1 }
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
      `SELECT p.id,p.title,p.kind,p.status,p.revision,p.folderId,p.version,p.updated,p.star,p.review,substr(p.summary,1,160) summary FROM kb_items p WHERE ${where.join(' AND ')} ORDER BY p.updated DESC,p.id DESC LIMIT ?`,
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
      text: v.text,
      segments: v.segments,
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
   WHERE e.libraryId=? AND (e.page=? OR e.target=?) AND o.status='available' AND x.status='available'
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
    const result = this.browse({ ...i, kind: 'page', limit: 100 })
    const edges = s.all(
      `WITH ids AS (SELECT value id FROM json_each(?)) SELECT e.page,e.target,e.type,e.evidence FROM kb_edges e JOIN kb_items p ON e.libraryId=p.libraryId AND e.page=p.id AND e.revision=p.revision WHERE e.libraryId=? AND e.page IN ids AND e.target IN ids LIMIT 201`,
      JSON.stringify(result.items.map((p) => p.id)),
      l,
    )
    return { ...result, edges: edges.slice(0, 200), truncated: edges.length > 200 }
  }
  evidence(l: string, refs: Row[]) {
    if (!Array.isArray(refs) || refs.length > 64) fail('请检查引用数量')
    return refs.map((r) => {
      const p = this.s.row(l, required(r.doc, 512))
      if (p.kind !== 'doc' || p.status !== 'available' || p.revision !== r.sourceRev)
        fail('引用的资料已变化，请重新核对', 'CONFLICT')
      const v = this.s.version(l, p.id, p.revision)
      const quote = required(r.quote, 1200)
      if (!v.text.includes(quote) && !v.segments.some((c) => c.text.includes(quote)))
        fail('引用必须来自对应原文')
      const location = v.segments.find((c) => c.text.includes(quote))?.location || v.location
      return { doc: p.id, title: p.title, sourceRev: p.revision, locator: location || p.title, quote }
    })
  }
  draft(i: Row, origin = '用户') {
    const s = this.s,
      l = i.libraryId,
      p = i.pageId ? s.row(l, i.pageId) : undefined,
      id = uid()
    if (p && (p.kind !== 'page' || p.version !== i.baseVersion))
      fail('原知识页已更新，请重新对照', 'CONFLICT')
    const refs = this.evidence(l, i.refs || [])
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
    const citations = state === 'rejected' ? refs : this.evidence(l, i.refs ?? refs)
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
      if (old.page) {
        const p = s.row(l, id)
        if (p.version !== old.baseVersion && i.rebase !== p.version)
          fail('页面已修改，请先核对最新版本', 'CONFLICT')
        s.run(
          'UPDATE kb_items SET title=?,folderId=?,revision=?,version=version+1,summary=?,updated=?,review=0 WHERE libraryId=? AND id=?',
          title,
          folder,
          revision,
          body.slice(0, 280),
          Date.now(),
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
        if (e.target === id || s.row(l, e.target).kind !== 'page') fail('请选择同库其他知识页')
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
    s.touch(l, 'draft.' + state, old.id)
    return { state, id: old.id, pageId: state === 'approved' ? id : null }
  }
  grants(actor: Actor): Row[] {
    if ('clientId' in actor)
      return this.s.all(
        `SELECT libraryId,access,kb_clients.name,kb_clients.expires,kb_clients.id version FROM kb_clients JOIN kb_libraries ON kb_libraries.id=kb_clients.libraryId WHERE kb_clients.id=? AND expires>? AND deleted=0`,
        actor.clientId,
        Date.now(),
      )
    return this.s.all(
      `SELECT g.* FROM kb_grants g JOIN kb_libraries l ON g.libraryId=l.id WHERE session=? AND access<>'off' AND l.deleted=0 ORDER BY g.libraryId`,
      actor.sessionId,
    )
  }
  async search(l: string, query: string, n: number, signal?: AbortSignal, raw = false) {
    const s = this.s
    const items = this.browse({
      libraryId: l,
      query,
      limit: n,
      kind: raw ? 'doc' : 'page',
      onlyAvailable: true,
    }).items
    let mode = 'local'
    try {
      const hits = await this.engine.search({ libraryId: l, query, raw, limit: n }, signal)
      mode = 'xerj'
      const mixed: Row[] = []
      for (const hit of hits) {
        const p = s.one(
          "SELECT id,title,revision,review,substr(summary,1,160) summary FROM kb_items WHERE libraryId=? AND id=? AND kind=? AND revision=? AND status='available'",
          l,
          hit.id,
          raw ? 'doc' : 'page',
          hit.revision,
        )
        if (p) mixed.push({ ...p, summary: hit.excerpt || p.summary })
      }
      const rank = [...items.filter((p) => p.title.toLowerCase() === query.toLowerCase()), ...mixed, ...items]
      items.splice(0, items.length, ...new Map(rank.map((p) => [p.id, p])).values())
    } catch {
      signal?.throwIfAborted()
    }
    signal?.throwIfAborted()
    return {
      mode,
      items: items.slice(0, n).map((p) => ({
        libraryId: l,
        id: p.id,
        pageId: p.id,
        name: p.title,
        revision: p.revision,
        needsReview: !!p.review,
        excerpt: p.summary,
        tags: s.marks(l, p.id).map((m) => m.label),
        sources: s.refs(l, p.id, p.revision).map((r) => r.doc),
      })),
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
      const hits: Row[][] = []
      for (const g of allowed) hits.push((await this.search(g.libraryId, query, n, signal)).items)
      const results = []
      for (let j = 0; j < n; j++)
        for (const set of hits) if (set[j] && results.length < n) results.push(set[j])
      result = { results, total: results.length }
    } else {
      if (allowed.length !== 1) fail('请指定知识库 ID')
      const { libraryId: l, access } = allowed[0]
      const p = this.s.row(l, i.pageId)
      if (p.kind !== 'page' || p.status !== 'available') fail('找不到已发布知识页', 'NOT_FOUND')
      const page = { id: p.id, libraryId: l, name: p.title, version: p.version, revision: p.revision }
      if (op === 'knowledge_read') {
        const v = this.detail(l, p.id)
        result = {
          page: { ...page, text: v.text, category: v.folder, tags: v.tags.map((t) => t.label) },
          sources: v.refs.map((r) => ({
            doc: r.doc,
            title: r.title,
            locator: r.locator,
            sourceRev: r.sourceRev,
            quote: r.quote,
            stale: r.stale,
            url: /^https?:\/\//.test(r.url) ? r.url : undefined,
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
        const results = this.neighbors(l, p.id, 100)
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
      .prepare("SELECT id FROM kb_items WHERE libraryId=? AND kind='page' AND status='available'")
      .iterate(l)) {
      const p = this.detail(l, String(row.id))
      const refs = p.refs.filter((r) => !r.stale)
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
          location: r.locator || r.title,
          desc: r.quote,
          ...(/^https?:\/\//.test(r.url) ? { url: r.url } : {}),
        })
      for (const e of p.links) edges.push([p.id, e.target, e.type])
    }
    const data = {
      schemaVersion: 1,
      library: { id: l, name: lib.name },
      pages,
      sources: [...sources.values()],
      edges,
    }
    if (Buffer.byteLength(JSON.stringify(data)) > 10 * 1024 * 1024) fail('快照过大，请使用实时连接')
    return data
  }
}
