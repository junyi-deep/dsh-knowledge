import type { DatabaseSync } from 'node:sqlite'

// Short-lived hints affect ordering only. They never create a task, extend
// a grant, or make a paused or otherwise ineligible job runnable.
export function demandTable(db: DatabaseSync) {
  db.exec(`CREATE TEMP TABLE IF NOT EXISTS kb_demand(
    library TEXT,source TEXT,doc TEXT,until INTEGER,
    PRIMARY KEY(library,source,doc)) WITHOUT ROWID`)
}
export function prefer(db: DatabaseSync, l: string, source = '', doc = '') {
  db.prepare('DELETE FROM kb_demand WHERE until<=?').run(Date.now())
  db.prepare('INSERT OR REPLACE INTO kb_demand VALUES(?,?,?,?)').run(l, source, doc, Date.now() + 120000)
}
export function priority(l: string, source?: string, doc?: string) {
  return `COALESCE((SELECT MAX(CASE WHEN doc<>'' THEN 3 WHEN source<>'' THEN 2 ELSE 1 END)
    FROM kb_demand h WHERE h.library=${l} AND h.until>unixepoch()*1000
    ${source ? "AND (h.source='' OR h.source=" + source + ')' : ''}
    ${doc ? "AND (h.doc='' OR h.doc=" + doc + ')' : ''}),0)`
}
