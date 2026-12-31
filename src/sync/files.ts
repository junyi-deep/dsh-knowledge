import { fileLimitBytes } from '../shared/file-limits.ts'
import { lineSegments } from './parsers/lines.ts'
import { screenLines } from './parsers/sensitive.ts'
import { worktree, type Worktree } from './worktree.ts'
import ignore from 'ignore'
import { constants } from 'node:fs'
import { parallel } from './parallel.ts'
import { lstat, open, readdir, stat } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, matchesGlob, relative, sep } from 'node:path'
import { createHash } from 'node:crypto'
import { type Config, type RecordData, type FetchContext, type Snapshot } from './types.ts'
import { ensure, SyncFailure } from './process.ts'
import { wordText } from './word.ts'
import { externalPath, isPrivate } from './storage.ts'
import { recognizeMedia } from './ocr.ts'
import { isImage, mediaLevel, scanMedia, type MediaQuality } from './media.ts'

import { excludedPath, language, omittedCode } from './code.ts'
import { parserFor } from './formats.ts'
import { parseIsolated } from './isolated.ts'
const sensitive =
  /^(?:\.|~|node_modules$|credentials?(?:\.|$)|secrets?(?:\.|$)|id_(?:rsa|dsa|ed25519|ecdsa)|.*(?:\.(?:bak|tmp|part|swp)(?:\.|$)|~$))/i

export const formatOf = (file: string) =>
  /^readme$/i.test(basename(file)) ? 'txt' : extname(file).slice(1).toLowerCase()
const relativeName = (base: string, file: string) => relative(base, file).split(sep).join('/')
const inside = (base: string, file: string) => {
  const path = relative(base, file)
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)
}
function protectedName(name: string) {
  if (name.startsWith('.')) return '隐藏文件或目录'
  if (excludedPath(name)) return excludedPath(name)
  if (sensitive.test(name)) return '临时、依赖或敏感文件'
}
// Bases use slash-separated paths relative to the source and end in '/'.
// Test each ancestor so a nested negation cannot resurrect a pruned directory.
export class IgnoreRules {
  private sets = new Map<string, ReturnType<typeof ignore>>()
  private bytes = 0
  add(base: string, bytes: Buffer) {
    this.bytes += bytes.length
    ensure(
      bytes.length <= 256 * 1024 && this.bytes <= 4 * 1024 * 1024 && this.sets.size < 2048,
      '来源中的 .gitignore 规则过大，请精简规则',
    )
    const set = this.sets.get(base) ?? ignore({ ignorecase: process.platform === 'win32' })
    this.sets.set(base, set.add(bytes.toString('utf8')))
  }
  excludes(key: string) {
    if (!this.sets.size) return false
    const bases = ['']
    for (let i = key.indexOf('/'); ; i = key.indexOf('/', i + 1)) {
      const target = i < 0 ? key : key.slice(0, i + 1)
      let excluded = false
      for (const base of bases) {
        const result = this.sets.get(base)?.test(target.slice(base.length))
        if (result?.ignored) excluded = true
        if (result?.unignored) excluded = false
      }
      if (excluded) return true
      if (i < 0 || target === key) return false
      if (this.sets.has(target)) bases.push(target)
    }
  }
}
function matchRules(list: string, key: string) {
  return list
    .split(',')
    .map((p) => p.trim().replaceAll('\\', '/'))
    .filter(Boolean)
    .some((p) => matchesGlob(p.includes('/') ? key : basename(key), p))
}
function excludedByUser(c: Config, key: string, dir = false) {
  if (c.omitPaths?.some((path) => key === path || key.startsWith(path + '/'))) return true
  if (!c.exclude) return false
  const parts = key.split('/')
  return parts.some((_, i) => {
    const path = parts.slice(0, i + 1).join('/')
    return matchRules(c.exclude, path) || ((dir || i < parts.length - 1) && matchRules(c.exclude, path + '/'))
  })
}
export function rejection(c: Config, key: string) {
  for (const part of key.split('/')) {
    const reason = protectedName(part)
    if (reason) return reason
  }
  if (!c.recursive && key.includes('/')) return '未启用递归扫描'
  const format = formatOf(key)
  const code = language(key)
  if (!code && !parserFor(format))
    return (
      '不支持的格式 · ' +
      (/^[a-z0-9]{1,12}$/.test(format) ? format.toUpperCase() : format ? '其他' : '无扩展名')
    )
  if (c.include && !matchRules(c.include, key)) return '未匹配包含规则'
  if (excludedByUser(c, key)) return '匹配排除规则'
  if (c.content === 'images' && !isImage(format)) return '仅纳入图片'
  if (c.content === 'documents' && isImage(format)) return '仅纳入文档'
  if (code && c.content !== 'auto' && c.content !== 'code') return omittedCode
  if (!code && c.content === 'code') return '仅纳入源码'
}
export function accepts(c: Config, key: string) {
  return !rejection(c, key)
}
export function skipReasons(snapshot: Snapshot) {
  const reasons: Record<string, number> = {}
  for (const { reason } of snapshot.skippedItems || []) reasons[reason] = (reasons[reason] || 0) + 1
  return reasons
}

export async function checkedLocal(root: string, privateRoots: Set<string>) {
  ensure(isAbsolute(root), '请选择绝对路径')
  const canonical = await externalPath(privateRoots, root)
  const info = await lstat(root)
  ensure(info.isFile() || info.isDirectory(), '请选择普通文件或真实目录')
  return { canonical, isFile: info.isFile() }
}

async function readFileVersion(file: string, max: number, signal: AbortSignal, retain: boolean) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const before = await handle.stat({ bigint: true })
    ensure(before.isFile() && before.size <= max, '文件不是普通文件或超出大小限制')
    // Never follow a growing file beyond its initial size. Large local
    // scans hash into a reusable buffer and allocate no second full copy.
    const length = Number(before.size)
    const bytes = Buffer.allocUnsafe(retain ? length : Math.min(length, 1 << 20))
    const hash = createHash('sha256')
    let offset = 0
    while (offset < length) {
      signal.throwIfAborted()
      const start = retain ? offset : 0
      const { bytesRead } = await handle.read(bytes, start, Math.min(1 << 20, length - offset), offset)
      if (!bytesRead) break
      hash.update(bytes.subarray(start, start + bytesRead))
      offset += bytesRead
    }
    const after = await lstat(file, { bigint: true })
    if (
      before.ino !== after.ino ||
      before.dev !== after.dev ||
      before.mtimeNs !== after.mtimeNs ||
      before.size !== after.size ||
      after.size !== BigInt(offset)
    )
      throw new SyncFailure('文件正在写入或移动，请稍后重试', true)
    return { bytes, hash: hash.digest('hex'), identity: before.dev + ':' + before.ino }
  } finally {
    await handle.close()
  }
}

export function readStable(file: string, max: number, signal: AbortSignal) {
  return readFileVersion(file, max, signal, true)
}

export async function scan(
  { privateRoots, signal, source, preview }: FetchContext,
  inspectRevision?: (file: RecordData, bytes: Buffer, signal: AbortSignal) => Promise<void>,
): Promise<Snapshot> {
  const c = source.config
  const { canonical, isFile } = await checkedLocal(c.location, privateRoots)
  ensure(canonical === source.proof, '目录实际位置已变化，请重新确认来源')
  const root = await stat(canonical, { bigint: true })
  const rows: RecordData[] = []
  const skippedItems: NonNullable<Snapshot['skippedItems']> = []
  const visit = async (
    file: string,
    rules = new IgnoreRules(),
    git?: Worktree,
    project?: RecordData['project'],
  ) => {
    signal.throwIfAborted()
    const key = isFile ? basename(file) : relativeName(canonical, file)
    const skip = (reason: string) => {
      skippedItems.push({ to: key, kind: '跳过', reason })
    }
    if (key) {
      const why = protectedName(basename(file))
      if (why) return skip(why)
      if (isPrivate(privateRoots, file)) return skip('插件内部目录')
    }
    const entry = await lstat(file)
    if (entry.isSymbolicLink()) return skip('符号链接')
    if (git?.modules.has(key)) return skip('Git 子模块')
    if (key && !git?.tracked.has(key) && rules.excludes(key + (entry.isDirectory() ? '/' : '')))
      return skip('匹配 .gitignore')
    if (entry.isDirectory()) {
      if (key && excludedByUser(c, key, true)) return skip('匹配排除规则')
      if (!c.recursive && key) return skip('未启用递归扫描')
      const entries = await readdir(file)
      const repository = entries.includes('.git') && !(await lstat(join(file, '.git'))).isSymbolicLink()
      const manifest = entries.find((name) =>
        /^(?:package\.json|pyproject\.toml|setup\.py|Cargo\.toml|go\.mod|pom\.xml|build\.gradle(?:\.kts)?|CMakeLists\.txt|composer\.json|Gemfile|Package\.swift|pubspec\.yaml|[^/]+\.(?:sln|csproj))$/i.test(
          name,
        ),
      )
      if (repository || (!project && manifest && (await lstat(join(file, manifest))).isFile())) {
        const marker = repository ? await lstat(join(file, '.git'), { bigint: true }) : null
        const folder = await lstat(file, { bigint: true })
        project = {
          root: key || '.',
          identity: [folder.dev, folder.ino, folder.birthtimeNs, marker?.ino, marker?.birthtimeNs].join(':'),
        }
      }
      if (c.projectRules && repository) {
        ensure(inside(canonical, await externalPath(privateRoots, file)), '项目目录越界')
        git = await worktree(canonical, file, key, privateRoots, signal, readStable)
        rules = new IgnoreRules()
        if (c.gitignore !== false && git.excludes) rules.add(key ? key + '/' : '', git.excludes)
      }
      if (c.gitignore !== false && entries.includes('.gitignore')) {
        const ruleFile = join(file, '.gitignore')
        if ((await lstat(ruleFile)).isFile()) {
          ensure(inside(canonical, await externalPath(privateRoots, ruleFile)), '排除规则路径越界')
          rules.add(key ? key + '/' : '', (await readStable(ruleFile, 256 * 1024, signal)).bytes)
        }
      }
      for (const child of entries) await visit(join(file, child), rules, git, project)
      return
    }
    if (!entry.isFile()) return skip('非普通文件')
    const why = rejection(c, key)
    if (why) return skip(why)
    if (entry.size > c.maxMB * 1024 * 1024) return skip('超过 ' + c.maxMB + ' MiB')
    rows.push({
      key,
      project,
      size: entry.size,
      hash: '',
      identity: '',
      path: file,
      title: basename(key),
      location: file,
      format: formatOf(key),
    })
  }
  await visit(canonical)
  // Keep traversal order stable, independent of which reads finish first.
  // Large files use the original serial path so parallel reads cannot turn
  // three 100 MiB limits into twelve concurrent 100 MiB allocations.
  const inspect = async (row: RecordData, active: AbortSignal, max: number) => {
    const file = row.path!
    ensure(inside(canonical, await externalPath(privateRoots, file)), '发现越界文件，已停止读取')
    if (preview) return
    const retain = !!inspectRevision && row.size! <= 1024 * 1024
    const { identity, hash, bytes } = await readFileVersion(file, max, active, retain)
    row.identity = identity
    row.hash = hash
    if (retain) await inspectRevision(row, bytes, active)
  }
  const max = c.maxMB * 1024 * 1024
  const small = rows.filter((row) => preview || row.size! <= 1024 * 1024)
  await parallel(small.length, signal, (n, active) => inspect(small[n], active, Math.min(max, 1024 * 1024)))
  if (!preview)
    for (const row of rows)
      if (row.size! > 1024 * 1024) {
        signal.throwIfAborted()
        await inspect(row, signal, max)
      }
  const end = await stat(canonical, { bigint: true })
  ensure(
    root.dev === end.dev && root.ino === end.ino && root.mtimeNs === end.mtimeNs,
    '扫描期间根目录发生变化，请重新同步',
  )
  if (isFile && !rows.length)
    throw new SyncFailure('无法收录所选文件，' + (skippedItems[0]?.reason || '请检查读取权限'))
  return { rows, skipped: skippedItems.length, skippedItems, full: true, device: String(root.dev) }
}

export function isMarkdown(format: string) {
  return parserFor(format)?.kind === 'markdown'
}

export async function extract(
  file: RecordData,
  bytes: Buffer,
  dir: string,
  signal: AbortSignal,
  options: { ocr?: boolean } = {},
): Promise<
  import('./parsers/types.ts').Parsed & { quality?: MediaQuality; emptyPages?: number[]; ocrPages?: number[] }
> {
  signal.throwIfAborted()
  ensure(bytes.length > 0, '文件为空，请检查原件内容后重试')
  ensure(bytes.length <= fileLimitBytes, '文件超过 100 MiB，请拆分文件')
  const parser = parserFor(file.format)
  const image = isImage(file.format)
  ensure(!options.ocr || file.format === 'pdf' || image, '本地文字识别仅支持 PDF 或图片')
  let text: string
  let segments: { location: string; text: string }[] = []
  let quality: MediaQuality | undefined
  let emptyPages: number[] = []
  const ocrPages: number[] = []
  if (parser?.kind === 'pdf' || image) {
    const scanned = await scanMedia(bytes, file.format, signal)
    quality = scanned.quality
    text = scanned.text
    segments = scanned.segments
    emptyPages = scanned.emptyPages
    try {
      if (options.ocr && emptyPages.length) {
        ensure(!quality.restricted, 'PDF 限制复制，请使用有权提取文字的版本')
        const output = new Map<number, string>()
        for (let start = 0; start < emptyPages.length; start += 32) {
          const pages = emptyPages.slice(start, start + 32)
          const recognized = await recognizeMedia(bytes, file.format, pages, signal)
          for (const [n, page] of pages.entries()) {
            const result = recognized[n].trim()
            if (result) output.set(page, result)
          }
        }
        ensure(output.size, '本地 OCR 未识别到文字，请检查空白页、清晰度和语言')
        for (const [page, content] of output) {
          segments.push({ location: image ? '图片 1 · 文字识别' : '第 ' + page + ' 页', text: content })
          ocrPages.push(page)
        }
        if (!image) segments.sort((a, b) => parseInt(a.location.slice(2)) - parseInt(b.location.slice(2)))
        text = segments.map((s) => s.text).join('\n\n')
        emptyPages = emptyPages.filter((n) => !output.has(n))
        quality.emptyPages = emptyPages
        quality.ocrPages = ocrPages
        quality.textPages = segments.length
        quality.charCount = segments.reduce((n, s) => n + s.text.length, 0)
        quality.level = mediaLevel(quality)
      }
      ensure(
        segments.length,
        image
          ? '图片已保存，待本机文字识别或授权图片模型解析'
          : quality.restricted
            ? 'PDF 限制复制，请使用有权提取文字的版本'
            : 'PDF 未提取到文字层。可能是空白页、图片或字体编码问题，可尝试本地 OCR',
      )
    } catch (e) {
      signal.throwIfAborted()
      if (e instanceof SyncFailure) throw Object.assign(e, { quality })
      throw e
    }
  } else if (parser?.kind === 'isolated' && language(file.key) !== 'Mapper XML') {
    const parsed = await parseIsolated(file.format, bytes, signal)
    signal.throwIfAborted()
    ensure(parsed.text.trim() && parsed.segments.length, '没有可提取的文字，请检查原件')
    ensure(!parsed.text.includes('\0'), '文件疑似包含二进制内容，请核对格式')
    return parsed
  } else if (parser?.kind === 'word') {
    text = await wordText(bytes, dir, signal)
    segments = text
      .split(/\r?\n/)
      .map((s, i) => ({ location: '第 ' + (i + 1) + ' 段', text: s.trim() }))
      .filter((s) => s.text)
  } else {
    const code = parser && parser.kind !== 'isolated' ? undefined : language(file.key || '')
    ensure(code || parser, '格式不支持，请转换为 PDF 或 UTF-8 文本')
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      throw new SyncFailure('文本编码无法读取，请将原件另存为 UTF-8 后重试')
    }
    text = text.replace(/\r\n?/g, '\n')
    if (!code) text = screenLines(text)
    const markdown = isMarkdown(file.format)
    if (!code && (text.length > 4_000_000 || bytes.length > 1 << 20)) {
      ensure(!text.includes('\0'), '文件疑似包含二进制内容，请核对格式并转换为 UTF-8')
      const segments = lineSegments(text, markdown)
      ensure(segments.length, '没有可提取的文字，请检查原件是否为空或另存为文本')
      return { text, segments }
    }
    const lines = text.split('\n')
    for (let i = 0; i < lines.length;) {
      let last = i + 1
      while (last < lines.length && last - i < 50 && !(markdown && /^#{1,6}\s/.test(lines[last]))) last++
      const raw = lines.slice(i, last).join('\n')
      const body = code ? raw : raw.trim()
      if (body.trim()) segments.push({ location: '第 ' + (i + 1) + '–' + last + ' 行', text: body })
      i = last
    }
    if (!code) text = text.trim()
    if (code === 'Mapper XML') ensure(/<mapper\s+[^>]*namespace\s*=/i.test(text), '未识别到 Mapper 命名空间')
  }
  signal.throwIfAborted()
  ensure(text.trim().length, '没有可提取的文字，请检查原件是否为空或另存为文本')
  ensure(!text.includes('\0'), '文件疑似包含二进制内容，请核对格式并转换为 UTF-8')
  ensure(text.length <= 4_000_000, '正文超过 400 万字符，请拆分文件')
  return {
    text,
    segments,
    ...(quality ? { quality } : {}),
    ...(emptyPages.length ? { emptyPages } : {}),
    ...(ocrPages.length ? { ocrPages } : {}),
  }
}
