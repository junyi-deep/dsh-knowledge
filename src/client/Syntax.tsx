import { useMemo, type ReactNode } from 'react'
import { common, createLowlight } from 'lowlight'
import powershell from 'highlight.js/lib/languages/powershell'
import dart from 'highlight.js/lib/languages/dart'
import protobuf from 'highlight.js/lib/languages/protobuf'
import julia from 'highlight.js/lib/languages/julia'
import groovy from 'highlight.js/lib/languages/groovy'
import haskell from 'highlight.js/lib/languages/haskell'
import elixir from 'highlight.js/lib/languages/elixir'
import scala from 'highlight.js/lib/languages/scala'
import clojure from 'highlight.js/lib/languages/clojure'
import erlang from 'highlight.js/lib/languages/erlang'

const aliases: Record<string, string> = {
  'c++': 'cpp',
  'c#': 'csharp',
  'objective-c': 'objectivec',
  'mapper xml': 'xml',
  vue: 'xml',
  svelte: 'xml',
  shell: 'bash',
  protobuf: 'protobuf',
  tsx: 'typescript',
  jsx: 'javascript',
  solidity: 'javascript',
  zig: 'c',
}
let highlighter: ReturnType<typeof createLowlight> | undefined
export function queryPattern(query: string) {
  const words = Array.from(new Set(query.trim().slice(0, 256).split(/\s+/).filter(Boolean)))
  if (!words.length) return
  return new RegExp(
    words
      .sort((a, b) => b.length - a.length)
      .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('|'),
    'giu',
  )
}

export function Highlight({
  text,
  query,
  preview = false,
}: {
  text: string
  query: string
  preview?: boolean
}) {
  const pattern = queryPattern(query)
  if (!pattern) return <>{text}</>
  const first = preview ? text.search(pattern) : -1
  const start = first > 90 ? first - 90 : 0
  const parts = text.slice(start).split(new RegExp('(' + pattern.source + ')', pattern.flags))
  return (
    <>
      {start > 0 ? '…' : ''}
      {parts.map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : p))}
    </>
  )
}

type Token = { text: string; style: string }
// Work with text nodes only. Keep line boundaries and match ranges independent
// of syntax tokens, including punctuation in names like foo.bar() and C++.
function tokenize(text: string, language: string) {
  const plain = () => text.split('\n').map((line) => [{ text: line, style: '' }])
  if (!text || text.length > 64000 || text.split('\n').some((l) => l.length > 4096)) return plain()
  const key = (language || '').toLowerCase()
  const lang = Object.hasOwn(aliases, key) ? aliases[key] : key
  try {
    highlighter ??= createLowlight({
      ...common,
      powershell,
      dart,
      protobuf,
      julia,
      groovy,
      haskell,
      elixir,
      scala,
      clojure,
      erlang,
    })
    if (!highlighter.registered(lang)) return plain()
    const root = highlighter.highlight(lang, text)
    const rows: Token[][] = [[]]
    const walk = (nodes: typeof root.children, style = '') => {
      for (const node of nodes) {
        if (node.type === 'element') {
          const names = node.properties.className
          walk(node.children, Array.isArray(names) ? names.join(' ') : style)
        } else if (node.type === 'text') {
          node.value.split('\n').forEach((part, i) => {
            if (i) rows.push([])
            if (part) rows[rows.length - 1].push({ text: part, style })
          })
        }
      }
    }
    walk(root.children)
    return rows
  } catch {
    return plain()
  }
}

function paint(tokens: Token[], pattern?: RegExp): ReactNode[] {
  const line = tokens.map((t) => t.text).join('')
  if (line.length > 4096) return [line]
  const hits = pattern ? [...line.matchAll(pattern)].map((m) => [m.index, m.index + m[0].length]) : []
  let at = 0,
    hit = 0
  return tokens.map(({ text, style }, index) => {
    const end = at + text.length
    const parts: ReactNode[] = []
    while (hit < hits.length && hits[hit][0] < end) {
      const [start, stop] = hits[hit]
      if (start > at) parts.push(line.slice(at, start))
      parts.push(<mark key={hit}>{line.slice(Math.max(at, start), Math.min(stop, end))}</mark>)
      at = Math.min(stop, end)
      if (stop > end) break
      hit++
    }
    if (at < end) parts.push(line.slice(at, end))
    at = end
    return style ? (
      <span className={style} key={index}>
        {parts}
      </span>
    ) : (
      parts
    )
  })
}
export function useSyntax(text: string, language: string, query = '') {
  const rows = useMemo(() => tokenize(text, language), [text, language])
  return useMemo(() => {
    const pattern = queryPattern(query)
    return rows.map((r) => paint(r, pattern))
  }, [rows, query])
}
export function CodeSnippet({
  text,
  language,
  query = '',
  start,
  expanded = true,
}: {
  text: string
  language: string
  query?: string
  start?: number
  expanded?: boolean
}) {
  const lines = useSyntax(text, language, query)
  const pattern = queryPattern(query)
  const match = pattern ? text.split('\n').findIndex((l) => l.search(pattern) >= 0) : -1
  const from = expanded ? 0 : Math.max(0, Math.min(lines.length - 6, match - 2))
  return (
    <code className="k-syntax k-snippet">
      {lines.slice(from, expanded ? undefined : from + 6).map((line, i) => (
        <span className="k-snippet-line" key={i + from} data-line={start ? start + i + from : undefined}>
          {line}
          {i + from + 1 < lines.length ? '\n' : ''}
        </span>
      ))}
    </code>
  )
}
