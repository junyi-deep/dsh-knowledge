import { hash, type Row } from './store.ts'

export type Fact = {
  id: string
  family: string
  a: string
  b: string
  fromName: string
  toName: string
  type: string
  segment: number
  locator: string
  quote: string
  method: 'local' | 'model'
}

export const normalize = (s: string) => s.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ')
const unusable =
  /^(?:我|我们|本文|本章|本节|它|它们|这个|那个|其中|什么|如何|是否|以下|包括|例如|this|it|he|she|we|they|the|and|for|with|that|http|https|www)$/iu
function label(text: string) {
  const name = text.trim().replace(/^[#*>\x60《「“‘"【\s]+|[\x60》」”’"】。！？,，;；\s]+$/gu, '')
  if (!name || name.length > 60 || unusable.test(name) || !/[\p{L}\p{N}]/u.test(name)) return ''
  if (/[\p{Cc}\p{Cf}<>！？。，;,；!?：:]/u.test(name)) return ''
  return name
}
// Only explicitly directional statements become relations. Two phrases in the
// same paragraph are not evidence that one depends on or causes the other.
const verbs: Record<string, string> = {
  'depend on': '依赖',
  'depends on': '依赖',
  'rely on': '依赖',
  'relies on': '依赖',
  require: '依赖',
  requires: '依赖',
  依赖于: '依赖',
  use: '使用',
  uses: '使用',
  采用: '使用',
  call: '调用',
  calls: '调用',
  include: '包含',
  includes: '包含',
  包括: '包含',
  'is based on': '基于',
  'is part of': '属于',
  'is a': '是',
  'is an': '是',
  'connects to': '连接',
  'connect to': '连接',
  'is deployed on': '部署于',
  部署在: '部署于',
  aka: '别名',
  'also known as': '别名',
  简称: '别名',
  又称: '别名',
  'is owned by': '负责人',
  '->': '指向',
  '→': '指向',
}
const phrase =
  /(?:\s+(?:(does not|do not|never)\s+)?(depend[s]? on|relies on|rely on|requires?|uses?|calls?|includes?|is based on|is part of|is an?|connects? to|is deployed on|also known as|aka|is owned by)\s+)|(?:(不再|不|无需|未|非)?(依赖于?|调用|使用|采用|连接|包含|包括|继承自?|部署在|部署于|存储于|存储在|保存于|属于|基于|支持|提供|负责|管理|运行于|关联|绑定|简称|又称|生产|消费|访问|写入|读取|实现|对应|替代|引用|定义为|分为|导致|是|→|->))/iu
const property =
  /^(.{1,42}?)(?:的|\s)?(默认端口|端口|负责人|责任人|超时时间|超时|版本号?|截止时间|状态|观察时间|观察期|保留期|等待时间|有效期|时长|地址|上线时间|发布时间|周期|上限|下限)\s*(?:应为|为|是|等于|设置为|[=：:])\s*(.{1,60})$/u
const single = new Set(
  '端口 负责人 超时 版本 截止时间 状态 观察时间 保留期 等待时间 有效期 时长 地址 上线时间 发布时间 周期 上限 下限'.split(
    ' ',
  ),
)
const properties: Record<string, string> = {
  默认端口: '端口',
  责任人: '负责人',
  超时时间: '超时',
  版本号: '版本',
  观察期: '观察时间',
}
const unsure =
  /(?:是否|如果|可能|建议|例如|假设|也许|或者|应当|请勿|请问|不要|并非|[?？]|\b(?:could|would|may|if|example|might)\b)/iu
function relation(quote: string) {
  const s = quote
    .trim()
    .replace(/^\s*(?:[-*]|\d+[.)、])\s+/u, '')
    .replace(/[。.!！]$/u, '')
    .trim()
  if (s.length < 3 || s.length > 180 || unsure.test(quote)) return
  const attribute = property.exec(s)
  if (attribute) return [attribute[1], properties[attribute[2]] || attribute[2], attribute[3]]
  const m = phrase.exec(s)
  if (!m || !m.index) return
  const from = s.slice(0, m.index).trim()
  let to = s.slice(m.index + m[0].length).trim()
  // Stop at the end of the first object rather than inventing a compound
  // entity such as “Redis 来保存缓存”.
  to = to
    .split(/(?:用于|进行|来保存|以便|并且|从而|作为|以及|，|、|, |\s+(?:for|to|and|with)\s+)/iu, 1)[0]
    .trim()
  if (!to || from.length > 42 || to.length > 44 || phrase.test(from) || phrase.test(to)) return
  if (/[\p{Script=Han}]/u.test(from + to) && (from.length > 25 || to.length > 25)) return
  const raw = (m[2] || m[4]).toLowerCase()
  return [from, (m[1] || m[3] ? '不' : '') + (verbs[raw] || raw), to]
}

const getParts = (v: { text: string; segments: Row[] }) =>
  v.segments.length ? v.segments : [{ text: v.text, location: '第 1 段' }]
export function extractConcepts(l: string, v: { text: string; segments: Row[] }, model?: unknown) {
  const segments = getParts(v)
  const facts = new Map<string, Fact>()
  let rejected = 0,
    truncated = false,
    mentions = 0,
    relations = 0
  function put(
    from: string,
    type: string,
    to: string,
    segment: number,
    quote: string,
    method: Fact['method'],
  ) {
    const fromName = label(from),
      toName = label(to)
    const ka = normalize(fromName),
      kb = normalize(toName)
    if (!ka || (type && (!kb || ka === kb)) || (!type && (ka.length < 2 || /^[\d.]+$/u.test(ka))))
      return false
    const a = hash(JSON.stringify([l, ka])).slice(0, 32)
    const b = kb && hash(JSON.stringify([l, kb])).slice(0, 32)
    const id = hash(JSON.stringify([a, type, b]))
    if (facts.has(id)) return true
    if (method === 'local' && (type ? relations >= 120 : mentions >= 80)) {
      truncated = true
      return false
    }
    const key = type.replace(/^不/u, '')
    const family = type ? hash(JSON.stringify([a, key, single.has(key) ? '' : b])) : ''
    const locator = String(segments[segment].location || '第 ' + (segment + 1) + ' 段').slice(0, 256)
    facts.set(id, { id, family, a, b, fromName, toName, type, segment, locator, quote, method })
    if (type) relations++
    else mentions++
    return true
  }
  // Respect document boundaries. Use the original segment index even if a PDF
  // has skipped pages. Limit work per version independently of model limits.
  let budget = 220000,
    statements = 0
  scan: for (let n = 0; n < segments.length; n++) {
    const text = String(segments[n].text || '')
    if (budget <= 0 || n >= 6000) {
      truncated = true
      break
    }
    const input = text.slice(0, budget)
    if (input.length < text.length) truncated = true
    budget -= input.length
    for (const match of input.matchAll(/[^。！？!?；;\r\n]+[。！？!?；;]?/gu)) {
      if (++statements > 4000 || (mentions >= 80 && relations >= 120)) {
        truncated = true
        break scan
      }
      const line = match[0].trim()
      if (!line || line.length > 1800) {
        if (line) truncated = true
        continue
      }
      for (const sentence of line.split(/(?<=\.)\s+(?=[A-Z])/u)) {
        const quote = sentence.trim()
        if (!quote || quote.length > 500) continue
        const r = relation(quote)
        if (r && put(r[0], r[1], r[2], n, quote, 'local')) continue
        if (mentions >= 80) continue
        if (/^#{1,6}\s+/.test(quote)) put(quote, '', '', n, quote, 'local')
        for (const token of quote.matchAll(
          /[《「“【\x60]([^》」”】\x60\r\n]{2,44})[》」”】\x60]|\b([A-Z][A-Z0-9_-]{1,20}|[A-Z][a-z]{2,15}[A-Z][A-Za-z0-9_-]{0,17}|Redis|Docker|Python|Java|Kafka|Kubernetes|Linux|Nginx|Rust|Git)\b|(?:\bC\+\+)|([\p{Script=Han}]{1,8}(?:系统|服务|集群|平台|数据库|协议|算法|模型|框架|引擎|接口|模块|组件|项目))/gu,
        )) {
          put(token[1] || token[2] || token[3] || token[0], '', '', n, quote, 'local')
          if (mentions >= 80) break
        }
      }
    }
  }
  // The model supplies suggestions, never document IDs, titles, positions or
  // authority. Reject ungrounded endpoints and contradicting polarity.
  if (model && typeof model === 'object') {
    for (const kind of ['relations', 'concepts'] as const) {
      const list = (model as Row)[kind]
      if (!Array.isArray(list)) continue
      const max = kind === 'relations' ? 64 : 32
      if (list.length > max) {
        rejected += list.length - max
        truncated = true
      }
      for (const value of list.slice(0, max)) {
        if (!value || typeof value !== 'object') {
          rejected++
          continue
        }
        const { segment, quote } = value
        const from = kind === 'relations' ? value.from : value.name
        const to = kind === 'relations' ? value.to : ''
        const type = kind === 'relations' ? value.type : ''
        if (
          !Number.isSafeInteger(segment) ||
          segment < 0 ||
          typeof segments[segment]?.text !== 'string' ||
          typeof quote !== 'string' ||
          !quote.trim() ||
          quote.length > 500 ||
          !segments[segment].text.includes(quote) ||
          typeof from !== 'string' ||
          from.length > 60 ||
          typeof to !== 'string' ||
          to.length > 60 ||
          typeof type !== 'string' ||
          (kind === 'relations' && !/^[\p{L} ]{1,20}$/u.test(type)) ||
          !normalize(quote).includes(normalize(from)) ||
          !normalize(quote).includes(normalize(to))
        ) {
          rejected++
          continue
        }
        const rawType = normalize(type)
        const canonical = Object.hasOwn(verbs, rawType) ? verbs[rawType] : type.trim()
        if (kind === 'relations') {
          const detected = relation(quote)
          const text = normalize(quote)
          const subject = text.indexOf(normalize(from))
          const end = subject + normalize(from).length
          const object = text.indexOf(normalize(to), end)
          const middle = text.slice(end, object).trim()
          const negated = /(?:不|未|禁止|无需|不再|\bnever|\bnot)\s*$/iu.test(middle.split(rawType, 1)[0])
          if (
            !canonical ||
            object < end ||
            (negated && !canonical.startsWith('不')) ||
            unsure.test(quote) ||
            (detected && detected[1].startsWith('不') !== canonical.startsWith('不')) ||
            (!middle.includes(rawType) && detected?.[1] !== canonical)
          ) {
            rejected++
            continue
          }
        }
        if (!put(from, canonical, to, segment, quote, 'model')) rejected++
      }
    }
  }
  // A separate model-supplied mention of the same sentence must not
  // bypass a later dismissal or conflict of its relation.
  const linked = new Set(
    [...facts.values()].filter((f) => f.b).map((f) => JSON.stringify([f.segment, f.quote])),
  )
  const claims = [...facts.values()].filter((f) => f.b || !linked.has(JSON.stringify([f.segment, f.quote])))
  return { facts: claims, rejected, truncated }
}
