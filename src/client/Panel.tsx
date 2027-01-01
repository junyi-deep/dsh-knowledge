import { useDefaultModel } from './ModelConsent'
import { useDocumentBatch } from './DocumentBatch'
import { ProjectFilter } from './ProjectFilter'
import { Trash, LifecycleFilters, lifecycleLabels, clearFilters, filterLabels } from './Lifecycle'
import { waitingForImage, mediaLabels, mediaNotice } from './upload'
import {
  Activity,
  useMemo,
  useState,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from 'react'
import {
  ArrowLeft,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Database,
  Ellipsis,
  FileCode2,
  Files,
  Hash,
  HardDrive,
  Inbox,
  Library,
  List,
  Network,
  PanelLeft,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  SlidersHorizontal,
  Trash2,
  Tags,
  X,
} from 'lucide-react'
import { Btn, Menu, Modal } from '../ui'
import { Intake } from './Intake'
import Relations, { RelationModes, type MapMode } from './Relations'
import SourceManager, { SourceForm } from './SourceManager'
import { Settings, GlobalSettings } from './Settings'
import { Lookup } from './Lookup'
import { Ask, Editor, Reader } from './Reader'
import { AnalyzeTags, useTagAccess } from './Tags'
import {
  Choose,
  Save,
  NameDialog,
  Filter,
  useData,
  usePages,
  useStableRows,
  date,
  type PanelProps,
  type Shared,
  type Row,
  type Call,
} from './common'

// On a narrow screen DSH keeps its collapsed drawer mounted as a dialog.
// It is modal only while expanded. Do not suppress search or updates behind it.
const blockingDialog = () =>
  document.querySelector(
    '[role=dialog]:not([data-shortcut-modal=sidebar]:not([aria-modal=true])):not([data-ending-style]):not([aria-hidden=true])',
  )
const views: Row = {
  search: '知识搜索',
  doc: '全部资料',
  source: '知识源',
  settings: '知识库设置',
  graph: '知识图谱',
  tags: '标签管理',
}
const states: Row = {
  all: '全部',
  recent: '最近 7 天',
  untagged: '无标签',
}
const status: Row = { ...lifecycleLabels, error: '解析失败', missing: '已缺失' }
const contents: Row = { all: '全部', docs: '文档', code: '代码' }
function TagManager({ call, lib, refresh, choose, notify }: Shared & { choose: (v: Row) => void }) {
  const [q, set] = useState(''),
    [edit, show] = useState<Row>(),
    [merge, select] = useState<Row>(),
    [dest, to] = useState<Row>()
  const [analyze, showAnalysis] = useState(false)
  // Index progress polls don't invalidate a tag cursor. Only a new catalog
  // revision or a query change should take the user back to the first page.
  const { items, pager, loading, page } = usePages(call, 'tag.list', { query: q, limit: 30 }, lib.seq)
  async function submit(t: Row, props: Row) {
    await call(props.target ? 'tag.merge' : 'tag.save', { id: t.id, expectedRevision: t.version, ...props })
    show(undefined)
    select(undefined)
    to(undefined)
    refresh()
  }
  return (
    <div className="k-settings scroll">
      <div className="k-inline k-tag-toolbar">
        <Filter query={q} set={set} hint="搜索标签或别名" />
        <Btn
          className="primary"
          aria-label="同步分析"
          tip="同步分析本库资料，预览并选择要添加的标签"
          onClick={() => showAnalysis(true)}
        >
          <RefreshCw />
          同步分析
        </Btn>
      </div>
      <p className="k-hint">点击标签查看资料。可将常用标签固定到列表顶部，重命名时会保留旧名称。</p>
      {!items.length && (
        <p className="k-hint">
          {loading
            ? '正在读取…'
            : q
              ? '没有匹配的标签'
              : '暂无标签。可同步分析本库，或打开资料手动添加标签。'}
        </p>
      )}
      {analyze && (
        <AnalyzeTags call={call} refresh={refresh} notify={notify} close={() => showAnalysis(false)} />
      )}
      <div className="k-settings-list scroll" key={page}>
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
              tip={t.pin ? '取消固定' : '固定到列表顶部'}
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
      </div>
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
            description="已有标记会一起更新，旧名称保留为别名。"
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
function Workspace(
  props: PanelProps & {
    id: string
    change: (id: string) => void
    switcher: () => void
    trash: () => void
    notify: (s: string) => void
    initial?: Row
    small: boolean
  },
) {
  const { id, call: remote, notify, change, small, pickDirectory, sessionId, switcher } = props
  const [epoch, tick] = useState(0),
    refresh = useCallback(() => tick((v) => v + 1), [])
  const scopedCall = useCallback<Call>(
    (op, input, signal) => remote(op, { ...input, libraryId: id }, signal),
    [remote, id],
  )
  const { call, approve, dialog: accessReview } = useTagAccess(scopedCall)
  const info = useData(call, 'library.info', {}, epoch)
  const last = useRef<Row>(undefined)
  const lib = info.error ? undefined : info.value || last.current
  useEffect(() => {
    if (info.value) last.current = info.value
  }, [info.value])
  useEffect(() => {
    if (
      !props.active ||
      !info.value ||
      info.value.offline ||
      !(info.value.pendingIndex || info.value.pendingFiles)
    )
      return
    const timer = setTimeout(refresh, info.value.pendingIndex ? 2500 : 10000)
    return () => clearTimeout(timer)
  }, [info.value, refresh, props.active])
  const [backToSource, returnSource] = useState(false)
  const [sourceEntry, startSource] = useState<string | undefined>(props.initial?.initialSource)
  const [watchModels, watchModelSettings] = useState(false)
  const [settingsTab, selectSettingsTab] = useState(sessionId ? '使用权限' : '基本信息')
  const [destination, setView] = useState(
      sessionId
        ? 'settings'
        : props.initial?.initialSource
          ? 'source'
          : props.initial?.kind === 'doc'
            ? 'doc'
            : '',
    ),
    [rule, filter] = useState<Row>({ kind: 'doc' })
  const view =
    destination ||
    (lib?.available
      ? 'search'
      : lib?.hasSources && !lib?.docs && !lib?.pendingFiles && !lib?.pendingSources
        ? 'source'
        : 'doc')
  useEffect(() => {
    if (lib && !destination) setView(view)
  }, [lib, view, destination])
  const [stack, push] = useState<Row[]>(props.initial?.id ? [props.initial] : []),
    target = stack.at(-1)
  const [filterOpen, toggleFilters] = useState(false)
  const [dialog, show] = useState(''),
    [seed, setSeed] = useState<Row>({}),
    [drawer, expand] = useState(false),
    [collapsed, collapse] = useState(false)
  const [searchFocus, focusSearch] = useState(0),
    [full, focus] = useState(false)
  const [selectedMap, setMap] = useState<MapMode>()
  const [graphEpoch, checkGraph] = useState(0)
  const modes = useData(
    call,
    (view === 'doc' || view === 'graph') && lib?.available ? 'concept.views' : '',
    {},
    epoch + graphEpoch,
  ).value
  useEffect(() => {
    if (!modes?.pending || !props.active) return
    const timer = setTimeout(() => checkGraph((n) => n + 1), 1800)
    return () => clearTimeout(timer)
  }, [modes, props.active])
  const defaultMode: MapMode | undefined = modes?.combined
    ? 'combined'
    : modes?.code
      ? 'code'
      : modes?.concept
        ? 'concept'
        : modes?.source
          ? 'source'
          : undefined
  const mapMode: MapMode = selectedMap || defaultMode || 'concept'
  const [graphSource, setGraphSource] = useState('')
  const [initialConcept, setConcept] = useState('')
  const [searchOpened, keepSearch] = useState(false)
  useEffect(() => {
    if (view === 'source' && lib) startSource(undefined)
    if (view === 'search') keepSearch(true)
  }, [view, lib])
  const [lookup, keepLookup] = useState<Row>({ query: '' })
  const graph = view === 'graph',
    listing = graph || view === 'doc'
  // Synchronization can update the list in the background. Keep open editors stable.
  const watch =
    props.active &&
    (listing || view === 'source' || view === 'search' || watchModels) &&
    !target &&
    !dialog &&
    !drawer &&
    !full
  const sequence = info.value?.seq
  // Reading a document never invalidates a search or its evidence. Only
  // pages filtered by last use need to refresh independently of library writes.
  const watchUsage = view === 'doc' && !!(rule.unused || rule.usedBefore)
  const [usageEpoch, checkUsage] = useState(0)
  useEffect(() => {
    if (!watch || sequence == null) return
    const controller = new AbortController()
    let busy = false
    const check = async () => {
      if (busy || document.hidden || blockingDialog()) return
      busy = true
      try {
        const latest = await call('library.sequence', {}, controller.signal)
        if (controller.signal.aborted) return
        if (latest.seq !== sequence) refresh()
        else if (watchUsage) checkUsage((n) => n + 1)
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
  }, [call, refresh, sequence, watch, watchUsage])
  const {
    items,
    pager,
    loading,
    page,
    value: pageData,
    error: listError,
  } = usePages(
    call,
    'browse.list',
    { ...rule, nameOnly: true, limit: 50 },
    epoch + usageEpoch,
    view === 'doc',
  )
  const batch = useDocumentBatch(call, refresh, rule, !!(page || pageData?.nextCursor), approve)
  const counts = useData(
    call,
    view === 'doc' ? 'browse.counts' : '',
    { sourceId: rule.sourceId },
    epoch,
  ).value
  const readerCall = useCallback<Call>(
    async (op, input, signal) => {
      const result = await call(op, input, signal)
      if (op === 'item.manage' && input?.remove) batch.remember([result])
      return result
    },
    [call, batch.remember],
  )
  const listKey = JSON.stringify([rule, page])
  const position = useRef({ key: '', top: 0 })
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (list.current && position.current.key === listKey) list.current.scrollTop = position.current.top
  }, [view, listKey, loading])
  const listingRows = useStableRows(listKey, items)
  const panel = useRef<HTMLDivElement>(null)
  const origin = useRef<HTMLElement | null>(null)
  const rememberFocus = () => {
    if (document.activeElement instanceof HTMLElement) origin.current = document.activeElement
  }
  const dismissReader = (all = false) => {
    push(all ? [] : stack.slice(0, -1))
    if (!all && target?.returnAsk) {
      modal('ask', target.returnAsk)
      return
    }
    if (all || stack.length === 1) {
      if (rule.unused || rule.usedBefore) refresh()
      requestAnimationFrame(() => origin.current?.focus({ preventScroll: true }))
    }
  }
  const open = (r: Row) => {
    if (!target) rememberFocus()
    push((prev) => [...prev.slice(-19), { searchContext: target?.searchContext, ...r }])
  }
  const close = () => show('')
  const modal = (name: string, data: Row = {}) => {
    setSeed(data)
    show(name)
  }
  const reset = (v: string, r?: Row) => {
    if (view === 'source' && v !== 'source') refresh()
    if (v !== view || (v === 'doc' && r && !r.fixedSource)) returnSource(false)
    if (v !== 'doc') toggleFilters(false)
    selectSettingsTab('基本信息')
    setView(v)
    if (v === 'search') focusSearch((i) => i + 1)
    if (v === 'graph') {
      setGraphSource('')
      setMap(defaultMode)
      setConcept('')
    }
    expand(false)
    push([])
    focus(false)
    if (r) filter({ ...r, kind: 'doc' })
  }
  const consumed = useRef<number>(undefined)
  useLayoutEffect(() => {
    if (!props.settingsRequest || props.settingsRequest === consumed.current) return
    consumed.current = props.settingsRequest
    reset('settings')
    selectSettingsTab('使用权限')
  }, [props.settingsRequest])
  const fromSource = (v: string, r?: Row) => {
    reset(v, r)
    returnSource(true)
  }
  const codeSettings = () => {
    reset('settings')
    selectSettingsTab('CodeGraph')
  }
  useEffect(() => {
    if (!props.active || !lib || lib.offline) return
    const handle = (ev: KeyboardEvent) => {
      const command = (ev.metaKey || ev.ctrlKey) && !ev.altKey && !ev.shiftKey
      if (ev.key !== 'Escape' && !(command && ['f', 'k'].includes(ev.key.toLowerCase()))) return
      if (
        ev.defaultPrevented ||
        ev.isComposing ||
        ev.keyCode === 229 ||
        blockingDialog() ||
        document.querySelector(
          '[role=menu]:not([data-ending-style]):not([aria-hidden=true]), [role=listbox]:not([data-ending-style]):not([aria-hidden=true])',
        )
      )
        return
      if (command && ev.key.toLowerCase() === 'f' && target) {
        const find = panel.current?.querySelector<HTMLInputElement>('.k-reader input[type=search]')
        if (!find || !find.checkVisibility()) return
        ev.preventDefault()
        ev.stopImmediatePropagation()
        find.focus()
        find.select()
      } else if (command && ev.key.toLowerCase() === 'k') {
        ev.preventDefault()
        ev.stopImmediatePropagation()
        reset('search')
      } else if (ev.key === 'Escape' && (target || full)) {
        if (ev.target instanceof HTMLInputElement && ev.target.type === 'search' && ev.target.value) return
        ev.preventDefault()
        ev.stopImmediatePropagation()
        if (full) focus(false)
        else dismissReader()
      }
    }
    window.addEventListener('keydown', handle, true)
    return () => window.removeEventListener('keydown', handle, true)
  }, [props.active, view, target, full, lib])
  const currentModel = useDefaultModel(
    call,
    !!(props.active && lib && !lib.offline && (view === 'settings' || lib.model || lib.retrieval?.rerank)),
  )
  const modelLibrary = useMemo(() => lib && { ...lib, currentModel }, [lib, currentModel])
  if (!lib)
    return (
      <div className="k-empty">
        {props.returnToChat && (
          <Btn tip="返回会话" onClick={props.returnToChat}>
            <ArrowLeft />
            返回会话
          </Btn>
        )}
        {info.error || '正在读取知识库…'}
        {info.error && (
          <>
            <Btn tip="重新加载" onClick={refresh}>
              重试
            </Btn>
            <Btn tip="切换知识库" onClick={switcher}>
              切换知识库
            </Btn>
          </>
        )}
      </div>
    )
  const shared = { call, epoch, lib: modelLibrary, refresh, notify }
  const tags: string[] = rule.tags || []
  const labels = filterLabels(rule)
  const filtered = !!(rule.query || tags.length || Object.keys(labels).length)
  const nav = (v: string, icon: ReactNode) => (
    <Btn
      className="nav"
      tip={v === 'search' ? '知识搜索 · ⌘ K / Ctrl K' : v === 'settings' ? '知识库设置' : '查看' + views[v]}
      aria-current={v === view || (v === 'doc' && (graph || view === 'tags')) ? 'page' : undefined}
      onClick={() => reset(v, v === 'doc' ? {} : undefined)}
    >
      {icon}
      {views[v]}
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
      </div>
      <nav className="scroll">
        {nav('search', <Search />)}
        {nav('doc', <Files />)}
        {nav('source', <Database />)}
      </nav>
      <div className="k-bottom">
        <Btn
          tip="查看回收站"
          className="nav"
          onClick={() => {
            expand(false)
            props.trash()
          }}
        >
          <Trash2 />
          回收站
        </Btn>
        {nav('settings', <Settings2 />)}
      </div>
    </div>
  )
  const title =
    view !== 'doc'
      ? views[view]
      : rule.fixedSource
        ? (rule.sourceName || '当前来源') + ' · 已收录资料'
        : rule.issue
          ? '需要处理'
          : (tags.length
              ? rule.tagLabel && tags.length === 1
                ? '#' + rule.tagLabel
                : '已选 ' + tags.length + ' 个标签'
              : states[rule.state]) || views[view]
  const empty = !items.length && !loading && !listError
  return (
    <div
      ref={panel}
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
      {accessReview}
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
            {(small || collapsed) && (
              <>
                <Btn tip="切换知识库" className="k-crumb" onClick={switcher}>
                  <span className="k-truncate">{lib.name}</span>
                  <ChevronDown />
                </Btn>
                <span className="k-hint">/</span>
              </>
            )}
            {backToSource && (
              <Btn tip="返回知识源详情" className="icon" onClick={() => reset('source')}>
                <ArrowLeft />
              </Btn>
            )}
            {view === 'tags' && (
              <Btn tip="返回全部资料" className="icon" onClick={() => reset('doc')}>
                <ArrowLeft />
              </Btn>
            )}
            {props.returnToChat && (
              <Btn tip="返回会话" onClick={props.returnToChat}>
                <ArrowLeft />
                返回会话
              </Btn>
            )}
            <strong className="k-truncate">{title}</strong>
            <div className="k-inline ml-auto">
              {listing && !!(lib.docs || lib.hasSources) && (
                <>
                  {(graph || defaultMode) && (
                    <Btn
                      className="icon"
                      tip={graph ? '切换为列表' : '查看知识图谱'}
                      onClick={() => {
                        reset(graph ? 'doc' : 'graph')
                      }}
                    >
                      {graph ? <List /> : <Network />}
                    </Btn>
                  )}
                  {!graph && (
                    <Btn
                      className="icon"
                      tip="筛选与批量管理资料"
                      aria-expanded={filterOpen}
                      onClick={() => toggleFilters(!filterOpen)}
                    >
                      <Settings2 />
                    </Btn>
                  )}
                  {!graph && (
                    <Btn
                      className="icon"
                      tip="筛选标签"
                      aria-pressed={tags.length > 0}
                      onClick={() => modal('filters')}
                    >
                      <SlidersHorizontal />
                    </Btn>
                  )}
                </>
              )}
              {(listing || view === 'search') && !lib.offline && (
                <Btn
                  tip="添加文件、目录或 Git 地址"
                  aria-label="添加资料"
                  className="primary"
                  onClick={() => modal('upload')}
                >
                  <Plus />
                  <span>添加</span>
                </Btn>
              )}
            </div>
          </div>
        )}
        <div className="k-work">
          {!lib.offline && (view === 'source' || backToSource) && (
            <Activity mode={view === 'source' ? 'visible' : 'hidden'}>
              <SourceManager
                initialSource={sourceEntry}
                onOpen={(r) => {
                  fromSource(r.kind)
                  open(r)
                }}
                libraryId={id}
                libraryName={lib.name}
                call={remote}
                pickDirectory={pickDirectory}
                notify={notify}
                onCosts={() => {
                  fromSource('settings')
                  selectSettingsTab('模型与外发')
                }}
                onCodeSettings={() => {
                  codeSettings()
                  returnSource(true)
                }}
                onCodeGraph={(sourceId) => {
                  fromSource('graph')
                  setMap('code')
                  setGraphSource(sourceId)
                }}
                onFiles={(sourceId, content, sourceName) => {
                  fromSource('doc', { sourceId, sourceName, content, fixedSource: true })
                }}
              />
            </Activity>
          )}
          {!lib.offline && (view === 'search' || searchOpened) && (
            <Activity mode={view === 'search' ? 'visible' : 'hidden'}>
              <Lookup
                {...shared}
                state={lookup}
                keep={keepLookup}
                focusKey={searchFocus}
                open={(r) => {
                  if (r) rememberFocus()
                  push(r ? [r] : [])
                }}
                active={target}
                edit={(r) => modal('edit', r)}
                setup={(tab) => {
                  reset('settings')
                  selectSettingsTab(tab)
                }}
              />
            </Activity>
          )}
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
          ) : view === 'settings' ? (
            <Settings
              key={settingsTab}
              initialTab={settingsTab}
              watchModels={watchModelSettings}
              settingsRequest={props.settingsRequest}
              sessionId={sessionId}
              {...shared}
              openLibrary={change}
              trash={props.trash}
              storageCall={remote}
              pickDirectory={pickDirectory}
              removed={() => change('')}
            />
          ) : view === 'tags' ? (
            <TagManager
              {...shared}
              choose={(t) =>
                reset('doc', { ...rule, tags: [t.id], tagLabels: { [t.id]: t.label }, state: undefined })
              }
            />
          ) : (
            <>
              {listing && (
                <div className="k-column">
                  {graph && !full && (
                    <RelationModes
                      available={modes}
                      mode={mapMode}
                      change={(v) => {
                        if (v === mapMode) return
                        push([])
                        setMap(v)
                        setConcept('')
                      }}
                    />
                  )}
                  {view === 'doc' && !!lib.pendingSources && (
                    <div className="k-docbar" role="status">
                      <span>{lib.pendingSources} 个来源未添加</span>
                      <Btn tip="查看未添加的来源" onClick={() => modal('upload')}>
                        检查并重试
                      </Btn>
                    </div>
                  )}
                  {view === 'doc' && !!lib.pendingFiles && (
                    <div className="k-docbar" role="status">
                      <span>{lib.pendingFiles} 份文件尚未接收</span>
                      <Btn tip="检查上次未接收的文件" onClick={() => modal('upload')}>
                        查看批次
                      </Btn>
                    </div>
                  )}
                  {view === 'doc' && !!(lib.docs || lib.hasSources || filtered) && (
                    <div className="k-docbar" data-tip-side="bottom">
                      {!!items.length && batch.checkbox(items, '选择本页资料')}
                      <Filter
                        query={rule.query || ''}
                        set={(query) => filter({ ...rule, query })}
                        hint="按名称查找资料"
                      />
                      <ProjectFilter
                        call={call}
                        epoch={epoch}
                        sourceId={rule.sourceId}
                        projectId={rule.projectId}
                        choose={(projectId) => filter({ ...rule, projectId })}
                      />
                      {(!!lib.codeCount || !!rule.content) && (
                        <div role="group" aria-label="资料类型" className="k-content-types">
                          {Object.keys(contents).map((key) => (
                            <Btn
                              key={key}
                              aria-pressed={(rule.content || 'all') === key}
                              tip={key === 'all' ? '查看全部资料' : '仅查看' + contents[key]}
                              onClick={() => filter({ ...rule, content: key === 'all' ? undefined : key })}
                            >
                              {contents[key]}
                            </Btn>
                          ))}
                        </div>
                      )}
                      {!filtered && !rule.fixedSource && <span>{lib.available} 份可用</span>}
                      {counts &&
                        [
                          ['expired', '已过期', '查看已过期资料'],
                          ['soon', '30 天内到期', '查看未来 30 天到期资料'],
                          ['issue', '需要处理', '只看无法使用的资料'],
                          ['excluded', '已排除', '管理排除项'],
                        ].map(
                          ([key, label, tip]) =>
                            counts[key] > 0 && (
                              <Btn
                                key={key}
                                tip={tip}
                                onClick={() =>
                                  filter({
                                    ...clearFilters(rule),
                                    sourceId: rule.sourceId,
                                    sourceName: rule.sourceName,
                                    ...(key === 'expired' || key === 'soon'
                                      ? { validity: key }
                                      : { [key]: true }),
                                  })
                                }
                              >
                                {label} {counts[key]}
                              </Btn>
                            ),
                        )}
                      <div className="k-inline ml-auto">
                        <Menu
                          tip="筛选内容状态"
                          align="end"
                          items={Object.keys(states).map((v) => ({
                            label: states[v],
                            selected: (rule.state || 'all') === v,
                            action: () =>
                              filter({
                                ...rule,
                                state: v === 'all' ? undefined : v,
                                ...(v === 'untagged' && {
                                  tags: undefined,
                                  all: undefined,
                                  tagLabel: undefined,
                                }),
                              }),
                          }))}
                        >
                          {states[rule.state || 'all']}
                          <ChevronDown />
                        </Menu>
                        {filtered && (
                          <Btn tip="清除所有筛选" className="icon" onClick={() => filter(clearFilters(rule))}>
                            <X />
                          </Btn>
                        )}
                      </div>
                    </div>
                  )}
                  {!graph && filterOpen && <LifecycleFilters call={call} rule={rule} apply={filter} />}
                  {!graph && (Object.keys(labels).length > 0 || tags.length > 0) && (
                    <div className="k-docbar">
                      {Object.entries(labels).map(([key, label]) => (
                        <Btn
                          key={key}
                          tip={'移除条件 ' + label}
                          onClick={() =>
                            filter({
                              ...rule,
                              [key]: undefined,
                              ...(key === 'sourceId' ? { sourceName: undefined, projectId: undefined } : {}),
                            })
                          }
                        >
                          {label}
                          <X />
                        </Btn>
                      ))}
                      {tags.map((id, index) => (
                        <Btn
                          key={id}
                          tip={'移除标签条件 ' + (rule.tagLabels?.[id] || index + 1)}
                          onClick={() => filter({ ...rule, tags: tags.filter((t) => t !== id) })}
                        >
                          #{rule.tagLabels?.[id] || '标签 ' + (index + 1)}
                          <X />
                        </Btn>
                      ))}
                    </div>
                  )}
                  {!graph && batch.bar}
                  {graph ? (
                    <Relations
                      {...shared}
                      key={mapMode}
                      mode={mapMode}
                      sourceId={graphSource}
                      clearSource={() => setGraphSource('')}
                      settings={codeSettings}
                      sources={() => reset('source')}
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
                      ask={(name, context) =>
                        modal('ask', {
                          ...context,
                          question: '请根据当前依据解释「' + name + '」，并列出出处。',
                        })
                      }
                      upload={() => modal('upload')}
                      source={(sourceId) => reset('doc', { sourceId })}
                    />
                  ) : (
                    <div
                      className="scroll k-list"
                      key={listKey}
                      {...listingRows.events}
                      ref={list}
                      onScroll={(e) => {
                        position.current = { key: listKey, top: e.currentTarget.scrollTop }
                      }}
                    >
                      {listingRows.rows.map((r) => (
                        <div key={r.id} className="k-doc-row">
                          {batch.checkbox([r], '选择资料 ' + r.title)}
                          {r.status === 'excluded' ? (
                            <>
                              <div className="k-summary">
                                <b className="k-truncate">{r.title}</b>
                                <span className="k-truncate">
                                  {r.source} · {r.reinclude || '已排除'}
                                </span>
                              </div>
                              <Btn
                                tip={'重新收录「' + r.title + '」'}
                                disabled={batch.busy}
                                disabledReason="请等待当前批次完成"
                                onClick={() => batch.reinclude(r)}
                              >
                                重新收录
                              </Btn>
                            </>
                          ) : (
                            <Btn
                              className="k-result"
                              aria-pressed={target?.id === r.id}
                              tip={'打开「' + (r.code?.path || r.title) + '」'}
                              onClick={() => open({ id: r.id, kind: 'doc', query: rule.query })}
                            >
                              {status[r.status] && !lifecycleLabels[r.status] && !waitingForImage(r) ? (
                                <Inbox className="k-danger" />
                              ) : r.code ? (
                                <FileCode2 />
                              ) : (
                                <Files />
                              )}
                              <span className="k-summary">
                                <b className="k-truncate">{r.title}</b>
                                <span className="k-truncate">
                                  {[
                                    r.source || '手动添加',
                                    r.code?.path,
                                    r.error &&
                                      (dialog === 'upload' || target?.id === r.id ? '' : mediaNotice(r)),
                                    r.quality === 'partial'
                                      ? '部分收录'
                                      : r.quality === 'sparse'
                                        ? '正文覆盖率过低'
                                        : '',
                                  ]
                                    .filter(Boolean)
                                    .join(' · ')}
                                </span>
                              </span>
                              {waitingForImage(r) ? (
                                <span className="k-hint">{mediaLabels[r.mediaState] || '待识别'}</span>
                              ) : (
                                status[r.status] && (
                                  <span className={lifecycleLabels[r.status] ? 'k-hint' : 'k-danger'}>
                                    {status[r.status]}
                                  </span>
                                )
                              )}
                              <span className="k-hint k-time">{date(r.updated)}</span>
                              <ChevronRight />
                            </Btn>
                          )}
                        </div>
                      ))}
                      {empty && filtered ? (
                        <div className="k-empty">
                          <Search />
                          <h2>「{title}」没有匹配内容</h2>
                          <div className="k-inline">
                            <Btn tip="清除搜索条件" onClick={() => filter(clearFilters(rule))}>
                              清除条件
                            </Btn>
                          </div>
                        </div>
                      ) : (
                        empty &&
                        !lib.pendingFiles &&
                        !lib.pendingSources &&
                        (lib.hasSources && !lib.docs ? (
                          <div className="k-empty">
                            <h2>知识源尚无可用资料</h2>
                            <Btn tip="检查知识源同步进度" onClick={() => reset('source')}>
                              查看同步进度
                            </Btn>
                          </div>
                        ) : (
                          <div className="k-empty">
                            <BookOpen />
                            <h2>{lib.docs ? '暂无匹配内容' : '从第一份资料开始'}</h2>
                            {!lib.docs && (
                              <p className="k-hint">
                                点「添加」选择文件、目录或 Git 仓库，也可直接拖入文件。
                              </p>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  )}
                  {!graph && pager}
                  {!graph && listError && (
                    <Btn tip="重新读取资料" onClick={refresh}>
                      <RefreshCw />
                      重试
                    </Btn>
                  )}
                </div>
              )}
              {target && !full && (
                <Reader
                  key={stack.length}
                  {...shared}
                  call={readerCall}
                  target={target}
                  open={open}
                  back={() => dismissReader()}
                  close={() => dismissReader(true)}
                  ask={({ id, title, revision, selectedRevision }) =>
                    modal('ask', {
                      id,
                      title,
                      revision,
                      selectedRevision,
                      searchContext: target.searchContext,
                    })
                  }
                />
              )}
            </>
          )}
        </div>
      </main>
      {dialog === 'upload' && (
        <Intake
          call={call}
          lib={lib}
          changed={refresh}
          pickDirectory={pickDirectory}
          files={seed.files}
          close={close}
          done={(_, r) => {
            close()
            reset('doc', {})
            refresh()
            if (r?.id) open({ ...r, kind: 'doc' })
            if (r.duplicate) notify('已收录，打开已有资料')
          }}
          source={(_, initialSource) => {
            close()
            startSource(initialSource)
            reset('source')
          }}
        />
      )}
      {dialog === 'filters' && (
        <FilterDialog
          manage={() => {
            close()
            reset('tags')
          }}
          call={call}
          rule={rule}
          close={close}
          apply={(r) => {
            filter({ ...r, tagLabel: undefined })
          }}
        />
      )}
      {dialog === 'ask' && (
        <Ask
          seed={seed}
          call={call}
          lib={modelLibrary}
          close={close}
          open={open}
          edit={(r) => modal('edit', r)}
        />
      )}
      {dialog === 'edit' && (
        <Editor
          {...shared}
          seed={seed}
          close={close}
          done={(id, kind) => {
            close()
            if (kind) reset(kind, {})
            if (id) open({ id, kind })
          }}
        />
      )}
    </div>
  )
}

function FilterDialog({
  manage,
  rule,
  call,
  apply,
  close,
}: {
  rule: Row
  call: Call
  apply: (r: Row) => void
  manage: () => void
  close: () => void
}) {
  const [query, type] = useState('')
  const r: Row = { ...rule, tags: rule.tags || [] }
  const set = (v: Row) =>
    apply({ ...v, state: v.tags.length && v.state === 'untagged' ? undefined : v.state })
  const { items, pager } = usePages(call, 'tag.list', { query, limit: 30 })
  return (
    <Modal title="筛选标签" close={close}>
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
                tagLabels: { ...r.tagLabels, [t.id]: t.label },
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
      <footer>
        <Btn tip="查看标签管理" onClick={manage}>
          <Tags />
          管理标签
        </Btn>
        <Btn tip="重置标签筛选" onClick={() => set({ ...r, tags: [], all: false })}>
          重置
        </Btn>
        <Btn tip="关闭标签筛选" onClick={close}>
          完成
        </Btn>
      </footer>
    </Modal>
  )
}
function LibraryPanel(props: PanelProps) {
  const { call, active, sessionLibraryId } = props
  const [initial, init] = useState<Row>()
  const [loadError, fail] = useState('')
  const [dropped, drop] = useState<File[]>([])
  const [firstLibrary, setFirstLibrary] = useState<string>()
  const firstCall = useCallback<Call>(
    (op, input, signal) => call(op, { ...input, libraryId: firstLibrary }, signal),
    [call, firstLibrary],
  )
  const [id, select] = useState<string>(),
    [dialog, modal] = useState(''),
    [alert, notify] = useState(''),
    [small, resize] = useState(false)
  const [visited, visit] = useState<string[]>([])
  useEffect(() => {
    if (id) visit((ids) => (ids.includes(id) ? ids : [...ids, id]))
  }, [id])
  useEffect(() => {
    if (id && !props.sessionId) void call('library.remember', { libraryId: id }).catch(() => {})
  }, [call, id, props.sessionId])
  const ref = useRef<HTMLDivElement>(null)
  const [epoch, tick] = useState(0)
  useEffect(() => {
    if (active && sessionLibraryId && id !== sessionLibraryId) {
      select(sessionLibraryId)
      init(undefined)
      modal('')
    }
  }, [active, sessionLibraryId, props.settingsRequest])
  useEffect(() => {
    if (!active || id !== undefined || sessionLibraryId) return
    const controller = new AbortController()
    fail('')
    const load = () => call('library.list', { limit: 1, home: true }, controller.signal)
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
          if (!controller.signal.aborted) fail(e.message)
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
    if (!v) visit((ids) => ids.filter((l) => l !== id))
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
      {[...new Set([...visited, ...(id ? [id] : [])])].map((libraryId) => (
        <Activity key={libraryId} mode={libraryId === id && active ? 'visible' : 'hidden'}>
          <Workspace
            trash={() => modal('trash')}
            {...props}
            initial={libraryId === id ? initial : undefined}
            settingsRequest={
              active && libraryId === (sessionLibraryId || id) ? props.settingsRequest : undefined
            }
            id={libraryId}
            change={change}
            switcher={() => modal('switch')}
            small={small}
            notify={notify}
          />
        </Activity>
      ))}
      {!id && props.returnToChat && (
        <Btn tip="返回会话" onClick={props.returnToChat}>
          <ArrowLeft />
          返回会话
        </Btn>
      )}
      {id ? null : dialog === 'source' ? (
        <div className="sync-root">
          <SourceForm
            row={{}}
            call={firstCall}
            pick={props.pickDirectory}
            close={close}
            done={(initialSource) => {
              change(firstLibrary!)
              init({ initialSource })
            }}
          />
        </div>
      ) : dialog === 'storage' ? (
        <main className="k-main k-storage-home">
          <div className="k-bar">
            <Btn className="icon" tip="返回知识库首页" onClick={close}>
              <ArrowLeft />
            </Btn>
            <strong>知识库设置</strong>
          </div>
          <div className="k-settings scroll">
            <GlobalSettings
              openLibrary={change}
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
          <h2>{id === undefined ? loadError || '正在打开知识库…' : '添加第一份资料'}</h2>
          {id === '' ? (
            <>
              <p className="k-hint">添加后自动创建个人资料库，也可自行建库。</p>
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
                <Btn tip="查看回收站" onClick={() => modal('trash')}>
                  <Trash2 />
                  回收站
                </Btn>
                <Btn tip="管理全局存储" onClick={() => modal('storage')}>
                  <HardDrive />
                  设置与导入
                </Btn>
              </div>
            </>
          ) : (
            loadError && (
              <Btn tip="重试连接" onClick={() => tick((x) => x + 1)}>
                重新连接
              </Btn>
            )
          )}
        </div>
      )}
      {dialog === 'upload' && (
        <Intake
          call={call}
          background={(l) => select((current) => (current === '' ? l : current))}
          pickDirectory={props.pickDirectory}
          files={dropped}
          source={(l, initialSource) => {
            if (initialSource === 'new') {
              setFirstLibrary(l)
              modal('source')
              return
            }
            change(l)
            init({ initialSource })
          }}
          close={close}
          done={(l, r) => {
            change(l)
            init({ ...r, kind: 'doc' })
          }}
        />
      )}
      {dialog === 'trash' && <Trash call={call} close={close} done={change} />}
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

// Each explicit conversation destination has its own return position. The
// ordinary panel remains mounted while the user checks a conversation's scope.
export default function Panel(props: PanelProps) {
  const [sessions, retain] = useState<string[]>([''])
  const session = props.sessionId || ''
  useEffect(() => {
    if (session) retain((ids) => (ids.includes(session) ? ids : [...ids, session]))
  }, [session])
  return [...new Set([...sessions, session])].map((id) => (
    <Activity key={id} mode={props.active && id === session ? 'visible' : 'hidden'}>
      <LibraryPanel
        {...props}
        active={props.active && session === id}
        sessionId={id || undefined}
        sessionLibraryId={session === id ? props.sessionLibraryId : undefined}
      />
    </Activity>
  ))
}
