import { formatInfo, waitingForImage, mediaNotice } from './upload'
import { useLayoutEffect, useEffect, useCallback, useRef, useState, useMemo } from 'react'
import { ArrowLeft, ArrowRight, ExternalLink, RefreshCw, ScanText, Search, Copy } from 'lucide-react'
import { Btn, Input, Modal } from '../ui'
import { useSyntax, queryPattern } from './Syntax'
import { Excerpt } from './Excerpt'
import { CopyText } from './CopyText'
import { sections, pageAt, previewLimit, locatePassage, type Spot } from './sections'
import { Processing, ImagePreview } from './Processing'
import { WordHelp } from './Word'
import { type Row, type Shared, Save, useData } from './common'

type Props = Shared & {
  data: Row
  frame: Row
  open: (r: Row) => void
  target: Row
  ask: (r: Row) => void
}
export function Original(props: Props) {
  return props.data.code ? <SourceLines {...props} /> : <Document {...props} />
}

const linesPerPage = 160
function SourceLines({ data: d, target, ask, notify, call, epoch, frame }: Props) {
  const code = d.code
  const lines = useMemo(() => {
    const content: string[] = d.text.split(/\r?\n/)
    if (content.length > 1 && !content.at(-1)) content.pop()
    return content
  }, [d.text])
  const [range, select] = useState(() => {
    if (frame.range) return frame.range as { start: number; end: number }
    const location = target.locator?.match(/(?:第\s*|\bL)(\d+)(?:\s*[-–至]\s*L?(\d+))?\s*(?:行|\b)/)
    const query = (target.quote || target.query || '').split('\n')[0].trim().toLowerCase()
    const found =
      Number(target.code?.start || location?.[1]) ||
      (query ? lines.findIndex((line) => line.toLowerCase().includes(query)) + 1 : 0)
    const start = found > 0 && found <= lines.length ? found : 0
    return {
      start,
      end: start
        ? Math.min(lines.length, Math.max(start, Number(target.code?.end || location?.[2]) || start))
        : 0,
    }
  })
  const [page, turn] = useState<number>(frame.part ?? Math.floor(Math.max(0, range.start - 1) / linesPerPage))
  const offset = page * linesPerPage
  const [wrap, setWrap] = useState(!!frame.wrap)
  const [term, find] = useState<string>(frame.term ?? target.query ?? '')
  useLayoutEffect(() => {
    Object.assign(frame, { part: page, range, term, wrap })
  }, [frame, page, range, term, wrap])
  const matches = useMemo(() => {
    const pattern = queryPattern(term)
    if (!pattern) return []
    const hits: number[] = []
    for (let i = 0; i < lines.length; i++) if (lines[i].search(pattern) >= 0) hits.push(i + 1)
    return hits
  }, [term, lines])
  const visible = lines.slice(offset, offset + linesPerPage)
  const syntax = useSyntax(visible.join('\n'), code.language, term)
  const marker = useRef<HTMLSpanElement>(null)
  const top = useRef<HTMLDivElement>(null)
  const changed = useRef(false)
  const pointer = useRef(false)
  const anchor = useRef(range.start)
  useEffect(() => {
    if (pointer.current) {
      pointer.current = false
      return
    }
    anchor.current = range.start
    if (marker.current && (changed.current || frame.top == null))
      marker.current.scrollIntoView({ block: 'center' })
    else if (changed.current) top.current?.scrollIntoView({ block: 'start' })
    changed.current = true
  }, [range, page])
  const go = (start: number, end = start) => {
    if (!Number.isInteger(start) || start < 1 || start > lines.length)
      return notify('请输入 1 至 ' + lines.length + ' 的行号')
    turn(Math.floor((start - 1) / linesPerPage))
    select({ start, end })
  }
  const move = (previous: boolean) => {
    if (!matches.length) return
    const here =
      range.start > offset && range.start <= offset + linesPerPage
        ? range.start
        : previous
          ? offset + linesPerPage + 1
          : offset
    if (!previous) return go(matches.find((n) => n > here) ?? matches[0])
    for (let i = matches.length - 1; i >= 0; i--) if (matches[i] < here) return go(matches[i])
    go(matches[matches.length - 1])
  }
  const current = d.selectedRevision === d.revision
  const symbols = useData(
    call,
    current && d.status === 'available' ? 'code.relations' : '',
    { docId: d.id, sourceId: code.sourceId, limit: 500 },
    epoch,
  )
  const functions: Row[] = (symbols.value?.nodes || []).filter(
    (n: Row) => n.revision === d.selectedRevision && n.kind !== 'file',
  )
  const jump = useRef<HTMLInputElement>(null)
  const citation =
    code.path + (range.start ? '#L' + range.start + (range.end > range.start ? '-L' + range.end : '') : '')
  return (
    <>
      <p className="k-hint k-code-path">
        {code.language} · {code.path}
        {code.remote && ' · ' + String(code.remote).slice(0, 12)}
      </p>
      <div className="k-inline">
        {current && !d.review && d.status === 'available' && (
          <Btn tip="针对这份源码提问" className="primary" onClick={() => ask(d)}>
            <Search />
            问本文
          </Btn>
        )}
        <Save
          className=""
          tip="复制源码相对路径与定位行号"
          run={async () => {
            await navigator.clipboard.writeText(citation)
            notify('已复制源码位置')
          }}
        >
          <Copy />
          复制位置
        </Save>
        {range.start > 0 && (
          <CopyText
            text={lines.slice(range.start - 1, range.end).join('\n')}
            source={citation + ' · ' + d.selectedRevision.slice(0, 8)}
          />
        )}
        {range.start > 0 && (
          <Save
            className=""
            tip={'复制源码第 ' + range.start + '–' + range.end + ' 行'}
            run={async () => {
              await navigator.clipboard.writeText(lines.slice(range.start - 1, range.end).join('\n'))
              notify('已复制选中行')
            }}
          >
            <Copy />
            复制选中行
          </Save>
        )}
      </div>
      {current && d.error && (
        <p role="alert" className="k-danger">
          {d.error}
        </p>
      )}
      {current && d.status === 'missing' && <p className="k-danger">文件失联，请接回原件后重新同步。</p>}
      {!!functions.length && (
        <select
          className="k-code-symbol"
          data-tip="按定义跳转到源码行"
          aria-label="跳转到符号"
          value=""
          onChange={(e) => {
            const item = functions.find((n) => n.id === e.currentTarget.value)
            if (item) go(item.start, item.end)
          }}
        >
          <option value="">
            跳转到符号 · {symbols.value.truncated ? '前 ' : ''}
            {functions.length} 个
          </option>
          {functions.map((n) => (
            <option key={n.id} value={n.id}>
              {n.start} · {n.name}
            </option>
          ))}
        </select>
      )}
      {!!d.text && (
        <>
          <div className="k-code-controls" ref={top}>
            <div className="k-inline k-parts">
              <Btn
                tip="上一页源码"
                className="icon"
                disabled={!page}
                disabledReason="已是第一页"
                onClick={() => turn(page - 1)}
              >
                <ArrowLeft />
              </Btn>
              <span>
                第 {offset + 1}–{Math.min(offset + linesPerPage, lines.length)} 行
              </span>
              <Btn
                tip="下一页源码"
                className="icon"
                disabled={offset + linesPerPage >= lines.length}
                disabledReason="没有下一页"
                onClick={() => turn(page + 1)}
              >
                <ArrowRight />
              </Btn>
              <Input
                ref={jump}
                type="number"
                min={1}
                max={lines.length}
                aria-label="跳到源码行号"
                placeholder="行号"
                key={page + ':' + range.start}
                defaultValue={
                  range.start > offset && range.start <= offset + linesPerPage ? range.start : undefined
                }
                onKeyDown={(e) => {
                  if (e.key === 'Enter') go(e.currentTarget.valueAsNumber)
                }}
              />{' '}
              / {lines.length}
              <Btn tip="跳到指定行" onClick={() => go(jump.current?.valueAsNumber || 0)}>
                跳转
              </Btn>
            </div>
            <div className="k-inline k-find-code">
              <Input
                type="search"
                aria-label="在源码中查找"
                placeholder="在源码中查找"
                maxLength={256}
                value={term}
                onChange={(e) => find(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    move(e.shiftKey)
                  }
                  if (e.key === 'Escape' && term) {
                    e.preventDefault()
                    e.stopPropagation()
                    find('')
                  }
                }}
              />
              {term.trim() && (
                <span className="k-hint" role="status">
                  {matches.length
                    ? (matches.includes(range.start) ? matches.indexOf(range.start) + 1 + '/' : '') +
                      matches.length +
                      ' 行'
                    : '无匹配'}
                </span>
              )}
              <Btn
                tip="上一处匹配 (Shift+Enter)"
                className="icon"
                disabled={!matches.length}
                disabledReason="没有匹配的代码"
                onClick={() => move(true)}
              >
                <ArrowLeft />
              </Btn>
              <Btn
                tip="下一处匹配 (Enter)"
                className="icon"
                disabled={!matches.length}
                disabledReason="没有匹配的代码"
                onClick={() => move(false)}
              >
                <ArrowRight />
              </Btn>
              <Btn tip="切换源码自动换行" aria-pressed={wrap} onClick={() => setWrap((v) => !v)}>
                换行
              </Btn>
            </div>
          </div>
          <div className="k-hint">单击选中一行，按住 Shift 再单击可选取多行。</div>
          <pre
            className={'k-source-lines k-syntax scroll' + (wrap ? ' k-wrapped' : '')}
            aria-label="源码"
            tabIndex={0}
          >
            {syntax.map((line, i) => {
              const n = offset + i + 1
              return (
                <span
                  key={n}
                  data-line={n}
                  onMouseDown={(e) => {
                    if (e.shiftKey) e.preventDefault()
                  }}
                  onClick={(e) => {
                    if (!e.shiftKey && window.getSelection()?.isCollapsed === false) return
                    pointer.current = true
                    if (!e.shiftKey || !anchor.current) anchor.current = n
                    select({ start: Math.min(n, anchor.current), end: Math.max(n, anchor.current) })
                  }}
                  className={n >= range.start && n <= range.end ? 'is-match' : ''}
                  ref={n === range.start ? marker : undefined}
                >
                  {line}
                  {'\n'}
                </span>
              )
            })}
          </pre>
        </>
      )}
    </>
  )
}

function Document({ data: d, target, call, ask, refresh, notify, frame, open }: Props) {
  const [processing, configure] = useState(false)
  const [ocr, recognize] = useState(false)
  const status = useData(call, ocr ? 'source.ocrStatus' : '', {})
  const original: Row[] = useMemo(
    () => (d.segments?.length ? d.segments : [{ text: d.text, location: '第 1 段' }]),
    [d],
  )
  const manual = !!d.managed
  const format = formatInfo(d.managed?.format || d.path || d.title)
  const markdown = format?.label === 'Markdown' || (d.sourceId === 'manual' && !manual && !d.path)
  const { pages: segments, headings } = useMemo(
    () => sections(d.text, markdown, original),
    [d.text, markdown, original],
  )
  const [initial] = useState(() => locatePassage(d, target, original, markdown, segments, headings))
  const [part, turn] = useState<number>(segments[frame.part] ? frame.part : initial.part)
  const [selected, select] = useState<Spot | undefined>(frame.initialized ? frame.selected : initial.hit)
  const [term, find] = useState<string>(frame.term ?? target.query ?? '')
  const [raw, showRaw] = useState(!!frame.raw)
  const [outline, showOutline] = useState(!!frame.outline)
  const [heading, jump] = useState<number | undefined>(initial.heading)
  const [error, warn] = useState(initial.error || '')
  const current = segments[part],
    text = current.text
  const previewable = markdown && text.length <= previewLimit
  const preview = previewable && !raw
  const hit = selected?.part === part ? selected : undefined
  const whole = markdown && segments.length === 1
  const content = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    Object.assign(frame, { initialized: true, part, selected, term, raw, outline })
  }, [frame, part, selected, term, raw, outline])
  function visit(offset: number) {
    const page = pageAt(segments, offset)
    turn(page)
    jump(offset - segments[page].offset)
    showOutline(false)
    showRaw(false)
    select(undefined)
    warn('')
  }
  const destination = useRef(open)
  useLayoutEffect(() => {
    destination.current = open
  }, [open])
  const currentLink = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => currentLink.current?.abort(), [])
  const resolve = useCallback(
    (path: string, image: boolean, signal: AbortSignal) =>
      call(
        'item.link',
        {
          id: d.id,
          revision: d.selectedRevision,
          path: decodeURIComponent(path),
          range: target.searchContext?.range,
          image,
        },
        signal,
      ),
    [d, call, target],
  )
  const navigate = useCallback(
    async (href: string) => {
      currentLink.current?.abort()
      warn('')
      if (href.startsWith('#')) {
        let name = ''
        try {
          name = decodeURIComponent(href.slice(1))
        } catch {}
        const h = headings.find((h) => h.slug === name || h.title === name)
        if (h) visit(h.offset)
        else warn('未找到标题，请在本文中查找。')
      } else {
        const controller = new AbortController()
        currentLink.current = controller
        try {
          warn('正在核对资料…')
          const [path, anchor] = href.split('#')
          const linked = await resolve(path, false, controller.signal)
          if (!controller.signal.aborted)
            destination.current({ ...linked, anchor: anchor && decodeURIComponent(anchor) })
        } catch {
          if (!controller.signal.aborted) warn('未找到可访问的资料。')
        }
      }
    },
    [headings, segments, resolve],
  )
  const first = useRef(true)
  useLayoutEffect(() => {
    if (!hit && (!first.current || frame.top == null)) {
      if (heading != null)
        content.current
          ?.querySelector('[data-heading="' + heading + '"]')
          ?.scrollIntoView({ block: 'center' })
      else if (part || !first.current) content.current?.scrollIntoView({ block: 'start' })
    }
    first.current = false
  }, [part, heading])
  const stride = 2 ** 32
  // Store positions as packed numbers. One common character in a book can
  // have millions of matches, so never materialize React nodes for all hits.
  const matches = useMemo(() => {
    const result: number[] = []
    if (!term.trim()) return result
    const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'igu')
    for (const [part, s] of segments.entries()) {
      for (const match of s.text.matchAll(pattern)) {
        result.push(part * stride + match.index)
      }
    }
    return result
  }, [term, segments])
  const index = hit ? matches.indexOf(part * stride + hit.start) : -1
  function move(previous: boolean) {
    if (!matches.length) return
    const next =
      matches[
        index < 0
          ? previous
            ? matches.length - 1
            : 0
          : (index + (previous ? -1 : 1) + matches.length) % matches.length
      ]
    const page = Math.floor(next / stride)
    turn(page)
    select({ part: page, start: next % stride, length: term.length })
    warn('')
  }
  function changePart(page: number) {
    jump(undefined)
    turn(page)
    select(undefined)
    warn('')
  }
  const line =
    markdown && hit
      ? Number(current.location.match(/\d+/)?.[0]) + text.slice(0, hit.start).split('\n').length - 1
      : 0
  const sentence = hit
    ? text.slice(
        text.lastIndexOf('\n', hit.start - 1) + 1,
        text.indexOf('\n', hit.start + hit.length) < 0
          ? undefined
          : text.indexOf('\n', hit.start + hit.length),
      )
    : ''
  const source = [
    d.title,
    line ? '第 ' + line + ' 行' : current.location,
    d.selectedRevision.slice(0, 8),
  ].join(' · ')
  const old = d.revision !== d.selectedRevision
  const media = format?.media
  const restricted = !!target.searchContext?.noExternal
  const pdf = format?.label === 'PDF'
  const topic = /^主题 \d+/.test(current.location)
  const pageNumber = (location: string) => Number(location.match(/^第\s*(\d+)\s*页/)?.[1])
  const image = format?.image
  const usable = d.status === 'available' && !d.review && !old
  const input = { id: d.sourceId, docId: d.id, revision: d.revision }
  const partial = d.extraction?.emptyPages || []
  const [problem, report] = useState<{ id: string; error: string }>()
  const retryError = problem && problem.id === d.id ? problem.error : ''
  async function recover(useOCR = false) {
    report(undefined)
    if (useOCR) {
      const r = await call('media.start', {
        noExternal: restricted,
        mode: 'ocr',
        sourceId: d.sourceId,
        docId: d.id,
        revision: d.revision,
        confirmed: true,
      })
      recognize(false)
      configure(true)
      notify(r.count ? '已提交本机识别任务' : '没有待识别的页面')
      return
    }
    try {
      const r = await call('import.retry', {
        noExternal: restricted,
        id: d.id,
        revision: d.revision,
        expectedRevision: d.version,
        ocr: useOCR,
        confirmed: useOCR,
      })
      if (r.status === 'error') throw Error(r.error)
    } catch (e: any) {
      report({ id: d.id, error: e.message || '请检查原件后再试。' })
      return
    }
    recognize(false)
    notify('已重新提取正文')
    refresh()
  }
  return (
    <>
      {!old && (
        <div className="k-inline">
          {usable && (
            <Btn className="primary" tip="针对本文提问" onClick={() => ask(d)}>
              <Search />
              问本文
            </Btn>
          )}
          {(manual || d.sourceId !== 'manual') && !!d.path && d.canOpen && (
            <Save
              className=""
              tip="使用系统默认应用打开原件"
              run={async () => {
                await call(manual ? 'import.open' : 'source.open', manual ? { id: d.id } : input)
              }}
            >
              <ExternalLink />
              打开原件
            </Save>
          )}
        </div>
      )}
      {!manual && <p className="k-hint">{d.location}</p>}
      {media && !old && (
        <>
          <div className="k-inline">
            {restricted ? (
              <span className="k-hint">本次禁止外发，不可发起图片模型任务。</span>
            ) : (
              <Btn
                tip="检查此资料的提取质量与图片处理任务"
                aria-expanded={processing}
                onClick={() => configure((v) => !v)}
              >
                <ScanText />
                提取与图片
              </Btn>
            )}
            {d.extraction?.pageCount > 0 && (
              <span className="k-hint">
                {d.extraction.textPages}/{d.extraction.pageCount} 页有文字
              </span>
            )}
          </div>
          {d.extraction?.repairedChars > 0 && (
            <span className="k-hint">
              第 {d.extraction.repairedPages?.slice(0, 12).join('、')}
              {d.extraction.repairedPages?.length > 12 ? ' 等' : ''} 页
              {d.extraction.recoverable ? '检测到' : '已处理'} {d.extraction.repairedChars}{' '}
              处异常字符，数字和公式请核对原图。
              {d.extraction.repairedPages?.length > 12 && (
                <details>
                  <summary data-tip="列出含异常字符的所有 PDF 页码">查看全部受影响页</summary>
                  <p>{d.extraction.repairedPages.join('、')}</p>
                </details>
              )}
            </span>
          )}
          {d.extraction?.level === 'sparse' && (
            <p className="k-danger">正文覆盖率过低，建议补充本机文字识别。</p>
          )}
          {d.extraction?.visionModel && (
            <p className="k-hint">模型转写和视觉解析来自 {d.extraction.visionModel}，引用前请核对原图。</p>
          )}
          <ImagePreview
            key={part}
            call={call}
            id={d.id}
            revision={d.revision}
            locator={
              image
                ? current.location.startsWith('图片')
                  ? current.location
                  : '图片 1'
                : !text
                  ? '第 1 页'
                  : current.location
            }
            auto={image}
          />
          {!restricted && processing && (
            <Processing call={call} sourceId={d.sourceId} docId={d.id} refresh={refresh} />
          )}
        </>
      )}
      {d.extraction?.warning && (
        <p role="status" className="k-hint">
          {d.extraction.warning}
        </p>
      )}
      {retryError && !old ? (
        <p role="alert" className="k-danger">
          重试后仍无法提取。{retryError}
        </p>
      ) : (
        d.error &&
        !old && (
          <p
            role={waitingForImage(d) ? 'status' : 'alert'}
            className={waitingForImage(d) ? 'k-hint' : 'k-danger'}
          >
            {d.extraction?.recoverable
              ? '检测到可直接恢复的文字，请在「提取与图片」中修复正文。'
              : mediaNotice(d)}
          </p>
        )
      )}
      {d.error && !old && <WordHelp call={call} format={d.managed?.format || d.path || d.title} />}
      {d.status === 'missing' && !old && <p className="k-danger">文件失联，请接回原件后重新同步。</p>}
      {!image && !!partial.length && (
        <p className="k-danger">
          还有 {partial.length} 页未取得正文 · 第 {partial.slice(0, 10).join('、')} 页
          {partial.length > 10 ? '…' : ''}
        </p>
      )}
      {!!d.extraction?.ocrPages?.length && (
        <p className="k-hint">本机识别 {d.extraction.ocrPages.length} 页，请与原件核对。</p>
      )}
      {!old && (!usable || d.pending || partial.length > 0) && (
        <div className="k-inline">
          {!(restricted && media) &&
            (!image || d.status === 'missing') &&
            !['queued', 'running', 'paused', 'failed'].includes(d.mediaState) &&
            (manual || d.sourceId !== 'manual') && (
              <Save tip="重新提取此份资料" className="" run={() => recover()}>
                <RefreshCw />
                重试提取
              </Save>
            )}
          {media &&
            d.status !== 'missing' &&
            !['queued', 'running', 'paused', 'blank', 'failed'].includes(d.mediaState) && (
              <Btn tip="查看本机文字识别的范围与成本" onClick={() => recognize(true)}>
                <ScanText />
                {image ? '本机识别图片' : '识别文字'}
              </Btn>
            )}
        </div>
      )}
      {ocr && (
        <Modal
          title="本机文字识别"
          description={status.value?.message || status.error || '检查设备能力…'}
          close={() => recognize(false)}
        >
          {status.value?.available && (
            <Save tip="确认仅在本机识别当前文件" run={() => recover(true)}>
              {image ? '确认本机识别图片' : '识别无文字页'}
            </Save>
          )}
        </Modal>
      )}
      {text && (
        <>
          <div className="k-code-controls">
            <div className="k-inline k-find-code">
              <Input
                type="search"
                aria-label="在本文中查找"
                placeholder="在本文中查找"
                maxLength={256}
                value={term}
                onChange={(e) => {
                  find(e.target.value)
                  select(undefined)
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    move(e.shiftKey)
                  }
                  if (e.key === 'Escape' && term) {
                    e.preventDefault()
                    e.stopPropagation()
                    find('')
                    select(undefined)
                  }
                }}
              />
              {term.trim() && (
                <span className="k-hint" role="status">
                  {matches.length ? (index < 0 ? '' : index + 1 + '/') + matches.length + ' 处' : '无匹配'}
                </span>
              )}
              <Btn
                tip="上一处匹配 (Shift+Enter)"
                className="icon"
                disabled={!matches.length}
                disabledReason="没有匹配的原文"
                onClick={() => move(true)}
              >
                <ArrowLeft />
              </Btn>
              <Btn
                tip="下一处匹配 (Enter)"
                className="icon"
                disabled={!matches.length}
                disabledReason="没有匹配的原文"
                onClick={() => move(false)}
              >
                <ArrowRight />
              </Btn>
            </div>
            <div className="k-inline k-parts">
              {!whole && (
                <>
                  <Btn
                    className="icon"
                    tip="上一段原文"
                    disabled={!part}
                    disabledReason="已是第一段"
                    onClick={() => changePart(part - 1)}
                  >
                    <ArrowLeft />
                  </Btn>
                  <span>{current.location}</span>
                  {topic && segments.length > 1 && (
                    <select
                      className="k-code-symbol"
                      data-tip="按主题跳转到帮助正文"
                      aria-label="跳转到帮助主题"
                      value={part}
                      onChange={(e) => changePart(Number(e.target.value))}
                    >
                      {segments.map((s, j) => (
                        <option key={j} value={j}>
                          {s.location}
                        </option>
                      ))}
                    </select>
                  )}
                  {!topic && segments.length > 1 && (
                    <>
                      <Input
                        type="number"
                        min={1}
                        max={pdf ? d.extraction?.pageCount : segments.length}
                        aria-label={pdf ? '跳到 PDF 页码' : '跳到第几段可读原文'}
                        key={part}
                        defaultValue={pdf ? pageNumber(current.location) || part + 1 : part + 1}
                        onKeyDown={(e) => {
                          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
                          const n = e.currentTarget.valueAsNumber
                          const next = pdf
                            ? segments.findIndex((row) => pageNumber(row.location) === n)
                            : n - 1
                          if (segments[next]) changePart(next)
                          else warn(pdf ? '此页暂无可读正文，请核对原件。' : '请输入有效的段号。')
                        }}
                      />{' '}
                      / {pdf ? d.extraction?.pageCount || segments.length : segments.length}
                    </>
                  )}
                  <Btn
                    className="icon"
                    tip="下一段原文"
                    disabled={part >= segments.length - 1}
                    disabledReason="已是最后一段"
                    onClick={() => changePart(part + 1)}
                  >
                    <ArrowRight />
                  </Btn>
                </>
              )}
              {!!headings.length && (
                <Btn tip="查看标题目录" aria-expanded={outline} onClick={() => showOutline(!outline)}>
                  目录
                </Btn>
              )}
              {previewable && (
                <Btn tip={preview ? '查看 Markdown 源码' : '预览 Markdown'} onClick={() => showRaw(!raw)}>
                  {preview ? '查看源码' : '预览'}
                </Btn>
              )}
              {markdown && !previewable && <span className="k-hint">本段较长，仅显示源码</span>}
            </div>
          </div>
          {outline && (
            <select
              className="k-code-symbol"
              aria-label="跳转到标题"
              data-tip="跳转到文档标题"
              value=""
              onChange={(e) => visit(Number(e.target.value))}
            >
              <option disabled value="">
                跳转到标题
              </option>
              {headings.map((h) => (
                <option value={h.offset} key={h.offset}>
                  {h.title}
                </option>
              ))}
            </select>
          )}
          {error && (
            <p role="status" className="k-danger">
              {error}
            </p>
          )}
          {!!sentence && (
            <div className="k-inline">
              <CopyText text={sentence} />
              <CopyText text={sentence} source={source} />
            </div>
          )}
          <div ref={content} className="k-passage">
            <Excerpt
              text={text}
              hit={hit}
              preview={preview}
              navigate={navigate}
              restricted={restricted}
              resolve={resolve}
            />
          </div>
        </>
      )}
    </>
  )
}
