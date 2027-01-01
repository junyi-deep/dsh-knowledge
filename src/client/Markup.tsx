import { Children, createElement, memo, useState, useEffect, type ReactNode } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { CopyText } from './CopyText'
import { Btn } from '../ui'
import type { Row } from './common'
import { CodeSnippet } from './Syntax'

export type Passage = { start: number; length: number }

// Source offsets, including Markdown punctuation, identify a single occurrence.
// The HAST tree contains only parsed nodes. Never inject raw HTML to add a mark.
function locate(text: string, hit: Passage) {
  return () => (tree: Row) => {
    const leaf = (value: string) => ({ type: 'text', value })
    function highlight(value: string, at: number) {
      const start = Math.max(0, hit.start - at)
      const end = Math.min(value.length, hit.start + hit.length - at)
      if (start >= end) return
      return [
        leaf(value.slice(0, start)),
        { type: 'element', tagName: 'mark', properties: {}, children: [leaf(value.slice(start, end))] },
        leaf(value.slice(end)),
      ]
    }
    let matched = false
    const visit = (parent: Row) => {
      parent.children = parent.children.flatMap((node: Row) => {
        const from = node.position?.start.offset,
          to = node.position?.end.offset
        if (from == null || to == null || hit.start >= to || hit.start + hit.length <= from) return [node]
        if (node.children) visit(node)
        if (node.type !== 'text' || !node.value) return [node]
        const delta = text.slice(from, to).indexOf(node.value)
        if (delta < 0) return [node]
        const parts = highlight(node.value, from + delta)
        if (parts) matched = true
        return parts || [node]
      })
    }
    visit(tree)
    // A link target, entity, or markup punctuation may have no corresponding
    // visible text. Show just its block as inert source, never the entire page.
    if (!matched)
      tree.children = tree.children.map((node: Row) => {
        const from = node.position?.start.offset,
          to = node.position?.end.offset
        if (from == null || to == null || hit.start >= to || hit.start + hit.length <= from) return node
        const parts = highlight(text.slice(from, to), from)
        return !parts ? node : { type: 'element', tagName: 'pre', properties: {}, children: parts }
      })
  }
}

export type Resolve = (path: string, image: boolean, signal: AbortSignal) => Promise<Row>
function LocalImage({ path, alt, resolve }: { path: string; alt: string; resolve: Resolve }) {
  const [src, set] = useState<string>()
  const [load, request] = useState(false)
  useEffect(() => {
    if (!load) return
    const controller = new AbortController()
    void Promise.resolve()
      .then(() => resolve(path, true, controller.signal))
      .then(
        (image) => {
          if (!controller.signal.aborted) set('data:' + image.mimeType + ';base64,' + image.data)
        },
        () => {
          if (!controller.signal.aborted) set('')
        },
      )
    return () => controller.abort()
  }, [load, path, resolve])
  if (!load)
    return (
      <Btn tip={'核对并显示库内图片「' + alt + '」'} onClick={() => request(true)}>
        查看图片 · {alt}
      </Btn>
    )
  return src ? (
    <img src={src} alt={alt} loading="lazy" />
  ) : (
    <span className="k-hint">
      {alt}（{src == null ? '正在核对图片' : '图片不可用'}）
    </span>
  )
}
const relative = (url: string) => !!url && !/^([a-z][a-z.\d+-]*:|[/\\])/i.test(url)

export const Markup = memo(function Markup({
  text,
  hit,
  navigate,
  restricted,
  resolve,
  evidence = [],
  cite,
}: {
  text: string
  hit?: Passage
  navigate?: (href: string) => void
  resolve?: Resolve
  restricted?: boolean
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
          ...Object.fromEntries(
            ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map((Tag) => [
              Tag,
              ({ node, children }: Row) => {
                return createElement(Tag, { 'data-heading': node.position?.start.offset }, children)
              },
            ]),
          ),
          pre: ({ node, children }) => {
            const code = node?.children[0]
            const raw = code?.type === 'element' ? code.children[0] : undefined
            return (
              <>
                {raw?.type === 'text' && (
                  <div className="k-copy-code">
                    <CopyText code text={raw.value.replace(/\n$/, '')} />
                  </div>
                )}
                <pre>{children}</pre>
              </>
            )
          },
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
          img: ({ alt, src }) =>
            resolve && typeof src === 'string' && relative(src) ? (
              <LocalImage path={src} alt={alt || '图片'} resolve={resolve} />
            ) : (
              <span>
                <span>{alt || '图片'}</span>
                <small className="k-hint">
                  {/^https?:/i.test(src || '') ? '（未加载外部图片）' : '（图片不可用）'}
                </small>
              </span>
            ),
          a: ({ href, children }) =>
            href && navigate && relative(href) ? (
              <button
                type="button"
                role="link"
                className="k-document-link"
                data-tip="在阅读器内打开"
                onClick={() => navigate(href)}
              >
                {children}
              </button>
            ) : !restricted && /^https?:\/\//i.test(href || '') ? (
              <a href={href} data-tip="在外部打开链接" target="_blank" rel="noreferrer noopener">
                {children}
              </a>
            ) : (
              <span>
                {children}
                <small className="k-hint">
                  {restricted && /^https?:/i.test(href || '') ? '（禁止外发）' : '（链接不可用）'}
                </small>
              </span>
            ),
        }}
      >
        {text}
      </Markdown>
    </div>
  )
})
