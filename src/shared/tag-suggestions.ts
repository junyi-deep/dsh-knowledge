// These are suggestions, never an automatic change to a user's tag assignments
// (a grant may use a tag to select which documents an external reader can see).
const rules: [string, RegExp][] = [
  ['会议纪要', /会议纪要|会议记录|参会人|会议议程|meeting minutes|meeting notes/i],
  ['项目管理', /项目管理|里程碑|项目计划|项目进度|甘特图|项目复盘|milestone/i],
  ['产品需求', /产品需求|需求文档|用户故事|功能需求|\bPRD\b/i],
  ['技术文档', /技术文档|接口文档|技术方案|系统架构|数据库|\b(?:API|SDK|schema)\b/i],
  ['使用指南', /操作手册|使用指南|用户手册|教程|快速开始|getting started|how to/i],
  ['常见问题', /常见问题|故障排查|疑难解答|\bFAQ\b|troubleshoot/i],
  ['研究报告', /研究报告|调研报告|文献综述|实验结果|参考文献|research paper/i],
  ['学习笔记', /学习笔记|读书笔记|课堂笔记|知识点|学习记录|课程笔记/],
  ['规章制度', /规章制度|管理制度|员工手册|规章条例|管理办法|审批流程/],
  ['财务', /财务|发票|报销|会计|应收账款|财报|预算|invoice/i],
  ['合同', /合同|甲方|乙方|违约责任|签约日期/],
  ['待办', /待办|行动项|待处理|\bTODO\b|action items/i],
]
export const presets = rules.map(([label]) => label)
export const normalized = (text: string) => text.trim().normalize('NFKC').toLowerCase()
const tokens = new Intl.Segmenter('zh', { granularity: 'word' })
const ignored = new Set(
  '一个 一份 版本 最后 最新 资料 内容 文档 文件 新建 标题 示例 内容 说明 手动 录入 导入 相关 问题 进行 方式 下面 需要 可以 使用 以下 通过 没有 这些 我们 其他 根据 以及 关于 工作 情况 包括 分别 以上 chapter the and this that for with are from pdf doc docx xls xlsx png jpg jpeg markdown html http https www com txt md csv'.split(
    ' ',
  ),
)

export function suggest(title: string, body: string, labels: string[], dictionary: Map<string, string>) {
  const available = new Set(labels.map(normalized))
  const score = new Map<string, { label: string; weight: number }>()
  function add(word: string, weight: number) {
    const key = normalized(word)
    if (key.length < 2 || key.length > 32 || ignored.has(key) || !/\p{L}/u.test(key) || /^\d/.test(key))
      return
    const label = dictionary.get(key) ?? word.trim()
    if (available.has(normalized(label))) return
    const old = score.get(normalized(label))
    if (!old || old.weight < weight) score.set(normalized(label), { label, weight })
  }
  const sample = (title + '\n' + body).replace(
    /https?:\/\/\S+|[\w.+-]+@[\w.-]+|(?:token|password|secret|api[-_ ]?key|密码|密钥|口令)\s*[:=：]\s*\S+/gi,
    ' ',
  )
  for (const [label, pattern] of rules) if (pattern.test(sample)) add(label, 100)
  for (const match of sample.matchAll(/(?:^|\s)#([\p{L}][\p{L}\p{N}_-]{1,31})/gu)) add(match[1], 95)
  const counts = new Map<string, number>()
  for (const { segment, isWordLike } of tokens.segment(sample)) {
    if (!isWordLike || segment.length < 2 || segment.length > 24 || segment.includes('_')) continue
    const key = normalized(segment)
    const count = (counts.get(key) ?? 0) + 1
    counts.set(key, count)
    const inTitle = title.includes(segment)
    if (inTitle || count >= 2 || dictionary.has(key))
      add(segment, (dictionary.has(key) ? 60 : 0) + (inTitle ? 30 : 0) + Math.min(count, 12))
  }
  return [...score.values()]
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 6)
    .map((x) => x.label)
}
