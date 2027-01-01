import { excludedPath } from './code.ts'
import { access, mkdir, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path'
import { constants } from 'node:fs'
import { z } from 'zod'
import { digest, type Config, type FetchContext, type Snapshot, type RecordData } from './types.ts'
import { ensure, execute, pathEnv, SyncFailure } from './process.ts'
import { IgnoreRules, rejection, formatOf, readStable } from './files.ts'
import { externalPath, isPrivate } from './storage.ts'

const safeUrl = z
  .httpUrl()
  .max(4096)
  .refine((v) => {
    const url = new URL(v)
    return !url.username && !url.password && !url.search
  })
const identifier = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .regex(/^[^\p{Cc}]+$/u)
const mode = z.enum(['delta', 'full'])
const header = z.strictObject({
  type: z.literal('begin'),
  schemaVersion: z.literal(1),
  mode,
  batchId: identifier,
})
const footer = z.strictObject({
  type: z.literal('end'),
  complete: z.literal(true),
  count: z.int().nonnegative(),
  nextCursor: z.string().max(4096).optional(),
})
const change = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('upsert'),
    externalId: identifier,
    revision: identifier,
    title: identifier,
    format: z.enum(['markdown', 'text', 'html']),
    content: z.string().min(1),
    url: safeUrl.optional(),
    expired: z.boolean().optional(),
    tags: z.array(identifier.max(100)).max(80).optional(),
  }),
  z.strictObject({ type: z.literal('delete'), externalId: identifier, revision: identifier }),
])

export async function wikiProof(config: Config, signal: AbortSignal, privateRoots: Set<string>) {
  ensure(
    isAbsolute(config.location) && (!config.cwd || isAbsolute(config.cwd)),
    '请填写脚本和工作目录的绝对路径',
  )
  ensure(
    !config.args.some((arg) => /(?:token|password|api[_-]?key|secret|authorization)\s*(?:$|=|:)/i.test(arg)),
    '请改用凭据引用，勿在参数中放入密钥',
  )
  await externalPath(privateRoots, config.location)
  const { hash } = await readStable(config.location, 4 * 1024 * 1024, signal)
  const cwd = await externalPath(privateRoots, config.cwd || dirname(config.location))
  ensure((await stat(cwd)).isDirectory(), '工作目录不可用')
  const candidates =
    config.interpreter === 'node'
      ? [process.execPath]
      : isAbsolute(config.interpreter)
        ? [config.interpreter]
        : ['python3', 'bash', 'sh'].includes(config.interpreter)
          ? pathEnv
              .split(delimiter)
              .map((p) => join(p, config.interpreter + (process.platform === 'win32' ? '.exe' : '')))
          : []
  for (const file of candidates) {
    try {
      await access(file, constants.X_OK)
      const path = await realpath(file)
      const attrs = await stat(path)
      if (attrs.isFile() && !isPrivate(privateRoots, path))
        return {
          command: path,
          cwd,
          hash,
          proof: digest([hash, cwd, path, attrs.ino, attrs.mtimeMs].join('\0')),
        }
    } catch {}
  }
  throw new SyncFailure('请选择可执行的解释器，例如 node、python3 或绝对路径')
}

// Decode partial UTF-8 characters and hold just the current NDJSON record.
// Total stdout is not accumulated or capped by the single-file size setting.
async function* lines(stream: AsyncIterable<Buffer>) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let pending = ''
  for await (const chunk of stream) {
    const text = decoder.decode(chunk, { stream: true })
    let start = 0
    while (start < text.length) {
      const end = text.indexOf('\n', start)
      pending += text.slice(start, end < 0 ? text.length : end)
      if (end < 0) break
      yield pending
      pending = ''
      start = end + 1
    }
  }
  pending += decoder.decode()
  if (pending) yield pending
}

export async function pullWiki({
  source,
  signal,
  credential,
  privateRoots,
  cachePath,
  runId,
  beforeScript,
}: FetchContext): Promise<Snapshot> {
  const c = source.config
  const { proof, command, cwd } = await wikiProof(c, signal, privateRoots)
  ensure(proof === source.proof, '脚本或解释器已变化，请重新检查并确认来源')
  const rows: RecordData[] = []
  const keys = new Set<string>()
  let begin: z.infer<typeof header> | undefined
  let end: z.infer<typeof footer> | undefined
  const invalid = '拉取脚本 NDJSON 不完整或格式无效，请检查 schemaVersion、稳定 ID 和结束标记'
  if (runId) await mkdir(cachePath('staging', runId), { recursive: true, mode: 0o700 })
  signal.throwIfAborted()
  beforeScript?.()
  await execute(command, [c.location, ...c.args], {
    signal,
    cwd,
    // macOS DSH ships Electron as process.execPath. Child scripts must stay in
    // Node mode even though the parent's environment is deliberately stripped.
    env: {
      ...(c.interpreter === 'node' || command === process.execPath ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
      ...(credential ? { DSH_KNOWLEDGE_TOKEN: credential } : {}),
    },
    timeout: c.timeout * 1000,
    label: '拉取脚本',
    input:
      JSON.stringify({ schemaVersion: 1, sourceId: source.id, mode: c.mode, cursor: source.cursor }) + '\n',
    async consume(stream) {
      try {
        for await (const line of lines(stream)) {
          signal.throwIfAborted()
          if ((!begin || end) && !line.trim()) continue
          ensure(!end, '拉取脚本结束标记后仍有输出')
          const parsed = JSON.parse(line, (_key, value) => {
            if (credential && typeof value === 'string' && value.includes(credential))
              throw new SyncFailure('拉取脚本输出包含凭据，已丢弃本批次')
            return value
          })
          if (!begin) {
            begin = header.parse(parsed)
            ensure(begin.mode === c.mode, '拉取脚本同步模式不匹配')
            continue
          }
          if (parsed?.type === 'end') {
            end = footer.parse(parsed)
            ensure(end.count === rows.length, '拉取脚本记录数不匹配')
            ensure(c.mode === 'full' || !!end.nextCursor, '增量更新需要 nextCursor')
            continue
          }
          const data = change.parse(parsed)
          const key = data.externalId
          ensure(!keys.has(key), '拉取脚本批次中有重复的外部 ID')
          keys.add(key)
          const base = {
            key,
            remote: data.revision,
            location: '拉取脚本 · ' + key + ' · 修订 ' + data.revision,
          }
          if (data.type === 'delete') {
            rows.push({ ...base, title: key, hash: '', format: 'md', removed: true })
            continue
          }
          // The preview validates the protocol without persisting content.
          // A real run retains only metadata and the path to each staged body.
          let staged
          if (runId) {
            const path = join(cachePath('staging', runId), 'pull-' + rows.length)
            await writeFile(path, data.content, { flag: 'wx', mode: 0o600, signal })
            staged = { path, size: Buffer.byteLength(data.content) }
          }
          rows.push({
            ...base,
            title: data.title,
            staged,
            format: { markdown: 'md', text: 'txt', html: 'html' }[data.format],
            hash: digest(data.content),
            url: data.url,
            tags: data.tags ?? [],
            upstreamExpired: data.expired,
          })
        }
      } catch (err) {
        if (
          err instanceof z.ZodError ||
          err instanceof SyntaxError ||
          err instanceof TypeError ||
          err instanceof RangeError
        )
          throw new SyncFailure(invalid)
        throw err
      }
    },
  })
  if (!begin || !end) throw new SyncFailure(invalid)
  return { rows, skipped: 0, full: c.mode === 'full', cursor: end.nextCursor, batch: begin.batchId }
}

export function checkGit(c: Config, discover = false) {
  const https = /^https:\/\/[a-z0-9.-]+(?::\d+)?\/[\w./-]+$/i.test(c.location)
  const ssh = /^(?:ssh:\/\/(?:git@)?[\w.-]+(?::\d+)?\/|git@[\w.-]+:)[\w./-]+$/.test(c.location)
  ensure(https || ssh || isAbsolute(c.location), 'Git 仅支持无密钥的 HTTPS、SSH 或绝对仓库路径')
  ensure(!c.credential || https, '仅 HTTPS 仓库可使用访问令牌')
  ensure(
    (discover && !c.branch) ||
      (/^[\p{L}\p{N}_][\p{L}\p{N}_./-]*$/u.test(c.branch) &&
        !c.branch.includes('..') &&
        !c.branch.endsWith('/') &&
        !c.branch.endsWith('.lock')),
    '请检查 Git 分支或引用名称',
  )
  ensure(
    !c.subdir || !c.subdir.split('/').some((p) => !p || p === '..' || p === '.' || p.includes('\\')),
    '子目录需要仓库内相对路径',
  )
}

export async function pullGit({
  source,
  runId,
  signal,
  credential,
  cachePath,
  privateRoots,
  preview,
  hashes,
}: FetchContext): Promise<Snapshot> {
  const c = source.config
  checkGit(c, preview)
  const origin = isAbsolute(c.location) ? await externalPath(privateRoots, c.location) : undefined
  const repo = cachePath('repos', source.id)
  await mkdir(dirname(repo), { recursive: true, mode: 0o700 })
  try {
    await mkdir(repo, { mode: 0o700 })
    await writeFile(join(repo, '.dsh-managed'), source.id, { mode: 0o600, flag: 'wx', flush: true })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
  }
  const git = (args: string[], maxBytes?: number, auth = false, input?: string) => {
    const env: Record<string, string> = {
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_SSH_COMMAND: 'ssh -oBatchMode=yes -oStrictHostKeyChecking=yes -oUpdateHostKeys=no',
      GIT_ALLOW_PROTOCOL: isAbsolute(c.location) ? 'file' : 'ssh:https',
    }
    if (auth && credential) {
      env.GIT_CONFIG_COUNT = '1'
      env.GIT_CONFIG_KEY_0 = 'http.extraHeader'
      env.GIT_CONFIG_VALUE_0 =
        'Authorization: Basic ' + Buffer.from('x-access-token:' + credential).toString('base64')
    }
    return execute(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'http.followRedirects=false',
        '-c',
        'protocol.ext.allow=never',
        ...args,
      ],
      {
        cwd: cachePath('repos', source.id),
        signal,
        env,
        input,
        timeout: c.timeout * 1000,
        maxBytes,
        label: 'Git 仓库读取',
        git: true,
      },
    )
  }
  await git(['init', '--bare', '--template=', '--quiet'])
  if (!c.branch && preview) {
    const head = await git(['ls-remote', '--symref', '--', c.location, 'HEAD'], 8192, true)
    const branch = head.toString().match(/^ref: refs\/heads\/(.+)\tHEAD$/m)?.[1]
    ensure(branch && branch.length <= 160, '无法识别默认分支，请在高级选项指定分支')
    c.branch = branch!
    checkGit(c)
  }
  const ref =
    c.branch.startsWith('refs/') || /^[0-9a-f]{40,64}$/.test(c.branch) ? c.branch : 'refs/heads/' + c.branch
  await git(
    ['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', '--', c.location, ref],
    undefined,
    true,
  )
  const current = (await git(['rev-parse', '--verify', 'FETCH_HEAD^{commit}'])).toString().trim()
  const renames = new Map<string, { key: string; uncertain: boolean }>()
  let rewritten = false
  if (source.cursor && current !== source.cursor) {
    const previous = source.cursor
    ensure(/^[a-f0-9]{40,64}$/.test(previous), 'Git 基准提交不可用')
    try {
      await git(['merge-base', '--is-ancestor', previous, current])
      const changes = (
        await git([
          'diff',
          '--no-ext-diff',
          '--no-textconv',
          '--name-status',
          '-z',
          '--diff-filter=RC',
          '-M30%',
          '-C',
          previous,
          current,
        ])
      )
        .toString()
        .split('\0')
      for (let i = 0; i + 2 < changes.length; i += 3) {
        const score = changes[i]
        renames.set(changes[i + 2], {
          key: changes[i + 1],
          uncertain: score[0] !== 'R' || Number(score.slice(1)) < 85,
        })
      }
    } catch (err) {
      signal.throwIfAborted()
      rewritten = true
    }
  }
  const listing = (await git(['ls-tree', '-rlz', current], 32 * 1024 * 1024)).toString().split('\0')
  const rows: RecordData[] = []
  const skippedItems: NonNullable<Snapshot['skippedItems']> = []
  const prefix = c.subdir ? c.subdir + '/' : ''
  async function readBlobs(
    requested: Pick<RecordData, 'hash' | 'identity' | 'size' | 'bytes' | 'staged'>[],
    rulesOnly = false,
  ) {
    // Read immutable blobs, never check out files or apply repository filters.
    // Keep one bounded batch in memory. Stage larger imports in the
    // private run directory so cancellation and commit share cleanup.
    const spill = !rulesOnly && runId && requested.reduce((n, r) => n + r.size!, 0) > 8 * 1024 * 1024
    if (spill) await mkdir(cachePath('staging', runId!), { recursive: true, mode: 0o700 })
    let cursor = 0
    while (cursor < requested.length) {
      const first = cursor
      let total = 0
      while (
        cursor < requested.length &&
        cursor - first < 1024 &&
        (cursor === first || total + requested[cursor].size! <= 8 * 1024 * 1024)
      ) {
        total += requested[cursor++].size!
      }
      const batch = requested.slice(first, cursor)
      const input = batch.map((row) => row.identity + '\n').join('')
      const response = await git(['cat-file', '--batch'], total + batch.length * 128, false, input)
      let offset = 0,
        ordinal = first
      for (const row of batch) {
        const size = row.size!
        const header = response.indexOf(10, offset)
        ensure(
          response.toString('ascii', offset, header) === row.identity + ' blob ' + size,
          'Git 对象校验失败',
        )
        row.bytes = response.subarray(header + 1, header + 1 + size)
        ensure(row.bytes.length === size, 'Git 正文不完整')
        row.hash = digest(row.bytes)
        if (spill) {
          const path = join(cachePath('staging', runId!), 'git-' + ordinal++)
          await writeFile(path, row.bytes, { signal, flag: 'wx', mode: 0o600 })
          row.staged = { path, size }
          delete row.bytes
        }
        offset = header + 2 + size
      }
    }
  }
  const rules = new IgnoreRules()
  if (c.gitignore !== false) {
    const files: { base: string; identity: string; size: number; hash: string; bytes?: Buffer }[] = []
    let total = 0
    for (const line of listing) {
      const tab = line.indexOf('\t'),
        key = line.slice(tab + 1)
      if (key !== '.gitignore' && !key.endsWith('/.gitignore')) continue
      const base = key.slice(0, -10)
      if (!(base.startsWith(prefix) || prefix.startsWith(base)) || excludedPath(key)) continue
      const [mode, kind, oid, size] = line.slice(0, tab).split(/\s+/)
      if (!/^100(644|755)$/.test(mode) || kind !== 'blob') continue
      total += Number(size)
      ensure(
        files.length < 2048 && Number(size) <= 256 * 1024 && total <= 4 * 1024 * 1024,
        '来源中的 .gitignore 规则过大，请精简规则',
      )
      files.push({ base, identity: oid, size: Number(size), hash: '' })
    }
    await readBlobs(files, true)
    for (const file of files) rules.add(file.base, file.bytes!)
  }
  let found = !prefix
  for (const line of listing) {
    if (!line) continue
    const tab = line.indexOf('\t'),
      key = line.slice(tab + 1)
    if (!key.startsWith(prefix)) continue
    found = true
    const [mode, kind, oid, size] = line.slice(0, tab).split(/\s+/)
    const reason =
      mode === '120000'
        ? '符号链接'
        : !/^100(644|755)$/.test(mode) || kind !== 'blob'
          ? '非普通文件'
          : origin && isPrivate(privateRoots, join(origin, key))
            ? '插件内部目录'
            : excludedPath(key) ||
              (prefix && prefix.split('/').some((p) => p.startsWith('.'))
                ? '隐藏文件或目录'
                : rules.excludes(key)
                  ? '匹配 .gitignore'
                  : rejection(c, key.slice(prefix.length))) ||
              (Number(size) > c.maxMB * 1024 * 1024 ? '超过 ' + c.maxMB + ' MiB' : '')
    if (reason) {
      skippedItems.push({ kind: '跳过', to: key, reason })
      continue
    }
    const rename = renames.get(key)
    const old = hashes?.get(key + '\0' + oid)
    rows.push({
      key,
      hash: old || '',
      size: Number(size),
      format: formatOf(key),
      identity: oid,
      title: basename(key),
      remote: current,
      location: c.location + ' @ ' + current + ' · ' + key,
      previous: rename?.key,
      uncertain: rename?.uncertain,
    })
  }
  ensure(found, '未找到配置的 Git 子目录，请检查分支与路径')
  if (!preview) {
    await readBlobs(rows.filter((r) => !r.hash))
  }
  return { rows, full: true, skipped: skippedItems.length, skippedItems, rewritten, cursor: current }
}
