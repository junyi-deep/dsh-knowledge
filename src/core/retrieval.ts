// A bounded local candidate search. Avoid submitting prompts, chat history
// or inferred follow-up terms to the optional external search provider.
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
const stop = new Set(
  (
    '什么 怎么 如何 哪些 我们 为什么 可以 需要 多少 一下 请问 多久 是不是 有没有 几点 帮我 告诉 里面 这份 这个 文档 资料 根据 关于 请你 说明 是否 回答 目前 这次 之前 上面 文件 原文 知识库 项目 相关 有关 内容 提供 详细 信息 解释 查询 搜索 查找 检索 参考 来源 选中 选择 当前 授权 分析 总结 帮忙 概括 谢谢 以及 然后 介绍 具体 ' +
    'what how the when does where who why which this that those these can you tell me please are do is was were of or for and on in to my it we from with about should could would must your file files document documents selected knowledge base search internal project according code using give explain give summarize summary'
  ).split(' '),
)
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
  const candidates = [...words]
    .filter((w) => w.length <= 64)
    .sort((a, b) => b.length - a.length)
    .slice(0, 4)
  // Try the user's new terms first. An anchor is a previous matched *query*
  // term, never a title or a document fragment. Do not carry it to new topics.
  if (previous && text.length <= 100 && continues.test(text) && !candidates.includes(previous))
    candidates.push(previous)
  return candidates
}
