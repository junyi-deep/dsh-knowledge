import { useState, useMemo, useEffect, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { MotionConfig } from 'motion/react'
import {
  Layers,
  Network,
  Search,
  Files,
  BookOpen,
  Inbox,
  ListFilter,
  Clock3,
  Layers3,
  Plug,
  Database,
  Building2,
  List,
  BookmarkPlus,
  PencilLine,
  ArrowLeft,
  Plus,
  PanelLeft,
  ChevronDown,
  ArrowUp,
  Check,
  ChevronRight,
  Hash,
  SlidersHorizontal,
  Moon,
  Sun,
  Star,
  X,
  ArrowUpRight,
  FileText,
  ExternalLink,
  Tags,
  CircleHelp,
  Settings,
} from 'lucide-react'
import { ensureTips } from './tooltip.js'
import Graph from './Graph'
import { colors, edgeKind, type Page, type Source, type Draft, type Edge } from './data'
import { Btn, Menu, Modal, Input, useNarrow } from './ui'
import { Details, SourceRow } from './Details'
import {
  TagPicker,
  Finder,
  Review,
  Importer,
  toggle,
  empty,
  type Filter,
  filterPages,
  matches,
} from './Explore'

import {
  age,
  inFolder,
  lastName,
  newLibrary,
  parent,
  pathText,
  seed,
  unfiled,
  type Collection,
  type Rule,
} from './catalog'
import {
  FolderTree as Directory,
  NameEditor,
  FileEditor,
  RuleEditor,
  ruleText,
  resolveRule,
} from './Organize'
import Access, { type Grant } from './Access'
import Sources from './Sources'

const names = {
  graph: '知识图谱',
  pages: '全部知识',
  sources: '原始资料',
  drafts: '待审核',
  connectors: '知识源',
  access: 'Agent 接入',
}
type View = keyof typeof names
type Popup =
  | 'alltags'
  | 'newLibrary'
  | 'newFolder'
  | 'file'
  | 'rule'
  | 'tags'
  | 'search'
  | 'read'
  | 'add'
  | 'review'
  | 'answer'
  | 'about'
  | null
type Answer = { question: string; text: string; refs: string[]; page?: Page }

function App() {
  const small = useNarrow(760),
    overlay = useNarrow(1090)
  const [view, toView] = useState<View>('graph'),
    [rail, setRail] = useState(!small),
    [show, setShow] = useState(!overlay),
    [full, focus] = useState(false),
    [dark, theme] = useState(false)
  const [books, setBooks] = useState(seed),
    [bookId, switchBook] = useState(seed[0].id)
  const book = books.find((b) => b.id === bookId)!
  const { pages, edges, sources, drafts, pins, stars: favorites, topics: groups } = book
  function patch(update: Partial<Collection>) {
    setBooks((items) => items.map((b) => (b.id === bookId ? { ...b, ...update } : b)))
  }
  const [grants, grant] = useState<Grant>({}),
    [session, setSession] = useState(0),
    [client, setClient] = useState(0)
  const [id, select] = useState('wiki')
  const [folder, chooseFolder] = useState(''),
    [expanded, expand] = useState<string[]>(['人工智能'])
  const [ruleId, pickRule] = useState(''),
    [editing, editRule] = useState<Rule>()
  const rule = book.rules.find((r) => r.id === ruleId)
  const sample =
    bookId === 'personal'
      ? 'LLM Wiki 和 RAG 怎么选？'
      : bookId === 'work'
        ? '回调幂等处理'
        : pages[0]?.name || '查找知识页'
  const [group, setGroup] = useState(-1),
    [filter, setFilter] = useState<Filter>(empty),
    [mode, local] = useState(false)
  const [hidden, fold] = useState<string[]>([]),
    [modal, open] = useState<Popup>(null),
    [source, inspect] = useState<Source>(),
    [review, setDraft] = useState<Draft>()
  const [query, type] = useState(''),
    [context, limit] = useState(false),
    [answer, reply] = useState<Answer>()
  const [notice, notify] = useState(''),
    [term, search] = useState('')
  const [rev, remember] = useState<{ pages: Page[]; edges: Edge[]; draft: Draft } | null>(null)
  const inBrowse = view === 'graph' || view === 'pages'
  const inGroup = useMemo(
    () =>
      (rule ? resolveRule(book, rule) : pages).filter(
        (p) => inFolder(p, folder) && (group < 0 || p.group === group),
      ),
    [book, rule, pages, group, folder],
  )
  const filtered = useMemo(() => filterPages(inGroup, edges, filter), [inGroup, filter, edges])
  const visible = useMemo(
    () => (term ? filtered.filter((p) => matches(p, term)) : filtered),
    [term, filtered],
  )
  const shownEdges = useMemo(() => {
    const ids = new Set(visible.map((p) => p.id))
    return edges.filter(
      ([a, b, e]) => ids.has(a) && ids.has(b) && (!filter.edge || edgeKind(e) === filter.edge),
    )
  }, [visible, edges, filter])
  const active = visible.find((p) => p.id === id) || visible[0]
  const filters = [...filter.tags, filter.edge].filter(Boolean)
  const detail = inBrowse && show && active && !full
  const close = () => open(null)
  const isDrawer = rail && small
  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => notify(''), 3500)
    return () => clearTimeout(t)
  }, [notice])
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  }, [dark])
  useEffect(() => {
    setRail(!small)
  }, [small])
  useEffect(() => {
    setShow(!overlay)
  }, [overlay])
  useEffect(() => {
    function keyboard(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        if (!source && !modal) popup('search')
      }
      if (e.key === 'Escape' && !modal && !source && !document.querySelector('[role=menu],[role=dialog]')) {
        if (full) focus(false)
        else if (isDrawer) setRail(false)
        else if (overlay) setShow(false)
      }
    }
    document.addEventListener('keydown', keyboard)
    return () => document.removeEventListener('keydown', keyboard)
  })
  function dismissDrawer() {
    if (small) setRail(false)
  }
  function popup(x: Popup) {
    dismissDrawer()
    if (overlay) setShow(false)
    open(x)
  }
  function clear() {
    chooseFolder('')
    pickRule('')
    limit(false)
    setGroup(-1)
    setFilter(empty)
    local(false)
    search('')
  }
  function navigate(v: View) {
    clear()
    toView(v)
    type('')
    focus(false)
    close()
    dismissDrawer()
    setShow(!overlay)
  }
  function go(p: Page, reset = false) {
    if (full) focus(false)
    if (reset || !visible.includes(p) || !inBrowse) {
      clear()
      toView('graph')
    }
    select(p.id)
    close()
    dismissDrawer()
    setShow(true)
  }
  function switchTo(b: Collection, target?: Page) {
    if (b === book && !target) {
      dismissDrawer()
      return
    }
    switchBook(b.id)
    select(target?.id || b.pages[0]?.id || '')
    expand(b.folders.slice(0, 1))
    fold([])
    remember(null)
    notify('')
    setDraft(undefined)
    inspect(undefined)
    reply(undefined)
    navigate(
      target
        ? 'pages'
        : view === 'access' || view === 'connectors'
          ? view
          : b.pages.length && view === 'graph'
            ? 'graph'
            : 'pages',
    )
    if (target) setShow(true)
  }
  function choose(path: string) {
    navigate('pages')
    chooseFolder(path)
    if (book.folders.some((f) => parent(f) === path) && !expanded.includes(path)) expand([...expanded, path])
  }
  function collection(r: Rule) {
    navigate('pages')
    pickRule(r.id)
  }
  function edit(r?: Rule) {
    editRule(
      r || {
        id: '',
        name: '',
        kind: rule?.kind || 'any',
        term: term || rule?.term || '',
        folder: folder || rule?.folder || '',
        topic: group >= 0 ? group : (rule?.topic ?? -1),
        filter: filters.length ? filter : rule?.filter || empty,
      },
    )
    popup('rule')
  }
  function scope(n: number) {
    setGroup(n)
    local(false)
    setShow(!overlay)
  }
  function byTag(t: string) {
    if (!inBrowse) navigate('pages')
    setFilter({ ...(inBrowse ? filter : empty), tags: toggle(inBrowse ? filter.tags : [], t) })
    local(false)
    close()
    dismissDrawer()
    setShow(!overlay)
  }
  function groupTitle(name: string, action?: ReactNode) {
    return (
      <div className="section-title">
        <Btn
          tip={(hidden.includes(name) ? '展开' : '收起') + name}
          aria-expanded={!hidden.includes(name)}
          onClick={() => fold(toggle(hidden, name))}
        >
          {name}
          <ChevronDown />
        </Btn>
        {action}
      </div>
    )
  }
  function startReview(d: Draft) {
    setDraft(d)
    popup('review')
  }
  function saveDraft(d: Draft) {
    patch({ drafts: drafts.map((item) => (item.id === d.id ? d : item)) })
    close()
    notify('草稿已保留在待审核列表')
  }
  function accept(d: Draft) {
    remember({ pages, edges, draft: d })
    let result: Page
    if (d.target) {
      const old = pages.find((p) => p.id === d.target)!
      result = {
        ...old,
        text: old.text + '\n' + d.body,
        sources: [...new Set([...old.sources, ...d.sources])],
        modified: Date.now(),
      }
      patch({ pages: pages.map((p) => (p.id === result.id ? result : p)) })
    } else {
      const i = pages.length - (seed.find((b) => b.id === bookId)?.pages.length || 0)
      result = {
        id: d.id,
        name: d.name,
        text: d.body,
        group: d.group,
        x: 409 + ((i % 3) - 1) * 85 + Math.sin(i) * 33,
        y: 370 + Math.cos(i * 4) * 62,
        r: 10,
        folder: d.folder || unfiled,
        tags: [d.reason === '保存问答' ? '问答' : '摘录'],
        sources: d.sources,
        modified: Date.now(),
      }
      patch({ pages: [result, ...pages] })
      if (d.related) patch({ edges: [...edges, [result.id, d.related, '延伸阅读']] })
    }
    patch({ drafts: drafts.filter((item) => item.id !== d.id) })
    navigate('graph')
    select(result.id)
    setShow(true)
    notify('知识页已更新')
  }
  function undo() {
    if (!rev) return
    patch({ pages: rev.pages, edges: rev.edges, drafts: [rev.draft, ...drafts] })
    remember(null)
    navigate('drafts')
    notify('已撤销，草稿已恢复')
  }
  function ask() {
    const question = query.trim() || sample
    const pool = context && active ? [active] : inBrowse ? visible : pages
    const wiki = pool.find((p) => p.id === 'wiki')
    const match = pool
      .filter((p) => question.toLowerCase().includes(p.name.toLowerCase()))
      .sort((a, b) => b.name.length - a.name.length)[0]
    const hit = match || pool.find((p) => matches(p, question)) || (context ? active : undefined)
    if (
      wiki &&
      /(wiki|rag|检索|成本|费用|省钱)/i.test(question) &&
      /(对比|和|选|比|区别|成本|费用|省钱|比较|关系|\bvs\b)/i.test(question) &&
      (pool.some((p) => p.id === 'rag') || wiki.sources.includes('study'))
    ) {
      reply({
        question,
        page: wiki,
        text: '要查一句原话或一个数字，先用 RAG 找原始段落。要反复比较多份材料，可以用 LLM Wiki 保存已有综合，再回原文核实关键结论。\n\n成本取决于检索路径。一项只有 24 篇论文的实验发现，Wiki 代理跨文献综合得分更好，但单次查询消耗约 21 倍的模型 token。',
        refs: ['gist', 'study'],
      })
    } else
      reply({
        question,
        page: hit,
        text: hit
          ? '「' + hit.name + '」的相关摘录\n\n' + hit.text
          : '当前范围内没有匹配的知识页。可以输入知识页名称再次查找。',
        refs: hit?.sources || [],
      })
    popup('answer')
  }
  const libraryMenu = (
    <Menu
      tip={'切换知识库 · ' + book.name}
      className="library-switch"
      items={[
        ...books.map((b) => ({
          label: b.name,
          icon: b.id === 'work' ? <Building2 /> : <Layers />,
          selected: b === book,
          action: () => switchTo(b),
        })),
        { label: '新建知识库', icon: <Plus />, action: () => popup('newLibrary') },
      ]}
    >
      {book.id === 'work' ? <Building2 className="mark" /> : <Layers className="mark" />}
      <strong>{book.name}</strong>
      <ChevronDown />
    </Menu>
  )
  const side = (
    <div className="rail">
      <div className="brand">
        {libraryMenu}
        <Btn className="icon ml-auto" tip="收起侧栏" onClick={() => setRail(false)}>
          <PanelLeft />
        </Btn>
      </div>
      <nav className="scroll" aria-label="知识导航">
        <Btn className="nav" tip="搜索知识、标签与资料 (⌘ K)" onClick={() => popup('search')}>
          <Search />
          搜索知识<kbd>⌘ K</kbd>
        </Btn>
        {(
          [
            ['pages', BookOpen],
            ['graph', Network],
            ['drafts', Inbox],
          ] as const
        ).map(([key, Icon]) => (
          <Btn
            key={key}
            tip={'查看' + names[key]}
            aria-current={view === key && !folder && !rule ? 'page' : undefined}
            className="nav"
            onClick={() => navigate(key)}
          >
            <Icon />
            {names[key]}
            {key === 'pages' && <small>{pages.length}</small>}
            {key === 'drafts' && drafts.length > 0 && <small className="badge">{drafts.length}</small>}
          </Btn>
        ))}
        {groupTitle(
          '分类目录',
          <Btn tip="新建分类目录" className="icon" onClick={() => popup('newFolder')}>
            <Plus />
          </Btn>,
        )}
        {!hidden.includes('分类目录') && (
          <Directory
            {...{ book, folder, choose, expanded }}
            expand={(path) => expand(toggle(expanded, path))}
          />
        )}
        {groupTitle(
          '智能集合',
          <Btn tip="新建智能集合" className="icon" onClick={() => edit()}>
            <Plus />
          </Btn>,
        )}
        {!hidden.includes('智能集合') &&
          book.rules.map((r) => {
            const Icon =
              r.kind === 'stars'
                ? Star
                : r.kind === 'recent'
                  ? Clock3
                  : r.kind === 'multiple'
                    ? Layers3
                    : ListFilter
            return (
              <Btn
                key={r.id}
                className="nav rule-nav"
                tip={'查看智能集合 ' + r.name}
                aria-current={r === rule ? 'page' : undefined}
                onClick={() => collection(r)}
              >
                <Icon />
                <span>{r.name}</span>
                <small>{resolveRule(book, r).length}</small>
              </Btn>
            )
          })}
        {groupTitle(
          '常用标签',
          <Btn tip="管理常用标签与筛选条件" className="icon" onClick={() => popup('alltags')}>
            <SlidersHorizontal />
          </Btn>,
        )}
        {!hidden.includes('常用标签') && (
          <>
            <div className="pin-tags">
              {pins.slice(0, 5).map((t) => (
                <Btn
                  className="pin-tag"
                  key={t}
                  tip={(filter.tags.includes(t) ? '移除筛选 ' : '按标签筛选 ') + t}
                  aria-pressed={filter.tags.includes(t)}
                  onClick={() => byTag(t)}
                >
                  <Hash />
                  <span>{t}</span>
                </Btn>
              ))}
            </div>
            <Btn className="nav alltags" tip="搜索全部标签，组合筛选" onClick={() => popup('alltags')}>
              <Tags />
              全部标签<small>{new Set(pages.flatMap((p) => p.tags)).size}</small>
            </Btn>
          </>
        )}
      </nav>
      <div className="rail-bottom">
        <Btn
          className="nav"
          tip="管理知识源与同步"
          aria-current={view === 'connectors' || view === 'sources' ? 'page' : undefined}
          onClick={() => navigate('connectors')}
        >
          <Database />
          知识源
        </Btn>
        <div className="flex items-center">
          <Btn
            className="nav"
            tip="管理 Agent 接入"
            aria-current={view === 'access' ? 'page' : undefined}
            onClick={() => navigate('access')}
          >
            <Plug />
            Agent 接入
          </Btn>
          <Menu
            tip="工作区设置"
            className="icon"
            align="end"
            items={[
              {
                label: dark ? '切换到浅色' : '切换到深色',
                icon: dark ? <Sun /> : <Moon />,
                action: () => theme(!dark),
              },
              { label: '原始资料', icon: <Files />, action: () => navigate('sources') },
              { label: '管理常用标签', icon: <Tags />, action: () => popup('alltags') },
              { label: '关于知识库原型', icon: <CircleHelp />, action: () => popup('about') },
            ]}
          >
            <Settings />
          </Menu>
        </div>
      </div>
    </div>
  )
  const details = active && (
    <Details
      organize={() => popup('file')}
      page={active}
      pages={pages}
      sources={sources}
      edges={edges}
      go={go}
      openSource={inspect}
      tags={(t) => {
        navigate('graph')
        setFilter({ ...empty, tags: [t] })
      }}
      close={() => setShow(false)}
      read={() => popup('read')}
      starred={favorites.includes(active.id)}
      star={() => {
        patch({ stars: toggle(favorites, active.id) })
        notify(favorites.includes(active.id) ? '已取消收藏' : '已加入我的收藏')
      }}
    />
  )
  const showList = () => {
    if (view === 'connectors')
      return (
        <Sources
          libraryId={book.id}
          libraryName={book.name}
          notify={notify}
          onFiles={() => navigate('sources')}
        />
      )
    if (view === 'access')
      return (
        <Access
          key={book.id}
          {...{ book, books, grants, grant, session, setSession, notify, client, setClient }}
          go={(lib, p) =>
            switchTo(
              books.find((b) => b.id === lib)!,
              p,
            )
          }
        />
      )
    if (view === 'drafts')
      return (
        <div className="list scroll">
          <h2>待审核的变更</h2>
          <p className="hint">核对原始资料，采纳后会更新知识页和图谱。</p>
          {drafts.map((d) => (
            <Btn className="list-entry" key={d.id} tip={'审核变更 ' + d.name} onClick={() => startReview(d)}>
              <FileText />
              <span>
                <b>{d.name}</b>
                <small>
                  {d.reason} · {pathText(d.folder || unfiled)}
                </small>
              </span>
              <ChevronRight className="ml-auto" />
            </Btn>
          ))}
          {!drafts.length && <p className="noresult">已审核全部变更</p>}
        </div>
      )
    const files = sources.filter((s) => (s.title + s.desc).toLowerCase().includes(term.trim().toLowerCase()))
    return (
      <div className="list scroll" key={folder + ruleId + view}>
        {rule && (
          <div className="rule-info">
            <ListFilter />
            <span>{ruleText(book, rule)}</span>
            <Btn tip="编辑智能集合规则" onClick={() => edit(rule)}>
              <PencilLine />
              编辑规则
            </Btn>
          </div>
        )}
        <div className="flex gap-2 items-center list-search">
          <div className="search-box grow">
            <Search />
            <Input
              placeholder={
                view === 'sources'
                  ? '在原始资料中查找'
                  : folder
                    ? '在此目录及子目录中查找'
                    : rule
                      ? '在集合中查找'
                      : '在知识页中查找'
              }
              aria-label="查找当前列表"
              value={term}
              onChange={(e) => search(e.target.value)}
            />
          </div>
          {inBrowse && (
            <Btn className="filter-btn float" tip="按标签和关系筛选" onClick={() => popup('tags')}>
              <SlidersHorizontal />
              筛选
            </Btn>
          )}
        </div>
        {inBrowse && visible.length > 0 && (
          <div className="page-columns">
            <span>知识页</span>
            <span>分类</span>
            <span>更新</span>
          </div>
        )}
        {view === 'sources'
          ? files.map((s) => (
              <Btn className="list-entry" key={s.id} tip={'查看来源 ' + s.title} onClick={() => inspect(s)}>
                <Files />
                <span>
                  <b>{s.title}</b>
                  <small>{s.location}</small>
                </span>
                <ChevronRight className="ml-auto" />
              </Btn>
            ))
          : visible.map((p) => (
              <Btn
                className="list-entry page-entry"
                key={p.id}
                aria-pressed={active === p && show}
                tip={'查看知识页 ' + p.name}
                onClick={() => go(p)}
              >
                <i className="key-dot" style={{ background: colors[p.group] }} />
                <span>
                  <b>
                    {p.name}
                    {favorites.includes(p.id) && <Star className="star" />}
                  </b>
                  <small>{p.text}</small>
                </span>
                <small className="page-cat">{lastName(p.folder || unfiled)}</small>
                <small className="page-date">{age(p)}</small>
              </Btn>
            ))}
        {!(view === 'sources' ? files : visible).length && (
          <p className="noresult">
            {term || filters.length || group >= 0 ? (
              <>
                <span>暂无匹配内容</span>
                <Btn
                  tip="清空筛选和搜索"
                  onClick={() => {
                    search('')
                    setGroup(-1)
                    setFilter(empty)
                  }}
                >
                  清空条件
                </Btn>
              </>
            ) : rule ? (
              '暂无符合规则的知识页'
            ) : view === 'sources' ? (
              '还没有原始资料'
            ) : (
              <>
                <span>这里还没有知识页</span>
                <Btn tip="向此处添加资料" onClick={() => popup('add')}>
                  添加资料
                </Btn>
              </>
            )}
          </p>
        )}
      </div>
    )
  }
  return (
    <div className="app">
      {!full &&
        rail &&
        (!small ? (
          <aside>{side}</aside>
        ) : (
          <Modal title="知识导航" className="sidebar-modal" close={() => setRail(false)}>
            {side}
          </Modal>
        ))}
      <main>
        {!full && (
          <header>
            {(!rail || small) && (
              <Btn className="icon" tip="展开侧栏" onClick={() => setRail(true)}>
                <PanelLeft />
              </Btn>
            )}
            {view === 'sources' && (
              <Btn className="icon" tip="返回知识源" onClick={() => navigate('connectors')}>
                <ArrowLeft />
              </Btn>
            )}
            {(!rail || small) && (
              <>
                {libraryMenu}
                <span className="divider" />
              </>
            )}
            {folder && parent(folder) && (
              <>
                <Btn
                  className="parent-dir"
                  tip={'返回分类 ' + pathText(parent(folder))}
                  onClick={() => choose(parent(folder))}
                >
                  {pathText(parent(folder))}
                </Btn>
                <ChevronRight className="crumb-arrow" />
              </>
            )}
            <h1>{folder ? lastName(folder) : rule ? rule.name : names[view]}</h1>
            {inBrowse && <span className="scope-count">{visible.length} 页</span>}
            {inBrowse && (folder || rule || filters.length > 0 || term || group >= 0) && (
              <Btn
                className="icon save-filter"
                tip={rule ? '编辑智能集合规则与名称' : '将当前筛选保存为智能集合'}
                onClick={() => edit(rule)}
              >
                {rule ? <PencilLine /> : <BookmarkPlus />}
              </Btn>
            )}
            <div className="actions">
              {inBrowse && (
                <Btn
                  className="switch-view"
                  tip={view === 'graph' ? '用列表查看当前范围' : '用图谱查看当前范围'}
                  onClick={() => {
                    toView(view === 'graph' ? 'pages' : 'graph')
                    setShow(!overlay)
                  }}
                >
                  {view === 'graph' ? <List /> : <Network />}
                  <span>{view === 'graph' ? '列表' : '图谱'}</span>
                </Btn>
              )}
              <Btn
                className="icon scheme"
                tip={dark ? '使用浅色外观' : '使用深色外观'}
                onClick={() => theme(!dark)}
              >
                {dark ? <Sun /> : <Moon />}
              </Btn>
              {view !== 'access' && view !== 'connectors' && (
                <Btn className="primary add" tip="添加文件或粘贴资料" onClick={() => popup('add')}>
                  <Plus />
                  <span>添加资料</span>
                </Btn>
              )}
            </div>
          </header>
        )}
        <div className="workspace">
          <div className="stage">
            {inBrowse && (!!filters.length || group >= 0 || (!!term && view === 'graph')) && (
              <div className="applied">
                {group >= 0 && (
                  <Btn className="chip" tip="移除图谱主题条件" onClick={() => scope(-1)}>
                    {groups[group]}
                    <X />
                  </Btn>
                )}
                {term && view === 'graph' && (
                  <Btn className="chip" tip="移除关键词" onClick={() => search('')}>
                    {term}
                    <X />
                  </Btn>
                )}
                {filters.map((t, i) => (
                  <Btn
                    key={i}
                    className="chip"
                    tip={'移除条件 ' + t}
                    onClick={() =>
                      setFilter({
                        ...filter,
                        ...(i < filter.tags.length ? { tags: toggle(filter.tags, t) } : { edge: '' }),
                      })
                    }
                  >
                    {t}
                    <X />
                  </Btn>
                ))}
                <Btn
                  className="more-link"
                  tip="清除筛选"
                  onClick={() => {
                    setFilter(empty)
                    scope(-1)
                    search('')
                  }}
                >
                  清除筛选
                </Btn>
              </div>
            )}
            {view === 'graph' ? (
              <Graph
                pages={visible}
                edges={shownEdges}
                active={active}
                select={(p) => {
                  if (full) {
                    select(p.id)
                    open('read')
                  } else go(p)
                }}
                filter={() => popup('tags')}
                filtered={!!filters.length}
                reset={clear}
                full={full}
                toggleFull={() => focus(!full)}
                local={mode}
                mode={local}
                groups={groups}
                group={group}
                scope={scope}
              />
            ) : (
              showList()
            )}
            {!full && inBrowse && (
              <div className="composer-area">
                <div className="composer">
                  <Btn className="icon" tip="添加资料作为知识来源" onClick={() => popup('add')}>
                    <Plus />
                  </Btn>
                  <Input
                    aria-label="向知识库提问"
                    value={query}
                    placeholder="向知识库提问…"
                    onChange={(e) => type(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) ask()
                    }}
                  />
                  <Menu
                    className="ask-scope"
                    align="end"
                    tip="选择问答范围"
                    items={[
                      { label: '当前范围', action: () => limit(false), selected: !context },
                      ...(active
                        ? [{ label: '仅当前页面', action: () => limit(true), selected: context }]
                        : []),
                      {
                        label: '试问 ' + sample,
                        action: () => {
                          type(sample)
                        },
                      },
                    ]}
                  >
                    {context && active
                      ? '当前页面'
                      : group < 0 && !filters.length && !folder && !rule && !term
                        ? '全部知识'
                        : '当前范围'}
                    <ChevronDown />
                  </Menu>
                  <Btn
                    className="icon send"
                    tip={query.trim() ? '发送问题' : '发送示例问题「' + sample + '」'}
                    onClick={ask}
                  >
                    <ArrowUp />
                  </Btn>
                </div>
              </div>
            )}
          </div>
          {detail &&
            (overlay ? (
              <Modal title="知识页预览" className="drawer-modal" close={() => setShow(false)}>
                {details}
              </Modal>
            ) : (
              <aside className="inspector">{details}</aside>
            ))}
        </div>
      </main>
      {(modal === 'newLibrary' || modal === 'newFolder') && (
        <NameEditor
          book={book}
          folder={modal === 'newFolder' ? folder : undefined}
          names={modal === 'newFolder' ? book.folders : books.map((b) => b.name)}
          create={(value) => {
            if (modal === 'newFolder') {
              patch({ folders: [...book.folders.filter((f) => f !== unfiled), value, unfiled] })
              fold(hidden.filter((x) => x !== '分类目录'))
              const pieces = value.split('/')
              expand([...new Set([...expanded, ...pieces.map((_, i) => pieces.slice(0, i + 1).join('/'))])])
              choose(value)
            } else {
              const next = newLibrary(value)
              setBooks([...books, next])
              switchTo(next)
            }
          }}
          close={close}
        />
      )}
      {modal === 'file' && active && (
        <FileEditor
          book={book}
          page={active}
          close={close}
          save={(p) => {
            patch({ pages: pages.map((item) => (item.id === p.id ? p : item)) })
            close()
            setShow(!overlay)
            notify('分类与标签已保存')
          }}
        />
      )}
      {modal === 'rule' && editing && (
        <RuleEditor
          book={book}
          initial={editing}
          close={close}
          save={(r) => {
            patch({
              rules: editing.id
                ? book.rules.map((item) => (item.id === r.id ? r : item))
                : [...book.rules, r],
            })
            fold(hidden.filter((x) => x !== '智能集合'))
            collection(r)
          }}
          drop={() => {
            patch({ rules: book.rules.filter((r) => r.id !== editing.id) })
            navigate('pages')
          }}
        />
      )}
      {(modal === 'tags' || modal === 'alltags') && (
        <TagPicker
          pages={modal === 'alltags' ? pages : inGroup}
          whole={modal === 'alltags'}
          filter={filter}
          pins={pins}
          pin={(t) => patch({ pins: pins.includes(t) ? pins.filter((x) => x !== t) : [t, ...pins] })}
          edges={edges}
          save={(f) => {
            if (modal === 'alltags') clear()
            setFilter(f)
            if (!inBrowse) toView('pages')
            local(false)
            search('')
            close()
          }}
          close={close}
        />
      )}
      {modal === 'search' && (
        <Finder pages={pages} sources={sources} go={(p) => go(p, true)} openSource={inspect} close={close} />
      )}
      {modal === 'read' && active && (
        <Modal title={active.name} close={close} className="reading">
          <Details
            expanded
            page={active}
            pages={pages}
            sources={sources}
            edges={edges}
            go={go}
            openSource={inspect}
            tags={(t) => {
              navigate('graph')
              setFilter({ ...empty, tags: [t] })
            }}
            close={close}
            read={() => {}}
            starred={false}
            star={() => {}}
          />
        </Modal>
      )}
      {modal === 'add' && (
        <Importer
          folder={folder}
          folders={book.folders}
          defaults={pages}
          close={close}
          add={(s, d) => {
            patch({ sources: [s, ...sources], drafts: [d, ...drafts] })
            startReview(d)
          }}
        />
      )}
      {modal === 'review' && review && (
        <Review
          pages={pages}
          sources={sources}
          draft={review}
          keep={saveDraft}
          accept={accept}
          openSource={inspect}
        />
      )}
      {modal === 'about' && (
        <Modal title="Knowledge · 本地原型" close={close} description="DeepSeek Harness 知识库概念验证">
          <p>点图谱上的节点查看摘要和来源，切到「局部」只看直接关联。可拖动画布，滚轮缩放，或用 ⌘ K 搜索。</p>
          <p>
            这是离线界面原型，问答使用预设示例或关键词摘录。没有连接模型、宿主和真实资料库。新增资料、审核和偏好只在本次打开期间保留。
          </p>
        </Modal>
      )}
      {modal === 'answer' && answer && (
        <Modal title="知识问答" description="离线演示 · 预设回答或知识页摘录" close={close}>
          <b>{answer.question}</b>
          <p className="article">{answer.text}</p>
          <div>
            {answer.refs
              .map((id) => sources.find((s) => s.id === id)!)
              .map((s) => (
                <SourceRow key={s.id} source={s} open={() => inspect(s)} />
              ))}
          </div>
          <footer>
            <Btn tip="返回继续提问" onClick={close}>
              返回
            </Btn>
            {answer.page && (
              <Btn
                className="primary"
                tip="保存为待审核的知识页"
                onClick={() => {
                  const d = {
                    id: crypto.randomUUID(),
                    name: answer.question,
                    body: answer.text,
                    group: answer.page!.group,
                    folder: answer.page!.folder,
                    sources: answer.refs,
                    related: answer.page!.id,
                    reason: '保存问答',
                  }
                  patch({ drafts: [d, ...drafts] })
                  type('')
                  startReview(d)
                }}
              >
                存为知识页 <ArrowUpRight />
              </Btn>
            )}
          </footer>
        </Modal>
      )}
      {source && (
        <Modal title={source.title} description={source.location} close={() => inspect(undefined)}>
          <div className="quote scroll">{source.desc}</div>
          <footer>
            <span className="hint">
              {source.url ? '上文为中文概述，可跳转核对原文。' : '当前预览的资料文本'}
            </span>
            {source.url && (
              <a
                data-tip="在新标签页查看原文"
                aria-label="在新标签页查看原文"
                href={source.url}
                rel="noopener noreferrer"
                target="_blank"
              >
                打开原文 <ExternalLink />
              </a>
            )}
          </footer>
        </Modal>
      )}
      {notice && (
        <div className="toast" role="status">
          <Check />
          {notice}
          {notice === '知识页已更新' && rev && (
            <Btn tip="撤销本次采纳" onClick={undo}>
              撤销
            </Btn>
          )}
        </div>
      )}
    </div>
  )
}
ensureTips()
createRoot(document.getElementById('root')!).render(
  <MotionConfig reducedMotion="user">
    <App />
  </MotionConfig>,
)
