// Small offline fixtures shared by the interactive demo and the CLI examples.
function doc(id: string, name: string, source: string, text: string, tags: string[], location = '第 1 段') {
  return { id, name, source, text, tags, location, revision: 'v1', summary: '', version: 1 }
}
export const seed = [
  {
    id: 'personal',
    name: '个人知识库',
    documents: [
      doc(
        'wiki',
        'LLM Wiki',
        '读书笔记',
        '阅读一份新资料时，先保留原文和出处，再记录它与已有资料的联系。后续问答可以直接回到原文，核对引用和版本。\n\n学习笔记 · 同一个词在不同资料中可能有不同的定义，检索时可以补充项目名或时间。',
        ['知识管理'],
      ),
      doc(
        'rag',
        '向量检索实践',
        '课程讲义',
        '技术文档中同时存在术语和编号。精确编号适合关键词搜索，含义相近的描述可以使用向量检索。\n\n混合检索将两种结果合并，再依据原文核对。',
        ['检索'],
        '第 12 页',
      ),
      doc(
        'notes',
        '如何标注引用',
        '读书笔记',
        '使用指南 · 引用书籍时标注章节和页码。引用网页时记录访问日期、原始链接与小节标题。',
        ['写作', '知识管理'],
      ),
      doc(
        'index',
        'SQLite 全文检索',
        '课程讲义',
        '数据库的全文索引可以根据短语定位相关段落。重建索引前保留原文及其版本。',
        ['检索', '数据库'],
        '第 8 页',
      ),
    ],
  },
  {
    id: 'work',
    name: '项目资料',
    documents: [
      doc(
        'callback',
        '回调幂等',
        '开发手册',
        'API 接收到重复通知时，使用业务单号和事件编号作为幂等键。将流水记录与状态更新放入同一笔事务。',
        ['接口'],
        '第 3 节',
      ),
      doc(
        'meeting',
        '迭代评审记录',
        '团队周报',
        '会议纪要 · 确定下个里程碑的范围，补充异常回调的演练记录。行动项包含联调和回归测试。',
        ['迭代'],
      ),
    ],
  },
]
export function snapshot(book: (typeof seed)[number]) {
  return {
    schemaVersion: 2,
    library: { id: book.id, name: book.name },
    documents: book.documents.map(({ id, name, tags, location, revision, text }) => ({
      id,
      name,
      tags,
      location,
      revision,
      text,
    })),
  }
}
