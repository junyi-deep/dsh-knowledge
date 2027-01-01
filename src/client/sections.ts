import type { Row } from './common'
import type { Passage } from './Markup'

type Page = { text: string; location: string; offset: number }
type Heading = { title: string; slug: string; offset: number }
export type Spot = Passage & { part: number }
export const previewLimit = 64_000
const slug = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_\-\s]/gu, '')
    .replace(/\s/g, '-')

// Indexing chunks can end in the middle of a list, table or fence. Keep
// complete blocks together and render only the current page of a long book.
export function sections(text: string, markdown: boolean, segments: Row[]) {
  const headings: Heading[] = []
  const pages: Page[] = []
  if (!markdown) {
    for (const s of segments) pages.push({ text: s.text, location: s.location, offset: 0 })
    return { headings, pages }
  }
  const used = new Map<string, number>()
  let start = 0,
    firstLine = 1,
    line = 0,
    fence = ''
  function flush(end: number, nextLine: number) {
    if (end <= start) return
    pages.push({
      text: text.slice(start, end),
      location: '第 ' + firstLine + '–' + (nextLine - 1) + ' 行',
      offset: start,
    })
    start = end
    firstLine = nextLine
  }
  for (const m of text.matchAll(/[^\n]*(?:\n|$)/g)) {
    if (!m[0]) break
    line++
    const value = m[0].trimEnd()
    const delimiter = value.match(/^ {0,3}(`{3,}|~{3,})/)?.[1]
    if (fence) {
      if (delimiter?.startsWith(fence) && value.trim() === delimiter) fence = ''
      continue
    }
    const heading = value.match(/^ {0,3}#{1,6}\s+(.+?)(?:\s+#+)?$/)
    if (heading) {
      const title = heading[1]
      const key = slug(title)
      const count = used.get(key) || 0
      used.set(key, count + 1)
      headings.push({ title, slug: count ? key + '-' + count : key, offset: m.index })
    }
    if (text.length > previewLimit && (heading || delimiter || !value) && m.index - start >= 12000) {
      flush(m.index, line)
    }
    if (delimiter) fence = delimiter
  }
  flush(text.length, line + 1)
  if (!pages.length) pages.push({ text, location: '第 1 段', offset: 0 })
  return { headings, pages }
}
export function pageAt(pages: Page[], offset: number) {
  let part = 0
  while (part + 1 < pages.length && pages[part + 1].offset <= offset) part++
  return part
}

export function locatePassage(
  d: Row,
  target: Row,
  segments: Row[],
  markdown: boolean,
  pages: Page[],
  headings: Heading[],
) {
  if (target.anchor) {
    const h = headings.find((h) => h.slug === target.anchor || h.title === target.anchor)
    if (!h) return { part: 0, error: '未找到标题，请在本文中查找。' }
    const part = pageAt(pages, h.offset)
    return { part, heading: h.offset - pages[part].offset }
  }
  const quote = target.quote || '',
    q = target.query || ''
  const missing = { part: 0, error: '原句位置已变化，请在本文中重新查找。' }
  if (target.segment != null && !segments[target.segment]) return missing
  let index = target.segment ?? segments.findIndex((p) => p.location === target.locator)
  if (index < 0) index = segments.findIndex((p) => p.text.toLowerCase().includes((quote || q).toLowerCase()))
  if (index < 0) return quote ? missing : { part: 0 }
  const text = segments[index].text
  let start = Number.isInteger(target.offset) ? target.offset : text.indexOf(quote)
  if (quote && (start < 0 || !text.startsWith(quote, start))) return missing
  const local = q ? (quote || text).toLowerCase().indexOf(q.toLowerCase()) : -1
  start = (quote ? start : 0) + Math.max(0, local)
  let part = index
  if (markdown) {
    let after = 0
    for (let i = 0; i <= index; i++) {
      const at = d.text.indexOf(segments[i].text, after)
      if (at < 0) return missing
      after = at + segments[i].text.length
      if (i === index) start += at
    }
    part = pageAt(pages, start)
    start -= pages[part].offset
  }
  const length = local < 0 ? quote.length : q.length
  return { part, hit: length ? { part, start, length } : undefined }
}
