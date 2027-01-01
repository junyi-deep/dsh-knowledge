import { ProjectFilter } from './ProjectFilter'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  CornerDownRight,
  Database,
  FileCode2,
  FileText,
  Focus,
  GitBranch,
  MessageCircle,
  RefreshCw,
  Settings2,
  X,
} from 'lucide-react'
import { Btn } from '../ui'
import { Filter, useData, type Row, type Shared } from './common'
import RelationCanvas from './RelationCanvas'
import { connect, type Vertex, type Link } from './relation-map'

type Props = Pick<Shared, 'call' | 'epoch'> & {
  sourceId: string
  combined: boolean
  active: boolean
  reading: boolean
  full: boolean
  focus: (full: boolean) => void
  clearSource: () => void
  sources: () => void
  settings: () => void
  open: (target: Row) => void
  ask: (name: string, context: Row) => void
}
type Node = {
  id: string
  name: string
  kind: string
  sourceId: string
  docId: string
  revision: string
  path: string
  signature: string
  start: number
  end: number
}
type Relation = {
  nodes: Node[]
  edges: { source: string; target: string; kind: string; line: number; label?: string }[]
  truncated: boolean
  status: Row
}
const kinds: Record<string, string> = {
  function: '函数',
  class: '类',
  method: '方法',
  interface: '接口',
  type: '类型',
  constant: '常量',
  variable: '变量',
  property: '属性',
  enum: '枚举',
  file: '源文件',
  doc: '文档',
  module: '模块',
  struct: '结构体',
}
const links: Record<string, string> = {
  calls: '静态调用',
  implements: '实现',
  extends: '继承',
  imports: '导入',
  references: '引用',
  documents: '文档引用',
  contains: '包含',
  defines: '定义',
  exports: '导出',
}
function mapCode(data: Relation, center: string) {
  const entries = new Map<string, Node>()
  const index = new Map<string, Vertex>()
  for (const node of data.nodes) {
    entries.set(node.id, node)
    index.set(node.id, {
      id: node.id,
      name: node.name,
      degree: 0,
      kind: node.kind === 'doc' ? 'doc' : node.kind === 'file' ? 'code' : 'symbol',
    })
  }
  const arcs: Link[] = data.edges.map((e) => ({
    id: JSON.stringify([e.source, e.target, e.kind, e.line]),
    from: e.source,
    to: e.target,
    type: links[e.kind] || e.label || e.kind,
  }))
  const lines = new Map(arcs.map((e, i) => [e.id, data.edges[i].line]))
  return { graph: connect(index, arcs, center), entries, lines }
}
function Inspector({
  node,
  edge,
  graph,
  entries,
  lines,
  open,
  ask,
  choose,
  around,
}: Pick<Props, 'open' | 'ask'> &
  ReturnType<typeof mapCode> & {
    node?: Node
    edge?: Link
    choose: (id: string) => void
    around: (id: string) => void
  }) {
  const inspect = (n: Node, line?: number) =>
    open({
      id: n.docId,
      kind: 'doc',
      revision: n.revision,
      ...(n.kind === 'doc' ? {} : { code: { start: line || n.start, end: line || n.end } }),
    })
  if (edge) {
    const from = entries.get(edge.from)!,
      to = entries.get(edge.to)!
    const line = lines.get(edge.id)
    return (
      <aside className="kr-info scroll" aria-label="代码关系详情">
        <div className="kr-caption">关系详情</div>
        <div className="kr-endpoints">
          <Btn tip={'查看节点 ' + from.name} onClick={() => choose(from.id)}>
            <span className="k-truncate">{from.name}</span>
          </Btn>
          <span>
            <ArrowRight />
            {edge.type}
            <ArrowRight />
          </span>
          <Btn tip={'查看节点 ' + to.name} onClick={() => choose(to.id)}>
            <span className="k-truncate">{to.name}</span>
          </Btn>
        </div>
        <p>
          {from.path || from.name}
          {line && from.kind !== 'doc' ? ' · 第 ' + line + ' 行' : ''}
        </p>
        <div className="kr-actions">
          <Btn tip={'打开关系来源 ' + (from.path || from.name)} onClick={() => inspect(from, line)}>
            {from.kind === 'doc' ? <FileText /> : <FileCode2 />}
            {from.kind === 'doc' ? '查看文档' : '查看引用处'}
          </Btn>
          <Btn tip={'打开关系目标 ' + to.path} onClick={() => inspect(to)}>
            <ArrowRight />
            查看目标
          </Btn>
        </div>
        <p>{from.kind === 'doc' ? '请对照文档和源码核实实际行为。' : '静态分析可能遗漏动态调用和反射。'}</p>
      </aside>
    )
  }
  if (!node) return null
  const doc = node.kind === 'doc'
  const adjacent = graph.edges.filter((e) => e.from === node.id || e.to === node.id)
  return (
    <aside className="kr-info scroll" aria-label="代码关系详情">
      <div className="kr-caption">
        {kinds[node.kind] || node.kind}
        <Btn
          tip={'询问知识库 ' + node.name}
          className="icon"
          onClick={() =>
            ask(node.name, { id: node.docId, title: node.path || node.name, revision: node.revision })
          }
        >
          <MessageCircle />
        </Btn>
      </div>
      <h3>{node.name}</h3>
      <p>
        {node.path}
        {!doc &&
          node.start > 0 &&
          ' · 第 ' + node.start + (node.end > node.start ? '–' + node.end : '') + ' 行'}
      </p>
      {node.signature && <code className="kr-signature scroll">{node.signature}</code>}
      <div className="kr-actions">
        <Btn tip={(doc ? '查看文档 ' : '查看源码 ') + (node.path || node.name)} onClick={() => inspect(node)}>
          {doc ? <FileText /> : <FileCode2 />}
          {doc ? '查看文档' : '查看源码'}
        </Btn>
        {!doc && !node.id.startsWith('file:') && (
          <Btn tip="以此节点为中心展开关联" onClick={() => around(node.id)}>
            <Focus />
            聚焦关系
          </Btn>
        )}
      </div>
      <h4>
        当前图中关联 <span>{adjacent.length}</span>
      </h4>
      {!adjacent.length && <p>当前范围没有匹配关系，可核对原文或扩大检索范围。</p>}
      {adjacent.map((e) => {
        const incoming = e.to === node.id
        const other = entries.get(incoming ? e.from : e.to)!
        return (
          <Btn
            key={e.id}
            className="kr-link"
            tip={['检查关系 ' + e.type, other.name, other.path].filter(Boolean).join(' · ')}
            onClick={() => choose(e.id)}
          >
            {incoming ? <ArrowLeft /> : <CornerDownRight />}
            <small>{e.type}</small>
            <span className="k-truncate">{other.name}</span>
          </Btn>
        )
      })}
    </aside>
  )
}
export default function CodeRelations(props: Props) {
  const { call, sourceId, combined, active, reading, full, focus, epoch, clearSource, settings, sources } =
    props
  const [projectId, setProject] = useState<string>()
  const [query, type] = useState('')
  const [center, setCenter] = useState('')
  const [selected, choose] = useState('')
  const [cycle, tick] = useState(0)
  const params = {
    projectId,
    sourceId: sourceId || undefined,
    query: query.trim(),
    focus: center || undefined,
    combined,
    limit: 90,
  }
  const key = JSON.stringify(params)
  const { value, error } = useData(call, 'code.relations', params, epoch + cycle)
  const latest = useRef<{ key: string; data: Relation }>(undefined)
  const data: Relation | undefined = value || (latest.current?.key === key ? latest.current.data : undefined)
  useEffect(() => {
    if (!value) return
    latest.current = { key, data: value }
    if (!active || (!value.status?.busy && (!value.status?.pending || value.status.error))) return
    const timer = setTimeout(() => tick((n) => n + 1), 1800)
    return () => clearTimeout(timer)
  }, [value, key, active])
  const mapped = useMemo(() => (data ? mapCode(data, center) : undefined), [data, center])
  const graph = mapped?.graph
  const edge = graph?.edges.find((e) => e.id === selected)
  const node =
    graph && !edge ? mapped?.entries.get(selected) || mapped?.entries.get(graph.nodes[0]?.id) : undefined
  function around(id: string) {
    type('')
    choose(id)
    setCenter(id)
  }
  const reset = () => around('')
  const status = data?.status
  const busy = status?.busy || (status?.pending > 0 && !status?.error)
  return (
    <section className="kr-shell" aria-label={combined ? '联合图谱' : '代码关系'}>
      <div className="kr-filter">
        {center ? (
          <Btn tip="返回完整图谱" onClick={reset}>
            <ArrowLeft />
            全部关系
          </Btn>
        ) : (
          <Filter
            hint="搜索符号或路径"
            query={query}
            set={(text) => {
              type(text)
              choose('')
            }}
          />
        )}
        <ProjectFilter
          call={call}
          epoch={epoch}
          sourceId={sourceId}
          projectId={projectId}
          choose={(id) => {
            setProject(id)
            choose('')
            setCenter('')
          }}
        />
        {!!sourceId && (
          <Btn
            tip="清除知识源筛选"
            onClick={() => {
              reset()
              setProject(undefined)
              clearSource()
            }}
          >
            当前来源
            <X />
          </Btn>
        )}
        <Btn className="icon" tip="刷新代码关系" onClick={() => tick((n) => n + 1)}>
          <RefreshCw />
        </Btn>
        <Btn className="icon" tip="打开 CodeGraph 设置" onClick={settings}>
          <Settings2 />
        </Btn>
        {full && (!graph?.nodes.length || error) && (
          <Btn tip="退出专注模式" className="icon" onClick={() => focus(false)}>
            <X />
          </Btn>
        )}
      </div>
      {status && (
        <div className="kr-meta" role="status">
          <span>
            {busy ? '建图中' : '已建图'} {status.indexed} / {status.total} 份源码
          </span>
          {status.files > status.total && <span>{status.files - status.total} 份未启用建图</span>}
          <span>
            {status.symbols} 个符号 · {status.edges} 条代码关系
          </span>
          {data?.truncated && <span>仅展示部分节点，请搜索或聚焦</span>}
          {status.error && (
            <span className="k-danger kr-code-error scroll" role="alert">
              {status.error}
            </span>
          )}
        </div>
      )}
      {error ? (
        <div className="k-empty">
          <p className="k-danger" role="alert">
            {error}
          </p>
          <Btn tip="重试加载图谱" onClick={() => tick((n) => n + 1)}>
            <RefreshCw />
            重试
          </Btn>
        </div>
      ) : !graph || !mapped ? (
        <div className="k-empty">正在读取图谱…</div>
      ) : !graph.nodes.length ? (
        <div className="k-empty kr-empty">
          <GitBranch />
          {query || center ? (
            <>
              <h2>没有匹配的节点</h2>
              <Btn tip="清除图谱筛选" onClick={reset}>
                查看全部关系
              </Btn>
            </>
          ) : busy ? (
            <h2>正在分析源码</h2>
          ) : (
            <>
              <h2>{status?.total ? '暂未提取到代码关系' : '尚无可用的源码图谱'}</h2>
              <p>在本地或 Git 知识源中纳入源码，启用 CodeGraph 并同步。</p>
              <Btn tip="管理代码知识源" onClick={sources}>
                <Database />
                配置知识源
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
              <span data-kind="symbol">
                <i />
                代码符号
              </span>
              <span data-kind="code">
                <i />
                源文件
              </span>
              {combined && (
                <span data-kind="doc">
                  <i />
                  文档
                </span>
              )}
              <span>箭头表示关系方向</span>
            </div>
          </div>
          {!reading && (
            <Inspector
              key={edge?.id || node!.id}
              {...mapped}
              node={node}
              edge={edge}
              choose={choose}
              around={around}
              open={props.open}
              ask={(name, context) =>
                props.ask(name, { ...context, searchContext: { range: { sourceId, projectId } } })
              }
            />
          )}
        </div>
      )}
    </section>
  )
}
