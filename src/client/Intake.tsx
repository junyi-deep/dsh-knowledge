import { SourceBatch } from './SourceBatch'
import { fileLimitMiB } from '../shared/file-limits'
import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Clipboard, Database, FileText, FlaskConical, Upload, X } from 'lucide-react'
import { Btn, Modal } from '../ui'
import { type Call, type Row, Save, useData } from './common'
import {
  formatLabels,
  fileTypes,
  imageFile,
  importFile,
  waitingForImage,
  hasMedia,
  autoImageNotice,
  checkImagePolicy,
} from './upload'

type UploadProps = {
  call: Call
  pickDirectory: () => Promise<string | undefined>
  changed?: () => void
  lib?: Row
  files?: File[]
  close: () => void
  done: (l: string, r: Row) => void
  paste?: () => void
  source: (libraryId: string, initialSource: string) => void
}
export function Intake({
  call,
  lib,
  files = [],
  close,
  done,
  paste,
  source,
  pickDirectory,
  changed,
}: UploadProps) {
  const [ocr, recognize] = useState(false)
  const [batch, pick] = useState(files)
  const [epoch, reload] = useState(0)
  const media = useData(
    call,
    lib && batch.some(hasMedia) ? 'media.policy' : '',
    { sourceId: 'manual' },
    epoch,
  )
  const pending = useData(call, lib ? 'import.pending' : '', {}, epoch)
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
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const creating = useRef<Promise<string> | null>(null)
  const ensure = async (): Promise<string> => {
    if (library.current) return library.current
    creating.current ??= call('library.create', { name: '个人资料', requestId: crypto.randomUUID() }).then(
      (r) => r.id,
    )
    try {
      return (library.current = await creating.current)
    } finally {
      creating.current = null
    }
  }
  const openSource = async (id: string) => source(await ensure(), id)
  async function run(mixed = false) {
    if (busy) return
    const c = new AbortController()
    ctrl.current = c
    wait(true)
    const added: Row[] = [],
      issues: string[] = []
    try {
      const l = await ensure()
      if (lib && batch.some(hasMedia)) {
        try {
          await checkImagePolicy(call, l, media.value, c.signal)
        } catch (e) {
          reload((n) => n + 1)
          throw e
        }
      }
      for (let start = 0; start < batch.length; start += 500)
        await call(
          'import.batch',
          { libraryId: l, files: batch.slice(start, start + 500).map(({ name, size }) => ({ name, size })) },
          c.signal,
        )
      let received = 0
      for (const [i, file] of batch.entries()) {
        if (c.signal.aborted) break
        const progress = (value: number) => set({ file: file.name, index: i + 1, value, received })
        progress(0)
        try {
          const r = await importFile(call, l, file, {
            ocr: ocr && imageFile(file),
            signal: c.signal,
            onProgress: progress,
          })
          received++
          if (!added.some((entry) => entry.id === r.id)) added.push(r)
          if (r.status !== 'available' && !waitingForImage(r))
            issues.push(file.name + ' · ' + (r.error || '提取失败'))
        } catch (e: any) {
          if (!c.signal.aborted) issues.push(file.name + ' · ' + e.message)
        }
      }
      if (!mounted.current) return
      if (added.length) changed?.()
      if (!mixed && added.length === 1 && !issues.length && !c.signal.aborted) done(l, added[0])
      else {
        results(added)
        errors(issues)
        pick([])
      }
    } catch (e: any) {
      errors([e.message])
    } finally {
      reload((n) => n + 1)
      wait(false)
    }
  }
  return (
    <Modal
      title="添加资料"
      className="reading k-intake"
      close={() => {
        if (library.current && !lib) done(library.current, {})
        else if (creating.current) {
          close()
          void creating.current.then(
            (l) => done(l, {}),
            () => {},
          )
        } else close()
      }}
      description={
        '上传文件托管至「' +
        (lib?.name || '个人资料 · 自动创建') +
        '」。路径和 Git 跟随来源更新，不新增会话授权。'
      }
    >
      {batch.length > 0 && lib?.intakeNotice && <p className="k-scope-alert">{lib.intakeNotice}</p>}
      {autoImageNotice(media.value) && (
        <p className="k-scope-alert" role="status">
          {autoImageNotice(media.value)}
        </p>
      )}
      {!busy && !!pending.value?.items?.length && (
        <section aria-label="尚未接收的文件" className="scroll k-filequeue">
          <b>只需重新选择未接收的文件</b>
          {pending.value.items.map((file: Row) => (
            <div className="k-inline" key={JSON.stringify(file)}>
              <span className="k-truncate">{file.name}</span>
              <small>{Math.ceil(file.size / 1024)} KB</small>
              <Save
                className="icon ml-auto"
                tip={'忽略未接收的「' + file.name + '」'}
                run={async () => {
                  await call('import.dismiss', file)
                  reload((n) => n + 1)
                }}
              >
                <X />
              </Save>
            </div>
          ))}
          {!!rows.length && (
            <Btn tip="重新选择未接收的文件" onClick={() => results([])}>
              重新选择
            </Btn>
          )}
        </section>
      )}
      {rows.length ? (
        <>
          <b>
            已添加 {rows.length} 份 · 可提问 {rows.filter((r) => r.status === 'available').length} 份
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
      ) : (
        <>
          <input
            hidden
            type="file"
            aria-label="选择本地文档"
            multiple
            accept={fileTypes}
            ref={input}
            onChange={(e) => {
              pick(Array.from(e.target.files || []))
              e.target.value = ''
            }}
          />
          <Btn
            className={'k-drop' + (hover ? ' hover' : '')}
            disabled={busy}
            disabledReason="正在添加资料"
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
              if (!busy) pick(Array.from(e.dataTransfer.files))
            }}
            onClick={() => input.current?.click()}
          >
            <Upload />
            <strong>{batch.length ? '重新选择文件' : '选择文件或拖到这里'}</strong>
            <span className="k-hint">
              {formatLabels} · 单份最多 {fileLimitMiB} MiB
            </span>
          </Btn>
          {batch.some(imageFile) && !media.value?.config?.ocr && (
            <label className="k-proc-toggle">
              <input type="checkbox" checked={ocr} onChange={(e) => recognize(e.target.checked)} />
              使用本机识别图片文字，保留原图作为出处
            </label>
          )}
          {busy ? (
            <div role="status" className="k-upload">
              <span>
                已接收 {state.received || 0} 份 · {state.index} / {batch.length}　{state.file} ·{' '}
                {state.value >= 95 ? '正在提取正文' : (state.value || 0) + '%'}
              </span>
              <progress value={state.value || 0} max={100} />
              <Btn tip="停止导入，保留已收录资料" onClick={() => ctrl.current?.abort()}>
                <X />
                停止
              </Btn>
            </div>
          ) : batch.length ? (
            <>
              <div className="scroll k-filequeue">
                {batch.map((file, i) => (
                  <div key={i} className="k-inline">
                    <FileText />
                    <span className="k-truncate">{file.name}</span>
                    <small>{Math.ceil(file.size / 1024)} KB</small>
                    <Btn
                      tip={'移除 ' + file.name}
                      className="icon ml-auto"
                      onClick={() => pick(batch.filter((_, j) => j !== i))}
                    >
                      <X />
                    </Btn>
                  </div>
                ))}
              </div>
            </>
          ) : null}
        </>
      )}
      <SourceBatch
        open={openSource}
        call={call}
        pickDirectory={pickDirectory}
        ensure={ensure}
        changed={changed}
        uploads={batch.length}
        uploading={busy}
        transfer={run}
      />
      {!batch.length && !rows.length && !busy && (
        <div className="k-inline">
          {paste ? (
            <Btn tip="粘贴文字作为原始资料" onClick={paste}>
              <Clipboard />
              粘贴文字
            </Btn>
          ) : (
            <Save
              tip="创建个人资料并粘贴文字"
              className=""
              run={async () => done(await ensure(), { manual: true })}
            >
              <Clipboard />
              粘贴文字
            </Save>
          )}
          <Save
            tip="添加示例手册，试问观察多久"
            className=""
            run={async () => {
              const libraryId = await ensure()
              const r = await call('doc.add', {
                libraryId,
                title: '示例 · 交付手册',
                text: '交付前请核对版本号。\n每批交付后，至少观察 20 分钟。\n发现异常时暂停下一批。',
              })
              done(libraryId, r)
            }}
          >
            <FlaskConical />
            试用示例
          </Save>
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
