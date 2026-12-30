// A bounded local candidate search. Avoid submitting prompts, chat history
// or inferred follow-up terms to the optional external search provider.
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
const stop = new Set(
  (
    '什么 怎么 如何 哪些 我们 为什么 可以 需要 多少 一下 请问 多久 是不是 有没有 几点 帮我 告诉 里面 这份 这个 文档 资料 根据 关于 请你 说明 是否 回答 目前 这次 之前 上面 文件 原文 知识库 项目 相关 有关 内容 提供 详细 信息 解释 查询 搜索 查找 检索 参考 来源 选中 选择 当前 授权 分析 总结 帮忙 概括 谢谢 以及 然后 介绍 具体 ' +
    'what how the when does where who why which this that those these can you tell me please are do is was were of or for and on in to my it we from with about should could would must your file files document documents selected knowledge base search internal project according code using give explain give summarize summary'
  ).split(' '),
)

// Remove request phrasing and generic field names *before* extracting
// adjacent pairs. A field such as "number" cannot identify its subject.
// Preserve literal lookups such as "项目" when no specific subject remains.
const framing =
  /请问|帮我|告诉我|请查找|有哪些|是什么|什么|多久|如何|怎么|哪里|需要|可以|多少|请你|关于|根据|这个|那个|目前|有没有|是否|相关|哪些|具体|详细|项目|工程|计划|任务|编号|代号|专属|唯一|名称|标识|负责人|资料|文件|文档|信息|内容|说明/gu
// Keep the field itself if removing it would leave only the action.
// For "生成项目编号", "生成图片" is not evidence about identifiers.
function fieldLookup(text: string) {
  const field = text.match(/(?:项目|工程|任务|文件|文档)?(?:唯一标识|编号|代号|标识|负责人|名称)/u)?.[0]
  if (!field || !/生成|获取|查询|查找|查看|创建|修改|分配|设置|更新|申请|检索/u.test(text)) return
  const rest = text
    .replace(framing, ' ')
    .replace(/生成|获取|查询|查找|查看|创建|修改|分配|设置|更新|申请|检索|的|请/gu, ' ')
  if (!/[\p{L}\p{N}]{2}/u.test(rest)) return field
}
function signalText(text: string) {
  const field = fieldLookup(text)
  if (field) return field
  const reduced = text.replace(framing, ' ')
  return /[a-z0-9]{2}|[\p{Script=Han}]{2}/iu.test(reduced) ? reduced : text
}

const codePattern = /\b[a-z0-9]+(?:[-_:][a-z0-9]+)+\b/g
const identifiers = (q: string) => q.match(codePattern)?.filter((t) => /\d/.test(t)) ?? []
export function focusedTerms(query: string, terms: string[]) {
  const codes = identifiers(query.normalize('NFKC').toLowerCase())
  if (codes.length) return codes
  const field = fieldLookup(query)
  if (field) return [field]
  const subject = signalText(query)
  if (subject === query) return terms
  const kept = terms.filter((t) => t.replace(framing, '').trim().length >= 2)
  // ICU can split a new proper name into single characters. If all the
  // remaining terms are the full question, keep its subject as a lookup too.
  if (!kept.some((t) => subject.toLowerCase().includes(t))) {
    for (const run of subject.match(/[\p{Script=Han}]{2,64}/gu) ?? []) {
      if (!stop.has(run)) kept.push(run)
    }
  }
  return [...new Set(kept)]
}

// Preserve literal single-word queries, but do not give question phrasing
// or generic field names the same weight as the subject of a question.
export function queryTerms(query: string) {
  const exact = identifiers(query)
  if (exact.length) return [...new Set(exact)]
  const field = fieldLookup(query)
  if (field) return [field]
  const subject = signalText(query)
  const words = new Set<string>()
  // ICU sometimes tokenizes every character in a technical term separately.
  // Join those runs before discarding one-character particles and punctuation.
  let run = ''
  function flush() {
    if (run.length > 1 && !stop.has(run)) {
      if (run.length <= 3) words.add(run)
      else for (let at = 0; at < run.length - 1 && words.size < 12; at++) words.add(run.slice(at, at + 2))
    }
    run = ''
  }
  for (const { segment: t, isWordLike } of segmenter.segment(subject)) {
    if (isWordLike && /^\p{Script=Han}$/u.test(t) && !'的了是在哪有与和吗呢请把我'.includes(t)) run += t
    else {
      flush()
      if (isWordLike && t.length >= 2 && !stop.has(t)) words.add(t)
    }
    if (words.size >= 12) break
  }
  flush()
  const fallback = subject.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  if (!words.size && fallback) words.add(fallback)
  return [...words]
}

// The bundled embedding model represents many Chinese characters with the
// same unknown token. Require local support in the title or exact chunk.
// A semantic-only search keeps the surviving candidates in vector order.
export function evidenceSupport(query: string, policy: 'builtin' | 'proxy' | 'local' = 'builtin') {
  const q = query.normalize('NFKC').trim().toLowerCase()
  const ids = identifiers(q)
  if (ids.length) {
    const exact = new Set(ids)
    return (body: string) => {
      const content = body.normalize('NFKC').toLowerCase()
      return identifiers(content).some((t) => exact.has(t)) ? 1 : -1
    }
  }
  if (policy === 'proxy' || !/[\p{Script=Han}]{2}/u.test(q)) return
  const subject = signalText(q)
  // Preserve deliberate local tag queries and graph expansion for short
  // keywords. Questions and field-based searches need evidence for the subject.
  if (policy === 'local' && subject === q && !/[?？]/.test(q)) return
  const pairs = new Set([...subject.matchAll(/(?=(\p{Script=Han}{2}))/gu)].map((m) => m[1]))
  const words = new Set([...(subject.match(/[a-z0-9]{2,}/g) ?? [])].filter((t) => !stop.has(t)))
  const anchors = [...pairs, ...words]
  if (!anchors.length) return
  const han = new Set(subject.match(/\p{Script=Han}/gu))
  return (body: string) => {
    const content = body.normalize('NFKC').toLowerCase()
    const matched = anchors.filter((t) => content.includes(t)).length
    if (matched) return matched
    // Keep paraphrases with several scattered characters, e.g. a separated
    // action and object. A few shared particles alone do not establish a hit.
    if (han.size >= 4 && [...han].filter((t) => content.includes(t)).length >= 4) return 0
    return -1
  }
}

const ignored =
  /^(?:你好|您好|谢谢你?|辛苦了|好的?|收到|明白了|知道了|没问题|不用了|再见|hello|hi|hey|ok(?:ay)?|thank(?:s| you)|bye)[。！!?？,.，\s]*$/i
const arithmetic =
  /^(?:(?:请|直接|计算|算一下|what is|calculate|\s))*[\d.]+\s*(?:[+*/×÷-]|加上?|减去?|乘以?|除以?|plus|minus|times)\s*[\d.]+(?:[，,\s]|的结果|是多少|等于|只输出数字|请只给出答案|[?？。!！=])*$/i
const optOut =
  /(?:不要|无需|不必|别|不用)(?:再|去|用|参考|查看|使用|查询|检索|搜|查|找|读|看|访问|调用|任何|我的|这个|已授权|内部|\s)*(?:知识库|资料|文档|原文|工具|knowledge_search)|\b(?:do not|don't|without|avoid|never) (?:use|using|read|reading|check|checking|consult|consulting|search|searching|access|accessing)(?: the| my| any| internal| authorized| selected)* (?:knowledge|docs?|documents?|files?|tools?)\b/i
const continues =
  /^(?:那[么个]?|它|这[些个里时]|还有|接下来|继续|具体呢|举个例子|为什么|再说|第[一二三四五六七八九十\d]+[步条项]|and\b|what about\b|how about\b|then\b|why\b|does (?:it|that)\b|what (?:if|else)\b|continue\b)|(?:呢|这个|以上|上面|刚才|上条|那份|这份|\bit\b|\bthat\b|\bthose\b)[吗?？!！。\s]*$/i

export function retrievalTerms(question: string, previous?: string, priority = false) {
  const text = question.slice(0, 2048).trim()
  if (
    !text ||
    optOut.test(text) ||
    (!priority &&
      (ignored.test(text) ||
        arithmetic.test(text) ||
        /^(?:请|帮我|请帮我)?(?:格式化|美化|排版|压缩|校验)(?:这段|以下|下面的?)?\s*(?:json|xml|yaml|sql)\b/i.test(
          text,
        )))
  )
    return null
  const words = new Set<string>()
  for (const m of text.matchAll(/\b(?:c\+\+|[cf]#|\.net)(?:\d+)?/gi)) words.add(m[0].toLowerCase())
  for (const m of text.matchAll(/[a-z\d]+(?:[._-][a-z\d]+)+/gi))
    if (/[a-z]/i.test(m[0])) words.add(m[0].toLowerCase())
  let last: Intl.SegmentData | undefined
  for (const token of segmenter.segment(text.toLowerCase())) {
    const word = token.segment
    if (!token.isWordLike || word.length < 2 || stop.has(word) || /^\d+$/.test(word)) continue
    // Prefer a specific phrase like 发布流程 over either half. A longer phrase
    // also takes the trigram index path rather than two substring scans.
    if (
      last &&
      last.index + last.segment.length === token.index &&
      /^[\p{Script=Han}]+$/u.test(last.segment + word)
    )
      words.add(last.segment + word)
    words.add(word)
    last = token
  }
  // Keep technical terms that ICU segments into isolated Han characters.
  for (const term of queryTerms(text.toLowerCase())) if (term.length >= 2 && !stop.has(term)) words.add(term)
  const candidates = focusedTerms(text, [...words])
    .filter((w) => w.length <= 64)
    .sort((a, b) => b.length - a.length)
    .slice(0, 4)
  // Try the user's new terms first. An anchor is a previous matched *query*
  // term, never a title or a document fragment. Do not carry it to new topics.
  if (previous && text.length <= 100 && continues.test(text) && !candidates.includes(previous))
    candidates.push(previous)
  return candidates
}
