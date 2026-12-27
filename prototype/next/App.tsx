import { useState, useRef, useEffect, type ReactNode, type ButtonHTMLAttributes } from 'react'
import { createRoot } from 'react-dom/client'
import {
  LibraryBig,
  ArrowUp,
  ArrowLeft,
  PanelLeft,
  ChevronsUpDown,
  Search,
  BookOpen,
  FileText,
  FileType2,
  FolderOpen,
  BookOpenCheck,
  ArrowUpRight,
  Plus,
  Files,
  ClipboardCheck,
  Database,
  Check,
  CheckCircle2,
  CircleAlert,
  Clock,
  Users,
  MessageCircle,
  X,
  FilePlus2,
  LoaderCircle,
  Network,
  Layers,
  ChevronRight,
  Moon,
  Sun,
  RotateCcw,
  LockKeyhole,
  Paperclip,
  SquarePen,
  Sparkles,
  ClipboardPaste,
  ShieldCheck,
  Settings2,
} from 'lucide-react'
import { ensureTips } from '../../src/tooltip.js'
import {
  sample,
  extra,
  strategies,
  from,
  findHits,
  split,
  topic,
  type Doc,
  type Page,
  type Mode,
  type Passage,
} from './data'
import { readDocument } from './import'
ensureTips()
function B({ tip, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { tip: string }) {
  return (
    <button type="button" data-tip={tip} aria-label={tip} {...props}>
      {children}
    </button>
  )
}
const names = {
  home: '全部资料',
  add: '添加资料',
  pages: '知识页',
  graph: '知识图谱',
  tasks: '待处理',
  sources: '知识源',
  policy: '整理与发布',
  share: '使用权限',
  read: '阅读原文',
  page: '知识页详情',
  ask: '原文问答',
  session: '当前 DSH 会话',
  result: '处理结果',
  source: '来源详情',
  review: '审核草稿',
  switch: '切换知识库',
}
type Screen = keyof typeof names
type Route = { v: Screen; id?: string; index?: number; q?: string }
function tag(label: string, tone = 'green') {
  const Icon =
    tone === 'green' ? CheckCircle2 : tone === 'red' ? CircleAlert : tone === 'amber' ? Clock : BookOpenCheck
  return (
    <span className={'tag ' + tone}>
      <Icon />
      {label}
    </span>
  )
}
function FileIcon({ name }: { name: string }) {
  const kind = name.split('.').pop()?.toLowerCase()
  const Icon = kind === 'md' ? FileType2 : FileText
  return <Icon className={'file ' + (kind === 'pdf' ? 'pdf' : kind === 'docx' ? 'docx' : 'text')} />
}
function Head({ title, sub, children }: { title: string; sub?: ReactNode; children?: ReactNode }) {
  return (
    <div className="heading">
      <div>
        <h1>{title}</h1>
        {sub && <div className="muted sub">{sub}</div>}
      </div>
      {children}
    </div>
  )
}
const one = '手动添加'
const askFor = (d?: Doc) =>
  d?.id === 'demo'
    ? '接口超时能重试几次？'
    : d?.id === 'release' || d?.id === 'v1'
      ? '灰度发布后需要观察多久？'
      : d?.id === 'cache'
        ? '如何更新缓存？'
        : d?.id === 'debug'
          ? '如何回滚？'
          : d?.id === 'cpp'
            ? '如何检查循环引用？'
            : d && d.id !== 'c'
              ? d.refs[0]?.text.trim().slice(0, 12)
              : '智能指针应该怎么选？'
function Library({
  blank,
  visible,
  onSwitch,
  theme,
}: {
  blank: boolean
  visible: boolean
  onSwitch: () => void
  theme: () => void
}) {
  const [stack, setStack] = useState<Route[]>([{ v: blank ? 'home' : 'session' }]),
    r = stack.at(-1)!,
    v = r.v
  const [docs, saveDocs] = useState<Doc[]>(blank ? [] : sample),
    [pages, savePages] = useState<Page[]>([])
  const [grant, setGrant] = useState(''),
    [policy, setPolicy] = useState<Record<string, Mode>>({})
  const [useHere, setUseHere] = useState(false)
  const [source, setSource] = useState(blank ? one : '学习笔记'),
    [mode, setMode] = useState<Mode>('raw'),
    [backfill, setBackfill] = useState(false)
  const [confirmed, confirm] = useState(false),
    [batch, setBatch] = useState(''),
    [scope, setScope] = useState('')
  const [busy, working] = useState(false),
    [error, fail] = useState(''),
    [toast, note] = useState('')
  const [title, setTitle] = useState(''),
    [body, setBody] = useState(''),
    [filter, search] = useState(''),
    [query, type] = useState('')
  const [mobile, drawer] = useState(false),
    [collapsed, collapse] = useState(false),
    [focus, choose] = useState(''),
    [editing, edit] = useState('')
  const [drag, hover] = useState(false)
  const content = useRef<HTMLElement>(null),
    finder = useRef<HTMLInputElement>(null),
    picker = useRef<HTMLInputElement>(null)
  const available = docs.filter((d) => !d.error),
    failed = docs.filter((d) => d.error),
    live = pages.filter((p) => p.status === 'live'),
    pending = pages.filter((p) => p.status === 'review')
  const choices = Array.from(new Set([...docs.map((d) => d.source), one]))
  const current = docs.find((d) => d.id === r.id),
    page = pages.find((p) => p.id === r.id)
  const messageScope = available.find((d) => d.id === grant)
  const name = blank ? '个人资料' : '研发手册'
  const goto = (v: Screen, id?: string, index?: number, q?: string, reset = false) => {
    if (!['read', 'page'].includes(v)) note('')
    if (v === 'add') {
      setUseHere(id === 'here')
    }
    if (v === 'policy') {
      const target = id || source
      setSource(target)
      setMode(policy[target] || 'raw')
      setBackfill(false)
      confirm(false)
    }
    if (v === 'share') setScope(id || grant || available[0]?.id || '')
    if (v === 'review') edit(pages.find((p) => p.id === id)?.body || '')
    if (v === 'graph') choose(live[0]?.id || available[0]?.id || '')
    if (reset) search('')
    fail('')
    drawer(false)
    type('')
    setStack((old) => [...(reset ? [] : old), { v, id, index, q }])
  }
  const root = (v: Screen, id?: string) => goto(v, id, undefined, undefined, true)
  function back() {
    note('')
    const prev = stack.at(-2)
    if (prev?.v === 'review' && v !== 'read') edit(pages.find((p) => p.id === prev.id)?.body || '')
    setStack((old) => (old.length > 1 ? old.slice(0, -1) : [{ v: 'home' }]))
    type('')
    fail('')
  }
  useEffect(() => {
    if (!visible) return
    content.current?.scrollTo(0, 0)
    if (v === 'read' && r.index != null)
      content.current?.querySelector('.passage.highlight')?.scrollIntoView({ block: 'center' })
  }, [stack, visible])
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => note(''), 3000)
    return () => clearTimeout(t)
  }, [toast])
  useEffect(() => {
    if (!visible) return
    const keys = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        root('home')
        requestAnimationFrame(() => finder.current?.focus())
      }
      if (e.key === 'Escape' && mobile) drawer(false)
    }
    document.addEventListener('keydown', keys)
    return () => document.removeEventListener('keydown', keys)
  }, [visible, mobile])
  const status = (d: Doc) => {
    const p = pages.find((p) => p.id === d.id)
    if (d.error) return tag('提取失败', 'red')
    if (p?.status === 'live') return tag('已发布', 'blue')
    if (p?.status === 'review') return tag('待审核', 'amber')
    return tag('可检索')
  }
  const ask = (q: string, d?: Doc) => {
    if (!q.trim()) return
    goto(v === 'session' ? 'session' : 'ask', d?.id, undefined, q.trim())
  }
  function add(d: Doc) {
    const same = docs.find((i) => i.title === d.title && JSON.stringify(i.refs) === JSON.stringify(d.refs))
    if (same) {
      note('已使用本库中的相同版本')
      if (useHere) {
        setGrant(same.id)
        root('session', same.id)
      } else goto('read', same.id)
      return
    }
    saveDocs((old) => [d, ...old])
    setTitle('')
    setBody('')
    const m = policy[d.source] || 'raw'
    if (!d.error && m !== 'raw') savePages((old) => [from(d, m, crypto.randomUUID()), ...old])
    if (useHere) {
      setGrant(d.id)
      root('session', d.id)
      note('已添加，可在本会话提问')
    } else goto('read', d.id, undefined, 'new')
  }
  async function loadFile(f?: File) {
    if (!f || busy) return
    fail('')
    working(true)
    try {
      const refs = await readDocument(f)
      if (!refs.length) throw new Error('未提取到文字。请确认文档可打开，或换用带文字层的版本。')
      const short = refs.flatMap((ref) => {
        const parts: Passage[] = []
        for (let i = 0; i < ref.text.length; i += 840)
          parts.push({
            location: ref.location + (ref.text.length > 840 ? ' · 第 ' + (1 + i / 840) + ' 段' : ''),
            text: ref.text.slice(i, i + 840),
          })
        return parts
      })
      add({ id: crypto.randomUUID(), title: f.name, source: one, refs: short })
    } catch (e) {
      fail(e instanceof Error ? e.message : '无法读取该文件，请换用文本格式。')
    } finally {
      working(false)
      if (picker.current) picker.current.value = ''
    }
  }
  const newDocs = available.filter((d) => d.source === source && !pages.some((p) => p.id === d.id))
  const inScope = docs.filter((d) => d.source === source)
  const skipped = inScope.length - newDocs.length
  const immediate = mode !== 'raw' && backfill
  const automatic = mode === 'auto' && immediate ? newDocs.filter((d) => !d.conflict).length : 0
  function apply() {
    const id = crypto.randomUUID()
    setPolicy({ ...policy, [source]: mode })
    if (immediate) savePages([...newDocs.map((d) => from(d, mode, id)), ...pages])
    setBatch(id)
    root('result')
  }
  const results = pages.filter((p) => p.batch === batch)
  const filtered = docs.filter(
    (d) =>
      !filter.trim() ||
      [d.title, d.source, d.error, ...d.refs.map((p) => p.text)].some((t) =>
        t?.toLowerCase().includes(filter.trim().toLowerCase()),
      ),
  )
  const askView = v === 'session' ? messageScope : current
  const matched = filter.trim()
    ? live.filter((p) => (p.title + ' ' + p.body).toLowerCase().includes(filter.trim().toLowerCase()))
    : []
  const hits =
    r.q && ['ask', 'session'].includes(v)
      ? findHits(r.q, askView ? [askView] : available, v === 'session' ? [] : live)
      : []
  const hasSession = v === 'session' && !!messageScope
  const questionBox = (d?: Doc) => (
    <div className="composeArea">
      <form
        onSubmit={(ev) => {
          ev.preventDefault()
          ask(query, d)
        }}
        className="composer"
      >
        <input
          value={query}
          aria-label="提问"
          placeholder={d ? '问这份资料，输入问题或关键词…' : '问这个知识库，输入问题或关键词…'}
          onChange={(e) => type(e.target.value)}
        />
        <div className="row">
          <B
            tip="添加一份资料"
            className="icon"
            onClick={() => goto('add', v === 'session' ? 'here' : undefined)}
          >
            <Plus />
          </B>
          <span className="scope">
            <Files />
            {d ? '仅这份资料' : '原文与知识页'}
          </span>
          <span className="muted tail">
            <LockKeyhole />
            {v === 'session' ? '会话演示' : '本地摘录'}
          </span>
          <B type="submit" tip="查找答案并显示出处" disabled={!query.trim()} className="round">
            <ArrowUp />
          </B>
        </div>
      </form>
    </div>
  )
  function fileRows(list: Doc[], where = false) {
    return (
      <div className="grid" aria-label="资料列表">
        <div className="gridrow labels">
          <span>名称</span>
          <span>来源</span>
          <span>状态</span>
          <span>操作</span>
        </div>
        <div className="filescroll">
          {list.map((d) => {
            const idx = filter.trim()
              ? d.refs.findIndex((t) => t.text.toLowerCase().includes(filter.trim().toLowerCase()))
              : -1
            return (
              <div className="gridrow" key={d.id}>
                <B
                  className="docname"
                  tip={'打开 ' + d.title}
                  onClick={() => goto('read', d.id, idx < 0 ? undefined : idx)}
                >
                  <FileIcon name={d.title} />
                  <span>{d.title}</span>
                </B>
                <span className="secondary">{d.source}</span>
                {status(d)}
                {d.error ? (
                  <B
                    tip={'查看失败原因 ' + d.title}
                    onClick={() => goto('read', d.id)}
                    className="action red"
                  >
                    处理
                  </B>
                ) : (
                  <B tip={'在当前会话使用 ' + d.title} onClick={() => goto('share', d.id)} className="action">
                    <MessageCircle />
                    在会话问
                  </B>
                )}
              </div>
            )
          })}
        </div>
        {!list.length && (
          <div className="empty small">
            <b>{filter && !where ? '没有匹配的资料' : '还没有资料'}</b>
            {filter && !where ? (
              <B tip="清除当前关键词" onClick={() => search('')}>
                清空搜索
              </B>
            ) : (
              <B tip="从本机添加一份资料" onClick={() => goto('add')}>
                添加资料
              </B>
            )}
          </div>
        )}
      </div>
    )
  }
  const start = (
    <B tip="打开添加资料页面" className="solid" onClick={() => goto('add')}>
      <Plus />
      添加资料
    </B>
  )
  const nav = (route: Screen, Icon: typeof Files, count?: number) => (
    <B
      key={route}
      className="nav"
      tip={'查看' + names[route]}
      aria-current={route === v ? 'page' : undefined}
      onClick={() => root(route)}
    >
      <Icon />
      {names[route]}
      {count != null && <span className="tail">{count}</span>}
    </B>
  )
  const teaser = (d?: Doc) => (
    <B className="suggestion" tip={'试问 ' + askFor(d)} onClick={() => ask(askFor(d), d)}>
      <MessageCircle />
      {askFor(d)}
      <ArrowUpRight />
    </B>
  )
  const strategy = (s: string) => strategies.find((m) => m.id === (policy[s] || 'raw'))!.name
  function pageRows(ps: Page[]) {
    return ps.map((p) => (
      <B
        key={p.id}
        className="item"
        tip={'查看' + (p.status === 'review' ? '草稿 ' : '知识页 ') + p.title}
        onClick={() => goto(p.status === 'review' ? 'review' : 'page', p.id)}
      >
        <BookOpen />
        <span className="grow">
          {p.title}
          <small>{docs.find((d) => d.id === p.id)?.title}</small>
        </span>
        {p.status === 'live'
          ? tag('已发布', 'blue')
          : p.status === 'review'
            ? tag(p.note ? '有冲突' : '待审核', 'amber')
            : tag('已搁置', 'amber')}
        <ChevronRight />
      </B>
    ))
  }
  const tryMode = (d: Doc, quote?: Passage) => {
    const p = from(d, 'review', crypto.randomUUID(), quote)
    savePages([p, ...pages.filter((p) => p.id !== d.id)])
    goto('review', d.id)
    edit(p.body)
  }
  const showAsk = ['home', 'ask'].includes(v) || hasSession || (v === 'read' && current && !current.error)
  return (
    <div hidden={!visible} className={'app' + (collapsed ? ' mini' : '') + (mobile ? ' open' : '')}>
      {mobile && <B tip="收起侧边导航" className="shade" onClick={() => drawer(false)} />}
      <aside>
        <B className="library" tip="切换知识库或体验空库" onClick={() => goto('switch')}>
          <LibraryBig />
          <strong>{name}</strong>
          <ChevronsUpDown className="tail" />
        </B>
        <div className="rail">
          <B
            className="nav"
            aria-current={v === 'session' ? 'page' : undefined}
            tip="回到当前 DSH 会话"
            onClick={() => root('session', grant)}
          >
            <MessageCircle />
            当前会话
          </B>
          {nav('home', Files, docs.length)}
          {nav('pages', BookOpen, live.length)}
          {nav('graph', Network)}
          {nav('tasks', ClipboardCheck, pending.length + failed.length)}
          <div className="label">知识源</div>
          {choices.map((s) => (
            <B
              className="nav"
              aria-current={v === 'source' && r.id === s ? 'page' : undefined}
              key={s}
              tip={'查看来源 ' + s}
              onClick={() => root('source', s)}
            >
              {s === one ? <ClipboardPaste /> : <FolderOpen />}
              {s}
              <span className="tail">{docs.filter((d) => d.source === s).length}</span>
            </B>
          ))}
          {nav('sources', Database)}
        </div>
        <div className="foot">
          {nav('policy', Settings2)}
          {nav('share', Users)}
          <div className="muted caption">
            交互原型 · 仅本次预览
            <B tip="切换浅色与深色" className="icon tail" onClick={theme}>
              <Moon className="moon" />
              <Sun className="sun" />
            </B>
          </div>
        </div>
      </aside>
      <section className="desk">
        <header>
          <B
            tip="切换侧边导航"
            className="icon"
            onClick={() =>
              window.matchMedia('(max-width: 740px)').matches ? drawer(!mobile) : collapse(!collapsed)
            }
          >
            <PanelLeft />
          </B>
          {stack.length > 1 && (
            <B tip="返回上一级" className="icon" onClick={back}>
              <ArrowLeft />
            </B>
          )}
          <span className="crumb">
            {name}
            <span>/</span>
          </span>
          <b>{v === 'source' ? r.id : names[v]}</b>
          <B
            tip="查看当前会话可用的资料"
            className="tail quiet session"
            onClick={() => (v === 'session' ? goto('share') : goto('session', grant))}
          >
            {v === 'session' ? <ShieldCheck /> : <MessageCircle />}
            {v === 'session'
              ? messageScope
                ? '仅这份资料'
                : '未授权'
              : messageScope
                ? '当前会话 · 1 份'
                : '在 DSH 中用'}
          </B>
        </header>
        <main ref={content} key={v + (r.id || '')}>
          <div
            className={
              'wrap ' +
              ([
                'policy',
                'share',
                'read',
                'page',
                'review',
                'add',
                'ask',
                'session',
                'result',
                'switch',
              ].includes(v)
                ? 'measure'
                : '')
            }
          >
            {v === 'session' && !messageScope && (
              <>
                <Head title="想问哪份资料？" sub="选择一份原文，在当前会话里直接提问。" />
                <div className="sessionbox">
                  <div className="row">
                    <MessageCircle />
                    <strong>研发讨论</strong>
                    <span className="tail muted">当前会话 · 演示</span>
                  </div>
                  <div className="choice">
                    <B tip="添加文件并带到当前会话" className="solid" onClick={() => goto('add', 'here')}>
                      <Plus />
                      添加新文件
                    </B>
                    <B
                      tip="从全部可用资料中选择"
                      className="quiet"
                      onClick={() => goto('share')}
                      disabled={!available.length}
                    >
                      <Files />
                      从库中选取
                    </B>
                  </div>
                  <div className="muted permission">
                    <LockKeyhole />
                    仅此会话只读。实际使用时，命中片段会交给当前模型。演示不联网。
                  </div>
                </div>
                {available.length > 0 && (
                  <>
                    <div className="row between">
                      <h2>最近添加</h2>
                      <B className="muted" tip="浏览所有资料" onClick={() => root('home')}>
                        全部资料
                        <ChevronRight />
                      </B>
                    </div>
                    {available.slice(0, 4).map((d) => (
                      <B
                        className="item fast"
                        key={d.id}
                        tip={'只在本次会话使用 ' + d.title}
                        onClick={() => {
                          setGrant(d.id)
                          root('session', d.id)
                        }}
                      >
                        <FileIcon name={d.title} />
                        <span className="grow">
                          {d.title}
                          <small>{d.source}</small>
                        </span>
                        <span className="quick">
                          用这份提问 <ArrowUpRight />
                        </span>
                      </B>
                    ))}
                  </>
                )}
              </>
            )}
            {v === 'home' && (
              <>
                <Head
                  title="全部资料"
                  sub={
                    docs.length ? (
                      <>
                        {available.length} 份可检索
                        {failed.length > 0 && (
                          <>
                            {' '}
                            ·{' '}
                            <B tip="处理提取失败的资料" className="link red" onClick={() => root('tasks')}>
                              {failed.length} 份提取失败
                            </B>
                          </>
                        )}
                      </>
                    ) : (
                      '添加文档后，就能从原文中查找答案。'
                    )
                  }
                >
                  {docs.length > 0 && start}
                </Head>
                {!docs.length ? (
                  <div className="empty">
                    <FilePlus2 />
                    <h2>试试你的第一份文档</h2>
                    <p>导入后可以在本机检索，不用先发布知识页。</p>
                    {start}
                    <B tip="在空库中试用示例" onClick={() => add(extra)}>
                      用一份示例 PDF 体验
                    </B>
                  </div>
                ) : (
                  <>
                    <div className="tools">
                      <label className="search">
                        <Search />
                        <input
                          ref={finder}
                          placeholder="搜索原文、来源或知识页"
                          aria-label="搜索资料"
                          value={filter}
                          onChange={(e) => search(e.target.value)}
                        />
                        {filter ? (
                          <B tip="清空搜索" onClick={() => search('')} className="icon">
                            <X />
                          </B>
                        ) : (
                          <kbd>⌘ K</kbd>
                        )}
                      </label>
                      <B tip="设置已有资料和后续更新的发布方式" onClick={() => goto('policy')}>
                        <Sparkles />
                        整理与发布
                      </B>
                    </div>
                    {matched.length > 0 && (
                      <>
                        <h2>知识页 · {matched.length}</h2>
                        {pageRows(matched)}
                        <h2>原始资料 · {filtered.length}</h2>
                      </>
                    )}
                    {fileRows(filtered)}
                    {available.length > 0 && (
                      <div className="try">
                        <span>试着问</span>
                        {teaser(available[0])}
                      </div>
                    )}
                  </>
                )}
              </>
            )}
            {v === 'switch' && (
              <>
                <Head title="切换知识库" sub="两个演示库互相独立。刷新页面会清空本次试用数据。" />
                {['研发手册', '个人资料'].map((s, i) => (
                  <B
                    className="item"
                    key={s}
                    tip={'切换到' + s}
                    onClick={() => {
                      root('home')
                      if (!!i !== blank) onSwitch()
                    }}
                  >
                    <LibraryBig />
                    {s}
                    {!!i === blank ? <Check className="tail" /> : <ChevronRight className="tail" />}
                  </B>
                ))}
              </>
            )}

            {v === 'add' && (
              <>
                <Head
                  title="添加资料"
                  sub="只在本次预览中读取，刷新即清空。文件不会上传，也不会写入正式知识库。"
                />
                <label className="option direct">
                  <input type="checkbox" checked={useHere} onChange={(e) => setUseHere(e.target.checked)} />
                  <span>
                    <b>添加后在当前 DSH 会话使用</b>
                    <small>
                      只让「研发讨论」读取本文件。命中的片段会交给当前模型。
                      {messageScope ? '重新选择将替换已授权文件。' : ''}本次为离线演示。
                    </small>
                  </span>
                </label>
                <input
                  hidden
                  type="file"
                  ref={picker}
                  accept=".pdf,.txt,.md,.markdown,.docx"
                  onChange={(e) => loadFile(e.target.files?.[0])}
                />
                <div
                  className={'drop ' + (drag ? 'drag' : '')}
                  onDragOver={(e) => {
                    e.preventDefault()
                    hover(true)
                  }}
                  onDragLeave={() => hover(false)}
                  onDrop={(e) => {
                    e.preventDefault()
                    hover(false)
                    void loadFile(e.dataTransfer.files[0])
                  }}
                >
                  {busy ? (
                    <>
                      <LoaderCircle className="spin" />
                      正在提取正文…
                    </>
                  ) : (
                    <>
                      <FilePlus2 />
                      <h2>将文件拖到这里</h2>
                      <p>PDF、DOCX、Markdown 或 TXT · 单个文件最多 20 MiB</p>
                      <B className="solid" tip="从本机选择文件" onClick={() => picker.current?.click()}>
                        {useHere ? '选择文件并在会话使用' : '选择文件'}
                      </B>
                      <B tip="试用示例 PDF" onClick={() => add(extra)}>
                        使用示例 PDF
                      </B>
                    </>
                  )}
                </div>
                {error && (
                  <p role="alert" className="red">
                    {error}
                  </p>
                )}
                <div className="info">
                  <LockKeyhole />
                  手动添加 · {strategy(one)}
                  <B tip="更改手动添加的发布策略" className="link tail" onClick={() => goto('policy', one)}>
                    更改方式
                  </B>
                </div>
                <h2>或粘贴文字</h2>
                <input
                  className="field"
                  aria-label="资料标题"
                  placeholder="标题"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
                <textarea
                  className="field"
                  aria-label="粘贴资料"
                  placeholder="粘贴笔记或 Markdown 原文…"
                  rows={4}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                />
                <B
                  className="solid"
                  tip="添加粘贴的资料"
                  disabled={!body.trim() || busy}
                  onClick={() =>
                    add({
                      id: crypto.randomUUID(),
                      title: title.trim() || body.trim().slice(0, 25),
                      source: one,
                      refs: split(body),
                    })
                  }
                >
                  添加到本库
                </B>
              </>
            )}
            {v === 'read' && current && (
              <>
                <Head
                  title={current.title}
                  sub={
                    <>
                      {current.source} · {status(current)}
                    </>
                  }
                />
                {current.error ? (
                  <div className="errorbox">
                    <h2>
                      <CircleAlert />
                      这份文件暂时无法检索
                    </h2>
                    <p>{current.error}</p>
                    <B
                      className="solid"
                      tip="模拟替换为带文字层的 PDF 并重新提取"
                      onClick={() => {
                        saveDocs(
                          docs.map((d) =>
                            d.id === current.id
                              ? {
                                  ...d,
                                  error: undefined,
                                  refs: [
                                    {
                                      location: '第 1 页',
                                      text: '补充练习要求比较深拷贝与浅拷贝，并为两个实现分别编写单元测试。',
                                    },
                                  ],
                                }
                              : d,
                          ),
                        )
                        note('已用示例文字层修复，原文可以检索')
                      }}
                    >
                      演示修复并重试
                    </B>
                  </div>
                ) : (
                  <>
                    {r.q === 'new' && (
                      <div className="lineGood">
                        <CheckCircle2 />
                        已加入本库，可以查找原文和提问。
                      </div>
                    )}
                    <div className="row actions">
                      <B
                        className="solid"
                        tip="在当前 DSH 会话问这份资料"
                        onClick={() => goto('share', current.id)}
                      >
                        <MessageCircle />在 DSH 中问
                      </B>
                      {page && page.status !== 'rejected' ? (
                        <B
                          tip="打开对应的知识页或草稿"
                          onClick={() => goto(page.status === 'live' ? 'page' : 'review', page.id)}
                        >
                          <BookOpen />
                          {page.status === 'live' ? '查看知识页' : '审核草稿'}
                        </B>
                      ) : (
                        <B
                          tip="用命中段落或首段创建草稿"
                          onClick={() => tryMode(current, current.refs[r.index ?? 0])}
                        >
                          <SquarePen />
                          整理为知识页
                        </B>
                      )}
                      <B tip="设置这个来源的自动发布" onClick={() => goto('policy', current.source)}>
                        <Settings2 />
                        发布策略
                      </B>
                    </div>
                    {teaser(current)}
                    <h2>原文片段</h2>
                    {current.refs.map((ref, i) => (
                      <article key={i} className={'passage ' + (i === r.index ? 'highlight' : '')}>
                        <small>
                          {ref.location}
                          {r.index === i ? ' · 命中位置' : ''}
                        </small>
                        <p>{ref.text}</p>
                      </article>
                    ))}
                  </>
                )}
              </>
            )}
            {(v === 'ask' || hasSession) && (
              <>
                <Head
                  title={hasSession ? '当前 DSH 会话' : '原文问答'}
                  sub={
                    hasSession
                      ? '研发讨论 · 仅此文档可用 · 会话调用为演示'
                      : '本地关键词匹配 · 展示原文，不调用模型'
                  }
                />
                {askView && (
                  <div className="info">
                    <Paperclip />
                    {askView.title}
                    {hasSession ? (
                      <B
                        className="tail link"
                        tip="撤销当前会话的原文访问"
                        onClick={() => {
                          setGrant('')
                          root('session')
                          note('已撤销当前会话的读取权限')
                        }}
                      >
                        撤销
                      </B>
                    ) : (
                      <B
                        tip="改为搜索全部资料"
                        className="tail link"
                        onClick={() => goto('ask', undefined, undefined, r.q)}
                      >
                        查全库
                      </B>
                    )}
                  </div>
                )}
                {!r.q && askView && teaser(askView)}
                {hasSession && !r.q && (
                  <p className="muted">下方输入问题或关键词。演示只显示匹配的原文与出处，不会调用模型。</p>
                )}
                {r.q && (
                  <>
                    <div className="userq">{r.q}</div>
                    {!hits.length ? (
                      <div className="empty small">
                        <h2>没有找到匹配的原文</h2>
                        <p>试试文档中的具体词语，或检查资料是否提取成功。</p>
                        <B tip="查看需要处理的资料" onClick={() => root('tasks')}>
                          查看待处理
                        </B>
                      </div>
                    ) : (
                      <>
                        <h2>找到以下依据</h2>
                        {hits.map(({ doc, ref, page: hitPage }, j) => (
                          <article className="quote" key={j}>
                            <p>{ref.text}</p>
                            <B
                              className="cite"
                              tip={'定位原文 ' + doc.title + ' ' + (hitPage?.quote.location || ref.location)}
                              onClick={() =>
                                goto(
                                  'read',
                                  doc.id,
                                  doc.refs.findIndex((p) =>
                                    hitPage ? p.location === hitPage.quote.location : p === ref,
                                  ),
                                )
                              }
                            >
                              <FileText />
                              {hitPage ? hitPage.title + ' · 知识页' : doc.title} ·{' '}
                              {hitPage?.quote.location || ref.location}
                              <ArrowUpRight />
                            </B>
                          </article>
                        ))}
                      </>
                    )}
                  </>
                )}
              </>
            )}
            {v === 'sources' && (
              <>
                <Head title="知识源" sub="在每个来源下分别设置后续变化的处理方式。" />
                {choices.map((s) => (
                  <B key={s} className="item" tip={'查看知识源 ' + s} onClick={() => goto('source', s)}>
                    <FolderOpen />
                    <span className="grow">
                      {s}
                      <small>{docs.filter((d) => d.source === s).length} 份资料</small>
                    </span>
                    {strategy(s)}
                    <ChevronRight />
                  </B>
                ))}
              </>
            )}
            {v === 'source' && (
              <>
                <Head title={r.id!} sub={'整理与发布 · ' + strategy(r.id!)}>
                  <B className="solid" tip="更改此来源的发布策略" onClick={() => goto('policy', r.id)}>
                    <Settings2 />
                    发布策略
                  </B>
                </Head>
                {fileRows(
                  docs.filter((d) => d.source === r.id),
                  true,
                )}
              </>
            )}
            {v === 'policy' && (
              <>
                <Head
                  title="整理与发布"
                  sub="原文提取完成即可使用。发布后，获准读取本库知识页的会话和连接也可以看到页面正文与引文。"
                />
                <label className="row between">
                  <b>适用来源</b>
                  <select
                    aria-label="适用来源"
                    value={source}
                    onChange={(e) => {
                      setSource(e.target.value)
                      setMode(policy[e.target.value] || 'raw')
                      setBackfill(false)
                      confirm(false)
                    }}
                  >
                    {choices.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </label>
                <div className="label">新增或更新资料时</div>
                <div className="options">
                  {strategies.map((m) => (
                    <label key={m.id} className="option">
                      <input
                        type="radio"
                        name={'strategy' + name}
                        value={m.id}
                        checked={mode === m.id}
                        onChange={() => {
                          setMode(m.id)
                          confirm(false)
                          if (m.id === 'raw') setBackfill(false)
                        }}
                      />
                      <span>
                        <b>{m.name}</b>
                        {m.id === 'raw' && <span className="muted">　默认</span>}
                        <small>{m.detail}</small>
                      </span>
                    </label>
                  ))}
                </div>
                {mode !== 'raw' && (
                  <>
                    <label className="option">
                      <input
                        type="checkbox"
                        disabled={!newDocs.length}
                        checked={backfill}
                        onChange={(e) => {
                          setBackfill(e.target.checked)
                          confirm(false)
                        }}
                      />
                      <span>
                        <b>同时整理已有的 {newDocs.length} 份资料</b>
                        <small>
                          不勾选只处理今后的变化。
                          {skipped > 0 ? '已排除 ' + skipped + ' 份失败、已整理或已搁置的资料。' : ''}
                        </small>
                      </span>
                    </label>
                    <div className="preview">
                      <strong>影响预览</strong>
                      <div className="row counts">
                        {tag('发布 ' + automatic, 'blue')}
                        {tag('待审核 ' + (immediate ? newDocs.length - automatic : 0), 'amber')}
                      </div>
                      {immediate &&
                        newDocs.map((d) => (
                          <div className="forecast" key={d.id}>
                            <span>{d.title}</span>
                            <span className={d.conflict ? 'amber' : ''}>
                              {d.conflict ? '版本冲突，需审核' : mode === 'auto' ? '自动发布' : '进入审核'}
                            </span>
                          </div>
                        ))}
                      <p>
                        演示用原文片段生成样稿，不会联网。正式版启用自动整理前会列出模型、发送范围与用量预算。
                      </p>
                      <label className="option">
                        <input
                          type="checkbox"
                          checked={confirmed}
                          onChange={(e) => confirm(e.target.checked)}
                        />
                        <span>
                          {mode === 'auto'
                            ? '确认模拟自动发布，并保留冲突项供审核'
                            : '确认模拟自动整理，草稿仅自己可见'}
                        </span>
                      </label>
                    </div>
                  </>
                )}
                <div className="row actions">
                  <B
                    className="solid"
                    disabled={mode !== 'raw' && !confirmed}
                    tip="确认影响范围并保存演示策略"
                    onClick={apply}
                  >
                    {immediate ? '保存并处理 ' + newDocs.length + ' 份' : '保存策略'}
                  </B>
                  <B tip="放弃更改并返回" onClick={back}>
                    取消
                  </B>
                </div>
              </>
            )}
            {v === 'result' && (
              <>
                <Head title="策略已保存" sub={source + ' · ' + strategy(source)} />
                {results.length ? (
                  <>
                    <div className="row counts">
                      {tag('已发布 ' + results.filter((p) => p.status === 'live').length, 'blue')}
                      {tag('待审核 ' + results.filter((p) => p.status === 'review').length, 'amber')}
                    </div>
                    {pageRows(results)}
                    <B
                      className="red"
                      tip="仅撤回本次演示新建的知识页和草稿，保留策略与原文"
                      onClick={() => {
                        savePages(pages.filter((p) => p.batch !== batch))
                        note('本批已撤回，原文和后续策略保留')
                        root('home')
                      }}
                    >
                      <RotateCcw />
                      撤回本批
                    </B>
                  </>
                ) : (
                  <p>已有资料和知识页保持原样，新策略从下次添加或更新时生效。</p>
                )}
                <div className="row actions">
                  <B className="solid" tip="完成并查看所有资料" onClick={() => root('home')}>
                    回到资料
                  </B>
                  <B tip="进入知识图谱查看发布后的关联" onClick={() => root('graph')}>
                    查看图谱
                    <ChevronRight />
                  </B>
                </div>
              </>
            )}

            {v === 'tasks' && (
              <>
                <Head title="待处理" sub="正文提取和知识页审核分开处理，其他资料不受影响。" />
                {pending.length > 0 && (
                  <>
                    <h2>等待审核 · {pending.length}</h2>
                    {pageRows(pending)}
                  </>
                )}
                {failed.length > 0 && (
                  <>
                    <h2>提取失败 · {failed.length}</h2>
                    {fileRows(failed, true)}
                  </>
                )}
                {!failed.length && !pending.length && (
                  <div className="empty">
                    <CheckCircle2 />
                    没有待处理事项
                  </div>
                )}
                {pages.some((p) => p.status === 'rejected') && (
                  <>
                    <h2>已搁置</h2>
                    {pageRows(pages.filter((p) => p.status === 'rejected'))}
                  </>
                )}
              </>
            )}
            {v === 'pages' && (
              <>
                <Head title="知识页" sub={'已发布 ' + live.length + ' 篇 · ' + pending.length + ' 篇待审核'}>
                  <B className="solid" tip="设置整理和发布方式" onClick={() => goto('policy')}>
                    <Sparkles />
                    整理与发布
                  </B>
                </Head>
                {live.length ? (
                  pageRows(live)
                ) : (
                  <div className="empty">
                    <BookOpen />
                    <h2>{available.length ? '资料已可用，还没有发布知识页' : '还没有知识页'}</h2>
                    <p>
                      {available.length
                        ? '已有 ' +
                          available.length +
                          ' 份原文可以提问。将常用结论整理为有出处的知识页，再分享给获准的会话和 Agent。'
                        : '从一份文档开始，添加后就能查找原文。'}
                    </p>
                    {available.length ? (
                      <div className="row">
                        <B tip="回到原文列表" onClick={() => root('home')}>
                          查看资料
                        </B>
                        <B
                          className="solid"
                          tip="前往整理或审核"
                          onClick={() => root(pending.length ? 'tasks' : 'policy')}
                        >
                          {pending.length ? '审核草稿' : '批量整理'}
                        </B>
                      </div>
                    ) : (
                      start
                    )}
                  </div>
                )}
              </>
            )}
            {(v === 'review' || v === 'page') && page && current && (
              <>
                <Head
                  title={page.title}
                  sub={
                    page.status === 'live'
                      ? '知识页 · 已发布'
                      : page.status === 'rejected'
                        ? '已搁置 · 仅自己可见'
                        : '草稿 · 仅自己可见'
                  }
                />
                {page.note && (
                  <p className="warning">
                    <CircleAlert />
                    {page.note}
                  </p>
                )}
                {v === 'review' ? (
                  <>
                    <label>
                      <b>拟发布的正文</b>
                      <textarea
                        className="field"
                        rows={5}
                        value={editing}
                        onChange={(e) => {
                          const value = e.target.value
                          edit(value)
                          savePages((old) => old.map((p) => (p.id === r.id ? { ...p, body: value } : p)))
                        }}
                      />
                    </label>
                  </>
                ) : (
                  <p className="copy">{page.body}</p>
                )}
                <h2>引用的原文</h2>
                <article className="passage">
                  <p>{page.quote.text}</p>
                  <B
                    className="cite"
                    tip="核对引用原文"
                    onClick={() =>
                      goto(
                        'read',
                        current.id,
                        current.refs.findIndex((p) => p.location === page.quote.location),
                      )
                    }
                  >
                    <FileText />
                    {current.title} · {page.quote.location}
                    <ArrowUpRight />
                  </B>
                </article>
                {v === 'review' ? (
                  <>
                    <p className="muted">
                      此处的修改在预览期间自动暂存。发布后，获准读取本库知识页的 Agent
                      能查看以上正文和引文。原文其余部分仍受原来的权限限制。
                    </p>
                    <div className="row actions">
                      <B
                        className="solid"
                        tip="核实证据并模拟采纳发布"
                        disabled={!editing.trim()}
                        onClick={() => {
                          savePages(
                            pages.map((p) =>
                              p.id === r.id ? { ...p, body: editing, status: 'live', note: undefined } : p,
                            ),
                          )
                          root('page', r.id)
                          note('已在原型中发布')
                        }}
                      >
                        <Check />
                        确认并发布
                      </B>
                      <B
                        tip="搁置草稿原文仍可检索"
                        onClick={() => {
                          savePages(
                            pages.map((p) =>
                              p.id === r.id ? { ...p, body: editing, status: 'rejected' } : p,
                            ),
                          )
                          root('tasks')
                        }}
                      >
                        搁置
                      </B>
                    </div>
                  </>
                ) : page.status === 'live' ? (
                  <B
                    className="quiet"
                    tip="将这篇知识页撤回到审核列表"
                    onClick={() => {
                      savePages(pages.map((p) => (p.id === page.id ? { ...p, status: 'review' } : p)))
                      root('tasks')
                      note('已撤回到待审核，原文保留')
                    }}
                  >
                    <RotateCcw />
                    撤回发布
                  </B>
                ) : (
                  <B tip="继续审核搁置的草稿" onClick={() => goto('review', page.id)}>
                    重新审核
                  </B>
                )}
              </>
            )}
            {v === 'share' && (
              <>
                <Head
                  title="在 DSH 中使用"
                  sub="模拟对当前主会话授权。只允许读取选中的文档，新会话和子会话不会继承。"
                />
                <div className="info">
                  <MessageCircle />
                  当前会话 · 研发讨论
                  <span className="tail">{messageScope ? tag('已授权 1 份') : tag('未授权', 'amber')}</span>
                </div>
                {messageScope && (
                  <div className="row between">
                    <span>{messageScope.title}</span>
                    <B
                      tip="撤销这份资料的访问权"
                      className="red"
                      onClick={() => {
                        setGrant('')
                        note('已撤销，无法收回会话此前已读到的内容')
                      }}
                    >
                      撤销
                    </B>
                  </div>
                )}
                {available.length ? (
                  <>
                    <label className="row between">
                      <strong>仅读取这份资料</strong>
                      <select
                        aria-label="仅读取这份资料"
                        value={scope}
                        onChange={(e) => setScope(e.target.value)}
                      >
                        {available.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.title}
                          </option>
                        ))}
                      </select>
                    </label>
                    <p className="copy">
                      授权后，当前会话可以检索这份资料，命中的原文片段可能发给会话使用的模型。
                      {messageScope && scope !== grant ? '本次授权会替换之前的文档范围。' : ''}
                    </p>
                    <B
                      className="solid"
                      tip="模拟只读授权后进入会话"
                      onClick={() => {
                        setGrant(scope)
                        root('session', scope)
                      }}
                    >
                      <ShieldCheck />
                      {messageScope && scope === grant ? '返回会话' : '允许只读并进入会话'}
                    </B>
                  </>
                ) : (
                  start
                )}
                <h2>外部 Agent</h2>
                <p>
                  Claude Code 与 Codex 使用独立 MCP
                  连接。现有连接维持原权限。在会话中授权一份资料，不会改变任何外部连接。
                </p>
                <p className="muted">本原型只模拟 DSH 授权流程，不创建连接，也不会发送内容给模型。</p>
              </>
            )}
            {v === 'graph' && (
              <>
                <Head title="知识图谱" sub="按来源查看原文，选择文档可核对其对应的知识页和引文。" />
                {available.length ? (
                  <Graph docs={available} pages={live} focus={focus} choose={choose} goto={goto} />
                ) : (
                  <div className="empty">
                    <Network />
                    <h2>添加资料，查看来源和引用</h2>
                    {start}
                  </div>
                )}
              </>
            )}
          </div>
        </main>
        {showAsk && available.length > 0 && questionBox(askView)}
      </section>
      {toast && (
        <div key={toast} role="status" className="toast">
          {toast}
        </div>
      )}
    </div>
  )
}
function Graph({
  docs,
  pages,
  focus,
  choose,
  goto,
}: {
  docs: Doc[]
  pages: Page[]
  focus: string
  choose: (id: string) => void
  goto: (v: Screen, id?: string) => void
}) {
  const doc = docs.find((d) => d.id === focus) || docs[0],
    page = pages.find((p) => p.id === doc.id)
  const group = docs.filter((d) => d.source === doc.source)
  return (
    <div className="graph">
      <div className="row actions">
        <label className="muted">
          以资料为中心　
          <select aria-label="图谱中心资料" value={doc.id} onChange={(e) => choose(e.target.value)}>
            {docs.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="map">
        <B tip="查看资料所属来源" className="node" onClick={() => goto('source', doc.source)}>
          <Database />
          <strong>{doc.source}</strong>
          <small>知识源</small>
        </B>
        <span className="edge">收录</span>
        <B tip="从图谱查看原文" className="node middle" onClick={() => goto('read', doc.id)}>
          <FileIcon name={doc.title} />
          <strong>{doc.title}</strong>
          <small>原始资料</small>
        </B>
        <span className={'edge ' + (!page ? 'dashed' : '')}>{page ? '被引用' : '待整理'}</span>
        {page ? (
          <B tip="打开引用此文的知识页" className="node" onClick={() => goto('page', page.id)}>
            <BookOpen />
            <strong>{page.title}</strong>
            <small>知识页</small>
          </B>
        ) : (
          <B className="node muted" tip="查看这个来源的发布方式" onClick={() => goto('policy', doc.source)}>
            <BookOpen />
            尚未发布知识页<small>查看发布策略</small>
          </B>
        )}
      </div>
      {page && (
        <article className="passage">
          <small>引用依据 · {page.quote.location}</small>
          <p>{page.quote.text}</p>
        </article>
      )}
      {group.length > 1 && (
        <>
          <h2>同一来源的其他资料</h2>
          {group
            .filter((d) => d.id !== doc.id)
            .map((d) => (
              <B className="item" key={d.id} tip={'聚焦 ' + d.title} onClick={() => choose(d.id)}>
                <FileText />
                {d.title}
                <ChevronRight className="tail" />
              </B>
            ))}
        </>
      )}
    </div>
  )
}
function App() {
  const [blank, switchTo] = useState(false)
  function theme() {
    const el = document.documentElement
    el.dataset.theme = el.dataset.theme === 'dark' ? 'light' : 'dark'
  }
  return (
    <>
      {[false, true].map((isBlank) => (
        <Library
          key={Number(isBlank)}
          blank={isBlank}
          visible={blank === isBlank}
          onSwitch={() => switchTo(!blank)}
          theme={theme}
        />
      ))}
    </>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
