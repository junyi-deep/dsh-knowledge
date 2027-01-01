import { Editor } from './Reader'
import { SourceBatch } from './SourceBatch'
import { fileLimitMiB } from '../shared/file-limits'
import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Clipboard, Database, Upload, X } from 'lucide-react'
import { Btn, Modal } from '../ui'
import { type Call, type Row, Save, useData, Paged } from './common'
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
  background?: (id: string) => void
  source: (libraryId: string, initialSource: string) => void
}
export function Intake({
  call,
  lib,
  files = [],
  close,
  done,
  background,
  source,
  pickDirectory,
  changed,
}: UploadProps) {
  const [sourceDraft, hasDraft] = useState(false)
  const [editing, paste] = useState(false)
  const [epoch, reload] = useState(0)
  const [review, confirm] = useState<{ files: File[]; media?: Row; signature?: string; notice: string }[]>([])
  const [duplicates, countReuse] = useState(0)
  const chain = useRef(Promise.resolve())
  const dropped = useRef(false)
  const [published, publish] = useState<string | undefined>(lib?.id)
  const dismissed = useRef(false)
  const pending = useData(
    call,
    published ? 'import.pending' : 'intake.unfinished',
    { libraryId: published },
    epoch,
  )
  const [state, set] = useState<Row>({})
  const [busy, wait] = useState(false)
  const [failed, errors] = useState<string[]>([])
  const [removed, offer] = useState<Row[]>([])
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
            if (r.status === 'deleted') {
              offer((old) => [...old.filter((p) => p.id !== r.id), { ...r, signature }])
              continue
            }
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
          <Paged items={pending.value.items} size={16} className="k-page-slice">
            {(file: Row) => (
              <div className="k-inline" key={JSON.stringify(file)}>
                <span className="k-truncate">{file.name}</span>
                <small>
                  {Math.ceil(file.size / 1024)} KB {file.conversation ? ' · 请回发起会话补交' : ''}
                </small>
                <Save
                  className="icon ml-auto"
                  tip={'忽略未接收的「' + file.name + '」'}
                  run={async () => {
                    await call('import.dismiss', {
                      ...file,
                      libraryId: published || pending.value?.libraryId,
                    })
                    reload((n) => n + 1)
                  }}
                >
                  <X />
                </Save>
              </div>
            )}
          </Paged>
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
      {!busy && !!removed.length && (
        <section className="scroll k-filequeue">
          <Paged items={removed} size={16} className="k-page-slice">
            {(p) => (
              <div key={p.id} className="k-inline">
                <span>同一原件已在回收站 · {p.title}</span>
                <Save
                  tip={'从回收站恢复「' + p.title + '」'}
                  run={async () => {
                    const r = await call('import.restore', {
                      libraryId: library.current,
                      id: p.id,
                      expectedRevision: p.version,
                      signature: p.signature,
                    })
                    offer((old) => old.filter((v) => v.id !== p.id))
                    results((old) => [...old, r])
                    countReuse((n) => n + 1)
                    committed()
                  }}
                >
                  恢复
                </Save>
              </div>
            )}
          </Paged>
        </section>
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
        hasDraft={hasDraft}
        libraryId={published}
        pendingChanged={changed}
        open={openSource}
        call={call}
        pickDirectory={pickDirectory}
        ensure={ensure}
        changed={committed}
      />
      {!busy && (
        <div className="k-inline">
          <Btn tip="粘贴文字作为原始资料" onClick={() => paste(true)}>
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
          <Paged items={failed} size={16} className="k-page-slice">
            {(v, i) => <p key={i}>{v}</p>}
          </Paged>
        </div>
      )}
      {editing && (
        <Editor
          call={call}
          seed={{}}
          first={!published}
          lib={lib || (published ? { id: published, intakeExposure: pending.value?.exposure } : undefined)}
          close={() =>
            sourceDraft || review.length || rows.length || removed.length ? paste(false) : close()
          }
          done={(id, kind, l) => done(published || l, { id, kind })}
        />
      )}
    </Modal>
  )
}
