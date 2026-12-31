import { plainFormat } from './formats.ts'
import type { Mapping } from './collect.ts'
import { language } from './code.ts'
import { formatOf, readStable } from './files.ts'
import type { Environment, RecordData, Source } from './types.ts'

// Compare complete, directly readable text only. A prefix sample could mistake
// a shared header for a revision. Bound both buffers per parallel scan slot.
const limit = 1024 * 1024
const decoder = new TextDecoder('utf-8', { fatal: true })
const letters = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, '').length
const invalidText = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/
const device = (identity: string) => /^(\d+):[1-9]\d*$/.exec(identity)?.[1]

function uniqueIdentities<T extends { identity?: string }>(entries: Iterable<T>) {
  const index = new Map<string, T | null>()
  for (const entry of entries) {
    const id = entry.identity
    if (id) index.set(id, index.has(id) ? null : entry)
  }
  return index
}

// When the old inode and content both moved to a previously unused name,
// the occupant of its original path must get a fresh ID. Hard links, name
// swaps and modified moves remain ambiguous and still require confirmation.
export function displacedOriginals(previous: Map<string, Mapping>, rows: RecordData[]) {
  const current = uniqueIdentities(rows)
  const existing = uniqueIdentities(previous.values())
  const moved = new Map<RecordData, Mapping>()
  for (const file of rows) {
    if (!file.continues) continue
    const old = previous.get(file.key)
    if (!old || existing.get(old.identity) !== old) continue
    const match = current.get(old.identity)
    if (
      match &&
      !previous.has(match.key) &&
      match.hash === old.hash &&
      formatOf(old.key) === match.format &&
      language(old.key) === language(match.key)
    )
      moved.set(match, old)
  }
  return { current, moved }
}

function related(a: string, b: string) {
  const n = Math.min(a.length, b.length)
  if (n < 32) return false
  // At least 32 letters/digits, covering 60% of the larger body. Count a
  // common prefix/suffix only once. This also handles edits within a line.
  const minimum = Math.max(32, Math.ceil(0.6 * Math.max(letters(a), letters(b))))
  let left = 0,
    right = 0
  while (left < n && a.charCodeAt(left) === b.charCodeAt(left)) left++
  while (right < n - left && a.charCodeAt(a.length - 1 - right) === b.charCodeAt(b.length - 1 - right))
    right++
  if (letters(a.slice(0, left)) + letters(a.slice(a.length - right)) >= minimum) return true

  // Distributed edits may touch both ends of a document. Count a repeated
  // line at most once, ignoring short boilerplate and bounding the index.
  const lines = new Set<string>()
  for (const [line] of a.matchAll(/^.{12,}$/gm)) {
    if (lines.size >= 4096) return false
    lines.add(line)
  }
  let common = 0
  for (const [line] of b.matchAll(/^.{12,}$/gm)) {
    if (lines.delete(line)) common += letters(line)
    if (common >= minimum) return true
  }
  return false
}

export function revisionInspector(env: Environment, source: Source, previous: Mapping[]) {
  const path = env.continuityPath
  if (source.config.kind !== 'local' || !path || !env.continuityGuards || !previous.length) return
  const byKey = new Map(previous.map((m) => [m.key, m]))
  const known = new Set(previous.map((m) => m.identity))
  return async (file: RecordData, bytes: Buffer, signal: AbortSignal) => {
    const old = byKey.get(file.key)
    if (
      !old ||
      old.status !== 'available' ||
      old.location !== file.location ||
      file.path !== file.location ||
      !old.identity ||
      !file.identity ||
      known.has(file.identity) ||
      old.hash === file.hash ||
      bytes.length > limit ||
      (!plainFormat(file.format) && !language(file.key))
    )
      return
    const originalDevice = device(old.identity)
    if (!originalDevice || originalDevice !== device(file.identity)) return
    try {
      const stored = path(source.libraryId, old.id, old.revision)
      if (!stored) return
      const prior = await readStable(stored, limit, signal)
      const current = decoder.decode(bytes).replace(/\r\n?/g, '\n').trim()
      const before = decoder.decode(prior.bytes).trim()
      if (!current || !before || invalidText.test(current) || invalidText.test(before)) return
      if (language(file.key) === 'Mapper XML' && !/<mapper\s+[^>]*namespace\s*=/i.test(current)) return
      // Path trust relaxes similarity only. The catalog and competing file
      // identities are checked later once the complete scan is available.
      file.continues = source.config.trustTextPath === true || related(before, current)
    } catch {
      // Missing/oversized history, encoding errors, etc. never imply consent.
      signal.throwIfAborted()
    }
  }
}
