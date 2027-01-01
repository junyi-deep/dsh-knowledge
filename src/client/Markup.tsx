import { Children, memo, type ReactNode } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Btn } from '../ui'
import type { Row } from './common'
import { CodeSnippet } from './Syntax'

export type Passage = { start: number; length: number }

// Source offsets, including Markdown punctuation, identify a single occurrence.
// The HAST tree contains only parsed nodes. Never inject raw HTML to add a mark.
function locate(text: string, hit: Passage) {
  return () => (tree: Row) => {
    const visit = (parent: Row) => {
      parent.children = parent.children.flatMap((node: Row) => {
        const from = node.position?.start.offset,
          to = node.position?.end.offset
        if (from == null || to == null || hit.start >= to || hit.start + hit.length <= from) return [node]
        if (node.children) visit(node)
        if (node.type !== 'text' || !node.value) return [node]
        const delta = text.slice(from, to).indexOf(node.value)
        if (delta < 0) return [node]
        const start = Math.max(0, hit.start - from - delta)
        const end = Math.min(node.value.length, hit.start + hit.length - from - delta)
        if (start >= end) return [node]
        const leaf = (value: string) => ({ type: 'text', value })
        return [
          leaf(node.value.slice(0, start)),
          {
            type: 'element',
            tagName: 'mark',
            properties: {},
            children: [leaf(node.value.slice(start, end))],
          },
          leaf(node.value.slice(end)),
        ]
      })
    }
    visit(tree)
  }
}

export const Markup = memo(function Markup({
  text,
  hit,
  evidence = [],
  cite,
}: {
  text: string
  hit?: Passage
  evidence?: Row[]
  cite?: (r: Row) => void
}) {
  const linkCitations = (children: ReactNode) =>
    !cite
      ? children
      : Children.map(children, (child) => {
          if (typeof child !== 'string') return child
          return child.split(/(\[\d{1,3}\])/g).map((chunk, i) => {
            const entry = i % 2 ? evidence[Number(chunk.slice(1, -1)) - 1] : undefined
            return entry ? (
              <Btn
                key={i}
                tip={'查看引用 ' + chunk + ' ' + entry.title + ' · ' + entry.locator}
                className="k-cite-inline"
                onClick={() => cite(entry)}
              >
                {chunk}
              </Btn>
            ) : (
              chunk
            )
          })
        })
  return (
    <div className="k-md">
      <Markdown
        skipHtml
        rehypePlugins={hit ? [locate(text, hit)] : []}
        remarkPlugins={[remarkGfm]}
        components={{
          code: ({ children, className }) => {
            const language = className?.match(/(?:^|\s)language-([^\s]+)/)?.[1]
            return language && typeof children === 'string' ? (
              <CodeSnippet language={language} text={children.replace(/\n$/, '')} />
            ) : (
              <code className={className}>{children}</code>
            )
          },
          p: ({ children }) => <p>{linkCitations(children)}</p>,
          li: ({ children }) => <li>{linkCitations(children)}</li>,
          img: ({ alt }) => <span>{alt}</span>,
          a: ({ href, children }) =>
            /^https?:\/\//i.test(href || '') ? (
              <a href={href} data-tip="在外部打开链接" target="_blank" rel="noreferrer noopener">
                {children}
              </a>
            ) : (
              <span>{children}</span>
            ),
        }}
      >
        {text}
      </Markdown>
    </div>
  )
})
