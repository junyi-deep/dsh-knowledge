import {
  groups,
  library,
  initialDrafts,
  initialPages,
  relations,
  type Source,
  type Draft,
  type Edge,
  type Page,
} from './data'
import type { Filter } from './Explore'

export type Rule = {
  id: string
  name: string
  kind: 'recent' | 'stars' | 'multiple' | 'any' | 'untagged'
  folder: string
  term: string
  filter: Filter
  topic: number
}

export type Collection = {
  id: string
  name: string
  pages: Page[]
  sources: Source[]
  edges: Edge[]
  drafts: Draft[]
  topics: string[]
  folders: string[]
  stars: string[]
  pins: string[]
  rules: Rule[]
}
export const unfiled = '未分类'
export const inFolder = (p: Page, path: string) =>
  !path || p.folder === path || !!p.folder?.startsWith(path + '/')
export const lastName = (path: string) => path.split('/').at(-1)!
export const parent = (path: string) => path.split('/').slice(0, -1).join('/')
export const pathText = (path: string) => path.replaceAll('/', ' / ')
export const day = 86400000
export const age = (p: Page) => {
  const elapsed = (Date.now() - (p.modified || Date.now())) / day
  return elapsed < 1 / 24
    ? '刚刚'
    : elapsed < 1
      ? Math.floor(elapsed * 24) + ' 小时前'
      : Math.floor(elapsed) + ' 天前'
}

const defaults: Rule[] = [
  { id: 'recent', name: '最近更新', kind: 'recent' },
  { id: 'stars', name: '我的收藏', kind: 'stars' },
  { id: 'multiple', name: '多来源知识', kind: 'multiple' },
].map((r) => ({ ...r, folder: '', term: '', topic: -1, filter: { tags: [], edge: '', all: false } }) as Rule)

export function newLibrary(name: string, id = String(crypto.randomUUID())): Collection {
  return {
    id,
    name,
    topics: ['通用'],
    pages: [],
    sources: [],
    edges: [],
    drafts: [],
    folders: [unfiled],
    stars: [],
    pins: [],
    rules: defaults,
  }
}

const ai = '人工智能',
  dev = '软件工程'
const paths = [ai + '/知识管理', ai + '/检索技术', ai + '/智能体', '笔记方法', dev + '/开发工具']
const personal: Collection = {
  ...newLibrary('个人知识库', 'personal'),
  topics: groups,
  pages: initialPages.map((p, i) => ({
    ...p,
    folder: i >= initialPages.length - 2 ? unfiled : paths[p.group],
    modified: Date.now() - day * (i === 0 ? 2 / 24 : ((i * 7) % 25) + i / 60),
  })),
  sources: library,
  edges: relations,
  drafts: initialDrafts.map((d) => ({ ...d, folder: paths[d.group] })),
  folders: [ai, ...paths.slice(0, 3), dev, paths[4], paths[3], unfiled],
  pins: ['LLM', 'RAG', 'Agent', '知识管理', 'Markdown'],
  stars: ['obs', 'rag', 'mcp'],
}

const workSources: Source[] = [
  {
    id: 'spec',
    title: '支付回调规范.pdf',
    location: '本地目录 · 第 3 页 · 重试策略',
    desc: '示例约定，接收端用商户号和事件编号去重。在本地事务提交后返回成功，超时后按重试计划再次投递。',
  },
  {
    id: 'bulletin',
    title: '支付接入手册',
    location: '团队 Wiki · 订单 / 通知',
    desc: '重复回调不可重复入账。通过业务事件号追踪投递，人工补发沿用原标识。',
  },
  {
    id: 'git',
    title: '队列消费约定.md',
    location: '工程规范 · main / messaging',
    desc: '消费者确认前完成落库。消费失败先退避，超过阈值后将事件转入死信队列。',
  },
  {
    id: 'ops',
    title: '任务巡检手册.docx',
    location: '本地目录 · 附录 B',
    desc: '按计划记录执行窗口与结果。延迟告警按任务分组，回放需要指定时间范围。',
  },
]
const teamPaths = ['支付系统/支付回调', '支付系统/退款处理', '平台工程/消息队列', '平台工程/任务调度']
const rows: [string, string, number, string, string, string[], number, number][] = [
  [
    'event',
    '回调幂等处理',
    0,
    '幂等 支付 回调',
    '以商户号和事件编号为唯一键。同一事件再次投递时，直接返回第一次处理的结果。',
    ['spec', 'bulletin'],
    230,
    215,
  ],
  [
    'retry',
    '回调重试策略',
    0,
    '重试 支付 回调',
    '接收端在事务提交后确认成功。超时触发重试，重放时保持事件号不变。',
    ['spec'],
    54,
    148,
  ],
  [
    'receipt',
    '通知投递记录',
    0,
    '回调 排查',
    '按业务事件号定位每一次投递和接收结果。',
    ['bulletin'],
    185,
    46,
  ],
  [
    'refund',
    '退款状态核对',
    1,
    '支付 退款',
    '通过原始交易号核对退款进度，状态不明确时等待结果查询。',
    ['bulletin'],
    199,
    420,
  ],
  [
    'refund-id',
    '重复退款排查',
    1,
    '幂等 退款 排查',
    '先核对请求流水，再核对退款单号。补发请求沿用原始业务标识。',
    ['bulletin'],
    64,
    315,
  ],
  [
    'consumer',
    '消息消费与确认',
    2,
    '幂等 消息队列',
    '写入消费日志与业务变更后再确认消息。回调与队列消费使用相同的去重约定。',
    ['git', 'bulletin'],
    452,
    212,
  ],
  [
    'backoff',
    '指数退避',
    2,
    '重试 消息队列',
    '失败后逐步拉长重试间隔，超过阈值时进入死信队列。',
    ['git'],
    383,
    63,
  ],
  [
    'dead',
    '死信队列',
    2,
    '消息队列 排查',
    '保留失败原因与原始事件，人工确认故障消除后重新投递。',
    ['git'],
    598,
    119,
  ],
  [
    'cron',
    '调度任务巡检',
    3,
    '巡检 告警',
    '按任务与时间窗口查看执行结果，延迟告警按任务分组。',
    ['ops'],
    512,
    391,
  ],
  [
    'replay',
    '失败任务回放',
    3,
    '重试 幂等 巡检',
    '限定回放时间范围，保留原始事件编号，避免产生重复业务结果。',
    ['git', 'ops'],
    337,
    350,
  ],
  [
    'alert',
    '延迟告警',
    3,
    '告警 排查',
    '检查是否有任务超出预计结束时间，再按任务合并告警。',
    ['ops'],
    634,
    302,
  ],
]
const work: Collection = {
  ...newLibrary('公司知识库', 'work'),
  topics: teamPaths.map(lastName),
  folders: ['支付系统', ...teamPaths.slice(0, 2), '平台工程', ...teamPaths.slice(2), unfiled],
  pages: rows.map(([id, name, group, tags, text, sources, x, y], i) => ({
    id,
    name,
    group,
    tags: tags.split(' '),
    text,
    sources,
    x,
    y,
    folder: teamPaths[group],
    r: i === 0 || i === 5 ? 19 : 11,
    modified: Date.now() - day * (0.2 + i),
  })),
  sources: workSources,
  pins: ['幂等', '支付', '重试', '消息队列', '告警'],
  stars: ['event', 'dead'],
  edges: [
    ['event', 'retry', '关联'],
    ['event', 'receipt', '查阅'],
    ['event', 'refund-id', '关联'],
    ['refund', 'refund-id', '核对'],
    ['event', 'consumer', '实践'],
    ['retry', 'backoff', '使用'],
    ['consumer', 'backoff', '使用'],
    ['backoff', 'dead', '关联'],
    ['consumer', 'dead', '关联'],
    ['consumer', 'replay', '关联'],
    ['event', 'replay', '依赖'],
    ['replay', 'cron', '关联'],
    ['cron', 'alert', '关联'],
    ['dead', 'alert', '关联'],
  ],
}
export const seed = [personal, work]
export function snapshot(book: Collection) {
  const used = new Set(book.pages.flatMap((p) => p.sources))
  return {
    schemaVersion: 1,
    library: { id: book.id, name: book.name },
    pages: book.pages.map((p) => ({
      id: p.id,
      name: p.name,
      text: [p.text, p.extra].filter(Boolean).join('\n\n'),
      tags: p.tags,
      category: p.folder || unfiled,
      sources: p.sources,
    })),
    sources: book.sources
      .filter((s) => used.has(s.id))
      .map((s) => ({ ...s, desc: s.desc.length > 600 ? s.desc.slice(0, 600) + '…' : s.desc })),
    edges: book.edges,
  }
}
