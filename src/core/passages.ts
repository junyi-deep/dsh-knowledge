import type { Row } from './store.ts'
import { publicLocator } from './grants.ts'
import { focusedTerms, evidenceSupport, queryTerms } from './retrieval.ts'

const stop = new Set(
  '什么 怎么 如何 哪些 我们 为什么 可以 需要 多少 一下 请问 多久 是不是 有没有 几点 帮我 告诉 里面 这份 这个 文档 资料 根据 关于 请问 请你 说明 是否 回答 what how the when does where'.split(
    ' ',
  ),
)
const words = new Intl.Segmenter('zh', { granularity: 'word' })
export function keywords(question: string) {
  const tokens = Array.from(words.segment(question.toLowerCase()))
    .filter((t) => t.isWordLike && t.segment.length > 1 && !stop.has(t.segment))
    .map((t) => t.segment)
  // Keep unknown Chinese names and short technical terms intact even when
  // ICU segments them as a run of single characters.
  const phrase = question
    .trim()
    .replace(/^[请问帮我查找]+/u, '')
    .replace(/[?？。!！]+$/u, '')
    .replace(/(?:是|为|有)?(?:什么|多少|多久|几点|哪些)(?:呢|吗)?$/u, '')
    .trim()
  if (phrase.length >= 2 && phrase.length <= 60 && !stop.has(phrase)) tokens.unshift(phrase.toLowerCase())
  if (!tokens.length) {
    for (const run of question.match(/[\p{Script=Han}]{2,}/gu) || []) {
      for (let i = 1; i < run.length && tokens.length < 8; i++) {
        const pair = run.slice(i - 1, i + 1)
        if (!stop.has(pair)) tokens.push(pair)
      }
    }
  }
  return focusedTerms(question, [...new Set(tokens)])
    .sort((a, b) => b.length - a.length)
    .slice(0, 8)
}

type Hint = { excerpt?: string; location?: string; rank: number; semantic: boolean }
type Passage = {
  segment?: number
  locator: string
  offset: number
  quote: string
  excerpt: string
  score: number
  hops?: number
  semanticMatch?: boolean
}

// Use local, versioned text for every quotation. XERJ supplies a chunk hint
// and the scoped graph supplies an evidence location. Rank both against the
// same exact local text, including the end of very long individual pages.
export function rankPassages(
  v: { title?: string; text: string; segments: Row[] },
  q: string,
  limit: number,
  remote?: Hint,
  edge?: Row,
  localMatch = !remote && !edge,
) {
  const query = q.toLowerCase().trim()
  const terms = [
    ...new Set([
      query,
      ...focusedTerms(query, query.split(/\s+/).slice(0, 10)),
      ...keywords(q),
      ...queryTerms(query),
    ]),
  ].filter(Boolean)
  // Keyword fallback can supply a document independently of the remote
  // result. Reject a weak field-only match there too, including when offline.
  if (!remote) {
    const supported = evidenceSupport(query, 'local')
    if (supported && supported((v.title || '') + '\n' + v.text) < 0) return []
  }
  const segments = v.segments.length ? v.segments : [{ text: v.text, location: '第 1 段' }]
  const best: Passage[] = []
  const chunk = remote?.excerpt?.trim()
  let fallback: Passage | undefined
  for (const [index, part] of segments.entries()) {
    const text = String(part.text)
    if (!text.trim()) continue
    const body = text.toLowerCase()
    const external =
      chunk && (!remote?.location || remote.location === part.location) ? text.indexOf(chunk) : -1
    const graph = edge?.segment === index && edge.quote ? text.indexOf(edge.quote) : -1
    const anchors = new Set<number>()
    if (external >= 0) anchors.add(external)
    if (graph >= 0) anchors.add(graph)
    for (const term of terms) {
      let at = body.indexOf(term)
      for (let k = 0; at >= 0 && k < limit; k++) {
        anchors.add(at)
        at = body.indexOf(term, at + 480)
      }
    }
    if (!anchors.size && !fallback) anchors.add(0)
    let previousEnd = -1
    for (const at of [...anchors].sort((a, b) => a - b)) {
      if (at < previousEnd && at !== external && at !== graph && !body.startsWith(query, at)) continue
      const hint = at === external ? chunk! : at === graph ? edge!.quote : ''
      const width = Math.max(480, hint.length)
      const lead = Math.min(125, width - hint.length)
      let offset = Math.max(0, Math.min(at - lead, text.length - width))
      if (offset && /[\uDC00-\uDFFF]/.test(text[offset])) offset--
      let end = Math.min(offset + width, text.length)
      if (end < text.length && /[\uDC00-\uDFFF]/.test(text[end])) end--
      previousEnd = end
      const sample = text.slice(offset, end)
      const quote = sample.trim()
      if (!quote) continue
      offset += sample.length - sample.trimStart().length
      const lower = quote.toLowerCase()
      let lexical = 0
      for (const term of terms) {
        if (lower.includes(term)) lexical += term === query ? 100 : Math.min(10, term.length)
      }
      const includesPosition = (pos: number) => pos >= offset && pos < offset + quote.length
      const hops = includesPosition(graph) ? edge?.hops : undefined
      // A direct exact phrase dominates secondary signals. Shorter lexical
      // matches can be reranked by reciprocal rank and graph proximity.
      // A keyword-only index must not turn an unrelated chunk into evidence.
      const score =
        lexical +
        (remote && includesPosition(external) && (remote.semantic || lexical > 0)
          ? 20 / (1 + remote.rank / 8)
          : 0) +
        (hops === 1 ? 12 : hops === 2 ? 4 : 0)
      const passage = {
        score,
        segment: v.segments.length ? index : undefined,
        offset,
        locator: publicLocator(part.location) || '第 ' + (index + 1) + ' 段',
        quote,
        excerpt: quote,
        ...(hops ? { hops } : {}),
        ...(remote?.semantic && includesPosition(external) ? { semanticMatch: true } : {}),
      }
      fallback ??= passage
      if (!score || (best.length === limit && best[limit - 1].score >= score)) continue
      const duplicate = best.findIndex(
        (p) =>
          p.quote === quote ||
          (p.segment === passage.segment &&
            p.offset < offset + quote.length &&
            offset < p.offset + p.quote.length),
      )
      if (duplicate >= 0) {
        if (best[duplicate].score >= score) continue
        best.splice(duplicate, 1)
      }
      best.push(passage)
      best.sort((a, b) => b.score - a.score)
      if (best.length > limit) best.length = limit
    }
  }
  if (!best.length && fallback && localMatch) best.push(fallback)
  return best
}

export function unsupported(question: string, quotes: string) {
  // Avoid answering a time-of-day question with an unrelated duration.
  if (
    /几点|何时截止|截止时间|最晚时间/.test(question) &&
    !/(?:[01]?\d|2[0-3])\s*[:：]\s*[0-5]\d|[0-9〇一二三四五六七八九十两]\s*[时点]|全天|不限时间|未规定|禁止|不允许/.test(
      quotes,
    )
  )
    return true
  const days = question.match(/(?:周|星期|礼拜)[一二三四五六日天末]/g)
  return days?.some(
    (day) =>
      !new RegExp('(?:周|星期|礼拜)' + (/[六日天末]/.test(day) ? '[六日天末]' : day.at(-1))).test(quotes),
  )
}
