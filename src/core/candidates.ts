import { join } from 'node:path'
import { discardCandidate, originalKey } from './reclaim.ts'
import { check } from './paths.ts'
import type { Row, Store } from './store.ts'
import type { Item } from '../sync/types.ts'
import type { Mapping } from '../sync/collect.ts'
import { formatOf } from '../sync/files.ts'

// A rejected revision is not a new head. Keep the latest input with its
// evidence metadata, so a retry never has to re-run a one-shot script.
export function candidate(s: Store, l: string, id: string) {
  const row = s.one('SELECT * FROM kb_candidates WHERE libraryId=? AND id=?', l, id)
  if (!row) return
  const { hash, format, size } = row
  const info = JSON.parse(row.info)
  const path = row.external || s.paths.file(join('libraries', l, 'raw', 'originals', hash + '.' + format))
  return { ...info, hash, format, size, path, external: row.external } as Row
}

export function stageCandidate(s: Store, item: Item, mapping: Mapping) {
  const {
    libraryId: l,
    id,
    originalBytes,
    title,
    location,
    url,
    tags,
    quality,
    upstreamExpired,
    pendingImage,
  } = item
  const { key, remote, hash, path, identity, parserVersion } = mapping
  const format = formatOf(path)
  const external = originalKey(s, l, path) ? '' : path
  check(path && (external || /^[0-9a-f]{64}$/.test(hash)), '无法核实待提取的原件')
  discardCandidate(s, l, id)
  s.run(
    'INSERT INTO kb_candidates VALUES(?,?,?,?,?,?,?)',
    l,
    id,
    hash,
    format,
    originalBytes!,
    external,
    JSON.stringify({
      key,
      remote,
      title,
      location,
      url,
      tags,
      quality,
      upstreamExpired,
      pendingImage,
      identity,
      parserVersion,
    }),
  )
}

export function promoteCandidate(s: Store, p: Row, rev: string, next: Row) {
  const { libraryId: l, id, sourceId } = p
  const {
    hash,
    format,
    size,
    path,
    key,
    remote,
    title,
    location,
    url,
    tags,
    upstreamExpired,
    identity,
    parserVersion,
  } = next
  if (sourceId === 'manual') {
    check(
      s.run(
        'UPDATE kb_imports SET hash=?,format=?,size=? WHERE libraryId=? AND id=?',
        hash,
        format,
        size,
        l,
        id,
      ).changes === 1,
      '托管记录已改变',
    )
  } else {
    const metadata = JSON.stringify(upstreamExpired ? { expired: true, tags: tags || [] } : tags || [])
    check(
      s.run(
        `UPDATE sync_docs SET status='available',revision=?,error='',failed='',key=?,hash=?,path=?,remote=?,title=?,location=?,url=?,identity=?,parserVersion=?,metadata=? WHERE sourceId=? AND id=? AND revision=?`,
        rev,
        key,
        hash,
        path,
        remote,
        title,
        location,
        url || '',
        identity || '',
        parserVersion || '',
        metadata,
        sourceId,
        id,
        p.revision,
      ).changes === 1,
      '同步记录已变化',
    )
  }
  return {
    title,
    location,
    url,
    path,
    tags: sourceId === 'manual' ? undefined : (tags ?? []),
    parserVersion,
    originalBytes: size,
    upstreamExpired,
  }
}
