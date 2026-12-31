import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { Database, FileText, FileCode2, Maximize, Minus, Minimize, Plus, Scan } from 'lucide-react'
import { Btn } from '../ui'
import { arrange, type Network, type Point, type Vertex } from './relation-map'

type Props = {
  graph: Network
  active: string
  select: (id: string) => void
  focus: (value: boolean) => void
  full: boolean
}
const origin = { x: 0, y: 0 }
const clamp = (z: number) => Math.min(4, Math.max(0.45, z))
const color = (n: Vertex) => (n.kind === 'concept' && (n.docs || 0) > 1 ? 'shared' : n.kind)
function radius(n: Vertex) {
  return n.kind === 'concept' || n.kind === 'symbol'
    ? Math.min(20, 8 + Math.sqrt(n.degree + (n.docs || 1)) * 2.1)
    : n.kind === 'source'
      ? 19
      : 15
}
const widthOf = (s: string) => Math.min(124, Math.ceil(s.replace(/[^\x00-\xff]/g, 'xx').length * 6.5 + 10))

export default function RelationCanvas({ graph, active, select, full, focus }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const [size, resize] = useState({ w: 620, h: 470 })
  const { w, h } = size
  const [zoom, scale] = useState(1),
    [pan, move] = useState(origin),
    [dragged, setDragged] = useState<Map<string, Point>>(new Map())
  const [hover, over] = useState(''),
    [moving, setMoving] = useState(false)
  const drag = useRef<{ pointer: number; x: number; y: number; id: string; start: Point } | undefined>(
    undefined,
  )
  const suppress = useRef(false)
  const reset = () => {
    scale(1)
    move(origin)
    setDragged(new Map())
    over('')
  }
  const layout = useMemo(() => arrange(graph, w, h), [graph, w, h])
  const key = graph.nodes.map((n) => n.id).join('|')
  useLayoutEffect(reset, [key, full])
  useLayoutEffect(() => {
    const box = ref.current!
    const observer = new ResizeObserver(() => {
      if (box.clientWidth && box.clientHeight) resize({ w: box.clientWidth, h: box.clientHeight })
    })
    observer.observe(box)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const box = ref.current!
    function wheel(e: WheelEvent) {
      if (!e.deltaY) return
      e.preventDefault()
      const rect = box.getBoundingClientRect()
      const x = e.clientX - rect.left - w / 2,
        y = e.clientY - rect.top - h / 2
      const next = clamp(zoom * Math.exp(-Math.sign(e.deltaY) * Math.min(Math.abs(e.deltaY) * 0.003, 0.18)))
      move({ x: x - ((x - pan.x) * next) / zoom, y: y - ((y - pan.y) * next) / zoom })
      scale(next)
    }
    box.addEventListener('wheel', wheel, { passive: false })
    return () => box.removeEventListener('wheel', wheel)
  }, [zoom, pan, w, h])

  const nodes = graph.nodes.map((n) => {
    const p = dragged.get(n.id) || layout.get(n.id)!
    return {
      ...n,
      x: w / 2 + (p.x - w / 2) * zoom + pan.x,
      y: h / 2 + (p.y - h / 2) * zoom + pan.y,
      r: radius(n),
    }
  })
  const points = new Map(nodes.map((n) => [n.id, n]))
  const chosen = hover || active
  const adjacent = new Set([chosen])
  for (const edge of graph.edges)
    if (edge.from === chosen || edge.to === chosen || edge.id === chosen) {
      adjacent.add(edge.from)
      adjacent.add(edge.to)
    }
  // Keep labels readable even after zooming. The focused element always gets
  // its label, and every unlabeled node or line retains an accessible tooltip.
  const labels = new Set<string>()
  const boxes: { x: number; y: number; hw: number }[] = []
  const allow = (x: number, y: number, name: string, force: boolean) => {
    const hw = widthOf(name) / 2
    if (
      !force &&
      (boxes.some((q) => Math.abs(x - q.x) < q.hw + hw && Math.abs(y - q.y) < 20) ||
        nodes.some((q) => Math.abs(x - q.x) < hw + q.r && Math.abs(y - q.y) < q.r + 6))
    )
      return false
    boxes.push({ x, y, hw })
    return true
  }
  const order = (n: Vertex) => (n.id === chosen ? 2 : adjacent.has(n.id) ? 1 : 0)
  for (const n of [...nodes].sort((a, b) => order(b) - order(a))) {
    if (allow(n.x, n.y + n.r + 13, n.name, n.id === chosen)) labels.add(n.id)
  }
  const pairs = new Map<string, number>()
  const paths = graph.edges.map((e) => {
    const a = points.get(e.from)!,
      b = points.get(e.to)!
    const pair = [a.id, b.id].sort().join('|')
    const count = pairs.get(pair) || 0
    pairs.set(pair, count + 1)
    const dx = b.x - a.x,
      dy = b.y - a.y
    const offset =
      count === 0
        ? 0
        : Math.min(60, 25 + Math.floor((count - 1) / 2) * 14) * (count % 2 ? 1 : -1) * (a.id < b.id ? 1 : -1)
    const factor = offset / Math.max(1, Math.hypot(dx, dy))
    const x = (a.x + b.x) / 2 - dy * factor,
      y = (a.y + b.y) / 2 + dx * factor
    const cx = 2 * x - (a.x + b.x) / 2,
      cy = 2 * y - (a.y + b.y) / 2
    const lit = chosen === e.id || chosen === a.id || chosen === b.id
    const text = a.name + ' · ' + e.type + ' · ' + b.name
    const angle = Math.atan2(b.y - cy, b.x - cx)
    const tip = '查看关系证据 ' + text
    return { e, a, b, x, y, cx, cy, lit, angle, tip }
  })
  const start = (ev: PointerEvent<HTMLDivElement>) => {
    suppress.current = false
    if (ev.button !== 0 || drag.current) return
    const id = (ev.target as Element).closest<HTMLElement>('[data-vertex]')?.dataset.vertex || ''
    if (!id && (ev.target as Element).closest('[role="button"],button')) return
    const start = id ? dragged.get(id) || layout.get(id)! : pan
    drag.current = { pointer: ev.pointerId, x: ev.clientX, y: ev.clientY, id, start }
  }
  const dragMove = (ev: PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || d.pointer !== ev.pointerId) return
    const dx = ev.clientX - d.x,
      dy = ev.clientY - d.y
    if (!suppress.current && Math.hypot(dx, dy) < 4) return
    if (!suppress.current) {
      ev.currentTarget.setPointerCapture(ev.pointerId)
      suppress.current = true
      setMoving(true)
      over('')
    }
    if (d.id)
      setDragged((prev) => new Map(prev).set(d.id, { x: d.start.x + dx / zoom, y: d.start.y + dy / zoom }))
    else move({ x: d.start.x + dx, y: d.start.y + dy })
  }
  const stop = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== drag.current?.pointer) return
    drag.current = undefined
    setMoving(false)
  }
  const reveal = (id: string, x: number, y: number) => {
    over(id)
    if (x < 35 || y < 30 || x > w - 35 || y > h - 38) move({ x: pan.x + w / 2 - x, y: pan.y + h / 2 - y })
  }
  return (
    <div className="kr-view">
      <div
        className={'kr-canvas' + (moving ? ' is-moving' : '')}
        ref={ref}
        onPointerDown={start}
        onPointerMove={dragMove}
        onPointerUp={stop}
        onLostPointerCapture={stop}
        onPointerCancel={stop}
        onPointerLeave={(e) => {
          if (!moving) stop(e)
          over('')
        }}
        onClickCapture={(e) => {
          if (e.detail && suppress.current) {
            e.preventDefault()
            e.stopPropagation()
          }
        }}
        onKeyDown={(e) => {
          if (e.key === '+' || e.key === '=') scale(clamp(zoom * 1.2))
          else if (e.key === '-') scale(clamp(zoom / 1.2))
          else if (e.key === '0') reset()
          else if (e.key === 'Escape') focus(false)
        }}
      >
        <svg className="kr-lines" width={w} height={h} viewBox={'0 0 ' + w + ' ' + h} aria-label="图谱关系">
          {paths
            .sort((a, b) => Number(a.lit) - Number(b.lit))
            .map(({ e, a, b, x, y, cx, cy, lit, angle, tip }) => {
              const path = 'M ' + a.x + ' ' + a.y + ' Q ' + cx + ' ' + cy + ' ' + b.x + ' ' + b.y
              return (
                <g
                  key={e.id}
                  role="button"
                  aria-label={tip}
                  data-tip={tip}
                  tabIndex={0}
                  data-relation={e.id}
                  data-state={e.status}
                  aria-pressed={active === e.id}
                  className={lit ? 'is-lit' : ''}
                  onPointerEnter={() => !moving && over(e.id)}
                  onPointerLeave={() => over('')}
                  onFocus={(ev) => ev.currentTarget.matches(':focus-visible') && reveal(e.id, x, y)}
                  onBlur={() => over('')}
                  onClick={() => select(e.id)}
                  onKeyDown={(ev) => {
                    if (ev.key === 'Enter' || ev.key === ' ') {
                      ev.preventDefault()
                      select(e.id)
                    }
                  }}
                >
                  <path d={path} className="kr-stroke" />
                  <path d={path} className="kr-hitbox" />
                  {!e.common && (
                    <path
                      className="kr-arrow"
                      d="M 0 0 L -7 -3.5 L -7 3.5 Z"
                      transform={
                        'translate(' +
                        (b.x - Math.cos(angle) * (b.r + 4)) +
                        ',' +
                        (b.y - Math.sin(angle) * (b.r + 4)) +
                        ') rotate(' +
                        (angle * 180) / Math.PI +
                        ')'
                      }
                    />
                  )}
                  {(lit || paths.length < 9 || e.status === 'conflict') &&
                    allow(x, y, e.type, chosen === e.id) && (
                      <text x={x} y={y} dy=".34em" textAnchor="middle">
                        {e.type}
                      </text>
                    )}
                </g>
              )
            })}
        </svg>
        {nodes.map((n) => {
          const Icon =
            n.kind === 'source'
              ? Database
              : n.kind === 'doc'
                ? FileText
                : n.kind === 'code'
                  ? FileCode2
                  : null
          return (
            <Btn
              key={n.id}
              className={'kr-point' + (hover && !adjacent.has(n.id) ? ' is-muted' : '')}
              style={{ left: n.x, top: n.y, width: n.r * 2, height: n.r * 2 }}
              data-vertex={n.id}
              data-kind={color(n)}
              aria-pressed={active === n.id}
              tip={'查看节点 ' + n.name}
              onPointerEnter={() => !moving && over(n.id)}
              onPointerLeave={() => over('')}
              onFocus={(ev) => ev.currentTarget.matches(':focus-visible') && reveal(n.id, n.x, n.y)}
              onBlur={() => over('')}
              onClick={() => select(n.id)}
            >
              {Icon && <Icon />}
              {labels.has(n.id) && <span>{n.name}</span>}
            </Btn>
          )
        })}
      </div>
      <div className="kr-controls">
        <Btn
          className="icon"
          tip="缩小图谱"
          disabled={zoom <= 0.45}
          disabledReason="已缩至最小"
          onClick={() => scale(clamp(zoom / 1.2))}
        >
          <Minus />
        </Btn>
        <Btn tip="还原图谱缩放和位置" onClick={reset}>
          {Math.round(zoom * 100)}%
        </Btn>
        <Btn
          className="icon"
          tip="放大图谱"
          disabled={zoom >= 4}
          disabledReason="已放至最大"
          onClick={() => scale(clamp(zoom * 1.2))}
        >
          <Plus />
        </Btn>
        <Btn className="icon" tip="适应画布" onClick={reset}>
          <Scan />
        </Btn>
        <Btn className="icon" tip={full ? '退出专注模式' : '全屏查看图谱'} onClick={() => focus(!full)}>
          {full ? <Minimize /> : <Maximize />}
        </Btn>
      </div>
    </div>
  )
}
