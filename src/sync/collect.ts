import { parserFor, parserVersion, plainFormat, needsParser } from './formats.ts'
import { language, contentCounts } from './code.ts'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, writeFile, link, copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import { extract, formatOf, readStable, skipReasons } from './files.ts'
import { ensure, SyncFailure } from './process.ts'
import { digest, type Environment, type Item, type RecordData, type Snapshot, type Source } from './types.ts'
import { parallel } from './parallel.ts'
import { displacedOriginals } from './continuity.ts'

export type Mapping = {
  id: string
  key: string
  revision: string
  hash: string
  identity: string
  title: string
  location: string
  remote: string
  url: string
  path: string
  status: 'missing' | 'deleted' | 'available' | 'error'
  parserVersion: string
  metadata: string
  error: string
  failed?: string
  mediaState?: string
}
type RecordChange = {
  file: RecordData
  old?: Mapping
  kind: string
  status: Mapping['status']
  newRevision: boolean
}
export type Decision = { signature?: string; link?: boolean; retryErrors?: boolean }
export type Detail = {
  kind: string
  to: string
  from?: string
  reason?: string
  note?: string
  docId?: string
}
export type Diff = {
  content?: ReturnType<typeof contentCounts>
  autoLinked: number
  counts: Record<string, number>
  examples: Detail[]
  matched: number
  unchanged: number
  unchangedErrors: number
  skipReasons: Record<string, number>
  detailsVersion: 1
  confirmation?: { signature: string; reasons: string[]; canLink: boolean; total: number }
}
const upstreamMetadata = (file: RecordData) =>
  JSON.stringify(file.upstreamExpired ? { expired: true, tags: file.tags || [] } : file.tags || [])
// Recheck the effective extraction inputs, not the source label or clock.
function fingerprintOf(file: RecordData) {
  return digest(
    JSON.stringify([
      file.key,
      file.hash,
      file.identity,
      parserVersion(file.format),
      file.remote,
      upstreamMetadata(file),
    ]),
  )
}
export function compare(
  source: Source,
  previous: Mapping[],
  snapshot: Snapshot,
  decision?: Decision,
  guard?: (ids: string[]) => ReadonlyMap<string, string>,
  mediaQueue = false,
) {
  const { rows, full } = snapshot
  const removals = new Set(rows.filter((r) => r.removed).map((r) => r.key))
  const present = new Set(rows.filter((r) => !r.removed).map((r) => r.key))
  const byKey = new Map(previous.map((m) => [m.key, m]))
  const absent = previous.filter((m) => !present.has(m.key) && m.status !== 'deleted')
  // Only a unique identity or digest can be a rename. A second occurrence
  // permanently disqualifies that key, even if there are 10,000 more copies.
  const identities = new Map<string, Mapping | null>(),
    hashes = new Map<string, Mapping | null>()
  for (const old of absent) {
    if (old.identity) identities.set(old.identity, identities.has(old.identity) ? null : old)
    if (old.hash) hashes.set(old.hash, hashes.has(old.hash) ? null : old)
  }
  const seen = new Set<string>()
  const changes: RecordChange[] = []
  const reasons: string[] = []
  if (snapshot.rewritten) reasons.push('Git 历史发生改写，需要核对基准')
  let ambiguous = 0,
    autoLinked = 0,
    unchanged = 0,
    unchangedErrors = 0
  const matches: { file: RecordData; old?: Mapping; suspect?: boolean }[] = []
  const risks = new Map<string, Mapping>()
  const displaced =
    full && source.config.kind === 'local' && rows.some((r) => r.continues)
      ? displacedOriginals(byKey, rows)
      : undefined
  // Commit these moves first so the UNIQUE(sourceId,key) slot is free for
  // the replacement, irrespective of directory enumeration order.
  for (const [file, old] of displaced?.moved ?? []) {
    matches.push({ file, old })
    risks.set(old.id, old)
    seen.add(old.id)
  }
  for (const file of rows) {
    if (displaced?.moved.has(file)) continue
    const { key, removed } = file
    let old = byKey.get(key)
    // A confirmed disappearance ends the document identity. The same
    // filename returning later never inherits a previous reader's grant.
    if (old?.status === 'deleted' && !removed) {
      changes.push({
        old,
        file: { ...file, key: '.retired/' + old.id },
        kind: '换件',
        status: 'deleted',
        newRevision: false,
      })
      old = undefined
    }
    if (displaced && file.continues && old && seen.has(old.id)) {
      matches.push({ file })
      continue
    }
    if (removed) {
      if (old && old.status !== 'deleted') matches.push({ file, old })
      continue
    }
    let suspect = false
    if (!old && source.config.kind !== 'wiki') {
      if (file.previous && !present.has(file.previous)) {
        old = byKey.get(file.previous)
        suspect = !!file.uncertain
      }
      if (!old && source.config.kind === 'local' && file.identity) {
        const same = identities.get(file.identity)
        if (same) {
          old = same
          suspect = old.hash !== file.hash
        }
      }
      const unique = hashes.get(file.hash)
      if (!old && unique) {
        old = unique
        suspect = true
      }
      if (old && seen.has(old.id)) old = undefined
    } else if (
      old &&
      source.config.kind === 'local' &&
      old.identity !== file.identity &&
      old.hash !== file.hash
    ) {
      suspect = true
    }
    if (old && source.config.kind !== 'wiki' && Boolean(language(old.key)) !== Boolean(language(key)))
      old = undefined
    if (old) {
      seen.add(old.id)
      if (suspect) risks.set(old.id, old)
    }
    matches.push({ file, old, suspect })
  }
  const before = previous.filter((p) => p.status === 'available').length
  const massLoss = (lost: number) => full && lost > 0 && (!present.size || (lost >= 3 && lost * 2 >= before))
  const missing: Mapping['status'] = 'deleted'
  const losses = full
    ? absent.filter((p) => !seen.has(p.id) && p.status !== missing && !p.key.startsWith('.retired/'))
    : []
  if (snapshot.rewritten || massLoss(losses.length)) {
    for (const old of snapshot.rewritten ? previous : losses) risks.set(old.id, old)
  }
  const ids = [...risks.keys()].sort()
  const guards = ids.length ? guard?.(ids) : undefined
  const notes = new Map<RecordData, string>()
  // Bind a decision to exactly this baseline, set of protections and incoming
  // snapshot. A local source has no cursor, so a cursor alone is insufficient.
  let signature: string | undefined
  const fingerprint = () =>
    (signature ??= digest(
      JSON.stringify([
        source.id,
        source.revision,
        source.cursor,
        snapshot.cursor,
        !!snapshot.rewritten,
        ids.map((id) => {
          const old = risks.get(id)!
          return [id, old.key, old.revision, old.status, old.hash, old.identity, guards?.get(id)]
        }),
        rows
          .map((r) => [
            r.key,
            r.hash,
            r.identity,
            r.remote,
            r.removed,
            r.previous,
            !!r.uncertain,
            !!r.continues,
          ])
          .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      ]),
    ))
  for (const match of matches) {
    const { file, suspect } = match
    const { key } = file
    let old = match.old
    if (file.removed) {
      changes.push({ file, old, kind: '移除', status: 'deleted', newRevision: false })
      continue
    }
    const original = old
    if (old && suspect) {
      if (
        source.config.kind === 'local' &&
        old.key === key &&
        file.continues &&
        displaced &&
        !displaced.current.has(old.identity) &&
        guards &&
        !guards.has(old.id)
      ) {
        autoLinked++
      } else {
        ambiguous++
        const guarded = guards?.has(old.id)
        const label = guarded ? '已关联标签、说明或单份授权，需核对' : '身份待核对'
        if (reasons.length < 8) reasons.push(label + ' · ' + (old.key === key ? key : old.key + ' → ' + key))
        notes.set(
          file,
          guarded
            ? label
            : old.key === key
              ? '路径相同，文件编号和内容都变了'
              : '路径或文件编号已变化，需核对',
        )
        if (decision?.signature === fingerprint() && !decision.link) {
          seen.delete(old.id)
          old = undefined
        }
      }
    }
    const renamed = old && old.key !== key
    if (
      !renamed &&
      !decision?.retryErrors &&
      old?.status === 'available' &&
      old.failed &&
      old.failed === fingerprintOf(file)
    ) {
      unchanged++
      unchangedErrors++
      continue
    }
    const changed =
      !old ||
      old.hash !== file.hash ||
      needsParser(file.format, old.parserVersion) ||
      formatOf(source.config.kind === 'wiki' ? old.path : old.key) !== file.format ||
      (renamed && (!!language(file.key) || !!language(old.key))) ||
      (source.config.kind === 'local' && source.config.keep && old.path === file.path) ||
      (source.config.kind === 'wiki' &&
        (old.remote !== file.remote || old.metadata !== upstreamMetadata(file)))
    if (
      !changed &&
      !(old?.status === 'available' && old.failed) &&
      !renamed &&
      (old?.status === 'available' || old?.status === 'error') &&
      old.title === file.title &&
      old.url === (file.url || '') &&
      old.identity === (file.identity || '') &&
      (!file.path || !!source.config.keep === (old.path !== file.path)) &&
      !(
        old.status === 'error' &&
        ((decision?.retryErrors &&
          !(mediaQueue && (old.mediaState || parserFor(file.format)?.kind === 'image'))) ||
          (plainFormat(file.format) && old.error?.startsWith('正文超过 400 万字符')))
      )
    ) {
      unchanged++
      if (
        old.status === 'error' &&
        (!old.mediaState || old.mediaState === 'failed') &&
        (old.mediaState === 'failed' || !/^图片已(保存|识别)/.test(old.error)) &&
        !(mediaQueue && decision?.retryErrors)
      )
        unchangedErrors++
      continue
    }
    if (original && !old && original.key === key) {
      // A confirmed replacement retires the old identity before assigning this key to a new document.
      changes.push({
        old: original,
        file: { ...file, key: '.retired/' + original.id },
        kind: '换件',
        status: 'deleted',
        newRevision: false,
      })
    }
    changes.push({
      file,
      old,
      newRevision: changed || old?.status !== 'available',
      status: 'available',
      kind: !old
        ? '新增'
        : renamed
          ? '移动'
          : changed
            ? '更新'
            : old.status === 'error'
              ? '重试提取'
              : '恢复',
    })
  }
  if (full)
    for (const old of absent) {
      const status = missing
      if (
        !seen.has(old.id) &&
        old.status !== status &&
        !old.key.startsWith('.retired/') &&
        !removals.has(old.key)
      )
        changes.push({
          old,
          kind: '移除',
          status,
          newRevision: false,
          file: { ...old, format: '' },
        })
    }
  const lost = changes.filter((c) => c.status !== 'available').length
  if (massLoss(lost)) reasons.push('将失联或移除 ' + lost + ' 份资料，请核对源范围')
  const counts: Record<string, number> = {}
  for (const change of changes) counts[change.kind] = (counts[change.kind] ?? 0) + 1
  if (snapshot.skipped) counts['跳过'] = snapshot.skipped
  const pending = reasons.length > 0 && decision?.signature !== fingerprint()
  const details: Detail[] = changes.map((c) => ({
    kind: c.kind,
    from: c.old?.key,
    to: c.kind === '换件' ? c.old!.key : c.file.key,
    ...(pending && notes.has(c.file) ? { note: notes.get(c.file) } : {}),
  }))
  const diff: Diff = {
    autoLinked,
    counts,
    matched: present.size,
    unchanged,
    unchangedErrors,
    skipReasons: skipReasons(snapshot),
    ...(source.config.kind === 'wiki' ? {} : { content: contentCounts(snapshot) }),
    detailsVersion: 1,
    examples: details.slice(0, 100),
  }
  if (pending)
    diff.confirmation = { signature: fingerprint(), reasons, canLink: !!ambiguous, total: ambiguous }
  return { changes, diff, details, risks, ids, guards }
}

async function publishOriginal(entry: string, dest: string, size: number, hash: string, signal: AbortSignal) {
  try {
    await link(entry, dest)
    return true
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    // A library can be on another device or a filesystem without hard links.
    // Never overwrite an existing revision or publish its path before commit.
    if (['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP'].includes(code || '')) {
      try {
        await copyFile(entry, dest, constants.COPYFILE_EXCL)
        const copy = await readStable(dest, size, signal)
        ensure(copy.hash === hash, '原文版本无法校验')
        return true
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    } else if (code !== 'EEXIST') throw err
  }
  const existing = await readStable(dest, size, signal)
  ensure(existing.hash === hash, '原文版本无法保存或校验')
}

export async function prepare(
  source: Source,
  changes: RecordChange[],
  diff: Diff,
  libraryDir: string,
  stage: string,
  signal: AbortSignal,
  details: Detail[] = diff.examples,
  prepareVersion?: Environment['prepareVersion'],
  publishedOriginal?: Environment['publishedOriginal'],
  progress?: import('./progress.ts').Progress,
) {
  const out: Array<{ mapping: Mapping; item: Item; body?: string; inline?: string; checksum?: string }> = []
  let remaining = 4 * 1024 * 1024
  const raw = join(libraryDir, 'raw', 'originals')
  await mkdir(stage, { recursive: true, mode: 0o700 })
  if (source.config.kind !== 'local' || source.config.keep) await mkdir(raw, { recursive: true, mode: 0o700 })
  const prepareOne = async (i: number, signal: AbortSignal, max: number) => {
    const change = changes[i]
    signal.throwIfAborted()
    const { old, file, status, newRevision } = change
    const id = old?.id || randomUUID()
    const mapping: Mapping =
      status !== 'available'
        ? { ...old!, key: file.key, remote: file.remote || old!.remote, status }
        : {
            id,
            key: file.key,
            hash: file.hash,
            identity: file.identity || '',
            revision: newRevision ? randomUUID() : old!.revision,
            remote: file.remote || '',
            title: file.title,
            location: file.location,
            url: file.url || '',
            status,
            path: source.config.kind === 'local' && !source.config.keep ? file.path! : old?.path || '',
            parserVersion: parserVersion(file.format),
            metadata: upstreamMetadata(file),
            error: '',
          }
    const item: Item = {
      id,
      libraryId: source.libraryId,
      sourceId: source.id,
      revision: mapping.revision,
      ...(newRevision ? { parserVersion: mapping.parserVersion } : {}),
      title: mapping.title,
      location: mapping.location,
      text: '',
      status,
      url: mapping.url || undefined,
      path: mapping.path || undefined,
      tags: file.tags,
      upstreamExpired: file.upstreamExpired,
      ...(source.config.kind !== 'wiki' && language(mapping.key)
        ? {
            code: {
              path: mapping.key,
              language: language(mapping.key)!,
              remote: mapping.remote,
              sourceId: source.id,
              graph: source.config.codeGraph !== false,
              semantic: source.config.codeSemantic === true,
            },
          }
        : {}),
    }
    let body: string | undefined, inline: string | undefined, checksum: string | undefined
    if (status === 'available' && newRevision) {
      const { bytes, hash, identity } = file.bytes
        ? { bytes: file.bytes, hash: digest(file.bytes), identity: file.identity }
        : file.staged
          ? await readStable(file.staged.path, file.staged.size, signal)
          : await readStable(file.path!, max, signal)
      ensure(
        hash === file.hash && (source.config.kind !== 'local' || identity === file.identity),
        '准备期间文件已更新，请重试',
      )
      if (source.config.kind !== 'local' || source.config.keep) {
        const dest = join(raw, file.hash + '.' + file.format)
        const entry = file.staged?.path ?? join(stage, id)
        if (!file.staged) await writeFile(entry, bytes, { mode: 0o600 })
        if (await publishOriginal(entry, dest, bytes.length, file.hash, signal))
          publishedOriginal?.(source.libraryId, dest)
        item.path = mapping.path = dest
      }
      item.originalBytes = bytes.length
      const saved = progress?.get(file)
      let result
      try {
        result = saved ?? (await extract(file, bytes, stage, signal))
      } catch (error) {
        signal.throwIfAborted()
        item.status = mapping.status = 'error'
        if (error instanceof SyncFailure && 'quality' in error)
          item.quality = error.quality as Item['quality']
        item.error = error instanceof SyncFailure ? error.message : '无法提取正文，请检查加密、格式或文本编码'
        // extract() returns quality only after the complete image decoded.
        // A validated scan can supersede an earlier version; invalid input
        // must leave that version available until a later sync succeeds.
        const waiting = !!item.quality && parserFor(file.format)?.kind === 'image'
        if (waiting) item.pendingImage = true
        const category = waiting ? '待识别' : '提取失败'
        diff.counts[category] = (diff.counts[category] || 0) + 1
        if (details[i]) {
          if (waiting) details[i].note = item.error
          else details[i].reason = item.error
        }
      }
      if (result) {
        const serialized = JSON.stringify(result)
        if (!saved) progress?.save(file, serialized)
        // Keep a bounded amount of short JSON in memory. Large or excess
        // entries spill to disk and are read one at a time at commit.
        if (serialized.length * 2 <= remaining) {
          remaining -= serialized.length * 2
          inline = serialized
        } else {
          body = join(stage, id + '.json')
          checksum = digest(serialized)
          await writeFile(body, serialized, { mode: 0o600, signal })
        }
      }
      if (prepareVersion && !(item.status === 'error' && !item.pendingImage && old?.status === 'available'))
        item.preparedVersion = await prepareVersion({ ...item, text: result?.text || '' }, signal)
    }
    if (status === 'available' && newRevision) progress?.advance()
    // The failed fingerprint belongs to a rejected replacement. The initial
    // error (including a validated image waiting for OCR) already records
    // its own input hash, and must not invalidate pending work on each sync.
    mapping.failed =
      item.status === 'error' && !item.pendingImage && old?.status === 'available' ? fingerprintOf(file) : ''
    mapping.error = item.error || ''
    if (details[i]) details[i].docId = id
    out[i] = { mapping, item, body, inline, checksum }
  }
  // Keep native extraction, large inputs and retained originals serial.
  // In particular, identical originals may publish to the same hash path.
  const max = source.config.maxMB * 1024 * 1024
  const small: number[] = [],
    serial: number[] = []
  for (const [i, { file }] of changes.entries()) {
    const light =
      source.config.kind === 'local' &&
      !source.config.keep &&
      file.size != null &&
      file.size <= 1024 * 1024 &&
      plainFormat(file.format)
    if (light) small.push(i)
    else serial.push(i)
  }
  try {
    await parallel(small.length, signal, (n, active) =>
      prepareOne(small[n], active, Math.min(max, 1024 * 1024)),
    )
    for (const i of serial) await prepareOne(i, signal, max)
  } catch (error) {
    for (const entry of out) await entry?.item.preparedVersion?.discard().catch(() => {})
    throw error
  }
  return out
}
