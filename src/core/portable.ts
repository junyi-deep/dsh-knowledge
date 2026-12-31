import { exportPreferences, portablePreferences } from './portable-preferences.ts'
import { candidate } from './candidates.ts'
import { basename } from 'node:path'
import { lstatSync } from 'node:fs'
import { z } from 'zod'
import { localRef } from '../search/managed.ts'
import { configuration } from '../sync/types.ts'
import { timing } from '../sync/time.ts'
import { retrievalSchema } from '../shared/retrieval.ts'
import { fileLimitBytes } from '../shared/file-limits.ts'
import { filterSchema } from './catalog.ts'
import { check } from './paths.ts'
import { originalKey } from './reclaim.ts'
import { type Store, hashData, hash } from './store.ts'

const bit = z.union([z.literal(1), z.literal(0)])
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const label = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\0]+$/)
const source = z.union([z.uuid(), z.literal('manual')])
const asset = z.strictObject({ hash: digest, size: z.int().min(0).max(fileLimitBytes) })
const document = z.strictObject({
  id: z.uuid(),
  sourceId: source,
  title: z.string().max(4096),
  location: z.string().max(8192),
  url: z.string().max(8192),
  summary: z.string().max(1000).nullable(),
  review: bit,
  archived: bit,
  expires: z.int().min(0).max(8640000000000000),
  replacement: z.union([z.literal(''), z.uuid()]),
  expired: z.boolean(),
  excluded: z.boolean(),
  key: z.string().max(8192),
  fingerprint: z.union([digest, z.literal('')]),
  remote: z.string().max(2048),
  pending: z
    .strictObject({
      ...asset.shape,
      format: z.string().regex(/^[a-z0-9]{1,16}$/),
      key: z.string().max(512),
      title: z.string().max(4096),
      remote: z.string().max(2048),
      location: z.string().max(8192),
      url: z.string().max(8192),
      tags: z.array(z.string().max(100)).max(80),
      upstreamExpired: z.boolean(),
    })
    .optional(),
  content: z.discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('original'),
      format: z.string().regex(/^[a-z0-9]{1,16}$/),
      ...asset.shape,
    }),
    z.strictObject({ kind: z.literal('body'), ...asset.shape }),
    z.strictObject({ kind: z.literal('external') }),
  ]),
})
const library = z.strictObject({
  id: z.uuid(),
  name: label.max(64),
  rules: z.string().max(5000),
  budget: z.number().min(1000).max(20000),
  localIndex: z.boolean(),
  retrieval: retrievalSchema.optional(),
  preferences: portablePreferences.optional(),
  sources: z.array(z.strictObject({ id: z.uuid(), enabled: bit, config: configuration })),
  schedules: z.array(z.strictObject({ sourceId: z.uuid(), name: label, enabled: bit, rule: timing })),
  media: z.array(
    z.strictObject({
      source,
      ocr: z.boolean(),
      daily: z.int().min(1).max(10000).nullable(),
      vision: z.enum(['off', 'missing', 'figures']),
      model: z.string().max(256),
      provider: z.string().max(200),
    }),
  ),
  paused: z.array(source),
  daily: z.int().min(1).max(10000).nullable(),
  legacy: z.array(source),
  pausedMedia: z.array(z.uuid()),
  tags: z.array(z.strictObject({ id: z.uuid(), label: label.max(64), pin: z.int().min(0) })),
  aliases: z.array(z.strictObject({ label: label.max(64), tag: z.uuid() })),
  marks: z.array(z.strictObject({ item: z.uuid(), tag: z.uuid(), origin: z.enum(['user', 'upstream']) })),
  collections: z.array(z.strictObject({ name: label, rule: filterSchema })),
  decisions: z.array(
    z.strictObject({
      doc: z.uuid(),
      ka: label,
      kb: label,
      type: label,
      quote: digest,
      decision: z.enum(['confirm', 'dismiss']),
    }),
  ),
  documents: z.array(document),
})
export const archive = z.strictObject({
  version: z.literal(1),
  libraries: z.array(library).min(1),
  files: z.array(asset),
})
export type Manifest = z.infer<typeof archive>
export type PortableLibrary = z.infer<typeof library>

function cleanURL(value: string) {
  if (!value) return ''
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) ? url.origin + url.pathname : ''
  } catch {
    return ''
  }
}
export function snapshot(s: Store, only?: string) {
  const paths = new Map<string, string>()
  const files = new Map<string, number>()
  const ids = only
    ? [s.lib(only).id]
    : s.all('SELECT id FROM kb_libraries WHERE deleted=0 ORDER BY id').map((r) => r.id)
  check(ids.length, '还没有可导出的知识库')
  const libraries = ids.map((l) => {
    const { id, name, rules, budget } = s.lib(l)
    const retrieval = s.one('SELECT settings FROM kb_retrieval WHERE libraryId=?', l)
    const sources = s
      .all(
        'SELECT id,coalesce(reconnect,enabled) enabled,config FROM sync_sources WHERE libraryId=? AND deleted=0 ORDER BY id',
        l,
      )
      .map(({ id, enabled, config }) => {
        const c = JSON.parse(config)
        delete c.folderId
        // Arbitrary script arguments and cursors can contain secrets.
        return { id, enabled, config: configuration.parse({ ...c, args: [], credential: '' }) }
      })
    const included = new Set([...sources.map((r) => r.id), 'manual'])
    const rows = s.all(
      `SELECT p.id,p.title,p.location,p.url,p.path,p.sourceId,p.status,p.review,
   a.ownership,a.archived,a.expires,a.replacement,a.base,a.digest,d.summary,
   f.hash,f.format,f.size,v.file,m.key,m.hash AS fingerprint,m.remote
   FROM kb_items p JOIN kb_lifecycle a USING(libraryId,id)
   LEFT JOIN kb_descriptions d USING(libraryId,id)
   LEFT JOIN kb_imports f USING(libraryId,id)
   LEFT JOIN kb_versions v USING(libraryId,id,revision)
   LEFT JOIN sync_docs m ON m.sourceId=p.sourceId AND m.id=p.id
   WHERE p.libraryId=? AND p.kind='doc' AND p.status<>'deleted'
   AND (p.status<>'excluded' OR EXISTS(SELECT 1 FROM sync_sources src WHERE src.id=p.sourceId AND src.deleted=0)) ORDER BY p.id`,
      l,
    )
    const kept = new Set(rows.map((r) => r.id))
    const documents = rows.map((p) => {
      const {
        id,
        title,
        location,
        sourceId,
        review,
        summary,
        archived,
        expires,
        base,
        key,
        fingerprint,
        remote,
      } = p
      const meta = {
        id,
        title,
        location,
        sourceId,
        review,
        summary,
        archived,
        expires,
        replacement: kept.has(p.replacement) ? p.replacement : '',
        expired: base === 'expired',
        excluded: p.status === 'excluded',
        key: key || '',
        fingerprint: fingerprint || '',
        remote: remote || '',
        url: cleanURL(p.url),
      }
      if (p.ownership === 'synced') return { ...meta, content: { kind: 'external' } }
      const update = candidate(s, l, p.id)
      let pending
      if (update) {
        check(
          !update.external && originalKey(s, l, update.path) && lstatSync(update.path).size === update.size,
          '待提取原件缺失',
        )
        paths.set(update.hash, update.path)
        files.set(update.hash, update.size)
        const { hash, format, size, key, title, remote, location, tags, upstreamExpired } = update
        pending = {
          hash,
          format,
          size,
          key,
          title,
          remote,
          location,
          url: cleanURL(update.url),
          tags: tags || [],
          upstreamExpired: !!upstreamExpired,
        }
      }
      const original = !!(p.path || p.hash)
      const file = original ? originalKey(s, l, p.path) : p.file
      check(file, '托管原件记录缺失，请核对「' + title + '」')
      const path = s.paths.file(file)
      const info = lstatSync(path, { throwIfNoEntry: false })
      check(info && info.isFile(), '托管资料缺失，请核对「' + title + '」')
      const [hash, format] = original ? basename(path).split('.') : [p.digest || hashData(path), '']
      check(
        (!p.hash || (p.hash === hash && p.format === format && p.size === info.size)) &&
          (!original || p.hash || fingerprint === hash),
        '托管原件不匹配',
      )
      paths.set(hash, path)
      files.set(hash, info.size)
      return {
        ...meta,
        pending,
        content: {
          kind: original ? 'original' : 'body',
          hash,
          size: info.size,
          ...(original ? { format } : {}),
        },
      }
    })
    const media = s
      .all('SELECT source,config FROM kb_media_policy WHERE l=? ORDER BY source', l)
      .filter((r) => included.has(r.source))
      .map(({ source, config }) => {
        const { ocr = false, daily = 20, vision = 'off', model = '', provider = '' } = JSON.parse(config)
        return { source, ocr, daily, vision, model, provider }
      })
    const decisions = s
      .all(
        `SELECT c.doc,c.ka,c.kb,c.type,c.quote,c.decision FROM kb_concept_claims c
  JOIN kb_items p ON p.libraryId=c.libraryId AND p.id=c.doc AND p.revision=c.rev
  WHERE c.libraryId=? AND c.decision<>'' ORDER BY c.doc,c.id`,
        l,
      )
      .filter((r) => kept.has(r.doc))
      .map((r) => ({ ...r, quote: hash(r.quote) }))
    return {
      id,
      name,
      rules,
      budget,
      localIndex: !!s.one(
        'SELECT 1 FROM kb_xerj WHERE libraryId=? AND enabled=1 AND includeRaw=1 AND credentialRef=?',
        l,
        localRef,
      ),
      preferences: exportPreferences(s, l),
      retrieval: retrieval ? { ...JSON.parse(retrieval.settings), rerank: false } : undefined,
      sources,
      documents,
      media,
      daily: s.one('SELECT daily FROM kb_media_limits WHERE l=?', l)?.daily ?? null,
      legacy: s
        .all('SELECT source FROM kb_media_legacy WHERE l=? ORDER BY source', l)
        .map((r) => r.source)
        .filter((v) => included.has(v)),
      pausedMedia: s
        .all("SELECT doc FROM kb_media_jobs WHERE l=? AND state='paused' ORDER BY doc", l)
        .map((r) => r.doc)
        .filter((v) => kept.has(v)),
      decisions: [
        ...decisions,
        ...s
          .all(
            'SELECT doc,ka,kb,type,quote,decision FROM kb_pending_decisions WHERE libraryId=? ORDER BY doc,ka,kb,type,quote',
            l,
          )
          .filter((r) => kept.has(r.doc)),
      ],
      schedules: s
        .all('SELECT sourceId,name,rule,enabled FROM sync_schedules WHERE libraryId=? ORDER BY id', l)
        .filter((r) => included.has(r.sourceId))
        .map((r) => ({ ...r, rule: JSON.parse(r.rule) })),
      paused: s
        .all('SELECT sourceId FROM kb_concept_paused WHERE libraryId=?', l)
        .map((r) => r.sourceId)
        .filter((v) => included.has(v)),
      tags: s.all('SELECT id,label,pin FROM kb_tags WHERE libraryId=? ORDER BY id', l),
      aliases: s.all('SELECT label,tag FROM kb_alias WHERE libraryId=? ORDER BY label', l),
      marks: s
        .all('SELECT item,tag,origin FROM kb_marks WHERE libraryId=? ORDER BY item,tag,origin', l)
        .filter((r) => kept.has(r.item)),
      collections: s
        .all(
          "SELECT name,rule FROM kb_rules WHERE libraryId=? AND json_extract(rule,'$.kind')='doc' ORDER BY name",
          l,
        )
        .map(({ name, rule }) => ({ name, rule: JSON.parse(rule) }))
        .filter(({ rule }) => !rule.sourceId || included.has(rule.sourceId)),
    }
  })
  const result = archive.safeParse({
    version: 1,
    libraries,
    files: [...files].map(([hash, size]) => ({ hash, size })),
  })
  check(
    result.success,
    '当前库包含无法迁移的配置，请核对 ' + (result.error?.issues[0]?.path.join('/') || '资料'),
  )
  return { data: result.data, paths }
}

// Validate every library before selecting a subset. The file list cannot
// decide what the package ought to contain.
export function validate(data: Manifest) {
  const needed = new Map<string, number>()
  const invalid = '迁移文件的资料关系无效'
  const unique = (values: string[]) => {
    const set = new Set(values)
    check(set.size === values.length, invalid)
    return set
  }
  unique(data.libraries.map((l) => l.id))
  unique(data.libraries.map((l) => l.name))
  for (const lib of data.libraries) {
    const sources = unique(lib.sources.map((r) => r.id))
    const configs = new Map(lib.sources.map((r) => [r.id, r.config]))
    unique(lib.sources.map((r) => r.config.name))
    for (const { config } of lib.sources)
      check(!config.credential && !config.args.length, '请移除脚本参数与凭据后重新导出')
    const preferences = new Set<string>()
    for (const p of lib.preferences ?? []) {
      if (p.source) check(configs.get(p.source)?.kind === p.kind, invalid)
      for (const k of ['ocr', 'frequency'] as const) {
        if (p[k] === undefined) continue
        const key = [p.kind, p.source, k].join('/')
        check(!preferences.has(key), invalid)
        preferences.add(key)
      }
    }
    for (const p of lib.schedules) check(sources.has(p.sourceId), invalid)
    sources.add('manual')
    for (const p of [...lib.paused, ...lib.legacy, ...lib.media.map((r) => r.source)])
      check(sources.has(p), invalid)
    const docs = unique(lib.documents.map((p) => p.id))
    const tags = unique(lib.tags.map((t) => t.id))
    unique([...lib.tags, ...lib.aliases].map((t) => t.label))
    for (const m of lib.marks) check(tags.has(m.tag) && docs.has(m.item), invalid)
    for (const a of lib.aliases) check(tags.has(a.tag), invalid)
    for (const r of lib.collections)
      check(
        (!r.rule.sourceId || sources.has(r.rule.sourceId)) && r.rule.tags.every((t) => tags.has(t)),
        invalid,
      )
    for (const d of lib.pausedMedia) check(docs.has(d), invalid)
    for (const d of lib.decisions) check(docs.has(d.doc), invalid)
    const chain = new Map<string, string>()
    const keys: string[] = []
    for (const p of lib.documents) {
      const src = configs.get(p.sourceId),
        file = p.content
      if (p.replacement) chain.set(p.id, p.replacement)
      check(
        sources.has(p.sourceId) && (!p.replacement || docs.has(p.replacement)) && cleanURL(p.url) === p.url,
        invalid,
      )
      if (src) {
        check(!!p.key && !p.key.includes('\0'), invalid)
        if (src.kind !== 'wiki')
          check(
            !/^([\\/]|[a-z]:)/i.test(p.key) && !p.key.split(/[\\/]/).some((k) => k === '..' || k === '.'),
            '迁移文件路径无效',
          )
        keys.push(JSON.stringify([p.sourceId, p.key]))
        if (src.kind === 'wiki' && src.mode === 'delta')
          check(file.kind === 'original' && file.hash === p.fingerprint, invalid)
        else check(file.kind === 'external', invalid)
      } else {
        check(!p.key && file.kind !== 'external', invalid)
      }
      check(!p.excluded || file.kind === 'external', invalid)
      if (p.pending) {
        const q = p.pending
        check(file.kind === 'original' && (!src || p.key === q.key) && cleanURL(q.url) === q.url, invalid)
        check(!needed.has(q.hash) || needed.get(q.hash) === q.size, invalid)
        needed.set(q.hash, q.size)
      }
      if (file.kind === 'external') continue
      check(!needed.has(file.hash) || needed.get(file.hash) === file.size, invalid)
      needed.set(file.hash, file.size)
    }
    unique(keys)
    const visited = new Set<string>()
    for (const id of chain.keys()) {
      let current: string | undefined = id
      const path = new Set<string>()
      while (current && !visited.has(current)) {
        check(!path.has(current), invalid)
        path.add(current)
        current = chain.get(current)
      }
      for (const node of path) visited.add(node)
    }
  }
  for (const file of data.files) {
    check(needed.get(file.hash) === file.size, '托管内容与清单不一致')
    needed.delete(file.hash)
  }
  check(!needed.size, '托管内容与清单不一致')
}
