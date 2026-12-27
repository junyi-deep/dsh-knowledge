import { LocalIndex } from './local-index.ts'
import { Paths, check } from './paths.ts'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import {
  mkdirSync,
  renameSync,
  writeFileSync,
  readFileSync,
  existsSync,
  copyFileSync,
  chmodSync,
} from 'node:fs'
import { join, resolve, relative, sep } from 'node:path'

export type Row = Record<string, any>
export type Actor = { sessionId: string } | { clientId: string }
export const uid = () => randomUUID()
export const hash = (s: string) => createHash('sha256').update(s).digest('hex')
export function fail(message: string, code = 'INVALID'): never {
  throw Object.assign(new Error(message), { code })
}
export function required(v: unknown, n = 128): string {
  if (typeof v !== 'string' || !v.trim() || v.length > n || v.includes('\0')) fail('请检查必填内容和长度')
  return v.trim()
}
export const pageSize = (n?: number, max = 100) => Math.min(max, Math.max(1, Math.trunc(Number(n)) || 50))
export function guard(row: Row | undefined, input: Row) {
  if (!row) fail('记录不存在或已移除', 'NOT_FOUND')
  if (row.version !== input.expectedRevision) fail('内容已被其他操作修改，请刷新并比较版本', 'CONFLICT')
}
export const parse = <T>(s: string | undefined, fallback: T): T => (s ? JSON.parse(s) : fallback)
export function safeFile(dir: string, file: string) {
  const path = resolve(dir, file)
  const rel = relative(dir, path)
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || resolve(rel) === rel)
    fail('文件路径不在数据目录中')
  return path
}
const schema = `
CREATE TABLE IF NOT EXISTS kb_libraries(
 id TEXT PRIMARY KEY,name TEXT UNIQUE NOT NULL,version INTEGER NOT NULL DEFAULT 1,seq INTEGER DEFAULT 1,created INTEGER NOT NULL,deleted INTEGER DEFAULT 0,
 model INTEGER DEFAULT 0,rules TEXT DEFAULT '',budget INTEGER DEFAULT 6000);
CREATE TABLE IF NOT EXISTS kb_folders(id TEXT PRIMARY KEY,libraryId TEXT NOT NULL REFERENCES kb_libraries(id),parentId TEXT NOT NULL DEFAULT '',name TEXT NOT NULL,version INTEGER DEFAULT 1,UNIQUE(libraryId,parentId,name));
CREATE TABLE IF NOT EXISTS kb_ancestors(libraryId TEXT,ancestor TEXT,child TEXT,PRIMARY KEY(libraryId,ancestor,child)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS kb_child ON kb_ancestors(libraryId,child);
CREATE TABLE IF NOT EXISTS kb_items(
 id TEXT NOT NULL,libraryId TEXT NOT NULL REFERENCES kb_libraries(id),kind TEXT CHECK(kind IN ('page','doc')),title TEXT NOT NULL,folderId TEXT NOT NULL DEFAULT '',
 sourceId TEXT DEFAULT '',revision TEXT NOT NULL,version INTEGER DEFAULT 1,updated INTEGER,status TEXT DEFAULT 'available',star INTEGER DEFAULT 0,
 location TEXT DEFAULT '',path TEXT DEFAULT '',url TEXT DEFAULT '',summary TEXT DEFAULT '',error TEXT DEFAULT '',review INTEGER DEFAULT 0,PRIMARY KEY(libraryId,id));
CREATE INDEX IF NOT EXISTS kb_list ON kb_items(libraryId,kind,status,updated DESC,id DESC);
CREATE INDEX IF NOT EXISTS kb_dir ON kb_items(libraryId,folderId,updated DESC,id DESC);
CREATE INDEX IF NOT EXISTS kb_src ON kb_items(libraryId,sourceId,updated DESC,id DESC);
CREATE TABLE IF NOT EXISTS kb_descriptions(libraryId TEXT,id TEXT,summary TEXT, PRIMARY KEY(libraryId,id));
CREATE TABLE IF NOT EXISTS kb_versions(libraryId TEXT,id TEXT,revision TEXT,file TEXT,location TEXT,url TEXT,segments TEXT,ts INTEGER,title TEXT,path TEXT,
 PRIMARY KEY(libraryId,id,revision), FOREIGN KEY(libraryId,id) REFERENCES kb_items(libraryId,id));
CREATE TABLE IF NOT EXISTS kb_tags(id TEXT PRIMARY KEY,libraryId TEXT,label TEXT,pin INTEGER DEFAULT 0,version INTEGER DEFAULT 1,UNIQUE(libraryId,label));
CREATE TABLE IF NOT EXISTS kb_alias(libraryId TEXT,label TEXT,tag TEXT REFERENCES kb_tags(id),PRIMARY KEY(libraryId,label));
CREATE TABLE IF NOT EXISTS kb_marks(libraryId TEXT,item TEXT,tag TEXT REFERENCES kb_tags(id),origin TEXT,PRIMARY KEY(libraryId,item,tag,origin),FOREIGN KEY(libraryId,item) REFERENCES kb_items(libraryId,id)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS kb_tag_items ON kb_marks(libraryId,tag,item);
CREATE TABLE IF NOT EXISTS kb_rules(id TEXT PRIMARY KEY,libraryId TEXT,name TEXT,rule TEXT,version INTEGER DEFAULT 1,UNIQUE(libraryId,name));
CREATE TABLE IF NOT EXISTS kb_refs(libraryId TEXT,page TEXT,revision TEXT,doc TEXT,sourceRev TEXT,locator TEXT,quote TEXT,
 FOREIGN KEY(libraryId,page,revision) REFERENCES kb_versions(libraryId,id,revision), FOREIGN KEY(libraryId,doc,sourceRev) REFERENCES kb_versions(libraryId,id,revision));
CREATE INDEX IF NOT EXISTS kb_ref_doc ON kb_refs(libraryId,doc,sourceRev);
CREATE INDEX IF NOT EXISTS kb_ref_page ON kb_refs(libraryId,page,revision);
CREATE TABLE IF NOT EXISTS kb_edges(libraryId TEXT,page TEXT,revision TEXT,target TEXT,type TEXT,evidence TEXT,PRIMARY KEY(libraryId,page,revision,target),
 FOREIGN KEY(libraryId,page,revision) REFERENCES kb_versions(libraryId,id,revision),FOREIGN KEY(libraryId,target) REFERENCES kb_items(libraryId,id));
CREATE INDEX IF NOT EXISTS kb_edges_in ON kb_edges(libraryId,target);
CREATE TABLE IF NOT EXISTS kb_drafts(id TEXT PRIMARY KEY,libraryId TEXT,title TEXT,body TEXT,folderId TEXT,page TEXT,baseVersion INTEGER,refs TEXT,links TEXT,
 state TEXT DEFAULT 'pending',version INTEGER DEFAULT 1,origin TEXT,updated INTEGER);
CREATE INDEX IF NOT EXISTS kb_queue ON kb_drafts(libraryId,state,updated DESC,id DESC);
CREATE TABLE IF NOT EXISTS kb_grants(session TEXT,libraryId TEXT,access TEXT,version INTEGER DEFAULT 1,PRIMARY KEY(session,libraryId));
CREATE TABLE IF NOT EXISTS kb_clients(id TEXT PRIMARY KEY,libraryId TEXT,name TEXT,token TEXT,expires INTEGER,created INTEGER);
CREATE TABLE IF NOT EXISTS kb_mcp_requests(
 clientId TEXT NOT NULL REFERENCES kb_clients(id) ON DELETE CASCADE,requestId TEXT NOT NULL,digest TEXT NOT NULL,result TEXT NOT NULL,
 PRIMARY KEY(clientId,requestId)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS kb_log(id INTEGER PRIMARY KEY,libraryId TEXT,event TEXT,subject TEXT,ts INTEGER);
CREATE INDEX IF NOT EXISTS kb_events ON kb_log(libraryId,id DESC);
CREATE TABLE IF NOT EXISTS kb_replay(id TEXT PRIMARY KEY,digest TEXT,result TEXT,ts INTEGER);
CREATE TABLE IF NOT EXISTS kb_dirty(libraryId TEXT,id TEXT,PRIMARY KEY(libraryId,id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS kb_index_keys(libraryId TEXT PRIMARY KEY,token TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS kb_locations(libraryId TEXT PRIMARY KEY,folder TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS kb_extract(libraryId TEXT,id TEXT,revision TEXT,meta TEXT,PRIMARY KEY (libraryId,id,revision));
CREATE TABLE IF NOT EXISTS kb_imports(libraryId TEXT,id TEXT,hash TEXT,format TEXT,size INTEGER,PRIMARY KEY(libraryId,id),UNIQUE(libraryId,hash));
PRAGMA user_version=5;
`

export class Store {
  db: DatabaseSync
  readonly index = new LocalIndex(this)
  get dir() {
    return this.paths.home
  }
  constructor(public paths: Paths) {
    paths.require('root')
    const file = paths.db
    this.db = new DatabaseSync(file)
    try {
      chmodSync(file, 0o600)
      this.db.exec(
        'PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL',
      )
      const old = this.one('pragma user_version')!.user_version
      if (old > 5) fail('数据库版本更高，请更新插件。', 'SCHEMA')
      this.tx(() => {
        this.db.exec(schema)
        // Pre-v3 descriptors keep read-only access. Existing roles are unchanged.
        if (!this.one("SELECT 1 FROM pragma_table_info('kb_clients') WHERE name='access'"))
          this.db.exec(
            "ALTER TABLE kb_clients ADD COLUMN access TEXT NOT NULL DEFAULT 'read' CHECK (access IN ('read','manage'))",
          )
        // In v4 only NULL grants access. Classify legacy deadlines exactly once,
        // so expired or invalid grants stay disabled even if the clock changes.
        if (old < 4)
          this.run(
            `UPDATE kb_clients SET expires=CASE
              WHEN typeof(expires) IN ('integer','real') AND expires>? THEN NULL
              ELSE coalesce(expires,0) END`,
            Date.now(),
          )
        if (old === 1) {
          this.db.exec(
            'INSERT OR IGNORE INTO kb_dirty SELECT libraryId,id FROM kb_items; DROP TABLE IF EXISTS kb_fts; DROP TABLE IF EXISTS kb_fts_rows; DROP TABLE IF EXISTS kb_terms;',
          )
        }
        this.relocate()
      })
      for (const { libraryId } of this.all('SELECT DISTINCT libraryId FROM kb_dirty'))
        this.index.schedule(libraryId)
    } catch (e) {
      this.db.close()
      throw e
    }
  }
  // Only plugin-owned copies ever move. Linked local originals keep their source paths.
  relocate() {
    for (const { id, folder } of this.all(
      'SELECT id,folder FROM kb_libraries LEFT JOIN kb_locations ON id=libraryId',
    )) {
      const current = this.paths.library(id)
      if (folder === current) continue
      // v1 recorded the spelling supplied by DSH (e.g. /tmp rather than /private/tmp).
      const candidates = folder
        ? [folder]
        : [this.paths.originalHome, this.paths.home].map((root) => join(root, 'libraries', id))
      for (const previous of new Set(candidates)) {
        if (previous === current) continue
        const before = join(previous, 'raw', 'originals') + sep,
          after = join(current, 'raw', 'originals') + sep
        for (const table of ['kb_items', 'kb_versions', 'sync_docs']) {
          const owner =
            table === 'sync_docs'
              ? 'sourceId IN (SELECT id FROM sync_sources WHERE libraryId=?)'
              : 'libraryId=?'
          this.run(
            'UPDATE ' +
              table +
              ' SET path=?||substr(path,length(?)+1) WHERE ' +
              owner +
              ' AND substr(path,1,length(?))=?',
            after,
            before,
            id,
            before,
            before,
          )
        }
      }
      this.run('INSERT OR REPLACE INTO kb_locations VALUES(?,?)', id, current)
    }
  }
  close() {
    this.index.stop()
    this.db.close()
  }
  read(file: string) {
    return readFileSync(this.paths.file(file), 'utf8')
  }
  one(sql: string, ...args: SQLInputValue[]): Row | undefined {
    return this.db.prepare(sql).get(...args)
  }
  all(sql: string, ...args: SQLInputValue[]): Row[] {
    return this.db.prepare(sql).all(...args)
  }
  run(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).run(...args)
  }
  tx<T>(fn: () => T): T {
    if (this.db.isTransaction) return fn()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
  lib(l: string) {
    return (
      this.one('SELECT * FROM kb_libraries WHERE id=? AND deleted=0', l) ||
      fail('没有可用的知识库', 'NOT_FOUND')
    )
  }
  row(l: string, id: string) {
    return (
      this.one('SELECT * FROM kb_items WHERE libraryId=? AND id=?', l, required(id, 512)) ||
      fail('未找到内容', 'NOT_FOUND')
    )
  }
  touch(l: string, op: string, subject: string) {
    this.run('UPDATE kb_libraries SET seq=seq+1 WHERE id=?', l)
    this.run('INSERT INTO kb_log(libraryId,event,subject,ts) VALUES(?,?,?,?)', l, op, subject, Date.now())
  }
  write(l: string, id: string, revision: string, kind: string, body: string) {
    const sub = join('libraries', l, kind === 'doc' ? 'excerpts' : 'wiki', hash(id))
    mkdirSync(this.paths.file(sub), { recursive: true, mode: 0o700 })
    const file = join(sub, hash(revision + '\n' + body) + '.md')
    const path = this.paths.file(file)
    if (!existsSync(path)) {
      const tmp = path + '.' + uid()
      writeFileSync(tmp, body, { mode: 0o600, flag: 'wx', flush: true })
      renameSync(tmp, path)
    }
    return file
  }
  version(l: string, id: string, revision: string): Row & { segments: Row[]; text: string } {
    const v =
      this.one('SELECT * FROM kb_versions WHERE libraryId=? AND id=? AND revision=?', l, id, revision) ||
      fail('此版本不可用')
    return {
      ...v,
      segments: parse(v.segments, [] as Row[]),
      text: this.read(v.file),
    }
  }
  putVersion(
    l: string,
    id: string,
    revision: string,
    kind: string,
    title: string,
    body: string,
    info: Row = {},
  ) {
    const file = this.write(l, id, revision, kind, body)
    this.run(
      'INSERT INTO kb_versions VALUES(?,?,?,?,?,?,?,?,?,?)',
      l,
      id,
      revision,
      file,
      info.location || '',
      info.url || '',
      JSON.stringify(info.segments || []),
      Date.now(),
      title,
      info.path || '',
    )
    this.index.enqueue(l, id)
  }
  cursor(input: Row, scope: string, revision: number) {
    const { cursor, requestId, signal, ...query } = input
    const fingerprint = hash(scope + JSON.stringify(query))
    let after: Row | undefined
    if (cursor) {
      try {
        after = JSON.parse(Buffer.from(required(cursor, 4096), 'base64url').toString())
      } catch {
        fail('分页位置无效', 'STALE')
      }
      if (after?.f !== fingerprint || after?.v !== revision) fail('列表已更新，请刷新后继续', 'STALE')
    }
    return {
      after,
      next: (data: Row) =>
        Buffer.from(JSON.stringify({ ...data, f: fingerprint, v: revision })).toString('base64url'),
    }
  }
  folder(l: string, id: string) {
    if (id && !this.one('SELECT id FROM kb_folders WHERE libraryId=? AND id=?', l, id))
      fail('目录已移除，请重新选择')
  }
  path(l: string, id: string) {
    const names: string[] = []
    while (id && names.length < 32) {
      const row = this.one('select parentId,name from kb_folders where libraryId=? and id=?', l, id)
      if (!row) break
      names.unshift(row.name)
      id = row.parentId
    }
    return names.join(' / ') || '未分类'
  }
  marks(l: string, id: string) {
    return this.all(
      'SELECT DISTINCT t.id,t.label,t.pin FROM kb_marks m JOIN kb_tags t ON m.tag=t.id AND t.libraryId=m.libraryId WHERE m.libraryId=? AND m.item=? ORDER BY t.label',
      l,
      id,
    )
  }
  setTags(l: string, id: string, labels: string[], origin = 'user') {
    if (!Array.isArray(labels) || labels.length > 128) fail('标签过多')
    this.run('DELETE FROM kb_marks WHERE libraryId=? AND item=? AND origin=?', l, id, origin)
    for (const value of labels) {
      const label = required(value, 64)
      let tag = this.one(
        'SELECT id FROM kb_tags WHERE libraryId=? AND label=? UNION ALL SELECT tag FROM kb_alias WHERE libraryId=? AND label=?',
        l,
        label,
        l,
        label,
      )?.id
      if (!tag) {
        tag = uid()
        this.run('INSERT INTO kb_tags(id,libraryId,label) VALUES(?,?,?)', tag, l, label)
      }
      this.run('INSERT OR IGNORE INTO kb_marks VALUES(?,?,?,?)', l, id, tag, origin)
    }
  }
  refs(l: string, page: string, revision: string) {
    return this.all(
      `SELECT r.doc,r.sourceRev,r.locator,r.quote,v.title,v.url,v.location,i.status,(i.revision<>r.sourceRev OR i.status<>'available') stale
 FROM kb_refs r JOIN kb_versions v ON v.libraryId=r.libraryId AND v.id=r.doc AND v.revision=r.sourceRev JOIN kb_items i ON i.id=r.doc AND i.libraryId=r.libraryId
 WHERE r.libraryId=? AND r.page=? AND r.revision=?`,
      l,
      page,
      revision,
    )
  }
  links(l: string, id: string, revision: string) {
    return this.all(
      'SELECT target,type,evidence FROM kb_edges WHERE libraryId=? AND page=? AND revision=?',
      l,
      id,
      revision,
    )
  }
  getItem(l: string, kind: 'page' | 'doc', id: string) {
    const p = this.one('SELECT * FROM kb_items WHERE libraryId=? AND kind=? AND id=?', l, kind, id)
    if (!p) return
    const deleted = p.status !== 'available'
    const v = deleted ? undefined : this.version(l, id, p.revision)
    return {
      libraryId: l,
      id,
      kind,
      revision: String(p.revision),
      title: p.title,
      text: v?.text || '',
      segments: v?.segments as { location: string; text: string }[] | undefined,
      deleted,
      links: deleted ? [] : (this.links(l, id, p.revision) as { target: string; type: string }[]),
    }
  }
  listIds(l: string, kind: string, after: string, limit: number) {
    return this.all(
      "SELECT id FROM kb_items WHERE libraryId=? AND kind=? AND id>? AND status='available' ORDER BY id LIMIT ?",
      l,
      kind,
      after,
      limit,
    ).map((r) => String(r.id))
  }
  backup() {
    const id = uid(),
      dir = join(this.paths.require('backup'), id)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const target = join(dir, 'catalog.sqlite')
    this.run('VACUUM INTO ?', target)
    const snapshot = new DatabaseSync(target, { readOnly: true })
    try {
      if (snapshot.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') fail('备份校验失败')
      const files = [{ file: 'catalog.sqlite', digest: hashData(target) }]
      for (const { file } of snapshot
        .prepare(
          "select distinct file from kb_versions UNION SELECT 'libraries/'||libraryId||'/raw/originals/'||hash||'.'||format FROM kb_imports",
        )
        .iterate()) {
        const name = String(file),
          output = safeFile(dir, name)
        mkdirSync(join(output, '..'), { recursive: true, mode: 0o700 })
        const source = this.paths.file(name)
        copyFileSync(source, output)
        check(hashData(source) === hashData(output), '备份副本无法通过校验')
        files.push({ file: name, digest: hashData(output) })
      }
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ id, ts: Date.now(), files }), {
        mode: 0o600,
      })
      return { id, dir, count: files.length }
    } finally {
      snapshot.close()
    }
  }
}
export function hashData(file: string) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}
