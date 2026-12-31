import { undoWindow } from '../shared/retention.ts'
import { lstatSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { assertDir } from './paths.ts'
import { hash, type Store } from './store.ts'

export function snapshots(s: Store) {
  const project = s.one("SELECT 1 FROM pragma_table_info('kb_cg_state') WHERE name='projectId'")
    ? 'projectId'
    : 'sourceId'
  return new Map(
    s
      .all('SELECT libraryId,sourceId,' + project + ' project FROM kb_cg_state')
      .map((r) => [hash(JSON.stringify([r.libraryId, r.project])), r.sourceId]),
  )
}

// A cache is disposable only inside an identified, private workspace.
// A source still within its undo window retains its previous git baseline.
export function retiredCaches(s: Store, remove = false) {
  const files = new Set<string>()
  const retained = snapshots(s)
  let released = 0
  const cache = s.paths.require('cache')
  for (const part of ['codegraph', 'repos']) {
    const dir = join(cache, part)
    if (!lstatSync(dir, { throwIfNoEntry: false })) continue
    assertDir(dir)
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const root = join(dir, entry.name),
        git = part === 'repos'
      const key = git ? entry.name.replace(/\.git$/, '') : entry.name
      if (git) {
        if (!/^[a-f0-9-]{36}\.git$/.test(entry.name)) continue
        if (
          s.one(
            `SELECT 1 FROM sync_sources a LEFT JOIN kb_removed_sources r ON a.id=r.id WHERE a.id=? AND (a.deleted=0 OR r.removed>?)`,
            key,
            Date.now() - undoWindow,
          )
        )
          continue
      } else if (!/^[a-f0-9]{64}$/.test(key) || retained.has(key)) continue
      const marker = join(root, '.dsh-managed')
      const st = lstatSync(root, { bigint: true })
      if (!lstatSync(marker, { throwIfNoEntry: false })?.isFile() || readFileSync(marker, 'utf8') !== key)
        continue
      const members: string[] = []
      let size = 0
      function verifiedTree(folder: string): boolean {
        for (const name of readdirSync(folder)) {
          if (
            folder === root &&
            name !== '.dsh-managed' &&
            (git
              ? !/^(HEAD|config|FETCH_HEAD|objects|refs|branches|description|hooks|info|shallow|packed-refs|logs)$/.test(
                  name,
                )
              : name !== 'project')
          )
            return false
          const path = join(folder, name),
            file = lstatSync(path, { bigint: true })
          if (file.dev !== st.dev) return false
          if (file.isDirectory()) {
            if (!verifiedTree(path)) return false
          } else {
            if (!file.isFile() || file.nlink !== 1n) return false
            size += Number(file.blocks) * 512
            members.push(path)
          }
        }
        return true
      }
      if (!verifiedTree(root)) continue
      if (remove) {
        if (s.paths.require('cache') !== cache) continue
        assertDir(root)
        const after = lstatSync(root, { bigint: true })
        if (
          after.dev !== st.dev ||
          after.ino !== st.ino ||
          after.ctimeNs !== st.ctimeNs ||
          readFileSync(marker, 'utf8') !== key
        )
          continue
        rmSync(root, { recursive: true })
        released += size
      } else for (const file of members) files.add(file)
    }
  }
  return { files, released }
}
