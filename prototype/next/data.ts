export type Passage = { location: string; text: string }
export type Doc = {
  id: string
  title: string
  source: string
  refs: Passage[]
  error?: string
  conflict?: string
  suggested?: string
}
export type Page = {
  id: string
  title: string
  body: string
  quote: Passage
  status: 'review' | 'live' | 'rejected'
  batch: string
  note?: string
}
export type Mode = 'raw' | 'review' | 'auto'
export const strategies: { id: Mode; name: string; detail: string }[] = [
  { id: 'raw', name: '只收录原文', detail: '索引完成就能查找和引用。想沉淀为知识页时，随时手动整理。' },
  { id: 'review', name: '整理后审核', detail: '新增和变更的资料自动生成带引文的草稿，你确认后发布。' },
  {
    id: 'auto',
    name: '自动发布',
    detail: '通过证据和版本检查的内容直接发布。冲突、缺少依据或人工修改转入审核。',
  },
]
export const sample: Doc[] = [
  {
    id: 'c',
    title: '现代 C++ 实践.pdf',
    source: '学习笔记',
    suggested: 'C++ 智能指针的选择',
    refs: [
      {
        location: '第 1 页',
        text: '本手册选取资源生命周期、并发与测试几个主题，介绍现代 C++ 在工程中的应用。',
      },
      {
        location: '第 28 页',
        text: '资源管理应当与对象的生命周期绑定。将资源的释放放在析构函数中，可以在提前返回或发生异常时保持行为一致。',
      },
      {
        location: '第 86 页',
        text: '智能指针如何选取取决于所有权。优先使用 unique_ptr 表达独占所有权。多个对象需要共享生命周期时才使用 shared_ptr。仅观察对象或需要打破循环引用时，使用 weak_ptr。',
      },
    ],
  },
  {
    id: 'release',
    title: '灰度发布流程.docx',
    source: '团队文档',
    suggested: '灰度发布的放量条件',
    refs: [
      { location: '第 2 段', text: '灰度发布先覆盖内部用户，再逐步扩大流量，期间持续记录核心指标。' },
      {
        location: '第 8 段',
        text: '每批灰度发布后至少观察 20 分钟。只有错误率低于 0.5% 且延迟稳定时才能继续放量，否则暂停并回滚。',
      },
    ],
  },
  {
    id: 'cpp',
    title: 'C++ 代码评审清单.md',
    source: '学习笔记',
    suggested: '评审中的对象生命周期',
    refs: [
      {
        location: '第 22–25 行',
        text: '评审 shared_ptr 的使用时，要明确哪个组件拥有对象。检查回调是否意外延长生命周期，尤其注意循环引用。',
      },
    ],
  },
  {
    id: 'cache',
    title: '缓存设计与一致性.pdf',
    source: '学习笔记',
    suggested: '更新缓存的顺序',
    refs: [
      {
        location: '第 17 页',
        text: '写入时先更新数据库，再使缓存失效。删除失败时写入重试队列，并监测缓存与数据库的差异。',
      },
    ],
  },
  {
    id: 'v1',
    title: '旧版发布检查表.md',
    source: '团队文档',
    suggested: '旧项目的灰度间隔',
    conflict: '与《灰度发布流程.docx》第 8 段的 20 分钟不同。请核对生效时间和适用项目。',
    refs: [
      {
        location: '第 12 行',
        text: '旧项目每批灰度发布后观察 10 分钟，确认主要指标稳定后继续。此规则的适用范围待核实。',
      },
    ],
  },
  {
    id: 'scan',
    title: '课程手记扫描件.pdf',
    source: '学习笔记',
    error: '未提取到文字。请检查文件能否复制文字，换用带文字层的版本后重新提取。',
    refs: [],
  },
  {
    id: 'debug',
    title: '线上故障复盘.md',
    source: '团队文档',
    suggested: '失败后的回滚演练',
    refs: [
      {
        location: '第 9–11 行',
        text: '流量切换后连接数出现峰值。团队决定将连接池预热和回滚演练纳入每次灰度发布的检查清单。',
      },
    ],
  },
]
export const extra: Doc = {
  id: 'demo',
  title: '接口重试约定.pdf',
  source: '手动添加',
  suggested: '接口重试次数与间隔',
  refs: [
    { location: '第 1 页', text: '本约定用于定时同步任务和远程调用。当任务失败时，先判断是否已完成写入。' },
    {
      location: '第 42 页',
      text: '接口超时最多重试 3 次，分别等待 2 秒、4 秒和 8 秒。写操作必须携带同一个幂等键，避免重复写入。',
    },
  ],
}
export function split(text: string): Passage[] {
  const out: Passage[] = []
  text.split(/\r?\n/).forEach((line, i) => {
    for (let j = 0; j < line.length; j += 900) {
      const piece = line.slice(j, j + 900).trim()
      if (piece)
        out.push({
          location: '第 ' + (i + 1) + ' 行' + (line.length > 900 ? ' · 第 ' + (1 + j / 900) + ' 段' : ''),
          text: piece,
        })
    }
  })
  return out
}
export function topic(d: Doc) {
  return d.suggested || d.title.replace(/\.[^.]+$/, '')
}
export function from(d: Doc, mode: Mode, batch: string, chosen?: Passage): Page {
  const quote = chosen || d.refs[d.refs.length - 1]
  return {
    id: d.id,
    title: topic(d),
    body: quote.text.slice(0, 360),
    quote: { ...quote, text: quote.text.slice(0, 360) },
    status: mode === 'auto' && !d.conflict ? 'live' : 'review',
    batch,
    note: d.conflict,
  }
}
export function findHits(query: string, docs: Doc[], pages: Page[]) {
  const q = query
    .trim()
    .toLowerCase()
    .replace(/[？?。，、！!]+$/g, '')
  const fragments = q.match(/[a-z0-9_+.]+|[\u4e00-\u9fff]+/gu) || []
  const terms = new Set<string>()
  for (const part of fragments) {
    if (/^[a-z0-9]/.test(part)) terms.add(part)
    else for (let i = 1; i < part.length; i++) terms.add(part.slice(i - 1, i + 1))
  }
  for (const t of ['什么', '如何', '怎么', '文件', '根据', '是否', '哪些', '文档', '可以', '一下', '请问'])
    terms.delete(t)
  const rows = docs.flatMap((doc) => {
    const page = pages.find((p) => p.id === doc.id && p.status === 'live')
    return [
      ...doc.refs.map((ref) => ({ doc, ref, page: undefined as Page | undefined })),
      ...(page ? [{ doc, ref: { location: '知识页', text: page.body }, page }] : []),
    ]
  })
  return rows
    .map((hit) => {
      const v = hit.ref.text.toLowerCase()
      let score = v.includes(q) ? 100 : 0
      for (const t of terms) if (v.includes(t)) score += t.length
      return { ...hit, score }
    })
    .filter((h) => q && h.score > 0)
    .sort((a, b) => b.score - a.score || Number(!!b.page) - Number(!!a.page))
    .slice(0, 5)
}
