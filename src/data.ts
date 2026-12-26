export const groups = ['知识管理', '检索技术', '智能体', '笔记方法', '开发工具']
export const colors = ['#4985ee', '#9470df', '#36b290', '#ef9b3f', '#e6768d']
export type Source = { id: string; title: string; desc: string; location: string; url?: string }
export const library: Source[] = [
  {
    id: 'gist',
    title: 'LLM Wiki — Andrej Karpathy',
    location: 'GitHub Gist · Architecture / Operations',
    desc: 'Karpathy 将原始资料、持续更新的 Wiki 和维护规则分层。新资料会触发相关页面的修订，查询结果可以选择存回 Wiki，定期检查遗漏和矛盾。',
    url: 'https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f',
  },
  {
    id: 'study',
    title: 'Vector RAG vs. LLM Wiki',
    location: 'arXiv 2605.18490v3 · 摘要',
    desc: '在 24 篇论文和 13 个问题的实验里，Wiki 代理更善于综合多篇论文的结果，但每次查询约消耗单轮向量检索 21 倍的模型 token。人工核查没有证实 Wiki 的引用支持度更高。',
    url: 'https://arxiv.org/abs/2605.18490v3',
  },
  {
    id: 'index',
    title: '检索方案评审.md',
    location: '示例笔记 · 召回与排序',
    desc: '先用关键词找专有名词，再用语义检索补充同义表达。合并排序后只交给模型和问题最相关的几段，并且保留文档位置。',
  },
  {
    id: 'agent',
    title: 'Agent 工作流.md',
    location: '示例笔记 · 知识库工具',
    desc: '给助手限定可查阅的库和阅读预算。助手根据任务查目录、读正文、核对关键原文，最后只提交草稿。采纳时重新核对基准版本。',
  },
  {
    id: 'note',
    title: '个人笔记实践.md',
    location: '示例笔记 · 整理方式',
    desc: '我把一个可独立理解的想法写在一张卡片上，在末尾列出来源和关联。每周从收件箱挑选值得留下的素材，用主题索引把分散的卡片串起来。',
  },
  {
    id: 'tool',
    title: '本地工作区设计.md',
    location: '示例笔记 · 文件与索引',
    desc: '将 Markdown 正文和可重建的索引分开，引用记录版本、标题和段落。Git 管理修改历史，SQLite 管理文档身份、标签和同步记录，XERJ 提供检索与关系查询。',
  },
  {
    id: 'schema',
    title: '知识页维护约定.md',
    location: '示例笔记 · 页面规范',
    desc: '一页一个主问题。用稳定编号做关联，保留原始出处和版本。新资料与已有结论冲突时同时列出两份依据，交给使用者核实。',
  },
]
export type Page = {
  id: string
  name: string
  group: number
  x: number
  y: number
  r: number
  tags: string[]
  text: string
  sources: string[]
  extra?: string
  updated?: string
  folder?: string
  modified?: number
}
export type Edge = [string, string, string]
const list: Page[] = []
function node(
  group: number,
  id: string,
  name: string,
  x: number,
  y: number,
  r: number,
  tags: string,
  text: string,
  sources?: string[],
  extra?: string,
) {
  list.push({
    id,
    name,
    group,
    x,
    y,
    r,
    tags: tags.split(' '),
    text,
    sources: sources ?? [['schema'], ['index'], ['agent'], ['note'], ['tool']][group],
    extra,
  })
}
node(
  0,
  'wiki',
  'LLM Wiki',
  406,
  298,
  23,
  'LLM 知识管理 Wiki',
  '由大语言模型持续维护的个人知识库。每当加入新资料，模型会更新相关页面、补充交叉引用，并标记与已有结论的冲突。',
  ['gist', 'study'],
  '先从一份资料开始。按原文、知识页和维护规则分层，把资料放在只读区。模型读完后提出需要更新的页面，核对出处后再采纳。下一次查询可以直接阅读整理好的结论，必要时回到原文。',
)
node(
  0,
  'graph',
  '知识图谱',
  399,
  129,
  14,
  '知识管理 图谱 关系',
  '用节点表示知识页，用连线表达页面间的关系。点开一条关联应能解释两者为什么相连。',
)
node(
  0,
  'obs',
  'Obsidian',
  251,
  325,
  13,
  '双向链接 Markdown 知识管理',
  '以本地文件为中心的笔记工具，可以用来浏览模型维护的 Markdown 页面、反向链接和关系图。',
  ['gist'],
)
node(
  0,
  'link',
  '双向链接',
  303,
  219,
  9,
  '双向链接 图谱',
  '从 A 页链接到 B 页，也能从 B 页查看哪些页面提到了它。',
)
node(
  0,
  'schema',
  '维护规则',
  508,
  199,
  9,
  'Wiki 规则 版本',
  '约定模型如何命名知识页、更新目录、处理冲突和保留证据。',
  ['gist', 'schema'],
)
node(
  0,
  'evidence',
  '来源追溯',
  544,
  356,
  10,
  '引用 证据 版本',
  '为结论保留资料版本和段落位置，便于重新核实。',
)
node(
  0,
  'synth',
  '增量更新',
  391,
  439,
  11,
  'Wiki 同步 LLM',
  '新增资料时只重读相关页面，优先复核受影响的结论。',
  ['gist', 'schema'],
)
node(
  1,
  'rag',
  'RAG',
  177,
  170,
  17,
  'RAG LLM 检索',
  '先找出与问题有关的原始片段，再交给语言模型组织答案。适合需要直接核对原文的查询。',
  ['study', 'index'],
)
node(
  1,
  'vec',
  '向量检索',
  79,
  112,
  11,
  '向量 检索 语义',
  '把语义相近的文本放到相近的位置，查询时召回相似的段落。',
)
node(1, 'emb', 'Embedding', 181, 54, 8, '向量 模型', '把查询与文档转换成可比较的向量表示。')
node(
  1,
  'hybrid',
  '混合检索',
  276,
  88,
  8,
  'RAG 关键词 召回',
  '合并关键词与语义检索结果，兼顾精确术语和近义表达。',
)
node(1, 'rank', '重排序', 91, 229, 9, '排序 检索', '对初步候选做细粒度比较，把能够支持回答的片段放在前面。')
node(1, 'chunk', '文本分块', 150, 278, 7, '分块 RAG', '按标题、段落和长度拆开原文，为每一块保留原文位置。')
node(
  2,
  'agent',
  'AI Agent',
  642,
  164,
  17,
  'Agent LLM 工具调用',
  '在任务目标和授权范围内选择工具、读取资料，并提交一份带依据的修改建议。',
)
node(2, 'mem', '长期记忆', 552, 95, 11, '记忆 Agent 上下文', '把可复用的结论保存到跨会话可读取的知识页中。')
node(2, 'prompt', '提示工程', 642, 37, 8, '提示词 LLM', '说明目标、输出格式和不确定信息的处理方式。')
node(2, 'mcp', 'MCP', 742, 247, 10, 'MCP 工具调用 协议', '通过通用接口把搜索、只读查阅等能力提供给不同助手。')
node(
  2,
  'tools',
  '工具调用',
  748,
  124,
  8,
  '工具调用 Agent',
  '按任务需要选择检索或阅读工具，使用执行结果继续回答。',
)
node(2, 'ctx', '上下文工程', 614, 274, 10, '上下文 预算 Agent', '针对问题分配目录、关联页与原文的阅读预算。')
node(
  3,
  'zettel',
  '卡片笔记法',
  212,
  465,
  15,
  '笔记 知识管理 双向链接',
  '每张卡片保留一个可以独立理解的想法，再用有说明的链接串起相关想法。',
)
node(
  3,
  'para',
  'PARA',
  82,
  394,
  10,
  '笔记 组织',
  '按项目、领域、资源和归档安排资料，先考虑下一次使用它的场景。',
)
node(
  3,
  'pkm',
  '第二大脑',
  137,
  541,
  10,
  '笔记 知识管理',
  '把重要想法从临时记忆转到能检索、能复用的外部系统。',
)
node(3, 'moc', '主题索引', 284, 540, 8, '目录 笔记', '为一个主题保留入口页，链接到关键结论和待解决问题。')
node(3, 'atomic', '原子笔记', 309, 399, 8, '写作 笔记', '每篇笔记只处理一个核心想法，便于组合和引用。')
node(
  4,
  'md',
  'Markdown',
  588,
  463,
  15,
  'Markdown 写作 文件',
  '用纯文本存放知识页。标题用于定位，链接表达页面关系，元数据记录稳定编号与标签。',
  ['tool', 'gist'],
)
node(4, 'git', 'Git', 735, 404, 11, '版本 Git 历史', '为知识页保留版本变化，必要时可对照变更前后的文本。')
node(4, 'sql', 'SQLite', 685, 536, 9, '索引 存储 SQL', '在本地管理来源、文档身份、标签、授权与审核状态，支持事务和约束。')
node(
  4,
  'dsh',
  'DeepSeek Harness',
  493,
  551,
  10,
  'DSH Agent 插件',
  '本方案的宿主。面板用于浏览和审阅，Agent 通过工具读知识、提议变更。',
  ['agent', 'tool'],
)
export const relations: Edge[] = [
  ['wiki', 'rag', '对比'],
  ['wiki', 'graph', '组织方式'],
  ['wiki', 'obs', '浏览工具'],
  ['wiki', 'agent', '维护者'],
  ['wiki', 'md', '存储格式'],
  ['wiki', 'zettel', '思路相近'],
  ['wiki', 'evidence', '核对依据'],
  ['wiki', 'synth', '更新方式'],
  ['wiki', 'schema', '遵循'],
  ['rag', 'vec', '召回方式'],
  ['rag', 'hybrid', '召回方式'],
  ['rag', 'chunk', '预处理'],
  ['rag', 'rank', '优化步骤'],
  ['vec', 'emb', '依赖'],
  ['vec', 'rank', '后续步骤'],
  ['hybrid', 'vec', '组合'],
  ['emb', 'hybrid', '用于'],
  ['chunk', 'obs', '输入示例'],
  ['graph', 'hybrid', '召回路径'],
  ['graph', 'link', '结构'],
  ['link', 'obs', '支持'],
  ['obs', 'zettel', '支持'],
  ['obs', 'atomic', '支持'],
  ['link', 'zettel', '用于'],
  ['graph', 'schema', '约定'],
  ['graph', 'mem', '组织方式'],
  ['graph', 'agent', '查阅'],
  ['schema', 'agent', '约束'],
  ['mem', 'agent', '提供上下文'],
  ['prompt', 'agent', '引导'],
  ['prompt', 'mem', '写入约束'],
  ['agent', 'tools', '执行'],
  ['agent', 'ctx', '依赖'],
  ['agent', 'mcp', '工具接入'],
  ['tools', 'mcp', '协议'],
  ['mcp', 'git', '工具示例'],
  ['ctx', 'evidence', '选择依据'],
  ['evidence', 'synth', '变更追踪'],
  ['evidence', 'git', '依赖版本'],
  ['evidence', 'md', '引用定位'],
  ['synth', 'dsh', '插件功能'],
  ['synth', 'moc', '同步目录'],
  ['zettel', 'moc', '组织方式'],
  ['zettel', 'para', '可组合'],
  ['zettel', 'atomic', '基本单元'],
  ['zettel', 'pkm', '实践方法'],
  ['para', 'pkm', '组织方法'],
  ['pkm', 'moc', '导航'],
  ['para', 'obs', '目录实践'],
  ['md', 'git', '保存历史'],
  ['md', 'sql', '建立索引'],
  ['md', 'dsh', '读写'],
  ['sql', 'dsh', '本地索引'],
  ['md', 'synth', '更新内容'],
]
// The smaller nodes are real pages too. Reveal their names on focus or zoom.
const leaves: [string, string, number, number, string, string, string?][] = [
  ['graph', '实体', 358, 35, '图谱', '用唯一编号区分同名对象。', 'link'],
  ['graph', '关系类型', 452, 74, '图谱', '用有限的动词描述两个知识页的联系。', 'schema'],
  ['link', '反向引用', 222, 229, '双向链接', '从一个结论回查哪些页面引用过它。', 'rag'],
  ['link', '别名', 365, 201, '同义词', '同一概念可按不同名字查找。', 'graph'],
  ['obs', '剪藏', 163, 373, '笔记', '把选中的网页内容作为待整理的原始资料。', 'para'],
  ['evidence', '引用锚点', 630, 351, '引用', '记录标题和段落号，方便返回原文。', 'git'],
  ['synth', '内容去重', 478, 413, '同步', '相同资料不重复生成页面。', 'evidence'],
  ['synth', '变更日志', 396, 515, '版本', '按时间记录知识页的每次变化。', 'moc'],
  ['vec', '余弦相似度', 44, 180, '向量', '用方向接近程度比较两个向量。', 'rag'],
  ['emb', '语义表示', 102, 50, '语义', '将文本含义编码成可比较的表示。', 'vec'],
  ['emb', '向量维度', 242, 18, '向量', '使用同一模型的向量空间比较查询与文档。', 'hybrid'],
  ['rank', '候选集', 64, 304, '排序', '需要进一步评估的初选条目。', 'chunk'],
  ['rank', '召回率', 142, 224, '召回', '检查应找出的证据有多少进入结果。', 'chunk'],
  ['hybrid', 'BM25', 259, 142, '关键词', '根据词频、文档长度和词的稀有程度排序。', 'rag'],
  ['mem', '工作记忆', 507, 40, '记忆', '保留本轮任务尚未完成的步骤。', 'prompt'],
  ['agent', '任务规划', 570, 152, '规划', '先拆分问题，再逐步收集直接依据。', 'mem'],
  ['prompt', '示例提示', 709, 69, '提示词', '用简短示例说明期望格式。', 'tools'],
  ['tools', '工具权限', 778, 189, '授权', '按会话限制可访问的知识库。', 'agent'],
  ['mcp', '资源', 677, 295, '协议', '按地址读取可用资料。', 'ctx'],
  ['ctx', '阅读预算', 535, 280, '预算', '限制读取的页数和上下文长度。', 'schema'],
  ['para', '项目笔记', 46, 461, '项目', '保留下一步行动所需的资料。', 'zettel'],
  ['pkm', '资料收件箱', 82, 511, '收集', '集中存放尚未处理的材料。', 'para'],
  ['pkm', '每周回顾', 228, 570, '复盘', '定期整理新资料和一周内的想法。', 'zettel'],
  ['atomic', '概念卡片', 314, 461, '写作', '用自己的话解释一个概念。', 'moc'],
  ['atomic', '文献笔记', 201, 394, '阅读', '记录原文出处和阅读时的问题。', 'obs'],
  ['git', '差异对比', 780, 303, '历史', '核对新版本具体改动的段落。', 'mcp'],
  ['git', '提交历史', 754, 479, '历史', '按时间追踪文件改动。', 'sql'],
  ['sql', '全文索引', 573, 559, '索引', '通过文本关键词查找页面。', 'dsh'],
  ['md', '元数据', 492, 484, '文件', '在正文外保存结构化的页面属性。', 'synth'],
  ['md', '本地目录', 670, 461, '存储', '将原始资料和派生的 Wiki 分目录保存。', 'sql'],
]
leaves.forEach(([parent, name, x, y, tag, desc, other], i) => {
  const p = list.find((n) => n.id === parent)!
  const id = 'leaf' + i
  node(
    p.group,
    id,
    name,
    x,
    y,
    4 + (i % 3),
    [tag, p.tags[0]].filter((s, j, a) => a.indexOf(s) === j).join(' '),
    desc,
  )
  relations.push([parent, id, '相关概念'])
  if (other) relations.push([id, other, '关联'])
})
export const initialPages = list
export const aliases: Record<string, string[]> = {
  LLM: ['大语言模型', '大模型'],
  RAG: ['检索增强生成'],
  Agent: ['智能体', 'Agents'],
  Wiki: ['维基'],
  Markdown: ['md'],
  DSH: ['DeepSeek Harness'],
  图谱: ['知识图谱'],
  笔记: ['卡片笔记'],
  向量: ['Embedding'],
  双向链接: ['双链'],
}
export const otherEnd = ([a, b]: Edge, id: string) => (a === id ? b : b === id ? a : undefined)
export type Draft = {
  id: string
  name: string
  body: string
  sources: string[]
  target?: string
  group: number
  related?: string
  folder?: string
  reason: string
}
export const initialDrafts: Draft[] = [
  {
    id: 'cost',
    name: 'LLM Wiki',
    target: 'wiki',
    group: 0,
    body: '提前整理可以减少重复综合，但不保证降低每次提问的成本。24 篇论文的小样本测试中，Wiki 代理每次查询约使用单轮向量检索 21 倍的模型 token。',
    sources: ['study'],
    reason: '补充实验边界',
  },
  {
    id: 'log',
    name: '维护记录',
    group: 0,
    body: '目录按内容列出知识页，日志按时间记录入库、问答与体检。通过两份文件可以分别回答“知道什么”和“最近改了什么”。',
    sources: ['gist'],
    related: 'wiki',
    reason: '新增知识页',
  },
]

// Filter by a small vocabulary, while keeping the more specific wording on each link.
export function edgeKind(label: string) {
  if (['对比', '思路相近', '可组合', '组合'].includes(label)) return '对比与组合'
  if (/依据|核对|引用|查阅|延伸阅读/.test(label)) return '引用与查证'
  if (/依赖|约束|遵循|维护者|基本单元|结构|更新方式/.test(label)) return '依赖'
  if (/用于|工具|使用|支持|接入|实践|示例|执行|步骤|调用|读写/.test(label)) return '应用'
  return '关联'
}
