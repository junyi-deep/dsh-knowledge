import type { Source, RecordData } from '../sync/types.ts'
import { language } from '../sync/code.ts'
import { hash, type Store } from './store.ts'

// Re-evaluate membership even for unchanged files. Creating a nested checkout
// can split a project without editing any of the previously indexed content.
export function updateProjects(s: Store, source: Source, rows: RecordData[]) {
  const { libraryId: l, id, config } = source
  if (config.kind === 'wiki') return
  const previous = new Map(
    s
      .all('SELECT id,projectId,root FROM kb_projects WHERE libraryId=? AND sourceId=?', l, id)
      .map((p) => [p.id, p]),
  )
  const files = new Map(
    s
      .all("SELECT id,key,hash FROM sync_docs WHERE sourceId=? AND status IN ('available','error')", id)
      .map((p) => [p.key, p]),
  )
  const save = s.db.prepare(`INSERT INTO kb_projects(libraryId,id,sourceId,projectId,root) VALUES (?,?,?,?,?)
 ON CONFLICT(libraryId,id) DO UPDATE SET projectId=excluded.projectId,root=excluded.root`)
  const roots = new Map<string, string>()
  for (const file of rows) {
    if (!language(file.key)) continue
    const root = file.project?.root || '.'
    if (!roots.has(root))
      roots.set(
        root,
        hash(
          JSON.stringify([
            l,
            id,
            root,
            file.project?.identity || '',
            config.kind === 'git' ? [config.branch, config.subdir] : null,
          ]),
        ),
      )
  }
  for (const row of rows) {
    const doc = files.get(row.key)
    if (!doc) continue
    const root = row.project?.root || '.'
    const project = roots.get(root)
    if (!project) continue
    const old = previous.get(doc.id)
    if (doc.hash !== row.hash) {
      if (old?.projectId === project) previous.delete(doc.id)
      continue
    }
    if (old?.projectId !== project) save.run(l, doc.id, id, project, root)
    previous.delete(doc.id)
  }
  for (const key of previous.keys()) s.run('DELETE FROM kb_projects WHERE libraryId=? AND id=?', l, key)
}

export function projects(s: Store, l: string, sourceId = '') {
  return s.all(
    `SELECT pr.projectId id,pr.root,pr.sourceId,a.revision,
    CASE WHEN pr.root='.' THEN a.name ELSE a.name||' · '||pr.root END name,count(*) count
    FROM kb_projects pr JOIN kb_items p USING(libraryId,id,sourceId)
    JOIN sync_sources a ON a.libraryId=p.libraryId AND a.id=p.sourceId
    WHERE p.libraryId=? AND (?='' OR p.sourceId=?) AND p.status='available' AND p.review=0 AND a.deleted=0
    GROUP BY pr.projectId ORDER BY name`,
    l,
    sourceId,
    sourceId,
  )
}
