import { useLayoutEffect, useRef, useState } from 'react'
import { Markup, type Passage, type Resolve } from './Markup'

export function Excerpt({
  text,
  hit,
  preview,
  navigate,
  restricted,
  resolve,
}: {
  text: string
  hit?: Passage
  preview: boolean
  navigate?: (href: string) => void
  restricted?: boolean
  resolve?: Resolve
}) {
  const content = useRef<HTMLDivElement>(null)
  const [failed, fallback] = useState<Passage>()
  const rendered = preview && (!hit || failed !== hit)
  useLayoutEffect(() => {
    if (!hit) return
    const mark = content.current?.querySelector('mark')
    if (rendered && !mark) fallback(hit)
    else mark?.scrollIntoView({ block: 'center' })
  }, [hit, rendered])
  return (
    <div ref={content}>
      {rendered ? (
        <Markup text={text} hit={hit} navigate={navigate} restricted={restricted} resolve={resolve} />
      ) : (
        <>
          {preview && <p className="k-hint">此处需在源码中核对。</p>}
          <pre className="k-pre k-original">
            {!hit ? (
              text
            ) : (
              <>
                {text.slice(0, hit.start)}
                <mark>{text.slice(hit.start, hit.start + hit.length)}</mark>
                {text.slice(hit.start + hit.length)}
              </>
            )}
          </pre>
        </>
      )}
    </div>
  )
}
