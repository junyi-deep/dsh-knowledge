import { Children, memo, type ReactNode } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Btn } from '../ui'
import type { Row } from './common'
import { CodeSnippet } from './Syntax'

export const Markup = memo(function Markup({
  text,
  evidence = [],
  cite,
}: {
  text: string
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
