import type { Row } from './store.ts'
import { publicLocator } from './grants.ts'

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
  return [...new Set(tokens)].sort((a, b) => b.length - a.length).slice(0, 8)
}

// Rank against the canonical revision. Vendor responses only suggest which part
// to inspect. Neither a title hit nor a remote result can supply a quotation.
export function bestPassage(v: { text: string; segments: Row[] }, q: string, hint?: string) {
  const query = q.toLowerCase().trim()
  const terms = [...new Set([query, ...query.split(/\s+/).slice(0, 10), ...keywords(q)])]
  const segments = v.segments.length ? v.segments : [{ text: v.text, location: '第 1 段' }]
  let score = -1,
    segment = 0,
    offset = 0
  for (const [index, part] of segments.entries()) {
    const body = String(part.text).toLowerCase()
    if (!body.trim()) continue
    let weight = 0,
      pos = -1
    for (const term of terms) {
      const j = body.indexOf(term)
      if (j < 0) continue
      weight += term === query ? 100 : Math.min(10, term.length)
      if (pos < 0) pos = j
    }
    if (hint && part.text.includes(hint)) {
      weight += 1
      if (pos < 0) pos = part.text.indexOf(hint)
    }
    if (weight > score) {
      score = weight
      segment = index
      offset = Math.max(0, pos)
    }
  }
  const part = segments[segment]
  const text = String(part.text)
  const start = Math.max(0, offset - 125)
  const quote = text.slice(start, start + 480).trim()
  return {
    score,
    segment: v.segments.length ? segment : undefined,
    locator: publicLocator(part.location) || '第 ' + (segment + 1) + ' 段',
    quote,
    excerpt: quote,
  }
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
