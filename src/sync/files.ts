import { constants } from 'node:fs'
import { lstat, open, readdir, stat } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, matchesGlob, relative, sep } from 'node:path'
import { digest, type Config, type RecordData, type FetchContext, type Snapshot } from './types.ts'
import { ensure, execute, SyncFailure } from './process.ts'
import { externalPath, isPrivate } from './storage.ts'
import { recognizePages } from './ocr.ts'

const supported = ['md', 'mdx', 'markdown', 'txt', 'doc', 'docx', 'pdf', 'html', 'htm', 'rst', 'csv']
const sensitive =
  /^(?:\.|~|node_modules$|credentials?(?:\.|$)|secrets?(?:\.|$)|id_(?:rsa|dsa|ed25519|ecdsa)|.*(?:\.(?:bak|tmp|part|swp)(?:\.|$)|~$))/i

export const formatOf = (file: string) => extname(file).slice(1).toLowerCase()
const relativeName = (base: string, file: string) => relative(base, file).split(sep).join('/')
const inside = (base: string, file: string) => {
  const path = relative(base, file)
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)
}
function protectedName(name: string) {
  if (name.startsWith('.')) return '隐藏文件或目录'
  if (sensitive.test(name)) return '临时、依赖或敏感文件'
}
export function rejection(c: Config, key: string) {
  for (const part of key.split('/')) {
    const reason = protectedName(part)
    if (reason) return reason
  }
  if (!c.recursive && key.includes('/')) return '未启用递归扫描'
  const format = formatOf(key)
  if (!supported.includes(format))
    return (
      '不支持的格式 · ' +
      (/^[a-z0-9]{1,12}$/.test(format) ? format.toUpperCase() : format ? '其他' : '无扩展名')
    )
  function match(list: string) {
    return list
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean)
      .some((p) => matchesGlob(p.includes('/') ? key : basename(key), p))
  }
  if (c.include && !match(c.include)) return '未匹配包含规则'
  if (match(c.exclude)) return '匹配排除规则'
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

export async function readStable(file: string, max: number, signal: AbortSignal) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const before = await handle.stat({ bigint: true })
    ensure(before.isFile() && before.size <= max, '文件不是普通文件或超出大小限制')
    const bytes = await handle.readFile({ signal })
    const after = await lstat(file, { bigint: true })
    if (
      before.ino !== after.ino ||
      before.dev !== after.dev ||
      before.mtimeNs !== after.mtimeNs ||
      before.size !== after.size ||
      after.size !== BigInt(bytes.length)
    )
      throw new SyncFailure('文件正在写入或移动，请稍后重试', true)
    return { bytes, hash: digest(bytes), identity: before.dev + ':' + before.ino }
  } finally {
    await handle.close()
  }
}

export async function scan({ privateRoots, signal, source, preview }: FetchContext): Promise<Snapshot> {
  const c = source.config
  const { canonical, isFile } = await checkedLocal(c.location, privateRoots)
  ensure(canonical === source.proof, '目录实际位置已变化，请重新确认来源')
  const root = await stat(canonical, { bigint: true })
  const rows: RecordData[] = []
  const skippedItems: NonNullable<Snapshot['skippedItems']> = []
  const visit = async (file: string) => {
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
    if (entry.isDirectory()) {
      if (!c.recursive && key) return skip('未启用递归扫描')
      const entries = await readdir(file)
      for (const child of entries) await visit(join(file, child))
      return
    }
    if (!entry.isFile()) return skip('非普通文件')
    const why = rejection(c, key)
    if (why) return skip(why)
    if (entry.size > c.maxMB * 1024 * 1024) return skip('超过 ' + c.maxMB + ' MiB')
    ensure(inside(canonical, await externalPath(privateRoots, file)), '发现越界文件，已停止读取')
    const { identity, hash } = preview
      ? { identity: '', hash: '' }
      : await readStable(file, c.maxMB * 1024 * 1024, signal)
    rows.push({
      key,
      hash,
      identity,
      path: file,
      title: basename(key),
      location: file,
      format: formatOf(key),
    })
  }
  await visit(canonical)
  const end = await stat(canonical, { bigint: true })
  ensure(
    root.dev === end.dev && root.ino === end.ino && root.mtimeNs === end.mtimeNs,
    '扫描期间根目录发生变化，请重新同步',
  )
  if (isFile && !rows.length)
    throw new SyncFailure('无法收录所选文件，' + (skippedItems[0]?.reason || '请检查读取权限'))
  return { rows, skipped: skippedItems.length, skippedItems, full: true }
}

function plainText(html: string) {
  return html
    .replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<\/?(?:div|p|li|h[1-6]|br)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

async function pdfPages(bytes: Buffer, signal: AbortSignal) {
  const { getDocumentProxy, extractText } = await import('unpdf')
  try {
    const pdf = await getDocumentProxy(new Uint8Array(bytes), { verbosity: 0 })
    try {
      ensure(pdf.numPages <= 5000, 'PDF 超过 5000 页，请拆分文件')
      signal.throwIfAborted()
      const result = await extractText(pdf, { mergePages: false })
      return result.text.map((s) => s.trim())
    } finally {
      await pdf.loadingTask.destroy()
    }
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof SyncFailure) throw error
    if (error instanceof Error && (error.name === 'PasswordException' || /password/i.test(error.message)))
      throw new SyncFailure('PDF 已加密，请使用有权读取的无密码副本重新导入')
    throw new SyncFailure('PDF 格式无效或文件损坏，请检查文件完整性并重新导出')
  }
}

export async function extract(
  file: RecordData,
  bytes: Buffer,
  dir: string,
  signal: AbortSignal,
  options: { ocr?: boolean } = {},
) {
  signal.throwIfAborted()
  ensure(bytes.length > 0, '文件为空，请检查原件内容后重试')
  ensure(!options.ocr || file.format === 'pdf', '本地文字识别仅支持 PDF')
  let text: string
  let segments: { location: string; text: string }[] = []
  const emptyPages: number[] = []
  const ocrPages: number[] = []
  if (file.format === 'pdf') {
    const pages = await pdfPages(bytes, signal)
    if (options.ocr) {
      const indices = pages.flatMap((page, i) => (page ? [] : [i]))
      if (indices.length) {
        const recognized = await recognizePages(bytes, indices, signal)
        for (const [i, index] of indices.entries()) {
          const page = recognized[i].trim()
          if (!page) continue
          pages[index] = page
          ocrPages.push(index + 1)
        }
        ensure(ocrPages.length, '本地 OCR 未识别到文字，请检查空白页、清晰度和语言')
      }
    }
    for (const [i, page] of pages.entries()) {
      if (page) segments.push({ location: '第 ' + (i + 1) + ' 页', text: page })
      else emptyPages.push(i + 1)
    }
    ensure(segments.length, 'PDF 未提取到文字层。可能是空白页、图片或字体编码问题，可尝试本地 OCR')
    text = segments.map((s) => s.text).join('\n\n')
  } else if (file.format === 'doc' || file.format === 'docx') {
    ensure(process.platform === 'darwin', '本机没有可用的 Word 提取器，请先转换成 UTF-8 文本')
    const data = await execute(
      '/usr/bin/textutil',
      ['-convert', 'txt', '-format', file.format, '-noload', '-encoding', 'UTF-8', '-stdin', '-stdout'],
      { cwd: dir, env: { TMPDIR: dir }, signal, input: bytes, label: 'Word 正文提取', timeout: 30000 },
    )
    text = data.toString('utf8').trim()
    segments = text
      .split(/\r?\n/)
      .map((s, i) => ({ location: '第 ' + (i + 1) + ' 段', text: s.trim() }))
      .filter((s) => s.text)
  } else {
    ensure(supported.includes(file.format), '格式不支持，请转换为 PDF 或 UTF-8 文本')
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      throw new SyncFailure('文本编码无法读取，请将原件另存为 UTF-8 后重试')
    }
    if (file.format === 'html' || file.format === 'htm') text = plainText(text)
    text = text.replace(/\r\n?/g, '\n')
    const lines = text.split('\n')
    const markdown = ['md', 'mdx', 'markdown'].includes(file.format)
    for (let i = 0; i < lines.length;) {
      let last = i + 1
      while (last < lines.length && last - i < 50 && !(markdown && /^#{1,6}\s/.test(lines[last]))) last++
      const body = lines.slice(i, last).join('\n').trim()
      if (body) segments.push({ location: '第 ' + (i + 1) + '–' + last + ' 行', text: body })
      i = last
    }
    text = text.trim()
  }
  signal.throwIfAborted()
  ensure(text.length, '没有可提取的文字，请检查原件是否为空或另存为文本')
  ensure(!text.includes('\0'), '文件疑似包含二进制内容，请核对格式并转换为 UTF-8')
  ensure(text.length <= 4_000_000, '正文超过 400 万字符，请拆分文件')
  return {
    text,
    segments,
    ...(emptyPages.length ? { emptyPages } : {}),
    ...(ocrPages.length ? { ocrPages } : {}),
  }
}
