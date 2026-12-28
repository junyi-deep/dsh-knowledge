import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, writeFile, link, copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import { extract, readStable, skipReasons } from './files.ts'
import { ensure, SyncFailure } from './process.ts'
import { digest, type Item, type RecordData, type Snapshot, type Source } from './types.ts'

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
  metadata: string
  error: string
}
type RecordChange = {
  file: RecordData
  old?: Mapping
  kind: string
  status: Mapping['status']
  newRevision: boolean
}
export type Decision = { signature?: string; link?: boolean; retryErrors?: boolean }
export type Detail = { kind: string; to: string; from?: string; reason?: string; docId?: string }
export type Diff = {
  counts: Record<string, number>
  examples: Detail[]
  matched: number
  unchanged: number
  unchangedErrors: number
  skipReasons: Record<string, number>
  detailsVersion: 1
  confirmation?: { signature: string; reasons: string[]; canLink: boolean }
}
export function compare(source: Source, previous: Mapping[], snapshot: Snapshot, decision?: Decision) {
  const { rows, full } = snapshot
  const removals = new Set(rows.filter((r) => r.removed).map((r) => r.key))
  const present = new Set(rows.filter((r) => !r.removed).map((r) => r.key))
  const byKey = new Map(previous.map((m) => [m.key, m]))
  const absent = previous.filter((m) => !present.has(m.key) && m.status !== 'deleted')
  const identities = new Map<string, Mapping[]>(),
    hashes = new Map<string, Mapping[]>()
  for (const old of absent) {
    if (old.identity) identities.set(old.identity, [...(identities.get(old.identity) ?? []), old])
    if (old.hash) hashes.set(old.hash, [...(hashes.get(old.hash) ?? []), old])
  }
  const seen = new Set<string>()
  const changes: RecordChange[] = []
  const reasons: string[] = []
  if (snapshot.rewritten) reasons.push('Git 历史发生改写，需要核对基准')
  let ambiguous = 0,
    unchanged = 0,
    unchangedErrors = 0
  const signature = digest(
    JSON.stringify([
      source.id,
      source.revision,
      source.cursor,
      snapshot.cursor,
      rows
        .map((r) => [r.key, r.hash, r.identity, r.remote, r.removed])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    ]),
  )
  for (const file of rows) {
    const { key, removed } = file
    let old = byKey.get(key)
    if (removed) {
      if (old && old.status !== 'deleted')
        changes.push({ file, old, kind: '移除', status: 'deleted', newRevision: false })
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
        if (same?.length === 1) {
          old = same[0]
          suspect = old.hash !== file.hash
        }
      }
      if (!old && hashes.get(file.hash)?.length === 1) {
        old = hashes.get(file.hash)![0]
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
    const original = old
    if (old && suspect) {
      ambiguous++
      if (reasons.length < 8) reasons.push('身份待核对 · ' + old.key + ' → ' + key)
      if (decision?.signature === signature && !decision.link) old = undefined
    }
    if (old) seen.add(old.id)
    const renamed = old && old.key !== key
    const changed =
      !old ||
      old.hash !== file.hash ||
      (source.config.kind === 'local' && source.config.keep && old.path === file.path) ||
      (source.config.kind === 'wiki' &&
        (old.remote !== file.remote || old.metadata !== JSON.stringify(file.tags || [])))
    if (
      !changed &&
      !renamed &&
      (old?.status === 'available' || old?.status === 'error') &&
      old.title === file.title &&
      old.url === (file.url || '') &&
      old.identity === (file.identity || '') &&
      (!file.path || !!source.config.keep === (old.path !== file.path)) &&
      !(decision?.retryErrors && old.status === 'error')
    ) {
      unchanged++
      if (old.status === 'error') unchangedErrors++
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
      newRevision: changed || old?.status === 'error',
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
      const status = source.config.kind === 'local' ? 'missing' : 'deleted'
      if (
        !seen.has(old.id) &&
        old.status !== status &&
        !old.key.startsWith('.retired/') &&
        !removals.has(old.key)
      )
        changes.push({
          old,
          kind: status === 'missing' ? '失联' : '移除',
          status,
          newRevision: false,
          file: { ...old, format: '' },
        })
    }
  const lost = changes.filter((c) => c.status !== 'available').length
  const before = previous.filter((p) => p.status === 'available').length
  if (full && lost > 0 && (!present.size || (lost >= 3 && lost * 2 >= before)))
    reasons.push('将失联或移除 ' + lost + ' 份资料，请核对源范围')
  const counts: Record<string, number> = {}
  for (const change of changes) counts[change.kind] = (counts[change.kind] ?? 0) + 1
  if (snapshot.skipped) counts['跳过'] = snapshot.skipped
  const details: Detail[] = changes.map((c) => ({
    kind: c.kind,
    from: c.old?.key,
    to: c.kind === '换件' ? c.old!.key : c.file.key,
  }))
  const diff: Diff = {
    counts,
    matched: present.size,
    unchanged,
    unchangedErrors,
    skipReasons: skipReasons(snapshot),
    detailsVersion: 1,
    examples: details.slice(0, 100),
  }
  if (reasons.length && decision?.signature !== signature)
    diff.confirmation = { signature, reasons, canLink: !!ambiguous }
  return { changes, diff, details }
}

async function publishOriginal(entry: string, dest: string, size: number, hash: string, signal: AbortSignal) {
  try {
    await link(entry, dest)
    return
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    // A library can be on another device or a filesystem without hard links.
    // Never overwrite an existing revision or publish its path before commit.
    if (['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP'].includes(code || '')) {
      await copyFile(entry, dest, constants.COPYFILE_EXCL).catch((error) => {
        if (error.code !== 'EEXIST') throw error
      })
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
) {
  const out: Array<{ mapping: Mapping; item: Item; body?: string }> = []
  const raw = join(libraryDir, 'raw', 'originals')
  await mkdir(stage, { recursive: true, mode: 0o700 })
  if (source.config.kind !== 'local' || source.config.keep) await mkdir(raw, { recursive: true, mode: 0o700 })
  for (const [i, change] of changes.entries()) {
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
            metadata: JSON.stringify(file.tags || []),
            error: '',
          }
    const item: Item = {
      id,
      libraryId: source.libraryId,
      sourceId: source.id,
      revision: mapping.revision,
      title: mapping.title,
      location: mapping.location,
      text: '',
      status,
      url: mapping.url || undefined,
      path: mapping.path || undefined,
      folderId: source.config.folderId || undefined,
      tags: file.tags,
    }
    let body: string | undefined
    if (status === 'available' && newRevision) {
      const bytes =
        file.bytes ??
        (file.staged
          ? (await readStable(file.staged.path, file.staged.size, signal)).bytes
          : (await readStable(file.path!, source.config.maxMB * 1024 * 1024, signal)).bytes)
      ensure(digest(bytes) === file.hash, '准备期间文件已更新，请重试')
      if (source.config.kind !== 'local' || source.config.keep) {
        const dest = join(raw, file.hash + '.' + file.format)
        const entry = file.staged?.path ?? join(stage, id)
        if (!file.staged) await writeFile(entry, bytes, { mode: 0o600 })
        await publishOriginal(entry, dest, bytes.length, file.hash, signal)
        item.path = mapping.path = dest
      }
      let result
      try {
        result = await extract(file, bytes, stage, signal)
      } catch (error) {
        signal.throwIfAborted()
        item.status = mapping.status = 'error'
        if (error instanceof SyncFailure && 'quality' in error)
          item.quality = error.quality as Item['quality']
        item.error = error instanceof SyncFailure ? error.message : '无法提取正文，请检查加密、格式或文本编码'
        diff.counts['提取失败'] = (diff.counts['提取失败'] || 0) + 1
        if (details[i]) details[i].reason = item.error
      }
      if (result) {
        body = join(stage, id + '.json')
        await writeFile(body, JSON.stringify(result), { mode: 0o600 })
      }
    }
    mapping.error = item.error || ''
    if (details[i]) details[i].docId = id
    out.push({ mapping, item, body })
  }
  return out
}
