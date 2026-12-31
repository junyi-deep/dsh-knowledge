import { z } from 'zod'
import { readOptions } from '../../bin/mcp-inputs.mjs'
import { type Row, type Store, fail, uid } from './store.ts'

// An opaque continuation belongs to one transient search hit. The caller
// revalidates that hit's actor, grant, scope and revision on every request.
type Position = { part: number; offset: number }
type Range = { start: Position; stop: Position }
const continuations = new WeakMap<Store, Map<string, Range & { ticket: string }>>()
const options = z.object(readOptions)
type Options = z.infer<typeof options>
export function positionRequested(input: Row) {
  return Object.keys(readOptions).some((k) => input[k] !== undefined)
}
const pageNumber = (part: Row) => Number(/^第\s*(\d+)\s*页(?:$|\s*·)/.exec(part.location)?.[1])
const fold = (s: string) => s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ')
const chapterNumber = /^(?:第\s*[零〇一二三四五六七八九十百千万\d]+\s*[章节篇部]|chapter\s+[\divxlcdm]+\b)/iu

// Boundaries refer to the original segment, including when two headings
// occur on the same physical PDF page. Never invent a heading or page.
function section(parts: Row[], chapter: string): Range {
  const target = fold(chapter.replace(/^#{1,6}\s+/, ''))
  const topics = parts.flatMap((p, part) => {
    const labels = String(p.location).split(' · ')
    if (!/^主题 \d+$/.test(labels[0])) return []
    const names = [p.location, ...labels, ...(labels[1] || '').split(' › ')]
    return names.some((n) => fold(n) === target) ? [part] : []
  })
  if (topics.length > 1) fail('有多个同名主题，请按主题编号或文件名阅读', 'READ_CHAPTER')
  if (topics.length)
    return { start: { part: topics[0], offset: 0 }, stop: { part: topics[0] + 1, offset: 0 } }
  let start: Position | undefined
  let level = 0
  for (const [part, p] of parts.entries()) {
    for (const line of String(p.text).matchAll(/[^\r\n]+/g)) {
      if (line[0].length > 200) continue
      const text = line[0].trim()
      if (!text) continue
      const markdown = /^(#{1,6})\s+(.+)$/.exec(text)
      const name = fold(markdown?.[2] || text)
      const numbered = chapterNumber.exec(name)?.[0]
      const depth = markdown?.[1].length || (numbered?.endsWith('节') ? 2 : numbered ? 1 : 0)
      const pos = { part, offset: line.index }
      if (start) {
        if (depth && depth <= level) return { start, stop: pos }
      } else if (
        depth &&
        (name === target ||
          fold(name.slice(numbered?.length ?? 0).replace(/^[\s:：.、-]+/, '')) === target ||
          numbered === target)
      ) {
        start = pos
        level = depth
      }
    }
  }
  if (!start) fail('未找到可定位的章节标题，请改用页码或命中位置阅读', 'READ_CHAPTER')
  return { start, stop: { part: parts.length, offset: 0 } }
}

function selectRange(s: Store, ticket: string, parts: Row[], at: number, opts: Options): Range {
  const { page, segment, chapter, context, cursor } = opts
  if (
    [page, segment, chapter, cursor].filter((x) => x !== undefined).length > 1 ||
    (context !== undefined && (cursor || chapter))
  )
    fail('请指定一种阅读位置', 'INPUT')
  if (cursor) {
    const previous = continuations.get(s)?.get(cursor)
    if (!previous || previous.ticket !== ticket) fail('续读位置已失效，请重新检索', 'READ_CURSOR')
    return previous
  }
  if (chapter) return section(parts, chapter)
  const first = page ? parts.findIndex((p) => pageNumber(p) === page) : (segment ?? at)
  if (first < 0 || first >= parts.length)
    fail('该页或分段没有可用正文，请核对提取状态和位置', 'READ_POSITION')
  let after = first + 1
  if (page) while (after < parts.length && pageNumber(parts[after]) === page) after++
  return {
    start: { part: Math.max(0, first - (context ?? 0)), offset: 0 },
    stop: { part: Math.min(parts.length, after + (context ?? 0)), offset: 0 },
  }
}

// Split only between Unicode scalars. Keeping each source short also makes
// these exact, auditable excerpts suitable for the existing answer-review UI.
export function readWindow(
  s: Store,
  ticket: string,
  v: { text: string; segments: Row[] },
  at: number,
  input: Row,
) {
  const parts = v.segments.length ? v.segments : [{ text: v.text, location: '第 1 段' }]
  const { start, stop } = selectRange(s, ticket, parts, at, options.parse(input))
  let { part, offset } = start
  const chunks: { segment?: number; offset: number; location: string; quote: string }[] = []
  const beforeEnd = () => part < stop.part || (part === stop.part && offset < stop.offset)
  let budget = 8000
  while (beforeEnd() && chunks.length < 16 && budget > 1) {
    const item = parts[part]
    const text = String(item.text)
    const boundary = part === stop.part ? stop.offset : text.length
    let end = Math.min(boundary, offset + Math.min(budget, 1000))
    if (end < boundary && /[\uDC00-\uDFFF]/.test(text[end])) end--
    const quote = text.slice(offset, end)
    if (quote)
      chunks.push({ segment: v.segments.length ? part : undefined, offset, location: item.location, quote })
    budget -= quote.length
    offset = end
    if (offset === text.length) {
      part++
      offset = 0
    }
  }
  if (!chunks.length) fail('此处没有可用正文', 'READ_POSITION')
  let nextCursor
  if (beforeEnd()) {
    nextCursor = uid()
    const cursors = continuations.get(s) ?? new Map<string, Range & { ticket: string }>()
    cursors.set(nextCursor, { ticket, start: { part, offset }, stop })
    if (cursors.size > 1000) cursors.delete(cursors.keys().next().value!)
    continuations.set(s, cursors)
  }
  return {
    chunks,
    previousSegment: start.part > 0 ? start.part - 1 : undefined,
    nextSegment: !nextCursor && part < parts.length ? part : undefined,
    nextCursor,
  }
}
