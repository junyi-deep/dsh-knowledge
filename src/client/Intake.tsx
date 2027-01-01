import { SourceBatch } from './SourceBatch'
import { fileLimitMiB } from '../shared/file-limits'
import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Clipboard, Database, Upload, X } from 'lucide-react'
import { Btn, Modal } from '../ui'
import { type Call, type Row, Save, useData } from './common'
import {
  formatLabels,
  fileTypes,
  recordBatch,
  importFile,
  waitingForImage,
  hasMedia,
  autoImageNotice,
} from './upload'

type UploadProps = {
  call: Call
  pickDirectory: () => Promise<string | undefined>
  changed?: () => void
  lib?: Row
  files?: File[]
  close: () => void
  done: (l: string, r: Row) => void
  paste: (libraryId?: string) => void
  background?: (id: string) => void
  source: (libraryId: string, initialSource: string) => void
}
export function Intake({
  call,
  lib,
  files = [],
  close,
  done,
  paste,
  background,
  source,
  pickDirectory,
  changed,
}: UploadProps) {
  const [epoch, reload] = useState(0)
  const [review, confirm] = useState<{ files: File[]; media?: Row; signature?: string; notice: string }[]>([])
  const [duplicates, countReuse] = useState(0)
  const chain = useRef(Promise.resolve())
  const dropped = useRef(false)
  const [published, publish] = useState<string | undefined>(lib?.id)
  const dismissed = useRef(false)
  const pending = useData(call, published ? 'import.pending' : '', { libraryId: published }, epoch)
  const [state, set] = useState<Row>({})
  const [busy, wait] = useState(false)
  const [failed, errors] = useState<string[]>([])
  const [rows, results] = useState<Row[]>([])
  const [hover, drag] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const ctrl = useRef<AbortController | null>(null)
  const library = useRef<string>(lib?.id)
  // Once submitted, File objects stay alive in the transfer even if the
  // panel is unmounted. Only the explicit stop button cancels reception.
  const creating = useRef<Promise<string> | null>(null)
  const ensure = async (): Promise<string> => {
    if (library.current) return library.current
    creating.current ??= call('intake.reserve').then((r) => r.id)
    try {
      return (library.current = await creating.current)
    } finally {
      creating.current = null
    }
  }
  const openSource = async (id: string) => source(await ensure(), id)
  function committed() {
    publish(library.current)
    if (dismissed.current && library.current && !lib) background?.(library.current)
    changed?.()
  }
  // Each selection appends one job. A second selection never replaces
  // the first, and a transfer never consumes a draft from the source form.
  function enqueue(batch: File[], approved?: { media?: Row; signature?: string; notice: string }) {
    if (!batch.length) return
    if (!ctrl.current || ctrl.current.signal.aborted) ctrl.current = new AbortController()
    const c = ctrl.current
    wait(true)
    const next = chain.current
      .then(async () => {
        if (c.signal.aborted) return
        const l = await ensure()
        const { items, exposure, reserved } = await call('import.pending', { libraryId: l }, c.signal)
        const media =
          !reserved && batch.some(hasMedia)
            ? await call('media.policy', { libraryId: l, sourceId: 'manual' }, c.signal)
            : undefined
        const notice = [exposure?.notice, autoImageNotice(media)].filter(Boolean).join(' ')
        const signature = exposure?.signature
        if (
          notice &&
          (approved?.signature !== signature ||
            approved?.notice !== notice ||
            approved.media?.version !== media?.version)
        ) {
          const files = exposure ? batch : batch.filter(hasMedia)
          confirm((old) => [...old, { files, media, signature, notice }])
          batch = exposure ? [] : batch.filter((f) => !hasMedia(f))
          if (!batch.length) return
        }
        const ids = await recordBatch(call, l, batch, c.signal, items)
        let received = 0
        for (const [i, file] of batch.entries()) {
          if (c.signal.aborted) break
          const progress = (value: number) =>
            set({ file: file.name, index: i + 1, value, received, total: batch.length })
          progress(0)
          try {
            const r = await importFile(call, l, file, {
              entryId: ids[i],
              review: { signature, mediaVersion: media?.version },
              signal: c.signal,
              onProgress: progress,
            })
            received++
            if (r.duplicate) countReuse((n) => n + 1)
            results((old) => [...old, r])
            if (r.status !== 'available' && !waitingForImage(r))
              errors((old) => [...old, file.name + ' · ' + (r.error || '提取失败')])
          } catch (e: any) {
            if (!c.signal.aborted) errors((old) => [...old, file.name + ' · ' + e.message])
          }
        }
        if (received) committed()
      })
      .catch((e: any) => {
        if (!c.signal.aborted) errors((old) => [...old, e.message])
      })
      .finally(() => {
        if (chain.current === next) {
          ctrl.current = null
          reload((n) => n + 1)
          wait(false)
        }
      })
    chain.current = next
  }
  useEffect(() => {
    if (dropped.current || !files.length) return
    dropped.current = true
    enqueue(files)
  }, [files])
  return (
    <Modal
      title="添加资料"
      className="reading k-intake"
      close={() => {
        dismissed.current = true
        if (published && !lib) done(published, {})
        else close()
      }}
      description={
        '文件保存在「' +
        (lib?.name || '个人资料 · 自动创建') +
        '」。路径和 Git 跟随来源更新，不新增会话授权。'
      }
    >
      {!busy && !!pending.value?.items?.length && (
        <section aria-label="尚未接收的文件" className="scroll k-filequeue">
          <b>只需重新选择未接收的文件</b>
          {pending.value.items.map((file: Row) => (
            <div className="k-inline" key={JSON.stringify(file)}>
              <span className="k-truncate">{file.name}</span>
              <small>
                {Math.ceil(file.size / 1024)} KB {file.conversation ? ' · 请回发起会话补交' : ''}
              </small>
              <Save
                className="icon ml-auto"
                tip={'忽略未接收的「' + file.name + '」'}
                run={async () => {
                  await call('import.dismiss', { ...file, libraryId: published })
                  reload((n) => n + 1)
                }}
              >
                <X />
              </Save>
            </div>
          ))}
        </section>
      )}
      <input
        hidden
        type="file"
        aria-label="选择本地文档"
        multiple
        accept={fileTypes}
        ref={input}
        onChange={(e) => {
          enqueue(Array.from(e.target.files || []))
          e.target.value = ''
        }}
      />
      <Btn
        className={'k-drop' + (hover ? ' hover' : '')}
        tip="选择文件或拖入此处"
        onDragOver={(e) => {
          e.preventDefault()
          drag(true)
        }}
        onDragLeave={() => drag(false)}
        onDrop={(e) => {
          e.preventDefault()
          e.stopPropagation()
          drag(false)
          enqueue(Array.from(e.dataTransfer.files))
        }}
        onClick={() => input.current?.click()}
      >
        <Upload />
        <strong>选择文件或拖到这里 · 保留副本</strong>
        <span className="k-hint">
          {formatLabels} · 单份最多 {fileLimitMiB} MiB
        </span>
      </Btn>
      {review.map((item, index) => (
        <section className="k-intake-review" key={index}>
          <strong>{item.files.map((f) => f.name).join('、')}</strong>
          <p className="k-scope-alert">{item.notice}</p>
          <div className="k-inline">
            <Btn
              tip="确认本批文件的共享或外发范围"
              onClick={() => {
                confirm((old) => old.filter((x) => x !== item))
                enqueue(item.files, item)
              }}
            >
              确认添加
            </Btn>
            <Btn tip="放弃本批文件" onClick={() => confirm((old) => old.filter((x) => x !== item))}>
              取消
            </Btn>
          </div>
        </section>
      ))}
      {busy && (
        <div role="status" className="k-upload">
          <span>
            已接收 {state.received || 0} 份 · {state.index} / {state.total}　{state.file} ·{' '}
            {state.value >= 95 ? '正在提取正文' : (state.value || 0) + '%'}
          </span>
          <progress value={state.value || 0} max={100} />
          <Btn tip="停止导入，保留已收录资料" onClick={() => ctrl.current?.abort()}>
            <X />
            停止
          </Btn>
        </div>
      )}
      {!busy && !!rows.length && (
        <>
          <b role="status">
            新增 {rows.length - duplicates} 份 · 已有 {duplicates} 份 · 可提问{' '}
            {new Set(rows.filter((r) => r.status === 'available').map((r) => r.id)).size} 份
          </b>
          {rows.some((r) => r.partial) && (
            <p className="k-hint">
              {rows.filter((r) => r.partial).length} 份仅部分收录，可在详情中核对缺失内容。
            </p>
          )}
          {rows.some(waitingForImage) && <p>已保留原图，可在「提取与图片」识别或解析。</p>}
          <Btn tip="查看已添加的资料" className="primary" onClick={() => done(library.current!, rows[0])}>
            查看资料 <ArrowRight />
          </Btn>
        </>
      )}
      <SourceBatch
        open={openSource}
        call={call}
        pickDirectory={pickDirectory}
        ensure={ensure}
        changed={committed}
      />
      {!busy && (
        <div className="k-inline">
          <Btn tip="粘贴文字作为原始资料" onClick={() => paste(published)}>
            <Clipboard />
            粘贴文字
          </Btn>
          <Save tip="更多方式，配置筛选规则、凭据或拉取脚本" className="" run={() => openSource('new')}>
            <Database />
            更多方式
          </Save>
        </div>
      )}
      {!!failed.length && (
        <div className="k-danger scroll k-filequeue" role="alert">
          {failed.map((v, i) => (
            <p key={i}>{v}</p>
          ))}
        </div>
      )}
    </Modal>
  )
}

export function RetryImports({
  call,
  rows,
  close,
  refresh,
  details,
}: {
  call: Call
  rows: Row[]
  close: () => void
  refresh: () => void
  details: (r: Row) => void
}) {
  const [report, show] = useState<string[]>()
  const [progress, set] = useState('')
  const [selection, select] = useState<string[]>([])
  const canRetry = (r: Row) =>
    (r.mediaState === 'waiting' && !r.mediaToken) ||
    (r.mediaState === 'failed' && !r.mediaMessage?.includes('模型请求结果不明')) ||
    (!r.mediaState && r.sourceId === 'manual')
  const docs = rows.filter(canRetry)
  const selected = docs.filter((r) => selection.includes(r.id))
  async function retry() {
    const messages: string[] = []
    let queued = 0,
      completed = 0
    try {
      for (const d of selected) {
        set(d.title)
        try {
          const target = {
            sourceId: d.sourceId,
            docId: d.id,
            revision: d.revision,
            token: d.mediaToken ?? null,
          }
          if (d.mediaState === 'failed' || d.mediaState === 'waiting') {
            const r =
              d.mediaState === 'failed'
                ? await call('media.control', { ...target, action: 'retry' })
                : await call('media.start', { ...target, mode: 'ocr', confirmed: true })
            if (r.count) queued++
            else messages.push(d.title + ' · 任务已变化，请重新核对。')
            continue
          }
          const result = await call('import.retry', { id: d.id, revision: d.revision, confirmed: true })
          if (result.queued) queued++
          else if (result.status === 'available') completed++
          else messages.push(d.title + ' · ' + result.error)
        } catch (e: any) {
          messages.push(d.title + ' · ' + e.message)
        }
      }
    } finally {
      set('')
      refresh()
    }
    show(['识别任务已排队 ' + queued + ' 份 · 已恢复手动资料 ' + completed + ' 份', ...messages])
  }
  return (
    <Modal
      title="重试本页待识别和异常项"
      close={() => {
        if (!progress) close()
      }}
    >
      {report ? (
        <>
          <strong>{report[0]}</strong>
          <div className="k-filequeue scroll k-danger">
            {report.slice(1).map((r, i) => (
              <p key={i}>{r}</p>
            ))}
          </div>
          <Btn tip="关闭批量重试结果" onClick={close}>
            完成
          </Btn>
        </>
      ) : (
        <>
          <p>
            待识别图片使用本机文字识别。失败任务沿用原设置和授权。需要重新同步或核对费用时，请查看资料详情。
          </p>
          {docs.length > 0 && (
            <label className="k-inline">
              <input
                type="checkbox"
                aria-label="选择本页可重试资料"
                disabled={!!progress}
                checked={selection.length === docs.length}
                onChange={(e) => select(e.target.checked ? docs.map((r) => r.id) : [])}
              />
              本页可重试 {docs.length} 份
            </label>
          )}
          <div className="k-filequeue scroll">
            {rows.map((r) =>
              canRetry(r) ? (
                <label key={r.id} className="k-inline">
                  <input
                    type="checkbox"
                    aria-label={'选择重试 ' + r.title}
                    checked={selection.includes(r.id)}
                    disabled={!!progress}
                    onChange={(e) =>
                      select(e.target.checked ? [...selection, r.id] : selection.filter((id) => id !== r.id))
                    }
                  />
                  {r.title} · {r.source || '手动添加'}
                </label>
              ) : (
                <div key={r.id} className="k-inline">
                  {r.title}
                  <Btn
                    tip={'查看资料详情 ' + r.title}
                    disabled={!!progress}
                    disabledReason="正在重试所选资料"
                    onClick={() => details(r)}
                  >
                    查看详情
                  </Btn>
                </div>
              ),
            )}
          </div>
          {progress && <span role="status">{progress}</span>}
          {!!docs.length && (
            <Save
              tip={'重试已选 ' + selected.length + ' 份'}
              run={retry}
              disabled={!selected.length}
              disabledReason="请先选择需要重试的资料"
            >
              重试已选 {selected.length} 份
            </Save>
          )}
        </>
      )}
    </Modal>
  )
}
