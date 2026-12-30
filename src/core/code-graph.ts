import { codeTokens } from './code-terms.ts'
import { clearCheckout, codeSnapshot, type Snapshot } from './code-graph-snapshot.ts'
import { CodeGraphQuery } from './code-graph-query.ts'
import { hash, type Store, type Row } from './store.ts'
import type { CodeGraphTool } from '../search/codegraph-tool.ts'

// The dirty generation is advanced in the same transaction as ingestion. A
// change to either side of a relation hides the old graph immediately, even
// during a CLI run or a restart. Independent sources publish independently.
function schema(s: Store) {
  const mark = (row: string) => `
    INSERT INTO kb_cg_state(libraryId,sourceId) VALUES(${row}.libraryId,${row}.sourceId)
    ON CONFLICT(libraryId,sourceId) DO UPDATE SET epoch=epoch+1,retry=0,error='';`
  s.db.exec(`
    CREATE TABLE IF NOT EXISTS kb_cg_state(
      libraryId TEXT,sourceId TEXT,epoch INTEGER DEFAULT 1,built INTEGER DEFAULT 0,
      updated INTEGER DEFAULT 0,error TEXT DEFAULT '',retry INTEGER DEFAULT 0,
      symbols INTEGER DEFAULT 0,edges INTEGER DEFAULT 0,PRIMARY KEY(libraryId,sourceId));
    CREATE TABLE IF NOT EXISTS kb_cg_files(
      libraryId TEXT,sourceId TEXT,id TEXT,revision TEXT,path TEXT,digest TEXT,lines INTEGER,
      PRIMARY KEY(libraryId,id));
    CREATE INDEX IF NOT EXISTS kb_cg_source ON kb_cg_files(libraryId,sourceId);
    CREATE TABLE IF NOT EXISTS kb_cg_nodes(
      libraryId TEXT,sourceId TEXT,id TEXT,docId TEXT,revision TEXT,
      name TEXT,kind TEXT,start INTEGER,end INTEGER,signature TEXT,PRIMARY KEY(libraryId,id));
    CREATE INDEX IF NOT EXISTS kb_cg_doc ON kb_cg_nodes(libraryId,docId,start);
    CREATE INDEX IF NOT EXISTS kb_cg_symbols ON kb_cg_nodes(libraryId,sourceId,kind);
    CREATE TABLE IF NOT EXISTS kb_cg_terms(
      libraryId TEXT,term TEXT,id TEXT,PRIMARY KEY(libraryId,term,id),
      FOREIGN KEY(libraryId,id) REFERENCES kb_cg_nodes(libraryId,id) ON DELETE CASCADE) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS kb_cg_term_ids ON kb_cg_terms(libraryId,id);
    CREATE TABLE IF NOT EXISTS kb_cg_edges(
      libraryId TEXT,sourceId TEXT,source TEXT,target TEXT,kind TEXT,line INTEGER,
      PRIMARY KEY(libraryId,source,target,kind,line)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS kb_cg_target ON kb_cg_edges(libraryId,target);
    CREATE INDEX IF NOT EXISTS kb_cg_edges_source ON kb_cg_edges(libraryId,sourceId);

    CREATE TRIGGER IF NOT EXISTS kb_cg_insert AFTER INSERT ON kb_code_files
      WHEN NEW.graph=1 BEGIN ${mark('NEW')} END;
    CREATE TRIGGER IF NOT EXISTS kb_cg_delete AFTER DELETE ON kb_code_files
      WHEN OLD.graph=1 BEGIN ${mark('OLD')} END;
    CREATE TRIGGER IF NOT EXISTS kb_cg_update AFTER UPDATE ON kb_code_files
      WHEN (OLD.graph OR NEW.graph) AND (OLD.graph<>NEW.graph OR OLD.revision<>NEW.revision
        OR OLD.path<>NEW.path OR OLD.sourceId<>NEW.sourceId OR OLD.language<>NEW.language)
      BEGIN ${mark('NEW')} END;
    CREATE TRIGGER IF NOT EXISTS kb_cg_move AFTER UPDATE OF sourceId ON kb_code_files
      WHEN OLD.graph=1 AND OLD.sourceId<>NEW.sourceId BEGIN ${mark('OLD')} END;
    CREATE TRIGGER IF NOT EXISTS kb_cg_item AFTER UPDATE OF status,review,sourceId,revision ON kb_items
      WHEN (OLD.status<>NEW.status OR OLD.review<>NEW.review OR OLD.sourceId<>NEW.sourceId
        OR OLD.revision<>NEW.revision) AND EXISTS(
          SELECT 1 FROM kb_code_files c WHERE c.libraryId=OLD.libraryId AND c.id=OLD.id AND c.graph=1)
      BEGIN ${mark('OLD')} END;
    CREATE TRIGGER IF NOT EXISTS kb_cg_library AFTER UPDATE OF deleted ON kb_libraries
      WHEN OLD.deleted<>NEW.deleted BEGIN
        UPDATE kb_cg_state SET epoch=epoch+1,retry=0,error='' WHERE libraryId=OLD.id;
      END;

    INSERT OR IGNORE INTO kb_cg_state(libraryId,sourceId)
      SELECT DISTINCT libraryId,sourceId FROM kb_code_files WHERE graph=1;
    CREATE VIEW IF NOT EXISTS kb_cg_available AS
      SELECT c.* FROM kb_code_files c
      JOIN kb_items i ON i.libraryId=c.libraryId AND i.id=c.id AND i.revision=c.revision AND i.sourceId=c.sourceId
      JOIN sync_sources a ON a.libraryId=c.libraryId AND a.id=c.sourceId
      JOIN kb_libraries b ON b.id=c.libraryId
      WHERE i.kind='doc' AND i.status='available' AND i.review=0
        AND a.deleted=0 AND b.deleted=0;
    CREATE VIEW IF NOT EXISTS kb_cg_live AS SELECT * FROM kb_cg_available WHERE graph=1;
    CREATE VIEW IF NOT EXISTS kb_cg_visible AS
      SELECT n.*,c.path FROM kb_cg_nodes n
      JOIN kb_cg_state d ON d.libraryId=n.libraryId AND d.sourceId=n.sourceId AND d.built=d.epoch
      JOIN kb_cg_live c ON c.libraryId=n.libraryId AND c.id=n.docId AND c.sourceId=n.sourceId AND c.revision=n.revision;
  `)
}

export class CodeGraphIndex extends CodeGraphQuery {
  private task?: Promise<void>
  private timer?: ReturnType<typeof setTimeout>
  private abort = new AbortController()
  private started = false
  private force = false

  constructor(
    s: Store,
    private tool: CodeGraphTool,
    private onReady?: (libraryId: string, id: string, revision: string) => void,
  ) {
    super(s)
    schema(s)
  }
  start() {
    if (this.started) return
    // SyncStore owns sync_sources and may be constructed after the graph.
    this.s.db.exec(`
      CREATE TRIGGER IF NOT EXISTS kb_cg_enabled AFTER UPDATE OF deleted ON sync_sources
        WHEN OLD.deleted<>NEW.deleted BEGIN
          UPDATE kb_cg_state SET epoch=epoch+1,retry=0,error=''
          WHERE libraryId=OLD.libraryId AND sourceId=OLD.id;
        END;
      CREATE TRIGGER IF NOT EXISTS kb_cg_removed AFTER DELETE ON sync_sources BEGIN
        UPDATE kb_cg_state SET epoch=epoch+1,retry=0,error=''
        WHERE libraryId=OLD.libraryId AND sourceId=OLD.id;
      END;
    `)
    this.started = true
    this.wake()
  }
  wake() {
    this.force = true
    this.schedule(0)
  }
  busy() {
    return !!this.task
  }
  async close() {
    this.abort.abort()
    clearTimeout(this.timer)
    await this.task
  }
  private schedule(ms: number) {
    if (!this.started || this.task || this.abort.signal.aborted) return
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      let next = 1500
      this.task = this.runNext()
        .then((found) => {
          if (found) next = 10
        })
        .catch(() => {
          next = 5000
        })
        .finally(() => {
          this.active = undefined
          this.task = undefined
          this.schedule(this.force ? 0 : next)
        })
    }, ms)
    this.timer.unref()
  }
  private async runNext() {
    const s = this.s
    if (this.force) {
      this.force = false
      s.run('UPDATE kb_cg_state SET retry=0 WHERE retry>0 AND built<>epoch')
    }
    const row = s.one(
      'SELECT * FROM kb_cg_state WHERE built<>epoch AND retry<=? ORDER BY updated LIMIT 1',
      Date.now(),
    )
    if (!row) return false
    const { libraryId: l, sourceId: source, epoch } = row
    this.active = { libraryId: l, sourceId: source }
    const signal = this.abort.signal
    const current = () =>
      !signal.aborted &&
      s.one('SELECT epoch FROM kb_cg_state WHERE libraryId=? AND sourceId=?', l, source)?.epoch === epoch
    try {
      const files = s.all(
        `SELECT c.id,c.revision,c.path,f.digest oldDigest,f.lines oldLines
        FROM kb_cg_live c LEFT JOIN kb_cg_files f ON f.libraryId=c.libraryId AND f.id=c.id
        AND f.sourceId=c.sourceId AND f.revision=c.revision AND f.path=c.path
        WHERE c.libraryId=? AND c.sourceId=? ORDER BY c.path`,
        l,
        source,
      )
      if (!files.length) {
        clearCheckout(s, l, source)
        this.publish(row, files)
        return true
      }
      const status = await this.tool.status()
      if (!current()) return true
      if (!status.available) throw new Error('CodeGraph 不可用，请在设置中安装。仍可按文件和源码检索。')
      s.paths.require('library', l)
      const snapshot = await codeSnapshot(s, this.tool, l, source, files, signal)
      try {
        if (current()) this.publish(row, files, snapshot)
      } finally {
        snapshot.db.close()
      }
    } catch (err) {
      if (current()) {
        const message = err instanceof Error ? err.message : '无法更新 CodeGraph 索引'
        s.run(
          'UPDATE kb_cg_state SET error=?,retry=? WHERE libraryId=? AND sourceId=?',
          message.slice(0, 300),
          Date.now() + 60000,
          l,
          source,
        )
      }
    }
    return true
  }

  private publish(row: Row, files: Row[], snapshot?: Snapshot) {
    const { libraryId: l, sourceId: source, epoch } = row
    const s = this.s
    s.tx(() => {
      // Removing or adding a declaration can rebind imports in an otherwise
      // unchanged file. Refresh links globally but retain the symbol postings
      // for unchanged files confirmed by CodeGraph's own digest.
      const verified = new Set(snapshot ? Array.from(snapshot.files.values(), (f) => f.id) : [])
      const keep = new Set(
        snapshot?.incremental ? files.filter((f) => f.oldDigest && verified.has(f.id)).map((f) => f.id) : [],
      )
      s.run('DELETE FROM kb_cg_edges WHERE libraryId=? AND sourceId=?', l, source)
      s.run(
        'DELETE FROM kb_cg_nodes WHERE libraryId=? AND sourceId=? AND docId NOT IN (SELECT value FROM json_each(?))',
        l,
        source,
        JSON.stringify([...keep]),
      )
      s.run('DELETE FROM kb_cg_files WHERE libraryId=? AND sourceId=?', l, source)
      let symbols = 0,
        edges = 0,
        warning = ''
      if (snapshot) {
        const saveFile = s.db.prepare('INSERT INTO kb_cg_files VALUES(?,?,?,?,?,?,?)')
        for (const f of snapshot.files.values())
          saveFile.run(l, source, f.id, f.revision, f.path, f.digest, f.lines)
        const saveNode = s.db.prepare('INSERT INTO kb_cg_nodes VALUES(?,?,?,?,?,?,?,?,?,?)')
        const saveTerm = s.db.prepare('INSERT OR IGNORE INTO kb_cg_terms VALUES(?,?,?)')
        const ids = new Map<string, string>()
        for (const r of snapshot.db
          .prepare(
            `SELECT id,name,kind,file_path,start_line,end_line,signature
          FROM nodes WHERE kind<>'import'`,
          )
          .iterate()) {
          const file = snapshot.files.get(String(r.file_path))
          if (!file || !r.name || !r.kind) continue
          const start = Math.max(1, Number(r.start_line))
          if (start > file.lines) continue
          const end = Math.max(start, Math.min(Number(r.end_line), file.lines))
          const id = hash(source + '\0' + r.id).slice(0, 32)
          ids.set(String(r.id), id)
          if (r.kind !== 'file') symbols++
          if (keep.has(file.id)) continue
          const name = String(r.name).slice(0, 512)
          saveNode.run(
            l,
            source,
            id,
            file.id,
            file.revision,
            name,
            r.kind,
            start,
            end,
            String(r.signature ?? '').slice(0, 800),
          )
          const tokens = new Set([name.toLowerCase(), ...codeTokens(name)])
          for (const t of tokens) saveTerm.run(l, t, id)
        }
        const saveEdge = s.db.prepare('INSERT OR IGNORE INTO kb_cg_edges VALUES(?,?,?,?,?,?)')
        for (const r of snapshot.db.prepare('SELECT source,target,kind,line FROM edges').iterate()) {
          const a = ids.get(String(r.source)),
            b = ids.get(String(r.target))
          if (a && b) edges += Number(saveEdge.run(l, source, a, b, r.kind, r.line ?? 0).changes)
        }
        const missing = files.length - snapshot.files.size
        if (missing > 0) warning = missing + ' 份文件未被 CodeGraph 收录，仍可按源码检索。'
      }
      s.run(
        `UPDATE kb_cg_state SET built=?,updated=?,retry=0,error=?,symbols=?,edges=?
        WHERE libraryId=? AND sourceId=?`,
        epoch,
        Date.now(),
        warning,
        symbols,
        edges,
        l,
        source,
      )
      if (this.onReady && snapshot) {
        for (const f of files) if (!f.oldDigest && verified.has(f.id)) this.onReady(l, f.id, f.revision)
      }
    })
  }
}
