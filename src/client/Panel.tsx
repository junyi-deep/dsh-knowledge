import { waitingForImage } from './upload'
import { useState, useCallback, useEffect, useRef, useMemo, type ReactNode } from 'react'
import {
  ArrowUp,
  ArrowLeft,
  BookOpen,
  Boxes,
  Check,
  ChevronDown,
  ChevronRight,
  Database,
  Ellipsis,
  FilePenLine,
  Files,
  Folder,
  FolderOpen,
  FolderPlus,
  Hash,
  HardDrive,
  Inbox,
  Layers,
  Library,
  List,
  Network,
  PanelLeft,
  Pin,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Star,
  Tags,
  X,
} from 'lucide-react'
import { Btn, Menu, Modal, Input } from '../ui'
import Graph from '../Graph'
import type { Page, Edge } from '../data'
import PublishCenter from './PublishCenter'
import { Intake, RetryImports } from './Intake'
import Relations, { RelationModes, type MapMode } from './Relations'
import SourceManager from './SourceManager'
import { Access, Settings } from './Settings'
import { Storage } from './Storage'
import { Ask, Editor, Reader } from './Reader'
import {
  Choose,
  Save,
  NameDialog,
  Filter,
  useData,
  usePages,
  date,
  type PanelProps,
  type Shared,
  type Row,
  type Call,
} from './common'

const views: Row = {
  page: '知识主题',
  doc: '全部资料',
  draft: '待处理',
  publish: '整理与发布',
  source: '知识源',
  access: '使用权限',
  settings: '库设置',
  graph: '知识图谱',
  tags: '标签管理',
}
const states: Row = {
  all: '全部',
  star: '我的收藏',
  recent: '最近 7 天',
  multiple: '多来源',
  review: '待核对',
  untagged: '无标签',
  orphan: '孤立页',
}
const reviews: Row = { pending: '待审核', approved: '已采纳', rejected: '已驳回' }
const status: Row = { error: '解析失败', missing: '已缺失' }
function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  const [expanded, set] = useState(true)
  return (
    <>
      <div className="section-title">
        <Btn
          tip={(expanded ? '收起' : '展开') + title}
          aria-expanded={expanded}
          onClick={() => set(!expanded)}
        >
          {title}
          {expanded ? <ChevronDown /> : <ChevronRight />}
        </Btn>
        {action}
      </div>
      {expanded && children}
    </>
  )
}
function Folders({
  call,
  epoch,
  parent = '',
  choose,
  current,
  edit,
  depth = 0,
}: {
  call: Call
  epoch: number
  parent?: string
  choose: (r: Row) => void
  current?: string
  edit: (r: Row) => void
  depth?: number
}) {
  const [opened, set] = useState<string[]>([])
  const { items, pager } = usePages(call, 'folder.list', { parentId: parent, limit: 20 }, epoch)
  return (
    <>
      {items.map((f) => (
        <div key={f.id}>
          <div className="k-folder" style={{ paddingLeft: Math.min(60, depth * 12) }}>
            {f.hasChildren ? (
              <Btn
                className="icon"
                tip={(opened.includes(f.id) ? '收起' : '展开') + f.name}
                onClick={() =>
                  set(opened.includes(f.id) ? opened.filter((id) => id !== f.id) : [...opened, f.id])
                }
              >
                {opened.includes(f.id) ? <ChevronDown /> : <ChevronRight />}
              </Btn>
            ) : (
              <span style={{ width: 20 }} />
            )}
            <Btn
              className="nav"
              tip={'查看目录 ' + f.path}
              aria-pressed={current === f.id}
              onClick={() => choose(f)}
            >
              {current === f.id ? <FolderOpen /> : <Folder />}
              <span className="k-truncate">{f.name}</span>
            </Btn>
            <Btn tip={'管理目录 ' + f.name} className="icon" onClick={() => edit(f)}>
              <Ellipsis />
            </Btn>
          </div>
          {opened.includes(f.id) && (
            <Folders {...{ call, epoch, choose, current, edit }} parent={f.id} depth={depth + 1} />
          )}
        </div>
      ))}
      {pager}
    </>
  )
}
function FolderDialog({
  call,
  seed,
  close,
  done,
}: Shared & { seed: Row; close: () => void; done: () => void }) {
  const [f, set] = useState(seed),
    [parent, move] = useState(false),
    [del, remove] = useState(false)
  const submit = async (op: string) => {
    await call(op, { id: f.id, name: f.name, parentId: f.parentId, expectedRevision: f.version })
    done()
  }
  return (
    <Modal title={f.id ? '管理目录' : '新建目录'} close={close}>
      <Input
        autoFocus
        aria-label="目录名称"
        placeholder="目录名称"
        value={f.name || ''}
        onChange={(e) => set({ ...f, name: e.target.value })}
      />
      <Btn tip="选择上级目录" onClick={() => move(true)}>
        <Folder />
        上级 · {f.parentName || f.path?.split(' / ').slice(0, -1).join(' / ') || '根目录'}
      </Btn>
      <footer>
        {f.id && (
          <>
            <Btn tip="新建子目录" onClick={() => set({ parentId: f.id, parentName: f.name })}>
              <FolderPlus />
              子目录
            </Btn>
            <Btn className="k-danger" tip="删除后内容移到上级目录" onClick={() => remove(true)}>
              删除
            </Btn>
          </>
        )}
        <Save tip="保存目录" run={() => submit('folder.save')}>
          保存
        </Save>
      </footer>
      {parent && (
        <Choose
          title="选择上级目录"
          op="folder.list"
          call={call}
          close={() => move(false)}
          select={(r) => {
            set({ ...f, parentId: r.id, parentName: r.path })
            move(false)
          }}
          extra={
            <Btn
              tip="移动到顶层"
              onClick={() => {
                set({ ...f, parentId: '', parentName: '根目录' })
                move(false)
              }}
            >
              根目录
            </Btn>
          }
        />
      )}
      {del && (
        <Modal
          title="删除目录？"
          description="其中的内容将移至上级目录，已有子目录需要先移出。"
          close={() => remove(false)}
        >
          <Save tip="确认删除此目录" run={() => submit('folder.delete')}>
            删除目录
          </Save>
        </Modal>
      )}
    </Modal>
  )
}
function TagManager({ call, epoch, refresh, choose }: Shared & { choose: (v: Row) => void }) {
  const [q, set] = useState(''),
    [edit, show] = useState<Row>(),
    [merge, select] = useState<Row>(),
    [dest, to] = useState<Row>()
  const { items, pager } = usePages(call, 'tag.list', { query: q, limit: 50 }, epoch)
  async function submit(t: Row, props: Row) {
    await call(props.target ? 'tag.merge' : 'tag.save', { id: t.id, expectedRevision: t.version, ...props })
    show(undefined)
    select(undefined)
    to(undefined)
    refresh()
  }
  return (
    <div className="k-settings scroll">
      <Filter query={q} set={set} hint="搜索标签或别名" />
      <p className="k-hint">标签可以横跨目录。修改名称会保留旧名，常用标签可固定到导航。</p>
      {!items.length && <p className="k-hint">打开知识主题或原始资料，通过「整理信息」添加标签。</p>}
      {items.map((t) => (
        <div className="k-inline" key={t.id}>
          <Btn className="nav" tip={'筛选 ' + t.label} onClick={() => choose(t)}>
            <Hash />
            <span className="k-truncate">
              {t.label}
              {t.aliases ? ' · ' + t.aliases : ''}
            </span>
            <small>{t.count}</small>
          </Btn>
          <Save
            className="icon"
            tip={t.pin ? '取消固定' : '固定到导航'}
            run={() => submit(t, { pin: !t.pin })}
          >
            <Pin fill={t.pin ? 'currentColor' : 'none'} />
          </Save>
          <Menu
            tip={'管理标签 ' + t.label}
            className="icon"
            items={[
              { label: '重命名', action: () => show(t) },
              { label: '合并到…', action: () => select(t) },
            ]}
          >
            <Ellipsis />
          </Menu>
        </div>
      ))}
      {pager}
      {edit && (
        <NameDialog
          title="重命名标签"
          close={() => show(undefined)}
          initial={edit.label}
          save={(label) => submit(edit, { label })}
        />
      )}
      {merge &&
        (dest ? (
          <Modal
            title={'将「' + merge.label + '」合并到「' + dest.label + '」？'}
            description="已有标记和智能集合会一起更新，旧名称保留为别名。"
            close={() => to(undefined)}
          >
            <Save tip="确认合并标签" run={() => submit(merge, { target: dest.id })}>
              确认合并
            </Save>
          </Modal>
        ) : (
          <Choose
            title="选择目标标签"
            op="tag.list"
            call={call}
            select={to}
            close={() => select(undefined)}
          />
        ))}
    </div>
  )
}
function graphData(rows: Row[], edges: Edge[]) {
  const folders = [...new Set(rows.map((r) => r.folder as string))]
  const groups = folders.length > 5 ? [...folders.slice(0, 4), '其他'] : folders
  const pages: Page[] = rows.map((r, j) => {
    const k = edges.filter(([a, b]) => a === r.id || b === r.id).length
    return {
      id: r.id,
      name: r.title,
      tags: r.tags.map((t: Row) => t.label),
      text: r.summary,
      sources: [],
      group: Math.min(4, folders.indexOf(r.folder)),
      r: Math.min(18, 7 + 2 * k),
      x: Math.cos(2.4 * j) * Math.sqrt(j + 1) * 100,
      y: Math.sin(2.4 * j) * Math.sqrt(j + 1) * 100,
    }
  })
  const map = new Map(pages.map((p) => [p.id, p]))
  const pairs = edges.map(([a, b]) => [map.get(a)!, map.get(b)!]).filter(([a, b]) => a && b)
  for (let n = 0; n < 50; n++) {
    for (const a of pages)
      for (const b of pages)
        if (a !== b) {
          const x = a.x - b.x,
            y = a.y - b.y,
            m = 350 / (x * x + y * y + 10)
          a.x += x * m
          a.y += y * m
        }
    for (const [a, b] of pairs) {
      const x = (b.x - a.x) * 0.035,
        y = (b.y - a.y) * 0.035
      a.x += x
      a.y += y
      b.x -= x
      b.y -= y
    }
  }
  return { groups, pages, edges }
}

function Workspace(
  props: PanelProps & {
    id: string
    change: (id: string) => void
    switcher: () => void
    notify: (s: string) => void
    initial?: Row
    small: boolean
  },
) {
  const { id, call: remote, notify, change, small, pickDirectory, sessionId, switcher } = props
  const [epoch, tick] = useState(0),
    refresh = useCallback(() => tick((v) => v + 1), [])
  const call = useCallback<Call>(
    (op, input, signal) => remote(op, { ...input, libraryId: id }, signal),
    [remote, id],
  )
  const info = useData(call, 'library.info', {}, epoch)
  const last = useRef<Row>(undefined)
  const lib = info.value || last.current
  useEffect(() => {
    if (info.value) last.current = info.value
  }, [info.value])
  useEffect(() => {
    if (!props.active || !info.value?.pendingIndex || info.value.offline) return
    const timer = setTimeout(refresh, 2500)
    return () => clearTimeout(timer)
  }, [info.value, refresh, props.active])
  const [view, setView] = useState(sessionId ? 'access' : 'doc'),
    [rule, filter] = useState<Row>({ kind: 'doc' }),
    [draftState, review] = useState('pending')
  const [stack, push] = useState<Row[]>(props.initial?.id ? [props.initial] : []),
    target = stack.at(-1)
  const [dialog, show] = useState(props.initial?.manual ? 'edit' : ''),
    [seed, setSeed] = useState<Row>(props.initial?.manual ? { manual: true } : {}),
    [drawer, expand] = useState(false),
    [collapsed, collapse] = useState(false)
  const [question, type] = useState(''),
    [local, mode] = useState(false),
    [full, focus] = useState(false),
    [group, scope] = useState(-1)
  const [identity, identify] = useState(''),
    [collection, current] = useState<Row>()
  const [mapMode, setMap] = useState<MapMode>('concept')
  const [initialConcept, setConcept] = useState('')
  const [lookup, keepLookup] = useState<Row>({ query: '', kind: 'both', scroll: 0 })
  const listing = ['graph', 'page', 'draft', 'doc'].includes(view),
    graph = view === 'graph',
    draft = view === 'draft',
    relationMap = graph && mapMode !== 'pages'
  // External MCP writes don't go through this component. Refresh only visible
  // lists, never an editor, review dialog or open detail panel.
  const watch = props.active && listing && !target && !dialog && !drawer && !full
  const sequence = info.value?.seq
  useEffect(() => {
    if (!watch || sequence == null) return
    const controller = new AbortController()
    let busy = false
    const check = async () => {
      if (busy || document.hidden || document.querySelector('[role=dialog]')) return
      busy = true
      try {
        const latest = await call('library.sequence', {}, controller.signal)
        if (!controller.signal.aborted && latest.seq !== sequence) refresh()
      } catch {
        // A storage move or a host restart can make the library temporarily unavailable.
      } finally {
        busy = false
      }
    }
    const timer = setInterval(check, 4000)
    document.addEventListener('visibilitychange', check)
    return () => {
      controller.abort()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
    }
  }, [call, refresh, sequence, watch])
  const { items: rules, pager: rulePager } = usePages(call, 'collection.list', { limit: 10 }, epoch)
  const { items, pager, value, loading } = usePages(
    call,
    listing && !relationMap ? (graph ? 'graph' : draft ? 'draft.list' : 'browse.list') : '',
    draft ? { state: draftState, query: rule.query } : { ...rule, limit: graph ? 100 : 50 },
    epoch,
  )
  const data = useMemo(
    () =>
      graphData(
        graph ? items : [],
        (value?.edges || []).map((r: Row) => [r.page, r.target, r.type]),
      ),
    [value, graph],
  )
  const pages = useMemo(
    () => (group < 0 ? data.pages : data.pages.filter((p) => p.group === group)),
    [group, data],
  )
  const open = (r: Row) => {
    push((prev) => [...prev.slice(-19), r])
    identify(r.id)
  }
  const close = () => show('')
  const modal = (name: string, data: Row = {}) => {
    setSeed(data)
    show(name)
  }
  const reset = (v: string, r: Row = {}, c?: Row) => {
    setView(v)
    if (v === 'graph') {
      setMap('concept')
      setConcept('')
    }
    expand(false)
    push([])
    focus(false)
    scope(-1)
    mode(false)
    identify('')
    current(c)
    filter({ kind: v === 'doc' ? 'doc' : 'page', ...r })
  }
  useEffect(() => {
    if (sessionId) {
      close()
      reset('access')
    }
  }, [sessionId])
  useEffect(() => {
    if (!props.active) return
    const handle = (ev: KeyboardEvent) => {
      if (
        (ev.metaKey || ev.ctrlKey) &&
        ev.key.toLowerCase() === 'k' &&
        !document.querySelector('[role=dialog]')
      ) {
        ev.preventDefault()
        ev.stopPropagation()
        show('search')
      }
    }
    document.addEventListener('keydown', handle, true)
    return () => document.removeEventListener('keydown', handle, true)
  }, [props.active])
  if (!lib)
    return (
      <div className="k-empty">
        {info.error || '正在读取知识库…'}
        <Btn tip="重新加载" onClick={refresh}>
          刷新
        </Btn>
      </div>
    )
  const shared = { call, epoch, lib, refresh, notify }
  const tags: string[] = rule.tags || []
  const chosen = (r: Row) =>
    reset(rule.kind, {
      ...rule,
      tags: tags.includes(r.id) ? tags.filter((t) => t !== r.id) : [...tags, r.id],
    })
  const folder = (r: Row) => reset(rule.kind, { folderId: r.id, folderName: r.name })
  const nav = (v: string, icon: ReactNode, n?: number) => (
    <Btn
      className="nav"
      tip={'查看' + views[v]}
      aria-current={
        (v === view || (v === 'source' && view === 'publish')) &&
        !collection &&
        !rule.state &&
        rule.folderId === undefined &&
        !tags.length
          ? 'page'
          : undefined
      }
      onClick={() => reset(v)}
    >
      {icon}
      {views[v]}
      {n !== undefined && <small>{n}</small>}
    </Btn>
  )
  const rail = (
    <div className="rail k-rail">
      <div className="k-bar">
        <Btn
          className="nav k-switch"
          tip="切换知识库"
          onClick={() => {
            expand(false)
            switcher()
          }}
        >
          <Library />
          <span className="k-truncate">{lib.name}</span>
          <ChevronDown />
        </Btn>
        <Btn tip="知识库设置" className="icon" onClick={() => reset('settings')}>
          <Settings2 />
        </Btn>
      </div>
      <nav className="scroll">
        {nav('doc', <Files />, lib.docs)}
        {nav('page', <BookOpen />, lib.pages)}
        {nav('graph', <Network />)}
        {nav('draft', <Inbox />, lib.drafts + lib.stale + lib.issues + lib.failedTasks)}
        <Section
          title="分类目录"
          action={
            <>
              <Btn className="icon ml-auto" tip="搜索所有目录" onClick={() => modal('dirs')}>
                <Search />
              </Btn>
              <Btn className="icon" tip="新建目录" onClick={() => modal('folder')}>
                <Plus />
              </Btn>
            </>
          }
        >
          <Btn
            className="nav"
            tip="查看未分类内容"
            aria-pressed={rule.folderId === ''}
            onClick={() => folder({ id: '', name: '未分类' })}
          >
            <Folder />
            未分类
          </Btn>
          <Folders
            call={call}
            epoch={epoch}
            current={rule.folderId}
            choose={folder}
            edit={(r) => modal('folder', r)}
          />
        </Section>
        <Section
          title="智能集合"
          action={
            <Btn className="icon" tip="将当前筛选保存为智能集合" onClick={() => modal('collection')}>
              <Plus />
            </Btn>
          }
        >
          {['star', 'recent', 'review'].map((v, j) => (
            <Btn
              key={v}
              className="nav"
              tip={'查看' + states[v]}
              aria-pressed={rule.state === v && !collection}
              onClick={() => reset(v === 'review' ? 'page' : rule.kind, { state: v })}
            >
              {j === 0 ? <Star /> : j === 1 ? <Radio /> : <FilePenLine />}
              {states[v]}
            </Btn>
          ))}
          {rules.map((c) => (
            <div className="k-folder" key={c.id}>
              <Btn
                className="nav"
                tip={'查看集合 ' + c.name}
                aria-pressed={collection?.id === c.id}
                onClick={() => reset(c.rule.kind, c.rule, c)}
              >
                <Layers />
                <span className="k-truncate">{c.name}</span>
              </Btn>
              <Menu
                tip={'管理集合 ' + c.name}
                className="icon"
                items={[
                  { label: '用当前筛选更新', action: () => modal('collection', c) },
                  { label: '删除集合', action: () => modal('deleteCollection', c) },
                ]}
              >
                <Ellipsis />
              </Menu>
            </div>
          ))}
          {rulePager}
        </Section>
        <Section
          title="标签"
          action={
            <Btn tip="按多个标签筛选" className="icon" onClick={() => modal('filters')}>
              <SlidersHorizontal />
            </Btn>
          }
        >
          {lib.pins.map((t: Row) => (
            <Btn
              key={t.id}
              className="nav"
              tip={'筛选标签 ' + t.label}
              aria-pressed={tags.includes(t.id)}
              onClick={() => chosen(t)}
            >
              <Hash />
              <span className="k-truncate">{t.label}</span>
            </Btn>
          ))}
          {nav('tags', <Tags />, lib.tags)}
        </Section>
      </nav>
      <div className="k-bottom">
        {nav('source', <Database />)}
        {nav('access', <Boxes />)}
      </div>
    </div>
  )
  const title = rule.issue
    ? '提取失败或失联'
    : collection?.name || rule.folderName || states[rule.state] || views[view]
  function ask() {
    if (!question.trim()) return
    modal('ask', { question: question.trim() })
    type('')
  }
  const usableDocs = lib.docs - lib.issues
  const fromDoc = usableDocs > 0 && (
    <Btn tip="选择原文，整理为知识主题" onClick={() => modal('fromDoc')}>
      <Files />
      从资料整理
    </Btn>
  )
  const writePage = (
    <Btn
      tip="从空白新建知识主题"
      onClick={() => modal('edit', { folderId: rule.folderId, folder: rule.folderName })}
    >
      <FilePenLine />
      写知识主题
    </Btn>
  )
  const drafts = lib.drafts > 0 && (
    <Btn
      tip="审核待发布的知识主题草稿"
      onClick={() => {
        review('pending')
        reset('draft')
      }}
    >
      <Inbox />
      待审草稿 {lib.drafts}
    </Btn>
  )
  const empty = !items.length && !loading
  return (
    <div
      className={'k-app' + (full ? ' k-full' : '')}
      onDragOver={(e) => {
        if (!dialog && e.dataTransfer.types.includes('Files')) e.preventDefault()
      }}
      onDrop={(e) => {
        if (e.dataTransfer.files.length) {
          e.preventDefault()
          if (!dialog) modal('upload', { files: Array.from(e.dataTransfer.files) })
        }
      }}
    >
      {!small && !collapsed && !full && rail}
      {small && drawer && (
        <Modal title="知识库导航" className="sidebar-modal" close={() => expand(false)}>
          {rail}
        </Modal>
      )}
      <main className="k-main">
        {!full && (
          <div className="k-bar k-top">
            <Btn
              tip={small ? '打开知识库导航' : collapsed ? '展开知识库导航' : '收起知识库导航'}
              className="icon"
              onClick={() => (small ? expand(true) : collapse(!collapsed))}
            >
              <PanelLeft />
            </Btn>
            <Btn tip="切换知识库" className="k-crumb" onClick={switcher}>
              <span className="k-truncate">{lib.name}</span>
              <ChevronDown />
            </Btn>
            <span className="k-hint">/</span>
            <strong className="k-truncate">{title}</strong>
            <div className="k-inline ml-auto">
              {listing && !draft && (
                <>
                  <Btn className="icon" tip="全库检索 · ⌘ K / Ctrl K" onClick={() => modal('search')}>
                    <Search />
                  </Btn>
                  <Btn
                    className="icon"
                    tip={graph ? '切换为列表' : '切换为图谱'}
                    onClick={() => {
                      reset(graph ? (relationMap ? 'doc' : 'page') : 'graph')
                    }}
                  >
                    {graph ? <List /> : <Network />}
                  </Btn>
                  {!relationMap && (
                    <Btn
                      className="icon"
                      tip="筛选标签与关系"
                      aria-pressed={tags.length > 0}
                      onClick={() => modal('filters')}
                    >
                      <SlidersHorizontal />
                    </Btn>
                  )}
                </>
              )}
              {view === 'source' && (
                <Btn tip="查看整理与发布" onClick={() => reset('publish')}>
                  <Sparkles />
                  自动整理
                </Btn>
              )}
              {view === 'publish' && (
                <Btn tip="返回知识源" onClick={() => reset('source')}>
                  <ArrowLeft />
                  知识源
                </Btn>
              )}
              <Btn tip="刷新当前知识库" className="icon" onClick={refresh}>
                <RefreshCw />
              </Btn>
              {listing && (
                <Menu
                  tip="新建知识或添加资料"
                  className="primary"
                  align="end"
                  items={[
                    { label: '添加文件', icon: <Files />, action: () => modal('upload') },
                    {
                      label: '新建知识主题',
                      icon: <FilePenLine />,
                      action: () => modal('edit', { folderId: rule.folderId, folder: rule.folderName }),
                    },
                    {
                      label: '添加原始资料',
                      icon: <Files />,
                      action: () =>
                        modal('edit', { manual: true, folderId: rule.folderId, folder: rule.folderName }),
                    },
                    { label: '配置知识源', icon: <Database />, action: () => reset('source') },
                  ]}
                >
                  <Plus />
                  <span>新建</span>
                </Menu>
              )}
            </div>
          </div>
        )}
        <div className="k-work">
          {lib.offline ? (
            <div className="k-empty">
              <HardDrive />
              <h2>知识库存储离线</h2>
              <p className="k-danger">{lib.offline}</p>
              <Btn tip="重新检查知识库存储" onClick={refresh}>
                <RefreshCw />
                重新连接
              </Btn>
              <Btn tip="使用其他知识库" onClick={switcher}>
                切换知识库
              </Btn>
            </div>
          ) : view === 'publish' ? (
            <PublishCenter
              libraryId={lib.id}
              call={call}
              notify={notify}
              open={(r) => {
                reset(r.kind)
                open(r)
              }}
            />
          ) : view === 'source' ? (
            <SourceManager
              onOpen={(r) => {
                reset(r.kind)
                open(r)
              }}
              libraryId={id}
              libraryName={lib.name}
              call={remote}
              pickDirectory={pickDirectory}
              notify={notify}
              onFiles={(sourceId) => {
                reset('doc', { sourceId })
                refresh()
              }}
            />
          ) : view === 'access' ? (
            <Access {...shared} sessionId={sessionId} />
          ) : view === 'settings' ? (
            <Settings
              {...shared}
              storageCall={remote}
              pickDirectory={pickDirectory}
              removed={() => change('')}
            />
          ) : view === 'tags' ? (
            <TagManager {...shared} choose={(t) => reset('page', { tags: [t.id] })} />
          ) : (
            <>
              <div className="k-column">
                {graph && !full && (
                  <RelationModes
                    mode={mapMode}
                    change={(v) => {
                      if (v === mapMode) return
                      push([])
                      setMap(v)
                      setConcept('')
                      mode(false)
                      scope(-1)
                    }}
                  />
                )}
                {draft && (
                  <div className="k-tasks">
                    {!!lib.issues && (
                      <Btn
                        tip="查看提取失败和失联的资料"
                        className="k-danger"
                        onClick={() => reset('doc', { issue: true })}
                      >
                        <Files />
                        提取失败或失联 {lib.issues}
                      </Btn>
                    )}
                    {!!lib.stale && (
                      <Btn tip="核对资料变化的知识主题" onClick={() => reset('page', { state: 'review' })}>
                        <BookOpen />
                        引用待核对 {lib.stale}
                      </Btn>
                    )}
                    {!!lib.failedTasks && (
                      <Btn tip="重试整理失败的任务" onClick={() => reset('publish')}>
                        <Sparkles />
                        整理失败 {lib.failedTasks}
                      </Btn>
                    )}
                    <span className="k-hint">待审草稿 {lib.drafts}</span>
                  </div>
                )}
                {!graph && (
                  <div className="k-bar k-tools">
                    <Filter
                      query={rule.query || ''}
                      hint={draft ? '搜索草稿标题' : '搜索标题、标签或正文'}
                      set={(query) => filter({ ...rule, query })}
                    />
                    {draft ? (
                      <Menu
                        tip="按审核状态筛选"
                        items={Object.keys(reviews).map((v) => ({
                          label: reviews[v],
                          selected: draftState === v,
                          action: () => review(v),
                        }))}
                      >
                        {reviews[draftState]}
                        <ChevronDown />
                      </Menu>
                    ) : (
                      <>
                        {view === 'doc' && !!lib.docs && (
                          <Btn tip="添加资料" onClick={() => modal('upload')}>
                            <Plus />
                            <span className="k-time">添加资料</span>
                          </Btn>
                        )}
                        <Menu
                          tip="筛选内容状态"
                          items={Object.keys(states).map((v) => ({
                            label: states[v],
                            selected: (rule.state || 'all') === v,
                            action: () => filter({ ...rule, state: v }),
                          }))}
                        >
                          {states[rule.state || 'all']}
                          <ChevronDown />
                        </Menu>
                        {(tags.length > 0 ||
                          rule.issue ||
                          rule.sourceId ||
                          rule.folderId !== undefined ||
                          rule.state ||
                          rule.relation) && (
                          <Btn tip="清除所有筛选" className="icon" onClick={() => reset(view)}>
                            <X />
                          </Btn>
                        )}
                        <Btn className="icon" tip="保存当前筛选为集合" onClick={() => modal('collection')}>
                          <Layers />
                        </Btn>
                      </>
                    )}
                  </div>
                )}
                {view === 'doc' && !!lib.docs && (
                  <div className="k-docbar">
                    <span>
                      {lib.docs - lib.issues} 份可用
                      {lib.pendingIndex ? ' · ' + lib.pendingIndex + ' 份建索引中' : ''}
                    </span>
                    {rule.issue && items.length > 0 ? (
                      <Btn tip="批量重试本页异常资料" onClick={() => modal('repair', { items })}>
                        <RefreshCw />
                        批量重试
                      </Btn>
                    ) : (
                      !!lib.issues && (
                        <Btn
                          tip="只看无法使用的资料"
                          className="k-danger"
                          onClick={() => reset('doc', { issue: true })}
                        >
                          {lib.issues} 份异常
                        </Btn>
                      )
                    )}
                    <Btn tip="按来源设置整理与发布策略" className="ml-auto" onClick={() => reset('publish')}>
                      <Sparkles />
                      整理与发布
                    </Btn>
                  </div>
                )}
                {view === 'page' && !!lib.pages && (
                  <div className="k-docbar">
                    <span>{lib.pages} 篇已发布</span>
                    {drafts}
                    <span className="ml-auto" />
                    {fromDoc}
                    {writePage}
                  </div>
                )}
                {relationMap ? (
                  <Relations
                    {...shared}
                    key={mapMode}
                    mode={mapMode}
                    initial={initialConcept}
                    expandConcept={(name) => {
                      setConcept(name)
                      setMap('concept')
                    }}
                    full={full}
                    focus={focus}
                    active={props.active}
                    reading={!!target}
                    open={(r) => {
                      focus(false)
                      open(r)
                    }}
                    ask={(name) =>
                      modal('ask', { question: '请根据本库原文解释「' + name + '」，并列出出处。' })
                    }
                    upload={() => modal('upload')}
                    source={(sourceId) => reset('doc', { sourceId })}
                  />
                ) : graph ? (
                  <Graph
                    pages={pages}
                    edges={data.edges}
                    active={pages.find((p) => p.id === identity) || pages[0]}
                    select={(p) => open({ id: p.id })}
                    filter={() => modal('filters')}
                    filtered={!!tags.length || !!rule.relation}
                    reset={() => reset('graph')}
                    full={full}
                    toggleFull={() => focus(!full)}
                    local={local}
                    mode={mode}
                    groups={data.groups}
                    group={group}
                    scope={scope}
                  />
                ) : (
                  <div className="scroll k-list" key={items[0]?.id || 'none'}>
                    {items.map((r) => (
                      <Btn
                        key={r.id}
                        className="k-result"
                        aria-pressed={target?.id === r.id}
                        tip={'打开「' + r.title + '」'}
                        onClick={() => open({ id: r.id, kind: draft ? 'draft' : r.kind, query: rule.query })}
                      >
                        {draft ? (
                          <Inbox />
                        ) : r.kind === 'doc' ? (
                          status[r.status] && !waitingForImage(r) ? (
                            <Inbox className="k-danger" />
                          ) : (
                            <Files />
                          )
                        ) : (
                          <BookOpen />
                        )}
                        <span className="k-summary">
                          <b className="k-truncate">{r.title}</b>
                          <span className="k-truncate">
                            {r.kind === 'doc' ? (
                              r.error ? (
                                <span className={waitingForImage(r) ? 'k-hint' : 'k-danger'}>{r.error}</span>
                              ) : (
                                (r.source || '手动添加') +
                                ' · ' +
                                (r.indexing
                                  ? '正在建立索引'
                                  : r.status === 'available'
                                    ? r.quality === 'partial'
                                      ? '部分收录'
                                      : r.quality === 'sparse'
                                        ? '正文覆盖率过低'
                                        : '可提问'
                                    : '原文不可用') +
                                ' · ' +
                                r.citations +
                                ' 个引用页'
                              )
                            ) : (
                              r.summary?.replace(/[#*>\n]/g, ' ') || r.folder
                            )}
                          </span>
                        </span>
                        {!!r.review && <span className="k-danger">待核对</span>}
                        {waitingForImage(r) ? (
                          <span className="k-hint">待识别</span>
                        ) : (
                          status[r.status] && <span className="k-danger">{status[r.status]}</span>
                        )}
                        {!!r.star && <Star fill="currentColor" />}
                        <span className="k-hint k-truncate k-tags">
                          {r.tags
                            ?.slice(0, 2)
                            .map((t: Row) => '#' + t.label)
                            .join(' ') || r.origin}
                        </span>
                        <span className="k-hint k-time">{date(r.updated)}</span>
                        <ChevronRight />
                      </Btn>
                    ))}
                    {empty &&
                    (rule.query ||
                      rule.sourceId ||
                      rule.issue ||
                      rule.folderId !== undefined ||
                      tags.length ||
                      rule.state) ? (
                      <div className="k-empty">
                        <Search />
                        <h2>「{title}」没有匹配内容</h2>
                        <div className="k-inline">
                          <Btn
                            tip="清除当前筛选并保留搜索词"
                            onClick={() => reset(view, { query: rule.query })}
                          >
                            清除筛选
                          </Btn>
                          <Btn
                            tip="扩大到本库全部原始资料"
                            className="primary"
                            onClick={() => reset('doc', { query: rule.query })}
                          >
                            查全部资料
                          </Btn>
                        </div>
                      </div>
                    ) : (
                      empty &&
                      (view === 'page' ? (
                        <div className="k-empty k-page-intro">
                          <BookOpen />
                          <h2>还没有知识主题</h2>
                          <p>开启自动整理后，系统按主题合并多份资料里的事实并保留出处。问原文无需先整理。</p>
                          <div className="k-inline">
                            <Btn
                              tip="按知识源设置自动整理和发布"
                              className="primary"
                              onClick={() => reset('publish')}
                            >
                              <Sparkles />
                              设置自动整理
                            </Btn>
                            {usableDocs ? (
                              <Btn tip="直接询问原始资料" onClick={() => modal('ask')}>
                                <Search />
                                问原文
                              </Btn>
                            ) : (
                              <Btn tip="添加资料" onClick={() => modal('upload')}>
                                <Plus />
                                添加资料
                              </Btn>
                            )}
                          </div>
                          <div className="k-inline">
                            {fromDoc}
                            {writePage}
                            {drafts}
                          </div>
                        </div>
                      ) : (
                        <div className="k-empty">
                          <BookOpen />
                          <h2>
                            {draft ? '没有符合条件的草稿' : lib.docs ? '暂无匹配内容' : '从第一份资料开始'}
                          </h2>
                          {!draft && (
                            <>
                              <p className="k-hint">选择文件或拖到这里。导入后即可问原文，无需先发布。</p>
                              <div className="k-inline">
                                <Btn className="primary" tip="添加资料" onClick={() => modal('upload')}>
                                  <Plus />
                                  添加资料
                                </Btn>
                                <Btn tip="管理本库的知识来源" onClick={() => reset('source')}>
                                  <Database />
                                  配置知识源
                                </Btn>
                                <Btn
                                  tip="手动添加一份原始资料"
                                  onClick={() => modal('edit', { manual: true })}
                                >
                                  <Plus />
                                  录入资料
                                </Btn>
                              </div>
                            </>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                )}
                {!relationMap && pager}
                {!draft && !full && (
                  <div className="k-ask">
                    <span>
                      <Sparkles />
                    </span>
                    <input
                      value={question}
                      maxLength={500}
                      aria-label="询问知识库"
                      placeholder={'询问「' + lib.name + '」…'}
                      onChange={(e) => type(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) ask()
                      }}
                    />
                    <Btn className="icon" tip="询问当前知识库" disabled={!question.trim()} onClick={ask}>
                      <ArrowUp />
                    </Btn>
                  </div>
                )}
              </div>
              {target && !full && (
                <Reader
                  {...shared}
                  sessionId={sessionId}
                  target={target}
                  open={open}
                  back={() => {
                    push(stack.slice(0, -1))
                    if (target.lookup) show('search')
                  }}
                  close={() => push([])}
                  edit={(r) => modal('edit', r)}
                  ask={(r) => modal('ask', r)}
                />
              )}
            </>
          )}
        </div>
      </main>
      {dialog === 'fromDoc' && (
        <Choose
          title="选择要整理的原文"
          call={call}
          op="browse.list"
          input={{ kind: 'doc', onlyAvailable: true }}
          close={close}
          select={(r) => {
            close()
            open({ id: r.id, kind: 'doc', preparePage: true })
          }}
        />
      )}
      {dialog === 'repair' && <RetryImports call={call} rows={seed.items} close={close} refresh={refresh} />}
      {dialog === 'upload' && (
        <Intake
          call={call}
          lib={lib}
          files={seed.files}
          folder={rule.folderId}
          close={close}
          done={(_, r) => {
            close()
            reset('doc')
            refresh()
            if (r?.id) open({ ...r, kind: 'doc' })
            notify(
              r.duplicate
                ? '已收录，打开已有资料'
                : waitingForImage(r)
                  ? '图片已保存，可在「提取与图片」识别或解析'
                  : r.status === 'error'
                    ? '已保留原件，请检查提取失败原因'
                    : '已加入本库',
            )
          }}
          paste={() => modal('edit', { manual: true, folderId: rule.folderId, folder: rule.folderName })}
          source={() => {
            close()
            reset('source')
          }}
        />
      )}
      {dialog === 'search' && (
        <Lookup
          call={call}
          state={lookup}
          keep={keepLookup}
          lib={lib}
          close={close}
          open={(r) => {
            close()
            if (full) focus(false)
            if (!listing || draft) reset(r.kind)
            open({ ...r, lookup: true })
          }}
        />
      )}
      {dialog === 'dirs' && (
        <Choose
          title="选择分类目录"
          op="folder.list"
          call={call}
          select={(r) => {
            folder(r)
            close()
          }}
          close={close}
        />
      )}
      {dialog === 'folder' && (
        <FolderDialog
          {...shared}
          seed={seed}
          close={close}
          done={() => {
            refresh()
            close()
            expand(false)
            reset(rule.kind)
          }}
        />
      )}
      {dialog === 'filters' && (
        <FilterDialog
          call={call}
          rule={rule}
          close={close}
          apply={(r) => {
            if (!listing || draft) reset(r.kind, r)
            else filter(r)
            expand(false)
            close()
          }}
        />
      )}
      {dialog === 'ask' && (
        <Ask seed={seed} call={call} lib={lib} close={close} open={open} edit={(r) => modal('edit', r)} />
      )}
      {dialog === 'edit' && (
        <Editor
          {...shared}
          seed={seed}
          close={close}
          done={(id, kind) => {
            close()
            if (kind) reset(kind)
            if (id) open({ id, kind })
          }}
        />
      )}
      {dialog === 'collection' && (
        <NameDialog
          title={seed.id ? '更新智能集合' : '保存智能集合'}
          description="按当前目录、内容类型、状态、搜索词和标签自动更新。"
          initial={seed.name}
          close={close}
          save={async (name) => {
            await call('collection.save', { name, rule, id: seed.id, expectedRevision: seed.version })
            refresh()
            close()
          }}
        />
      )}
      {dialog === 'deleteCollection' && (
        <Modal title="删除智能集合？" description="保留所有知识主题和原始资料。" close={close}>
          <Save
            tip="确认删除集合"
            run={async () => {
              await call('collection.delete', { id: seed.id, expectedRevision: seed.version })
              reset('page')
              close()
              refresh()
            }}
          >
            删除
          </Save>
        </Modal>
      )}
    </div>
  )
}

function Lookup({
  call,
  state,
  keep,
  close,
  open,
  lib,
}: {
  call: Call
  state: Row
  keep: (s: Row) => void
  close: () => void
  open: (r: Row) => void
  lib: Row
}) {
  const { query, kind, local } = state
  const list = useRef<HTMLDivElement>(null)
  const { value, error } = useData(call, query.trim() ? 'search' : '', {
    query,
    both: kind === 'both',
    raw: kind === 'doc',
    localOnly: !!local,
    limit: 20,
  })
  useEffect(() => {
    if (value && list.current) list.current.scrollTop = state.scroll || 0
  }, [value])
  return (
    <Modal title="全库检索" close={close} className="reading">
      <div className="k-inline">
        <Filter query={query} set={(q) => keep({ ...state, query: q, scroll: 0 })} hint="搜索整个知识库" />
        <Menu
          tip="选择检索范围"
          items={['both', 'doc', 'page'].map((k) => ({
            label: k === 'both' ? '全部内容' : views[k],
            selected: k === kind,
            action: () => keep({ ...state, kind: k, scroll: 0 }),
          }))}
        >
          {kind === 'both' ? '全部内容' : views[kind]}
          <ChevronDown />
        </Menu>
      </div>
      {lib.searchEndpoint && (
        <label className="k-hint">
          <input
            type="checkbox"
            checked={!!local}
            onChange={(e) => keep({ ...state, local: e.currentTarget.checked })}
          />{' '}
          仅在本机查找 · XERJ {lib.searchEndpoint.url}{' '}
          {lib.searchEndpoint.includeRaw ? '含原文' : '仅知识主题'}
        </label>
      )}
      {value?.warning && (
        <span className="k-danger" role="status">
          {value.warning}
        </span>
      )}
      <span className="k-hint">
        {error ||
          (value
            ? (value.mode === 'xerj' ? 'XERJ 与本地检索' : '本地关键词检索') +
              ' · ' +
              value.items.length +
              ' 条结果'
            : query.trim()
              ? '正在检索…'
              : '输入关键词，最多显示 20 条结果。')}
      </span>
      {value && !value.items.length && kind !== 'both' && (
        <Btn tip="在本库全部内容中查找" onClick={() => keep({ ...state, kind: 'both' })}>
          扩大范围
        </Btn>
      )}
      <div ref={list} className="k-list scroll k-hits">
        {value?.items.map((p: Row) => (
          <Btn
            key={[p.id, p.segment, p.offset].join(':')}
            className="k-result"
            tip={'查看 ' + p.name}
            onClick={() => {
              keep({ ...state, scroll: list.current?.scrollTop })
              open(p)
            }}
          >
            {p.kind === 'doc' ? <Files /> : <BookOpen />}
            <span className="k-summary">
              <b className="k-truncate">
                {p.name} · {p.kind === 'doc' ? p.locator : '知识主题'}
              </b>
              <span className="k-hit-body">{p.excerpt}</span>
            </span>
          </Btn>
        ))}
      </div>
    </Modal>
  )
}
function FilterDialog({
  rule,
  call,
  apply,
  close,
}: {
  rule: Row
  call: Call
  apply: (r: Row) => void
  close: () => void
}) {
  const [query, type] = useState(''),
    [r, set] = useState<Row>({ ...rule, tags: rule.tags || [] })
  const { items, pager } = usePages(call, 'tag.list', { query, limit: 30 })
  return (
    <Modal title="筛选标签与关系" close={close}>
      <Filter query={query} set={type} hint="搜索标签或别名" />
      <div className="k-choices scroll">
        {items.map((t) => (
          <Btn
            key={t.id}
            className="nav"
            aria-pressed={r.tags.includes(t.id)}
            tip={'切换标签 ' + t.label}
            onClick={() =>
              set({
                ...r,
                tags: r.tags.includes(t.id) ? r.tags.filter((id: string) => id !== t.id) : [...r.tags, t.id],
              })
            }
          >
            <Hash />
            {t.label}
            <small>{t.count}</small>
            {r.tags.includes(t.id) && <Check />}
          </Btn>
        ))}
        {!items.length && <p className="k-hint">暂无匹配标签</p>}
      </div>
      {pager}
      <label>
        <input type="checkbox" checked={!!r.all} onChange={(e) => set({ ...r, all: e.target.checked })} />{' '}
        同时包含已选标签（{r.tags.length}）
      </label>
      {rule.kind === 'page' && (
        <Input
          aria-label="关系类型"
          placeholder="关系类型，例如 依赖"
          value={r.relation || ''}
          onChange={(e) => set({ ...r, relation: e.target.value })}
        />
      )}
      <footer>
        <Btn tip="重置标签与关系筛选" onClick={() => set({ ...r, tags: [], all: false, relation: '' })}>
          重置
        </Btn>
        <Btn tip="应用筛选" className="primary" onClick={() => apply(r)}>
          应用
        </Btn>
      </footer>
    </Modal>
  )
}
export default function Panel(props: PanelProps) {
  const { call, active, sessionLibraryId } = props
  const [initial, init] = useState<Row>()
  const [dropped, drop] = useState<File[]>([])
  const [id, select] = useState<string>(),
    [dialog, modal] = useState(''),
    [alert, notify] = useState(''),
    [small, resize] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const [epoch, tick] = useState(0)
  useEffect(() => {
    if (active && sessionLibraryId) {
      select(sessionLibraryId)
      init(undefined)
      modal('')
    }
  }, [active, sessionLibraryId])
  useEffect(() => {
    if (!active || id !== undefined || sessionLibraryId) return
    const controller = new AbortController()
    const load = () => call('library.list', { limit: 1 }, controller.signal)
    load()
      .catch(async (err) => {
        if (controller.signal.aborted) throw err
        await new Promise((resolve) => setTimeout(resolve, 450))
        return load()
      })
      .then(
        (v) => {
          if (!controller.signal.aborted) select(v.items[0]?.id || '')
        },
        (e) => {
          if (!controller.signal.aborted) notify(e.message)
        },
      )
    return () => controller.abort()
  }, [active, id, call, epoch, sessionLibraryId])
  useEffect(() => {
    if (!alert) return
    const timer = setTimeout(() => notify(''), 4400)
    return () => clearTimeout(timer)
  }, [alert])
  useEffect(() => {
    if (!ref.current) return
    const root = ref.current
    const obs = new ResizeObserver(() => resize(root.clientWidth <= 740))
    obs.observe(root)
    const theme = () => {
      const dark =
        getComputedStyle(root.parentElement!).colorScheme === 'dark' ||
        !!root.closest('.dark,[data-theme="dark"]:not(.dsk-root)') ||
        Number(getComputedStyle(root.parentElement!).color.match(/^rgb\((\d+)/)?.[1]) > 170
      const current = dark ? 'dark' : 'light'
      for (const el of document.querySelectorAll<HTMLElement>('.dsk-root'))
        if (el.dataset.theme !== current) el.dataset.theme = current
    }
    const mo = new MutationObserver(theme)
    for (let p: HTMLElement | null = root.parentElement; p; p = p.parentElement)
      mo.observe(p, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] })
    mo.observe(document.body, { childList: true })
    theme()
    return () => {
      obs.disconnect()
      mo.disconnect()
    }
  }, [active])
  const close = () => modal('')
  const change = (v: string) => {
    close()
    init(undefined)
    select(v || undefined)
    tick((x) => x + 1)
  }
  return (
    <div
      ref={ref}
      className="dsk-root"
      lang="zh-CN"
      onDragOver={(e) => {
        if (id === '' && !dialog && e.dataTransfer.types.includes('Files')) e.preventDefault()
      }}
      onDrop={(e) => {
        if (id === '' && !dialog && e.dataTransfer.files.length) {
          e.preventDefault()
          drop(Array.from(e.dataTransfer.files))
          modal('upload')
        }
      }}
    >
      {id ? (
        <Workspace
          key={id}
          {...props}
          initial={initial}
          id={id}
          change={change}
          switcher={() => modal('switch')}
          small={small}
          notify={notify}
        />
      ) : dialog === 'storage' ? (
        <main className="k-main k-storage-home">
          <div className="k-bar">
            <Btn className="icon" tip="返回知识库首页" onClick={close}>
              <ArrowLeft />
            </Btn>
            <strong>存储管理</strong>
          </div>
          <div className="k-settings scroll">
            <Storage
              call={call}
              epoch={epoch}
              refresh={() => tick((x) => x + 1)}
              notify={notify}
              pickDirectory={props.pickDirectory}
            />
          </div>
        </main>
      ) : (
        <div className="k-empty">
          <Library />
          <h2>{id === undefined ? '正在打开知识库…' : '创建你的第一个知识库'}</h2>
          {id === '' ? (
            <>
              <p className="k-hint">每个库单独管理资料、分类、同步和会话权限。</p>
              <div className="k-inline">
                <Btn
                  className="primary"
                  tip="添加资料"
                  onClick={() => {
                    drop([])
                    modal('upload')
                  }}
                >
                  <Plus />
                  添加资料
                </Btn>
                <Btn tip="新建知识库" onClick={() => modal('create')}>
                  <Plus />
                  新建知识库
                </Btn>
                <Btn tip="管理全局存储" onClick={() => modal('storage')}>
                  <HardDrive />
                  存储管理
                </Btn>
              </div>
            </>
          ) : (
            <Btn tip="重试连接" onClick={() => tick((x) => x + 1)}>
              重新连接
            </Btn>
          )}
        </div>
      )}
      {dialog === 'upload' && (
        <Intake
          call={call}
          files={dropped}
          close={close}
          done={(l, r) => {
            change(l)
            init({ ...r, kind: 'doc' })
          }}
        />
      )}
      {dialog === 'switch' && (
        <Choose
          title="切换知识库"
          op="library.list"
          call={call}
          close={close}
          select={(r) => change(r.id)}
          selected={id ? [id] : []}
          extra={
            <Btn tip="新建知识库" onClick={() => modal('create')}>
              <Plus />
              新建知识库
            </Btn>
          }
        />
      )}
      {dialog === 'create' && (
        <NameDialog
          title="新建知识库"
          label="创建"
          description="创建后可录入文字，或配置要定期更新的知识源。"
          close={close}
          save={async (name) => {
            const data = await call('library.create', { name, requestId: crypto.randomUUID() })
            change(data.id)
          }}
        />
      )}
      {alert && (
        <div className="k-toast" role="status">
          {alert}
        </div>
      )}
    </div>
  )
}
