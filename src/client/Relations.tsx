import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  CornerDownRight,
  Database,
  Ellipsis,
  ExternalLink,
  EyeOff,
  FileText,
  Files,
  Focus,
  MessageCircle,
  Network as NetworkIcon,
  Plus,
  RefreshCw,
  RotateCcw,
  TriangleAlert,
  X,
} from 'lucide-react'
import { Btn, Menu } from '../ui'
import { date, Filter, Save, useData, type Call, type Row, type Shared } from './common'
import RelationCanvas from './RelationCanvas'
import {
  network,
  type GraphData,
  type Evidence,
  type Link,
  type Mode,
  type Network,
  type Vertex,
} from './relation-map'

export type MapMode = Mode | 'pages'
const modes = { concept: '实体关系', docs: '文档关系', source: '来源关系' }
const icons = { concept: NetworkIcon, docs: Files, source: Database }
export function RelationModes({ mode, change }: { mode: MapMode; change: (v: MapMode) => void }) {
  return (
    <div className="kr-tabs k-bar">
      {(Object.keys(modes) as Mode[]).map((k) => {
        const Icon = icons[k]
        return (
          <Btn key={k} tip={'查看' + modes[k]} aria-pressed={mode === k} onClick={() => change(k)}>
            <Icon />
            {modes[k]}
          </Btn>
        )
      })}
      <Menu
        tip="图谱高级视图"
        align="end"
        className={'ml-auto ' + (mode === 'pages' ? '' : 'icon')}
        items={[
          {
            label: '知识主题关系',
            icon: <BookOpen />,
            selected: mode === 'pages',
            action: () => change('pages'),
          },
        ]}
      >
        {mode === 'pages' ? (
          <>
            <span>知识主题关系</span>
            <ChevronDown />
          </>
        ) : (
          <Ellipsis />
        )}
      </Menu>
    </div>
  )
}
type Props = Shared & {
  mode: Mode
  full: boolean
  active: boolean
  reading: boolean
  focus: (value: boolean) => void
  open: (r: Row) => void
  ask: (name: string) => void
  upload: () => void
  source: (id: string) => void
}
const states = { active: '待验证', conflict: '存在冲突', confirmed: '已确认', dismissed: '已忽略' }
const kind = { source: '知识源', doc: '原始资料', page: '知识主题', concept: '概念' }
const colors = {
  concept: [
    ['shared', '跨文档'],
    ['concept', '单文档'],
  ],
  docs: [['doc', '原始资料']],
  source: [
    ['source', '知识源'],
    ['doc', '原始资料'],
    ['page', '知识主题'],
  ],
}

function Quotes({ items, open }: { items: Evidence[]; open: Props['open'] }) {
  if (!items.length) return null
  return (
    <div className="kr-quotes">
      <h4>
        {items.some((e) => /·\s*(?:视觉解析|模型转写)$/.test(e.locator)) ? '图像依据' : '原文证据'}{' '}
        <span>{items.length}</span>
      </h4>
      {items.map((e, i) => (
        <Btn
          key={i}
          className="kr-quote"
          tip={'定位原文 ' + e.title + ' · ' + e.locator}
          onClick={() =>
            open({
              id: e.id,
              kind: 'doc',
              revision: e.revision,
              segment: e.segment,
              locator: e.locator,
              quote: e.quote,
            })
          }
        >
          <span className="kr-file">
            <FileText />
            <strong className="k-truncate">{e.title}</strong>
            <ArrowRight />
          </span>
          <span className="kr-excerpt">{e.quote}</span>
          <small>
            {e.locator} · {e.method === 'model' ? '模型提取关系' : '本地提取关系'}
          </small>
        </Btn>
      ))}
    </div>
  )
}

function FileActions({
  node,
  open,
  call,
  citation,
}: {
  node: Vertex
  open: Props['open']
  call: Call
  citation?: string
}) {
  const file = node.file!
  const { value, error } = useData(call, 'item.get', { id: file.id, revision: file.revision })
  const refs = (value?.citedBy || []).filter((r: Row) => r.id === citation)
  const percent = file.total && file.processed ? Math.floor((file.processed * 100) / file.total) : 0
  return (
    <>
      <div className="kr-actions">
        <Btn
          tip={'打开资料 ' + file.title}
          onClick={() => open({ id: file.id, kind: 'doc', revision: file.revision })}
        >
          <FileText />
          查看原文
        </Btn>
        {value?.path && value.revision === file.revision && (value.managed || file.sourceId !== 'manual') && (
          <Save
            className=""
            tip={'用系统应用打开原件 ' + file.title}
            run={() =>
              value.managed
                ? call('import.open', { id: file.id })
                : call('source.open', { id: file.sourceId, docId: file.id, revision: file.revision })
            }
          >
            <ExternalLink />
            打开原件
          </Save>
        )}
      </div>
      {error && (
        <p role="alert" className="k-danger">
          {error}
        </p>
      )}
      <p className="kr-coverage">
        {file.error ? (
          <span className="k-danger">{file.error}</span>
        ) : percent === 100 ? (
          '已分析全部可读正文'
        ) : (
          (file.paused ? '建图已暂停' : '建图中') + ' · ' + percent + '%'
        )}
        {file.locator && ' · 已读至 ' + file.locator}
        {!!file.reused && ' · 复用了 ' + file.reused + ' 个分段'}
      </p>
      {citation &&
        refs.map((r: Row, i: number) => (
          <Btn
            key={i}
            className="kr-quote"
            tip={'定位引用 ' + r.locator}
            onClick={() =>
              open({ id: file.id, kind: 'doc', revision: r.sourceRev, locator: r.locator, quote: r.quote })
            }
          >
            <span className="kr-excerpt">{r.quote}</span>
            <small>引用 · {r.locator}</small>
          </Btn>
        ))}
    </>
  )
}
function Inspector({
  graph,
  node,
  edge,
  choose,
  open,
  source,
  call,
  ask,
  resolve,
  center,
  local,
  expandConcept,
}: Pick<Props, 'open' | 'source' | 'call' | 'ask'> & {
  graph: Network
  node?: Vertex
  edge?: Link
  choose: (id: string) => void
  center: string
  local: (id: string) => void
  resolve: (id: string, decision: string) => Promise<void>
  expandConcept: (name: string) => void
}) {
  const from = edge && graph.index.get(edge.from),
    to = edge && graph.index.get(edge.to)
  const links = node && graph.edges.filter((e) => e.from === node.id || e.to === node.id)
  const alternatives =
    edge?.family && edge.status === 'conflict'
      ? graph.edges.filter((e) => e.family === edge.family && e.id !== edge.id && e.status !== 'dismissed')
      : []
  const file = node?.file ? node : to?.file && !edge?.common ? to : undefined
  const concepts = node?.file?.concepts || edge?.common
  const intro = node ? kind[node.kind] : edge?.common ? '文档相似度' : edge?.status ? '实体关系' : '来源关系'
  return (
    <aside className="kr-info scroll" aria-label="关系详情">
      <div className="kr-caption">
        {edge && from && (
          <Btn className="icon" tip={'回到节点 ' + from.name} onClick={() => choose(from.id)}>
            <ArrowLeft />
          </Btn>
        )}
        <span>{intro}</span>
        {edge?.status && <span data-state={edge.status}>{states[edge.status]}</span>}
      </div>
      {node && (
        <>
          <h3>{node.name}</h3>
          <p>
            {node.kind === 'concept'
              ? node.docs + ' 份资料 · ' + node.mentions + ' 条依据'
              : node.file
                ? node.file.sourceName || '手动添加'
                : node.kind === 'source'
                  ? node.degree + ' 份资料'
                  : node.degree + ' 份引用'}
            {' · '}
            {node.degree} 条关系
          </p>
          <div className="kr-actions">
            {node.kind === 'concept' && (
              <Btn className="primary" tip={'询问概念 ' + node.name} onClick={() => ask(node.name)}>
                <MessageCircle />
                问这个概念
              </Btn>
            )}
            {node.kind === 'source' && (
              <Btn tip="查看同一来源收录的资料" onClick={() => source(node.record!)}>
                <Files />
                查看全部资料
              </Btn>
            )}
            {node.kind === 'page' && (
              <Btn tip={'打开知识主题 ' + node.name} onClick={() => open({ kind: 'page', id: node.record })}>
                <BookOpen />
                查看主题
              </Btn>
            )}
            {!!node.degree && center !== node.id && (
              <Btn tip={'以 ' + node.name + ' 为中心查看关联'} onClick={() => local(node.id)}>
                <Focus />
                只看关联
              </Btn>
            )}
          </div>
        </>
      )}
      {edge && from && to && (
        <>
          <div className="kr-endpoints">
            <Btn tip={'查看起点 ' + from.name} onClick={() => choose(from.id)}>
              <span className="k-truncate">{from.name}</span>
            </Btn>
            <span>
              {!edge.common && <ArrowRight />}
              {edge.type}
            </span>
            <Btn tip={'查看终点 ' + to.name} onClick={() => choose(to.id)}>
              <span className="k-truncate">{to.name}</span>
            </Btn>
          </div>
          {edge.status === 'conflict' && (
            <p className="k-danger">资料里的说法不同。请对照原文，再确认或忽略当前关系。</p>
          )}
          {edge.status && (
            <div className="kr-actions">
              {edge.status !== 'confirmed' && (
                <Save tip="确认此关系" className="" run={() => resolve(edge.id, 'confirm')}>
                  <Check />
                  确认
                </Save>
              )}
              {edge.status !== 'dismissed' && (
                <Save tip="忽略此关系" className="" run={() => resolve(edge.id, 'dismiss')}>
                  <EyeOff />
                  忽略
                </Save>
              )}
              {['confirmed', 'dismissed'].includes(edge.status) && (
                <Save tip="撤销对此关系的处理" className="" run={() => resolve(edge.id, 'reset')}>
                  <RotateCcw />
                  恢复
                </Save>
              )}
            </div>
          )}
        </>
      )}
      {file && (
        <FileActions
          node={file}
          open={open}
          call={call}
          citation={edge?.citation ? from?.record : undefined}
        />
      )}
      <Quotes items={node?.evidence || edge?.evidence || []} open={open} />
      {!!alternatives.length && (
        <div className="kr-quotes kr-compare">
          <h4>其他说法</h4>
          {alternatives.map((e) => {
            const statement = e.type + ' · ' + graph.index.get(e.to)!.name
            return (
              <Btn
                key={e.id}
                className="kr-quote"
                tip={'对照另一条关系 ' + statement}
                onClick={() => choose(e.id)}
              >
                <span className="kr-file">
                  <strong className="k-truncate">{statement}</strong>
                  <ArrowRight />
                </span>
                <span className="kr-excerpt">{e.evidence?.[0]?.quote}</span>
                <small>
                  {e.evidence?.[0]?.title} · {e.evidence?.[0]?.locator}
                </small>
              </Btn>
            )
          })}
        </div>
      )}
      {!!concepts?.length && (
        <>
          <h4>
            {edge ? '共同概念' : '文中概念'}
            {node?.file &&
              node.file.conceptCount > concepts.length &&
              ' · 显示 ' + concepts.length + ' / ' + node.file.conceptCount}
          </h4>
          <div className="kr-actions">
            {concepts.map((name) => (
              <Btn key={name} tip={'在实体关系中查看 ' + name} onClick={() => expandConcept(name)}>
                {name}
              </Btn>
            ))}
          </div>
        </>
      )}
      {!!links?.length && node && (
        <>
          <h4>
            {node.kind === 'source' ? '收录资料' : '直接关联'} <span>{links.length}</span>
          </h4>
          {links.map((e) => {
            const incoming = e.to === node.id
            const other = graph.index.get(incoming ? e.from : e.to)!
            return (
              <Btn
                key={e.id}
                className="kr-link"
                tip={'检查关系 ' + e.type + ' · ' + other.name}
                onClick={() => choose(e.id)}
              >
                {e.status === 'conflict' ? (
                  <TriangleAlert className="k-danger" />
                ) : incoming ? (
                  <ArrowLeft />
                ) : (
                  <CornerDownRight />
                )}
                <small>{e.type}</small>
                <span className="k-truncate">{other.name}</span>
              </Btn>
            )
          })}
        </>
      )}
    </aside>
  )
}

export default function Relations(
  props: Props & { initial?: string; expandConcept: (name: string) => void },
) {
  const { call, mode, epoch, active, full, focus, refresh, lib, reading, notify } = props
  const [query, type] = useState(props.initial || ''),
    [center, around] = useState(''),
    [hops, depth] = useState(1)
  const [conflictsOnly, conflicts] = useState(false),
    [includeDismissed, dismissed] = useState(false)
  const [selected, choose] = useState(''),
    [iteration, tick] = useState(0)
  const [update, announce] = useState('')
  const [fileQuery, findFiles] = useState('')
  const concept = mode === 'concept'
  useEffect(() => {
    if (concept) return
    const timer = setTimeout(() => findFiles(query.trim()), query ? 160 : 0)
    return () => clearTimeout(timer)
  }, [query, concept])
  const params = concept
    ? {
        view: mode,
        query: query.trim(),
        center: center || undefined,
        hops,
        conflictsOnly,
        includeDismissed,
        limit: 90,
      }
    : { view: mode, limit: 120, fileQuery }
  const { value, error } = useData(call, 'concept.graph', params, epoch + iteration)
  const previous = useRef<{ request: string; value: GraphData }>(undefined)
  const request = JSON.stringify(params)
  const data: GraphData | undefined =
    value || (request === previous.current?.request ? previous.current.value : undefined)
  useEffect(() => {
    if (!value) return
    const old = previous.current?.value
    if (old && value.updated && value.updated !== old.updated) {
      const n = value.documents - old.documents
      if (n > 0 || !value.pending)
        announce(n > 0 ? '新增 ' + n + ' 份资料，图谱已更新' : '资料有变化，图谱已更新')
    }
    previous.current = { request, value }
  }, [request, value])
  useEffect(() => {
    if (!update) return
    const timer = setTimeout(() => announce(''), 7000)
    return () => clearTimeout(timer)
  }, [update])
  useEffect(() => {
    if (!active || !value?.pending) return
    const timer = setTimeout(() => tick((n) => n + 1), 1500)
    return () => clearTimeout(timer)
  }, [value, active])
  const progress = data?.progress || {
    total: (data?.documents || 0) + (data?.pending || 0) + (data?.failed || 0),
    pausedCount: 0,
    percent: 0,
    active: undefined,
  }
  const graph = useMemo(() => (data ? network(data, mode, center) : undefined), [data, mode, center])
  const edge = graph?.edges.find((e) => e.id === selected)
  const node = graph && !edge ? graph.index.get(selected) || graph.nodes[0] : undefined
  const local = (id: string) => {
    around(id)
    type('')
    choose(id)
    depth(1)
  }
  const clear = () => {
    type('')
    around('')
    choose('')
    conflicts(false)
    dismissed(false)
    depth(1)
  }
  const resolve = async (id: string, decision: string) => {
    await call('concept.resolve', { id, decision })
    notify(
      decision === 'dismiss'
        ? '已忽略，可在「包含已忽略」中恢复。'
        : decision === 'confirm'
          ? '已确认这条关系。'
          : '已恢复提取时的判断。',
    )
    tick((n) => n + 1)
  }
  const narrow = !!(query || center || conflictsOnly || includeDismissed)
  return (
    <section className="kr-shell" aria-label={modes[mode]}>
      <div className="kr-filter">
        {center ? (
          <>
            <Btn tip="返回完整图谱" onClick={clear}>
              <ArrowLeft />
              全部关系
            </Btn>
            {concept && (
              <Btn
                tip={hops === 1 ? '扩展到两跳关联' : '仅显示一跳关联'}
                aria-pressed={hops === 2}
                onClick={() => depth(hops === 1 ? 2 : 1)}
              >
                {hops === 1 ? '一跳' : '两跳'}
              </Btn>
            )}
          </>
        ) : (
          <Filter
            query={query}
            set={(v) => {
              type(v)
              choose('')
            }}
            hint={concept ? '搜索概念或关系' : '查找文档或来源'}
          />
        )}
        {concept && (
          <>
            <Btn
              tip={conflictsOnly ? '显示全部关系' : '只看待核对的冲突'}
              aria-pressed={conflictsOnly}
              onClick={() => {
                clear()
                conflicts(!conflictsOnly)
              }}
              className={data?.conflicts ? 'kr-warning' : ''}
            >
              <TriangleAlert />
              冲突 {data?.conflicts ?? '–'}
            </Btn>
            <Menu
              tip="关系显示选项"
              className="icon"
              align="end"
              items={[
                {
                  label: '包含已忽略',
                  selected: includeDismissed,
                  action: () => {
                    dismissed(!includeDismissed)
                    conflicts(false)
                  },
                },
                { label: '清除图谱筛选', action: clear },
              ]}
            >
              <Ellipsis />
            </Menu>
          </>
        )}
        {full && (!graph?.nodes.length || error) && (
          <Btn tip="退出专注模式" className="icon" onClick={() => focus(false)}>
            <X />
          </Btn>
        )}
      </div>
      {data && (
        <div className="kr-meta" role="status">
          <span
            data-tip="进度按可读资料计算，仅覆盖已提取的正文。打开文档关系可查看每份资料的分析位置。"
            tabIndex={0}
          >
            {data.pending ? (
              <RefreshCw />
            ) : data.failed || progress.pausedCount ? (
              <TriangleAlert />
            ) : (
              <CheckCircle2 />
            )}
            已分析 {data.documents} / {progress.total} 份
            {!!data.progress && !!progress.total && ' · ' + progress.percent + '%'}
          </span>
          {progress.active && (
            <span
              className="kr-progress"
              tabIndex={0}
              data-tip={'正在分析 ' + progress.active.title + ' · ' + progress.active.locator}
            >
              <span className="k-truncate">{progress.active.title}</span>
              <span className="k-truncate">{progress.active.locator}</span>
            </span>
          )}
          {!!progress.pausedCount && <span>已暂停 {progress.pausedCount} 份</span>}
          {!!data.failed && (
            <Save
              className="k-danger"
              tip="重试建图失败的资料"
              run={async () => {
                await call('concept.retry')
                refresh()
              }}
            >
              重试 {data.failed} 份
            </Save>
          )}
          <span>
            {graph?.nodes.length} 个{concept ? '概念' : '节点'} · {graph?.edges.length} 条关系
          </span>
          {includeDismissed && <span>包含已忽略</span>}
          {update && <span className="kr-update">{update}</span>}
          {!!data.truncated && <span>仅显示部分节点，搜索可缩小范围</span>}
          {!!data.updated && <span className="ml-auto">更新于 {date(data.updated)}</span>}
        </div>
      )}
      {error ? (
        <div className="k-empty">
          <p role="alert" className="k-danger">
            {error}
          </p>
          <Btn tip="重试加载图谱" onClick={refresh}>
            <RefreshCw />
            重试
          </Btn>
        </div>
      ) : !data || !graph ? (
        <div className="k-empty">正在读取图谱…</div>
      ) : !graph.nodes.length ? (
        <div className="k-empty kr-empty">
          <NetworkIcon />
          <h2>
            {narrow
              ? conflictsOnly
                ? '没有待核对的冲突'
                : '没有匹配的关系'
              : data.pending
                ? '正在分析原文'
                : progress.pausedCount
                  ? '已暂停分析，可在知识源中继续'
                  : !lib.docs
                    ? '从第一份资料开始'
                    : '暂未提取到明确的概念'}
          </h2>
          {narrow ? (
            <Btn tip="清除图谱筛选" onClick={clear}>
              查看全部关系
            </Btn>
          ) : (
            <>
              <p>系统在本机从原文提取概念和关系，无需先整理知识主题。</p>
              <Btn tip="为图谱添加资料" onClick={props.upload}>
                <Plus />
                添加资料
              </Btn>
            </>
          )}
        </div>
      ) : (
        <div className="kr-body">
          <div className="kr-visual">
            <RelationCanvas
              graph={graph}
              active={edge?.id || node!.id}
              select={choose}
              focus={focus}
              full={full}
            />
            <div className="kr-key">
              {colors[mode].map(([c, name]) => (
                <span key={c} data-kind={c}>
                  <i />
                  {name}
                </span>
              ))}
              {mode === 'docs' && <span>连线表示共同概念的相似度</span>}
              {concept && !!data.conflicts && <span className="kr-warning">虚线表示冲突</span>}
            </div>
          </div>
          {!reading && (
            <Inspector
              key={edge?.id || node!.id}
              {...props}
              {...{ graph, node, edge, choose, resolve, center, local }}
            />
          )}
        </div>
      )}
    </section>
  )
}
