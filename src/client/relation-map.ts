/** Knowledge graphs, document similarity and provenance share the same
 * viewport. Only concept edges are claims that a user can confirm or ignore. */
export type Evidence = {
  id: string
  title: string
  revision: string
  segment: number
  locator: string
  quote: string
  method: 'local' | 'model'
}
type FileInfo = {
  id: string
  title: string
  revision: string
  sourceId: string
  sourceName: string
  locator?: string
  processed?: number
  total?: number
  pieces?: number
  reused?: number
  paused?: number
  error?: string
  conceptCount: number
  concepts: string[]
}
export type GraphData = {
  nodes: { id: string; name: string; docs: number; mentions: number; evidence: Evidence[] }[]
  edges: {
    family?: string
    id: string
    from: string
    to: string
    type: string
    status: 'active' | 'conflict' | 'confirmed' | 'dismissed'
    count: number
    evidence: Evidence[]
  }[]
  files: FileInfo[]
  similar: { a: string; b: string; score: number; common: string[]; evidence: Evidence[] }[]
  total: number
  documents: number
  conflicts: number
  truncated: boolean
  updated: number
  pending: number
  failed: number
  progress: {
    total: number
    percent: number
    pausedCount: number
    active?: { title: string; locator: string }
  }
}
export type Mode = 'concept' | 'docs' | 'source'
export type Vertex = {
  id: string
  name: string
  kind: 'concept' | 'doc' | 'source' | 'code' | 'symbol'
  degree: number
  docs?: number
  mentions?: number
  evidence?: Evidence[]
  file?: FileInfo
  record?: string
}
export type Link = {
  family?: string
  id: string
  from: string
  to: string
  type: string
  status?: GraphData['edges'][number]['status']
  count?: number
  evidence?: Evidence[]
  common?: string[]
}
export type Network = {
  nodes: Vertex[]
  edges: Link[]
  index: Map<string, Vertex>
}
export function network(data: GraphData, mode: Mode, center: string): Network {
  const index = new Map<string, Vertex>()
  const arcs: Link[] = []
  if (mode === 'concept') {
    for (const n of data.nodes) index.set(n.id, { ...n, kind: 'concept', degree: 0 })
    arcs.push(...data.edges)
  } else {
    for (const f of data.files) {
      index.set(f.id, { id: f.id, name: f.title, kind: 'doc', file: f, degree: 0 })
      if (mode !== 'source') continue
      const source = 'source:' + f.sourceId
      if (!index.has(source))
        index.set(source, {
          id: source,
          name: f.sourceName || '手动添加',
          kind: 'source',
          record: f.sourceId,
          degree: 0,
        })
      arcs.push({ id: 'owns:' + f.id, from: source, to: f.id, type: '收录' })
    }
    if (mode === 'docs')
      for (const p of data.similar)
        arcs.push({
          id: 'similar:' + p.a + ':' + p.b,
          from: p.a,
          to: p.b,
          type: '相似 ' + Math.round(p.score * 100) + '%',
          common: p.common,
          evidence: p.evidence,
        })
    if (center) {
      const keep = new Set([center])
      for (const e of arcs)
        if (e.from === center || e.to === center) {
          keep.add(e.from)
          keep.add(e.to)
        }
      for (const id of index.keys()) if (!keep.has(id)) index.delete(id)
    }
  }
  return connect(index, arcs, center)
}
export function connect(index: Map<string, Vertex>, arcs: Link[], center: string): Network {
  const edges = arcs.filter(({ from, to }) => {
    const a = index.get(from),
      b = index.get(to)
    if (!a || !b) return false
    a.degree++
    b.degree++
    return true
  })
  const nodes = [...index.values()].sort(
    (a, b) =>
      Number(b.id === center) - Number(a.id === center) ||
      b.degree - a.degree ||
      (b.docs || 0) - (a.docs || 0),
  )
  return { nodes, edges, index }
}

export type Point = { x: number; y: number }
// Place each shallow branch in its own angular sector. Compared with a force
// solver alone, this keeps leaf edges from crossing through the central hub.
function radial(graph: Network, w: number, h: number) {
  const root = graph.nodes[0]
  if (!root || root.degree < 3 || graph.nodes.length > 32 || graph.edges.length > graph.nodes.length + 2)
    return
  const queue = [root.id]
  const levels = new Map([[root.id, 0]])
  const children = new Map<string, string[]>()
  for (const id of queue) {
    const next: string[] = []
    for (const edge of graph.edges) {
      const other = edge.from === id ? edge.to : edge.to === id ? edge.from : ''
      if (!other || levels.has(other)) continue
      levels.set(other, levels.get(id)! + 1)
      next.push(other)
      queue.push(other)
    }
    children.set(id, next)
  }
  const depth = Math.max(...levels.values())
  if (queue.length !== graph.nodes.length || depth > 3) return
  const mass = new Map<string, number>()
  for (const id of queue.slice().reverse()) {
    mass.set(
      id,
      Math.max(
        1,
        children.get(id)!.reduce((n, k) => n + mass.get(k)!, 0),
      ),
    )
  }
  const result = new Map<string, Point>()
  const place = (id: string, start: number, angle: number) => {
    const t = start + angle / 2
    const r = levels.get(id)! / depth
    result.set(id, {
      x: w / 2 + Math.cos(t) * r * Math.max(35, w / 2 - 67),
      y: h / 2 - 17 + Math.sin(t) * r * Math.max(35, h / 2 - 60),
    })
    for (const child of children.get(id)!) {
      const span = (angle * mass.get(child)!) / mass.get(id)!
      place(child, start, span)
      start += span
    }
  }
  place(root.id, -Math.PI / 2, Math.PI * 2)
  return result
}
// Deterministic spring layout. Scale once after relaxation, retaining aspect
// for small graphs. Panning, dragging and selection do not rerun the solver.
export function arrange(graph: Network, w: number, h: number) {
  // A short panel leaves too little vertical room for nested rings. Keep
  // the hub in the middle with two columns for its closest neighbours.
  const count = graph.nodes.length
  if (
    count >= 3 &&
    count <= 7 &&
    h < 315 &&
    w >= 250 &&
    graph.nodes.some((n) => n.kind === 'symbol' || n.kind === 'code')
  ) {
    const [hub, ...rest] = graph.nodes
    const middle = Math.max(44, h / 2 - 26)
    const result = new Map<string, Point>([[hub.id, { x: w / 2, y: middle }]])
    for (const side of [0, 1]) {
      const group = rest.filter((_, i) => i % 2 === side)
      const span = Math.max(50, h - 114)
      const pad = Math.min(w / 6, 64)
      for (const [i, n] of group.entries()) {
        result.set(n.id, {
          x: side ? w - pad : pad,
          y: middle + (group.length === 1 ? 0 : (i / (group.length - 1) - 0.5) * span),
        })
      }
    }
    return result
  }
  const tree = radial(graph, w, h)
  if (tree) return tree
  const points = graph.nodes.map((n, i) => ({
    id: n.id,
    x: Math.cos(i * 2.39996) * Math.sqrt(i) * 65,
    y: Math.sin(i * 2.39996) * Math.sqrt(i) * 57,
  }))
  const byId = new Map(points.map((p) => [p.id, p]))
  if (!count) return byId
  if (count === 2) {
    points[1].x = 125
    points[1].y = 0
  }
  const links = graph.edges.map((e) => [byId.get(e.from)!, byId.get(e.to)!])
  for (let step = 0; step < 48; step++) {
    const k = 1 - step / 60
    for (let i = 0; i < count; i++) {
      const a = points[i]
      for (let j = i + 1; j < count; j++) {
        const b = points[j],
          x = a.x - b.x,
          y = a.y - b.y
        const d2 = x * x + y * y + 3
        const f = k * Math.min(0.8, 330 / d2 + (d2 < 7300 ? 0.13 : 0))
        a.x += x * f
        b.x -= x * f
        a.y += y * f
        b.y -= y * f
      }
      a.x *= 0.984
      a.y *= 0.98
    }
    for (const [a, b] of links) {
      const x = b.x - a.x,
        y = b.y - a.y
      const f = k * 0.047 * (1 - 125 / Math.max(1, Math.hypot(x, y)))
      a.x += x * f
      b.x -= x * f
      a.y += y * f
      b.y -= y * f
    }
  }
  const xs = points.map((p) => p.x),
    ys = points.map((p) => p.y)
  const minX = Math.min(...xs),
    minY = Math.min(...ys),
    dx = Math.max(...xs) - minX,
    dy = Math.max(...ys) - minY
  const scaleX = Math.min(Math.max(40, w - 120) / Math.max(1, dx), count > 5 ? 5 : 2)
  const scaleY = Math.min(Math.max(50, h - 124) / Math.max(1, dy), count > 5 ? 5 : 2)
  for (const p of points) {
    p.x = w / 2 + (p.x - minX - dx / 2) * scaleX
    p.y = h / 2 - 17 + (p.y - minY - dy / 2) * scaleY
  }
  return byId
}
