import { ProjectFilter } from './ProjectFilter'
import { Trash, LifecycleFilters, lifecycleLabels } from './Lifecycle'
import { waitingForImage, mediaLabels, mediaNotice } from './upload'
import { useState, useCallback, useEffect, useRef, type ReactNode } from 'react'
import {
  ArrowLeft,
  BookOpen,
  Boxes,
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
  Trash2,
  Tags,
  X,
} from 'lucide-react'
import { Btn, Menu, Modal } from '../ui'
import { Intake, RetryImports } from './Intake'
import Relations, { RelationModes, type MapMode } from './Relations'
import SourceManager from './SourceManager'
import { Access, Settings } from './Settings'
import { Storage } from './Storage'
import { Lookup } from './Lookup'
import { Ask, Editor, Reader } from './Reader'
import { AnalyzeTags } from './Tags'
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
  access: '使用权限',
  settings: '库设置',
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
function TagManager({ call, epoch, refresh, choose, notify }: Shared & { choose: (v: Row) => void }) {
  const [q, set] = useState(''),
    [edit, show] = useState<Row>(),
    [merge, select] = useState<Row>(),
    [dest, to] = useState<Row>()
  const [analyze, showAnalysis] = useState(false)
  const { items, pager, loading, page } = usePages(call, 'tag.list', { query: q, limit: 30 }, epoch)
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
      <p className="k-hint">点击标签查看资料。可将常用标签固定到侧栏顶部，重命名时会保留旧名称。</p>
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
            description="已有标记和智能集合会一起更新，旧名称保留为别名。已获目标标签授权的会话和连接也将能读取这些资料。"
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
  const [settingsTab, selectSettingsTab] = useState('基本信息')
  const [view, setView] = useState(sessionId ? 'access' : props.initial?.initialSource ? 'source' : 'doc'),
    [rule, filter] = useState<Row>({ kind: 'doc', initialSource: props.initial?.initialSource })
  const [stack, push] = useState<Row[]>(props.initial?.id ? [props.initial] : []),
    target = stack.at(-1)
  const [dialog, show] = useState(props.initial?.manual ? 'edit' : ''),
    [seed, setSeed] = useState<Row>(props.initial?.manual ? { manual: true } : {}),
    [drawer, expand] = useState(false),
    [collapsed, collapse] = useState(false)
  const [searchFocus, focusSearch] = useState(0),
    [full, focus] = useState(false)
  const [collection, current] = useState<Row>()
  const [selectedMap, setMap] = useState<MapMode>()
  const mapMode: MapMode =
    selectedMap || (lib?.codeCount ? (lib.codeCount === lib.docs ? 'code' : 'combined') : 'concept')
  const [graphSource, setGraphSource] = useState('')
  const [initialConcept, setConcept] = useState('')
  const [lookup, keepLookup] = useState<Row>({ query: '', scroll: 0 })
  const graph = view === 'graph',
    listing = graph || view === 'doc'
  // Synchronization can update the list in the background. Keep open editors stable.
  const watch =
    props.active &&
    (listing || view === 'source' || view === 'search') &&
    !target &&
    !dialog &&
    !drawer &&
    !full
  const sequence = info.value?.seq
  useEffect(() => {
    if (!watch || sequence == null) return
    const controller = new AbortController()
    let busy = false
    const check = async () => {
      if (busy || document.hidden || blockingDialog()) return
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
  const { items, pager, loading, page } = usePages(
    call,
    view === 'doc' ? 'browse.list' : '',
    { ...rule, limit: 50 },
    epoch,
  )
  const listKey = JSON.stringify([rule, page])
  const listingRows = useStableRows(listKey, items)
  const open = (r: Row) => {
    push((prev) => [...prev.slice(-19), r])
  }
  const close = () => show('')
  const modal = (name: string, data: Row = {}) => {
    setSeed(data)
    show(name)
  }
  const reset = (v: string, r: Row = {}, c?: Row) => {
    if (view === 'source' && v !== 'source') refresh()
    selectSettingsTab('基本信息')
    setView(v)
    if (v === 'search') focusSearch((i) => i + 1)
    if (v === 'graph') {
      setGraphSource('')
      setMap(undefined)
      setConcept('')
    }
    expand(false)
    push([])
    focus(false)
    current(c)
    filter({ ...r, kind: 'doc' })
  }
  const codeSettings = () => {
    reset('settings')
    selectSettingsTab('CodeGraph')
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
        !ev.isComposing &&
        !blockingDialog()
      ) {
        ev.preventDefault()
        ev.stopPropagation()
        reset('search')
      }
    }
    window.addEventListener('keydown', handle, true)
    return () => window.removeEventListener('keydown', handle, true)
  }, [props.active, view])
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
    reset('doc', tags.length === 1 && tags[0] === r.id ? {} : { tags: [r.id], tagLabel: r.label })
  const nav = (v: string, icon: ReactNode, n?: number) => (
    <Btn
      className="nav"
      tip={v === 'search' ? '知识搜索 · ⌘ K / Ctrl K' : v === 'settings' ? '知识库设置' : '查看' + views[v]}
      aria-current={v === view && !collection && !rule.state && !tags.length ? 'page' : undefined}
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
      </div>
      <nav className="scroll">
        {nav('search', <Search />)}
        {nav('doc', <Files />, lib.docs)}
        {nav('graph', <Network />)}
        <Section
          title="智能集合"
          action={
            <Btn className="icon" tip="将当前筛选保存为智能集合" onClick={() => modal('collection')}>
              <Plus />
            </Btn>
          }
        >
          {['recent', 'untagged'].map((v, j) => (
            <Btn
              key={v}
              className="nav"
              tip={'查看' + states[v]}
              aria-pressed={rule.state === v && !collection}
              onClick={() => reset('doc', { state: v })}
            >
              {j === 0 ? <Radio /> : <Hash />}
              {states[v]}
            </Btn>
          ))}
          {rules.map((c) => (
            <div className="k-folder" key={c.id}>
              <Btn
                className="nav"
                tip={'查看集合 ' + c.name}
                aria-pressed={collection?.id === c.id}
                onClick={() => reset('doc', c.rule, c)}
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
          {nav('tags', <Tags />, lib.tags)}
          {!!lib.tags && <TagRail call={call} epoch={epoch} tags={tags} choose={chosen} />}
        </Section>
      </nav>
      <div className="k-bottom">
        {nav('source', <Database />)}
        {nav('access', <Boxes />)}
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
  const title = rule.issue
    ? '提取失败或失联'
    : collection?.name ||
      (tags.length
        ? rule.tagLabel && tags.length === 1
          ? '#' + rule.tagLabel
          : '已选 ' + tags.length + ' 个标签'
        : states[rule.state]) ||
      views[view]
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
              {listing && (
                <>
                  <Btn
                    className="icon"
                    tip={graph ? '切换为列表' : '切换为图谱'}
                    onClick={() => {
                      reset(graph ? 'doc' : 'graph')
                    }}
                  >
                    {graph ? <List /> : <Network />}
                  </Btn>
                  {!graph && (
                    <Btn className="icon" tip="筛选与批量管理资料" onClick={() => modal('lifecycle')}>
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
              {view !== 'source' && (
                <Btn tip="刷新当前知识库" className="icon" onClick={refresh}>
                  <RefreshCw />
                </Btn>
              )}
              {listing && (
                <Btn
                  tip="添加文件、目录或 Git 地址"
                  aria-label="添加资料"
                  className="primary"
                  onClick={() => modal('upload')}
                >
                  <Plus />
                  <span>添加资料</span>
                </Btn>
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
          ) : view === 'source' ? (
            <SourceManager
              initialSource={rule.initialSource}
              onOpen={(r) => {
                reset(r.kind)
                open(r)
              }}
              libraryId={id}
              libraryName={lib.name}
              call={remote}
              pickDirectory={pickDirectory}
              notify={notify}
              onCosts={() => {
                reset('settings')
                selectSettingsTab('模型与费用')
              }}
              onCodeSettings={codeSettings}
              onCodeGraph={(sourceId) => {
                reset('graph')
                setMap('code')
                setGraphSource(sourceId)
              }}
              onFiles={(sourceId, content) => {
                reset('doc', { sourceId, content })
              }}
            />
          ) : view === 'access' ? (
            <Access {...shared} sessionId={sessionId} />
          ) : view === 'settings' ? (
            <Settings
              key={settingsTab}
              initialTab={settingsTab}
              {...shared}
              openLibrary={change}
              trash={props.trash}
              storageCall={remote}
              pickDirectory={pickDirectory}
              removed={() => change('')}
            />
          ) : view === 'tags' ? (
            <TagManager {...shared} choose={(t) => reset('doc', { tags: [t.id] })} />
          ) : (
            <>
              {view === 'search' ? (
                <Lookup
                  {...shared}
                  state={lookup}
                  keep={keepLookup}
                  focusKey={searchFocus}
                  open={(r) => push(r ? [r] : [])}
                  active={target}
                  edit={(r) => modal('edit', r)}
                  setup={() => {
                    reset('settings')
                    selectSettingsTab('XERJ')
                  }}
                  save={() => modal('collection')}
                />
              ) : (
                <div className="k-column">
                  {graph && !full && (
                    <RelationModes
                      mode={mapMode}
                      change={(v) => {
                        if (v === mapMode) return
                        push([])
                        setMap(v)
                        setConcept('')
                      }}
                    />
                  )}
                  {view === 'doc' && !!lib.docs && (
                    <div className="k-docbar" data-tip-side="bottom">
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
                      <span>
                        {rule.projectId ||
                        rule.sourceId ||
                        rule.content ||
                        rule.query ||
                        tags.length ||
                        rule.state
                          ? '全库 '
                          : ''}
                        {lib.available} 份可用
                        {lib.pendingIndex ? ' · ' + lib.pendingIndex + ' 份建索引中' : ''}
                      </span>
                      {rule.issue && items.length > 0 ? (
                        <Btn tip="批量重试本页待识别和异常资料" onClick={() => modal('repair', { items })}>
                          <RefreshCw />
                          批量重试
                        </Btn>
                      ) : (
                        !!lib.issues && (
                          <Btn
                            tip="只看无法使用的资料"
                            className={lib.failures ? 'k-danger' : ''}
                            onClick={() => reset('doc', { issue: true })}
                          >
                            {[
                              ['待识别', lib.waiting],
                              ['排队中', lib.queued],
                              ['处理中', lib.running],
                              ['已暂停', lib.paused],
                              ['未检测到文字', lib.blank],
                              ['异常', lib.failures ?? lib.issues],
                            ]
                              .filter(([, n]) => n)
                              .map(([label, n]) => label + ' ' + n)
                              .join(' · ')}
                          </Btn>
                        )
                      )}
                      <div className="k-inline ml-auto">
                        <Menu
                          tip="筛选内容状态"
                          align="end"
                          items={Object.keys(states).map((v) => ({
                            label: states[v],
                            selected: (rule.state || 'all') === v,
                            action: () => filter({ ...rule, state: v === 'all' ? undefined : v }),
                          }))}
                        >
                          {states[rule.state || 'all']}
                          <ChevronDown />
                        </Menu>
                        {(tags.length > 0 ||
                          rule.issue ||
                          rule.sourceId ||
                          rule.state ||
                          rule.content ||
                          rule.query ||
                          Object.keys(rule).some((k) => k !== 'kind' && rule[k])) && (
                          <Btn tip="清除所有筛选" className="icon" onClick={() => reset(view)}>
                            <X />
                          </Btn>
                        )}
                        <Btn className="icon" tip="保存当前筛选为集合" onClick={() => modal('collection')}>
                          <Layers />
                        </Btn>
                      </div>
                    </div>
                  )}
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
                      ask={(name) =>
                        modal('ask', { question: '请根据本库原文解释「' + name + '」，并列出出处。' })
                      }
                      upload={() => modal('upload')}
                      source={(sourceId) => reset('doc', { sourceId })}
                    />
                  ) : (
                    <div className="scroll k-list" key={listKey} {...listingRows.events}>
                      {listingRows.rows.map((r) => (
                        <Btn
                          key={r.id}
                          className="k-result"
                          aria-pressed={target?.id === r.id}
                          tip={'打开「' + (r.code?.path || r.title) + '」'}
                          onClick={() => open({ id: r.id, kind: 'doc', query: rule.query })}
                        >
                          {status[r.status] && !waitingForImage(r) ? (
                            <Inbox className="k-danger" />
                          ) : r.code ? (
                            <FileCode2 />
                          ) : (
                            <Files />
                          )}
                          <span className="k-summary">
                            <b className="k-truncate">{r.title}</b>
                            <span className="k-truncate">
                              {r.error ? (
                                <span className={waitingForImage(r) ? 'k-hint' : 'k-danger'}>
                                  {dialog === 'upload' || dialog === 'repair' || target?.id === r.id
                                    ? r.source || '手动添加'
                                    : mediaNotice(r)}
                                </span>
                              ) : r.code ? (
                                [r.source, r.code.language, r.code.path].filter(Boolean).join(' · ')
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
                                    : lifecycleLabels[r.status] || '原文不可用')
                              )}
                            </span>
                          </span>
                          {waitingForImage(r) ? (
                            <span className="k-hint">{mediaLabels[r.mediaState] || '待识别'}</span>
                          ) : (
                            status[r.status] && <span className="k-danger">{status[r.status]}</span>
                          )}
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
                        rule.projectId ||
                        rule.sourceId ||
                        rule.issue ||
                        tags.length ||
                        rule.state ||
                        rule.content) ? (
                        <div className="k-empty">
                          <Search />
                          <h2>「{title}」没有匹配内容</h2>
                          <div className="k-inline">
                            <Btn tip="清除搜索条件并查看全部资料" onClick={() => reset('doc')}>
                              查全部资料
                            </Btn>
                          </div>
                        </div>
                      ) : (
                        empty && (
                          <div className="k-empty">
                            <BookOpen />
                            <h2>{lib.docs ? '暂无匹配内容' : '从第一份资料开始'}</h2>
                            <p className="k-hint">
                              点「添加资料」选择文件、目录或 Git 仓库，也可直接拖入文件。
                            </p>
                            <div className="k-inline">
                              <Btn tip="手动添加一份原始资料" onClick={() => modal('edit', { manual: true })}>
                                <Plus />
                                录入资料
                              </Btn>
                            </div>
                          </div>
                        )
                      )}
                    </div>
                  )}
                  {!graph && pager}
                </div>
              )}
              {target && !full && (
                <Reader
                  {...shared}
                  target={target}
                  open={open}
                  back={() => {
                    push(stack.slice(0, -1))
                  }}
                  close={() => push([])}
                  ask={(r) => modal('ask', r)}
                />
              )}
            </>
          )}
        </div>
      </main>
      {dialog === 'repair' && (
        <RetryImports
          details={(r) => {
            close()
            open({ id: r.id, kind: 'doc' })
          }}
          call={call}
          rows={seed.items}
          close={close}
          refresh={refresh}
        />
      )}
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
          paste={() => modal('edit', { manual: true })}
          source={(_, initialSource) => {
            close()
            reset('source', { initialSource })
          }}
        />
      )}
      {dialog === 'lifecycle' && (
        <LifecycleFilters
          call={call}
          itemsOnPage={items}
          refresh={refresh}
          rule={rule}
          close={close}
          apply={(r) => {
            reset('doc', r)
            close()
          }}
        />
      )}
      {dialog === 'filters' && (
        <FilterDialog
          call={call}
          rule={rule}
          close={close}
          apply={(r) => {
            if (view !== 'doc') reset('doc', r)
            else filter({ ...r, tagLabel: undefined })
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
          description="按当前状态、搜索词和标签自动更新。"
          initial={seed.name}
          close={close}
          save={async (name) => {
            const criteria =
              view === 'search' ? { kind: 'doc', query: lookup.query, projectId: lookup.projectId } : rule
            await call('collection.save', {
              name,
              rule: criteria,
              id: seed.id,
              expectedRevision: seed.version,
            })
            refresh()
            close()
          }}
        />
      )}
      {dialog === 'deleteCollection' && (
        <Modal title="删除智能集合？" description="保留全部资料。" close={close}>
          <Save
            tip="确认删除集合"
            run={async () => {
              await call('collection.delete', { id: seed.id, expectedRevision: seed.version })
              reset('doc')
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

function TagRail({
  call,
  epoch,
  tags,
  choose,
}: {
  call: Call
  epoch: number
  tags: string[]
  choose: (t: Row) => void
}) {
  const { items, pager, page } = usePages(call, 'tag.list', { sidebar: true, limit: 40 }, epoch)
  return (
    <div className="k-tag-rail">
      <div className="scroll" key={page}>
        {items.map((t) => (
          <Btn
            key={t.id}
            className="nav"
            tip={'筛选标签 ' + t.label}
            aria-pressed={tags.includes(t.id)}
            onClick={() => choose(t)}
          >
            {t.pin ? <Pin /> : <Hash />}
            <span className="k-truncate">{t.label}</span>
            <small>{t.count}</small>
          </Btn>
        ))}
      </div>
      {pager}
    </div>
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
        <Btn tip="重置标签筛选" onClick={() => set({ ...r, tags: [], all: false })}>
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
          key={id + epoch}
          trash={() => modal('trash')}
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
          <h2>{id === undefined ? '正在打开知识库…' : '添加第一份资料'}</h2>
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
          pickDirectory={props.pickDirectory}
          files={dropped}
          source={(l, initialSource) => {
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
