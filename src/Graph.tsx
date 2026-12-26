import { useState, useRef, useLayoutEffect, useMemo, type PointerEvent, type CSSProperties } from 'react'
import { motion } from 'motion/react'
import { BookOpen, Maximize, Minimize, Plus, Minus, Scan, SlidersHorizontal, RotateCcw } from 'lucide-react'
import { colors, otherEnd, type Page, type Edge } from './data'
import { Btn } from './ui'

type Props = {
  pages: Page[]
  edges: Edge[]
  active: Page | undefined
  select: (p: Page) => void
  filter: () => void
  filtered: boolean
  reset: () => void
  full: boolean
  toggleFull: () => void
  local: boolean
  mode: (x: boolean) => void
  groups: string[]
  group: number
  scope: (n: number) => void
}
type XY = { x: number; y: number }
const zero = { x: 0, y: 0 }
function layout(pages: Page[], edges: Edge[], w: number, h: number, center?: Page) {
  const positions = new Map<string, XY>()
  const visible = center
    ? pages.filter((p) => p.id === center.id || edges.some((e) => otherEnd(e, center.id) === p.id))
    : pages
  const orbit = visible.filter((p) => p !== center)
  const xs = visible.map((p) => p.x),
    ys = visible.map((p) => p.y)
  const minX = Math.min(...xs),
    maxX = Math.max(...xs),
    minY = Math.min(...ys),
    maxY = Math.max(...ys)
  const arc = center || visible.length <= 8
  const rx = Math.min(w * 0.37, Math.max(105, orbit.length * 44)),
    ry = Math.min(h * 0.36, Math.max(115, orbit.length * 38))
  for (const p of visible) {
    const i = orbit.indexOf(p)
    const theta =
      (Math.PI * 2 * i) / Math.max(orbit.length, 1) - Math.PI / 2 + (orbit.length === 2 ? Math.PI / 2 : 0)
    const x = arc
      ? w / 2 + (i < 0 || (orbit.length === 1 && !center) ? 0 : Math.cos(theta) * rx)
      : w * (0.078 + (0.844 * (p.x - minX)) / (maxX - minX || 1))
    const y = arc
      ? h / 2 + (i < 0 || (orbit.length === 1 && !center) ? 0 : Math.sin(theta) * ry)
      : h * (0.055 + (0.86 * (p.y - minY)) / (maxY - minY || 1))
    positions.set(p.id, { x, y })
  }
  return { positions, visible }
}
export default function Graph({
  pages,
  edges,
  active,
  select,
  filter,
  filtered,
  reset,
  full,
  toggleFull,
  local,
  mode,
  groups,
  group,
  scope,
}: Props) {
  const view = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 700, h: 550 }),
    [zoom, setZoom] = useState(1),
    [pan, setPan] = useState(zero),
    [hover, setHover] = useState(''),
    [moving, setMoving] = useState(false)
  const drag = useRef<(XY & { id: number }) | null>(null)
  const { w, h } = size
  const fit = () => {
    setZoom(1)
    setPan(zero)
  }
  useLayoutEffect(() => {
    const el = view.current!
    const obs = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    obs.observe(el)
    return () => obs.disconnect()
  }, [])
  useLayoutEffect(() => {
    fit()
    setHover('')
  }, [pages, local, full, local ? active?.id : ''])
  const { positions, visible } = useMemo(
    () => layout(pages, edges, w, h, local ? active : undefined),
    [pages, edges, w, h, local, active],
  )
  const scale = Math.min(1.16, Math.max(0.76, Math.min(w / 720, h / 520)))
  const connected = new Set(edges.map((e) => otherEnd(e, hover)))
  const links = edges.filter(
    ([a, b]) => positions.has(a) && positions.has(b) && (!local || a === active?.id || b === active?.id),
  )
  function zoomBy(delta: number) {
    setZoom((z) => Math.max(0.5, Math.min(2.6, Math.round((z + delta) * 100) / 100)))
  }
  function start(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || (e.target as Element).closest('button')) return
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { x: e.clientX - pan.x, y: e.clientY - pan.y, id: e.pointerId }
    setMoving(true)
  }
  function stop() {
    drag.current = null
    setMoving(false)
  }
  // Greedy label placement keeps major topics legible in small embedded panels.
  const placed: { x: number; y: number; hw: number }[] = []
  const labels = new Set<string>()
  const radius = (p: Page) =>
    Math.max(4, (p === active ? 22 : p.r === 23 ? 16 : local ? Math.max(10, p.r) : p.r) * scale)
  for (const p of [...visible].sort((a, b) => Number(b === active) - Number(a === active) || b.r - a.r)) {
    if (!local && visible.length > 14 && p.r < 7 && p !== active && zoom < 1.36) continue
    const point = positions.get(p.id)!
    const x = point.x * zoom,
      y = point.y * zoom + radius(p) * Math.sqrt(zoom) + (p === active ? 19 : 13)
    const hw = Math.min(80, p.name.replace(/[^\x00-\xff]/g, 'xx').length * 3.65 + 6)
    if (
      p !== active &&
      (placed.some((q) => Math.abs(q.x - x) < q.hw + hw && Math.abs(q.y - y) < 22) ||
        visible.some((q) => {
          const pos = positions.get(q.id)!
          return (
            q !== p &&
            Math.abs(pos.x * zoom - x) < hw + radius(q) &&
            Math.abs(pos.y * zoom - y) < radius(q) + 7
          )
        }))
    )
      continue
    placed.push({ x, y, hw })
    labels.add(p.id)
  }
  return (
    <section className="graph" aria-label="交互式知识图谱">
      <div className="graph-tools">
        <div className="segment" role="group" aria-label="图谱视图">
          {['全局', '局部'].map((label, i) => (
            <Btn
              key={label}
              aria-pressed={local === !!i}
              tip={i ? '查看选中知识页的一跳关联' : '查看当前范围的完整图谱'}
              onClick={() => mode(Boolean(i))}
              onKeyDown={(e) => {
                if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
                  mode(!i)
                  ;(e.currentTarget.parentElement?.children[1 - i] as HTMLElement)?.focus()
                }
              }}
            >
              {local === !!i && (
                <motion.span className="segment-bg" layoutId="viewMode" transition={{ duration: 0.15 }} />
              )}
              <span>{label}</span>
            </Btn>
          ))}
        </div>
        <Btn
          className={'filter-btn float ' + (filtered ? 'is-filtered' : '')}
          tip="筛选标签与关系"
          onClick={filter}
        >
          <SlidersHorizontal />
          筛选{filtered && <i />}
        </Btn>
        <Btn tip={full ? '退出专注模式' : '全屏查看图谱'} onClick={toggleFull} className="float icon ml-auto">
          {full ? <Minimize /> : <Maximize />}
        </Btn>
      </div>
      <div
        className={'drawing ' + (moving ? 'grabbing' : '')}
        ref={view}
        onWheel={(e) => {
          if (!e.ctrlKey && Math.abs(e.deltaY) > 1) zoomBy(e.deltaY > 0 ? -0.08 : 0.08)
        }}
        onPointerDown={start}
        onLostPointerCapture={stop}
        onPointerCancel={stop}
        onPointerUp={stop}
        onPointerMove={(e) => {
          const d = drag.current
          if (d?.id === e.pointerId) setPan({ x: e.clientX - d.x, y: e.clientY - d.y })
        }}
      >
        <div
          className="world"
          style={{ transform: 'translate(' + pan.x + 'px,' + pan.y + 'px) scale(' + zoom + ')' }}
        >
          <svg width={w} height={h} className="edges" aria-hidden>
            {links.map(([a, b], i) => {
              const from = positions.get(a)!,
                to = positions.get(b)!
              const lit = hover ? hover === a || hover === b : active?.id === a || active?.id === b
              const turn = local ? 0 : (i % 2 ? 1 : -1) * 0.06
              const cx = (from.x + to.x) / 2 + turn * (to.y - from.y)
              const cy = (from.y + to.y) / 2 - turn * (to.x - from.x)
              return (
                <path
                  key={i}
                  d={['M', from.x, from.y, 'Q', cx, cy, to.x, to.y].join(' ')}
                  fill="none"
                  className={lit ? 'lit' : hover ? 'dim' : ''}
                  vectorEffect="non-scaling-stroke"
                />
              )
            })}
          </svg>
          {local &&
            active &&
            (w > 470 || links.length <= 6) &&
            h > 270 &&
            links.map((edge) => {
              const a = positions.get(active.id)!,
                b = positions.get(otherEnd(edge, active.id)!)!
              const t = b.y > a.y ? 0.61 : 0.49
              return (
                <span
                  className="edge-type"
                  key={edge.slice(0, 2).join('/')}
                  style={{
                    left: a.x + (b.x - a.x) * t,
                    top: a.y + (b.y - a.y) * t,
                    transform: 'translate(-50%,-50%) scale(' + 1 / zoom + ')',
                  }}
                >
                  {edge[2]}
                </span>
              )
            })}
          {visible.map((p) => {
            const selected = p === active
            const pos = positions.get(p.id)!
            const r = radius(p)
            const show = labels.has(p.id) || hover === p.id
            const pad = Math.min(w < 600 ? 58 : 80, p.name.length * 6.4) + 8
            const offset = Math.max(pad - pos.x, Math.min(0, w - pos.x - pad))
            return (
              <Btn
                className={
                  'node ' +
                  (selected ? 'chosen ' : '') +
                  (p.r >= 13 ? 'hub ' : '') +
                  (hover && hover !== p.id && !connected.has(p.id) ? 'faded' : '')
                }
                key={p.id}
                style={
                  {
                    left: pos.x,
                    top: pos.y,
                    '--color': colors[p.group],
                    '--r': r + 'px',
                    '--z': 1 / Math.sqrt(zoom),
                  } as CSSProperties
                }
                tip={'查看「' + p.name + '」的知识页与关联'}
                aria-label={p.name}
                aria-pressed={selected}
                onClick={() => select(p)}
                onPointerEnter={(e) => {
                  if (e.pointerType === 'mouse') setHover(p.id)
                }}
                onPointerLeave={() => setHover('')}
                onFocus={(e) => {
                  if (e.currentTarget.matches(':focus-visible')) setHover(p.id)
                }}
                onBlur={() => setHover('')}
              >
                <span className="dot">{selected && <BookOpen />}</span>
                {show && (
                  <span style={{ marginLeft: offset }} className="node-name">
                    {p.name}
                  </span>
                )}
              </Btn>
            )
          })}
        </div>
        {!visible.length && (
          <div className="empty">
            <b>没有符合条件的知识页</b>
            <Btn tip="清除所有筛选条件" onClick={reset}>
              <RotateCcw /> 清除筛选
            </Btn>
          </div>
        )}
      </div>
      <div className="graph-bottom">
        <div className="legend">
          {groups.map((g, i) => (
            <Btn
              key={g}
              onClick={() => scope(group === i ? -1 : i)}
              aria-pressed={group === i}
              className={group >= 0 && group !== i ? 'muted' : ''}
              tip={group === i ? '显示全部图谱主题' : '只看「' + g + '」'}
            >
              <i style={{ background: colors[i] }} />
              {g}
            </Btn>
          ))}
        </div>
        <div className="zoom float">
          <Btn tip="缩小图谱" className="icon" onClick={() => zoomBy(-0.15)}>
            <Minus />
          </Btn>
          <Btn tip="重置缩放与位置" className="percent" onClick={fit}>
            {Math.round(zoom * 100)}%
          </Btn>
          <Btn tip="放大图谱" className="icon" onClick={() => zoomBy(0.15)}>
            <Plus />
          </Btn>
          <span className="divider" />
          <Btn className="icon" tip="将图谱适配到当前视口" onClick={fit}>
            <Scan />
          </Btn>
        </div>
      </div>
    </section>
  )
}
