import { fileLimitMiB } from '../shared/file-limits.ts'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { createHash } from 'node:crypto'

export const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
const line = z
  .string()
  .trim()
  .max(2048)
  .regex(/^[^\r\n\0]*$/)
export const configuration = z.strictObject({
  name: line.min(1).max(100),
  kind: z.enum(['local', 'wiki', 'git']),
  location: line.min(1),
  content: z.enum(['docs', 'code', 'auto', 'documents', 'images']).default('docs'),
  codeGraph: z.boolean().default(true),
  codeSemantic: z.boolean().default(false),
  projectRules: z.boolean().optional(),
  gitignore: z.boolean().default(true),
  include: line.default(''),
  exclude: line.default(''),
  omitPaths: z
    .array(
      line
        .min(1)
        .refine((path) => path.split('/').every((p) => p && p !== '.' && p !== '..' && !p.includes('\\'))),
    )
    .max(10000)
    .optional(),
  recursive: z.boolean().default(true),
  trustTextPath: z.boolean().default(true),
  maxMB: z.int().min(1).max(fileLimitMiB).default(fileLimitMiB),
  keep: z.boolean().default(false),
  branch: line.max(160).default('main'),
  subdir: line.max(512).default(''),
  credential: line.regex(/^$|^[A-Za-z_][A-Za-z0-9_]{0,100}$/).default(''),
  mode: z.enum(['full', 'delta']).default('full'),
  interpreter: line.default('node'),
  args: z.array(line).max(40).default([]),
  cwd: line.default(''),
  timeout: z.int().min(1).max(900).default(60),
})
export type Config = z.infer<typeof configuration>
export type Source = {
  id: string
  libraryId: string
  config: Config
  reconnect?: number | null
  proof: string
  cursor: string | null
  revision: number
  enabled: number
  lease: number
}
export type Item = {
  libraryId: string
  sourceId: string
  id: string
  title: string
  location: string
  text: string
  revision: string
  upstreamExpired?: boolean
  originalBytes?: number
  requestOCR?: boolean
  /** Validated image, ready to enter the existing media queue without a text layer. */
  restoring?: boolean
  reincluding?: boolean
  pendingImage?: boolean
  failedMapping?: import('./collect.ts').Mapping
  description?: string
  tags?: string[]
  url?: string
  path?: string
  status?: 'available' | 'missing' | 'deleted' | 'error'
  error?: string
  parserVersion?: string
  warning?: string
  partial?: boolean
  quality?: import('./media.ts').MediaQuality
  emptyPages?: number[]
  ocrPages?: number[]
  segments?: Array<{ location: string; text: string }>
  code?: {
    path: string
    language: string
    remote: string
    sourceId: string
    graph: boolean
    semantic: boolean
  }
  preparedVersion?: PreparedVersion
}
export type PreparedVersion = { verify: () => string; discard: () => Promise<void> }
export type Environment = {
  db: DatabaseSync
  dir: string
  libraryDir?: (id: string) => string
  cacheDir?: string
  checkedCache?: () => string
  privateDirs?: () => string[]
  openFile?: (file: string, signal: AbortSignal) => Promise<void>
  exposure?: (l: string) => { notice: string; signature: string; shared?: boolean } | undefined
  publishLibrary?: (id: string) => void
  intakeResult?: (
    id: string,
    entryId: string,
    input: string,
    error?: string,
    stage?: 'pending' | 'paused' | 'review' | 'failed' | 'offline',
  ) => void
  hasLibrary: (id: string) => boolean
  resolveCredential: (ref: string) => Promise<string | undefined>
  retryMedia?: (l: string, source: string) => number
  exclusions?: (l: string, id: string) => Array<Record<string, any>>
  removalImpact?: (l: string, id: string) => { grants: string; vision?: number }
  removeSource?: (l: string, id: string) => void
  undoSource?: (input: Record<string, any>) => void
  sourceCommitted?: (source: Source, cursor: string | undefined, rows: RecordData[]) => void
  sourceEdited?: (source: Source, previous: Source) => void
  // Both hooks are required before reusing an ID after an atomic save.
  // Guards contain opaque fingerprints only for IDs with protected metadata.
  continuityPath?: (libraryId: string, id: string, revision: string) => string | undefined
  continuityGuards?: (libraryId: string, ids: string[]) => ReadonlyMap<string, string>
  restrictUpstream?: (source: Source, id: string, record: RecordData) => void
  ingest: (item: Item) => void
  hasRoom?: (l: string, alone: boolean) => boolean
  publishedOriginal?: (l: string, path: string) => void
  prepareVersion?: (item: Item, signal: AbortSignal) => Promise<PreparedVersion>
}
export type RecordData = {
  project?: { root: string; identity: string }
  key: string
  title: string
  path?: string
  location: string
  identity?: string
  remote?: string
  hash: string
  bytes?: Buffer
  size?: number
  staged?: { path: string; size: number }
  url?: string
  format: string
  upstreamExpired?: boolean
  removed?: boolean
  previous?: string
  uncertain?: boolean
  continues?: boolean
  tags?: string[]
  reason?: string
}
export type SkippedItem = { to: string; kind: '跳过'; reason: string }
export type Snapshot = {
  device?: string
  skippedItems?: SkippedItem[]
  rows: RecordData[]
  skipped: number
  full: boolean
  cursor?: string
  rewritten?: boolean
  batch?: string
}
export type FetchContext = {
  runId?: string
  beforeScript?: () => void
  cachePath: (area: 'staging' | 'repos', id: string) => string
  privateRoots: Set<string>
  signal: AbortSignal
  source: Source
  credential?: string
  preview?: boolean
  hashes?: Map<string, string>
}
