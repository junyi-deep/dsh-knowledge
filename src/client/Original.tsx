import { waitingForImage } from './upload'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  ExternalLink,
  MessagesSquare,
  RefreshCw,
  ScanText,
  Search,
} from 'lucide-react'
import { Btn, Input, Modal } from '../ui'
import { Processing, ImagePreview } from './Processing'
import { Grant } from './Grant'
import { WordHelp } from './Word'
import { type Row, type Shared, Save, useData } from './common'

type Props = Shared & {
  data: Row
  target: Row
  sessionId?: string
  edit: (r: Row) => void
  ask: (r: Row) => void
  open: (r: Row) => void
}
export function Original({ data: d, target, sessionId, call, edit, ask, open, refresh, notify, lib }: Props) {
  const [processing, configure] = useState(false)
  const [grant, allow] = useState(false),
    [ocr, recognize] = useState(false)
  const status = useData(call, ocr ? 'source.ocrStatus' : '', {})
  const segments: Row[] = d.segments?.length ? d.segments : [{ text: d.text, location: '第 1 段' }]
  const query = target.quote || target.query || ''
  const match = (p: Row) => !!query && p.text.toLowerCase().includes(query.toLowerCase())
  const initial = segments.findIndex((p) => match(p) && p.location === target.locator)
  const [part, turn] = useState(() =>
    segments[target.segment]
      ? target.segment
      : initial >= 0
        ? initial
        : Math.max(0, segments.findIndex(match)),
  )
  const [selection, select] = useState('')
  const content = useRef<HTMLPreElement>(null)
  const mark = useRef<HTMLElement>(null)
  const current = segments[part]
  const text: string = current.text
  const position = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1
  useEffect(() => {
    if (position >= 0) mark.current?.scrollIntoView({ block: 'center' })
    else if (part) content.current?.scrollIntoView({ block: 'nearest' })
    select('')
  }, [part, position])
  useEffect(() => {
    const capture = () => {
      const s = document.getSelection()
      if (
        !s ||
        s.isCollapsed ||
        !content.current?.contains(s.anchorNode) ||
        !content.current.contains(s.focusNode)
      )
        return
      const value = s.toString().trim()
      if (text.includes(value)) select(value)
    }
    document.addEventListener('selectionchange', capture)
    return () => document.removeEventListener('selectionchange', capture)
  }, [text])
  const old = d.revision !== d.selectedRevision
  const manual = !!d.managed
  const media = /\.(png|jpe?g|webp|pdf)$/i.test(d.path || d.title)
  const image = media && !/\.pdf$/i.test(d.path || d.title)
  const usable = d.status === 'available' && !old
  const input = { id: d.sourceId, docId: d.id, revision: d.revision }
  const partial = d.extraction?.emptyPages || []
  const picked = selection || (d.text.length > 100000 || query || part ? text : d.text)
  const quote = (selection || (target.quote && text.includes(target.quote) && target.quote) || text).trim()
  async function recover(useOCR = false) {
    if (useOCR) {
      const r = await call('media.start', {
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
    if (manual) {
      const r = await call('import.retry', { id: d.id, ocr: useOCR, confirmed: useOCR })
      if (r.status === 'error') throw Error(r.error)
    } else {
      const src = await call('source.get', { id: d.sourceId })
      await call('run.start', { sourceId: d.sourceId, expectedRevision: src.revision, retryErrors: true })
    }
    recognize(false)
    notify(manual ? '已重新提取正文' : '处理任务已提交，可在知识源中查看结果')
    refresh()
  }
  return (
    <>
      {target.preparePage && usable && (
        <p className="k-hint">
          选中下方要保留的文字，再点「整理为知识主题」。提交审核后，核对草稿并采纳发布。
        </p>
      )}
      {!old && (
        <div className="k-inline">
          {usable && (
            <>
              <Btn tip="在当前会话使用这份资料" className="primary" onClick={() => allow(true)}>
                <MessagesSquare />
                在会话问
              </Btn>
              <Btn tip="针对本文提问" onClick={() => ask(d)}>
                <Search />
                问本文
              </Btn>
            </>
          )}
          {(manual || d.sourceId !== 'manual') && !!d.path && (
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
      {manual && (
        <details className="k-copy-path">
          <summary data-tip="查看托管副本在本机的保存位置">
            托管副本 · {Math.ceil(d.managed.size / 1024)} KB
          </summary>
          <p className="k-hint">{d.path}</p>
        </details>
      )}
      {!manual && <p className="k-hint">{d.location}</p>}
      {media && !old && (
        <>
          <div className="k-inline">
            <Btn
              tip="检查此资料的提取质量与图片处理任务"
              aria-expanded={processing}
              onClick={() => configure((v) => !v)}
            >
              <ScanText />
              提取与图片
            </Btn>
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
          {processing && <Processing call={call} sourceId={d.sourceId} docId={d.id} refresh={refresh} />}
        </>
      )}
      {d.error && !old && (
        <p
          role={waitingForImage(d) ? 'status' : 'alert'}
          className={waitingForImage(d) ? 'k-hint' : 'k-danger'}
        >
          {d.extraction?.recoverable ? '检测到可直接恢复的文字，请在「提取与图片」中修复正文。' : d.error}
        </p>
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
      {!old && (!usable || partial.length > 0) && (
        <div className="k-inline">
          {(manual || d.sourceId !== 'manual') && (
            <Save
              tip={manual ? '重新提取此份资料' : '同步并重试来源中的失败项'}
              className=""
              run={() => recover()}
            >
              <RefreshCw />
              {manual ? '重试提取' : '同步并重试'}
            </Save>
          )}
          {(/\.pdf$/i.test(d.path || d.title) || d.managed?.format === 'pdf') && (
            <Btn tip="查看本机文字识别的范围与成本" onClick={() => recognize(true)}>
              <ScanText />
              识别文字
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
              识别无文字页
            </Save>
          )}
        </Modal>
      )}
      {grant && (
        <Grant
          call={call}
          lib={lib}
          docId={d.id}
          sessionId={sessionId}
          close={() => allow(false)}
          notify={notify}
        />
      )}
      {text && (
        <>
          <div className="k-inline k-parts">
            <Btn className="icon" tip="上一段原文" disabled={!part} onClick={() => turn(part - 1)}>
              <ArrowLeft />
            </Btn>
            <span>{current.location}</span>
            {segments.length > 1 && (
              <>
                <Input
                  type="number"
                  min={1}
                  max={segments.length}
                  aria-label="跳到第几段可读原文"
                  key={part}
                  defaultValue={part + 1}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && segments[e.currentTarget.valueAsNumber - 1])
                      turn(e.currentTarget.valueAsNumber - 1)
                  }}
                />{' '}
                / {segments.length}
              </>
            )}
            <Btn
              className="icon"
              tip="下一段原文"
              disabled={part >= segments.length - 1}
              onClick={() => turn(part + 1)}
            >
              <ArrowRight />
            </Btn>
          </div>
          {usable && (
            <div className="k-inline">
              <Btn
                tip="创建附有原文证据的知识主题草稿"
                className={target.preparePage ? 'primary' : ''}
                disabled={picked.length > 100000}
                onClick={() =>
                  edit({
                    title: d.title,
                    body: picked,
                    folderId: d.folderId,
                    folder: d.folder,
                    refs: [
                      {
                        doc: d.id,
                        sourceRev: d.revision,
                        title: d.title,
                        quote: quote.slice(0, 1200),
                        locator: current.location,
                        ...(d.segments?.length ? { segment: part } : {}),
                      },
                    ],
                  })
                }
              >
                <BookOpen />
                整理为知识主题
              </Btn>
              <span className="k-hint">
                {selection ? '选区' : picked === d.text ? '全文' : current.location} · {picked.length} 字
                {quote.length > 1200 ? ' · 引文取前 1,200 字' : ''}
              </span>
              {picked.length > 100000 && <p className="k-danger">正文上限 10 万字，请选取所需片段。</p>}
              {selection && (
                <Btn tip="清除已选的原文片段" onClick={() => select('')}>
                  清除选区
                </Btn>
              )}
            </div>
          )}
          <pre className="k-pre k-original" ref={content}>
            {position < 0 ? (
              text
            ) : (
              <>
                {text.slice(0, position)}
                <mark ref={mark}>{text.slice(position, position + query.length)}</mark>
                {text.slice(position + query.length)}
              </>
            )}
          </pre>
        </>
      )}
      {!!d.citedBy?.length && (
        <>
          <h3>引用此资料的知识主题</h3>
          {d.citedBy.map((r: Row, i: number) => (
            <Btn className="nav" key={i} tip={'打开引用页 ' + r.title} onClick={() => open({ id: r.id })}>
              <BookOpen />
              {r.title} · {r.locator}
            </Btn>
          ))}
        </>
      )}
    </>
  )
}
