import { SourceBatch } from './SourceBatch'
import { fileLimitMiB } from '../shared/file-limits'
import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Clipboard, Database, FilePlus2, FileText, FlaskConical, Upload, X } from 'lucide-react'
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
  changed: () => void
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
  async function run() {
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
      if (added.length === 1 && !issues.length && !c.signal.aborted) done(l, added[0])
      else {
        results(added)
        errors(issues)
        pick([])
      }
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
        if (busy) close()
        else if (library.current && !lib) done(library.current, rows[0] || {})
        else close()
      }}
      description={
        '文件托管至「' +
        (lib?.name || '个人资料 · 自动创建') +
        '」。目录和 Git 跟随来源更新，不新增会话授权。'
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
          {!busy && !batch.length && (
            <SourceBatch
              open={openSource}
              call={call}
              pickDirectory={pickDirectory}
              ensure={ensure}
              changed={changed}
            />
          )}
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
              <Save tip="确认加入本库" run={run}>
                <FilePlus2 />
                加入本库 · {batch.length} 份
              </Save>
            </>
          ) : (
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
        </>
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
}: {
  call: Call
  rows: Row[]
  close: () => void
  refresh: () => void
}) {
  const [report, show] = useState<string[]>()
  const [progress, set] = useState('')
  const sources = Array.from(new Set(rows.filter((r) => r.sourceId !== 'manual').map((r) => r.sourceId)))
  const docs = rows.filter((r) => r.sourceId === 'manual')
  async function retry() {
    const messages: string[] = []
    let mediaQueued = 0
    let completed = 0,
      queued = 0
    try {
      for (const sourceId of sources) {
        const file = rows.find((r) => r.sourceId === sourceId)!
        set(file.source || '检查来源…')
        try {
          const source = await call('source.get', { id: sourceId })
          await call('run.start', { sourceId, expectedRevision: source.revision, retryErrors: true })
          queued++
        } catch (e: any) {
          messages.push((file.source || file.title) + ' · ' + e.message)
        }
      }
      for (const d of docs) {
        set(d.title)
        try {
          if (['running', 'queued', 'paused', 'blank'].includes(d.mediaState)) continue
          if (d.mediaState === 'failed') {
            const r = await call('media.control', {
              sourceId: 'manual',
              docId: d.id,
              revision: d.revision,
              action: 'retry',
            })
            mediaQueued += r.count
            continue
          }
          const result = await call('import.retry', { id: d.id, confirmed: true })
          if (result.queued) {
            mediaQueued++
            continue
          }
          if (result.status === 'available') completed++
          else messages.push(d.title + ' · ' + result.error)
        } catch (e: any) {
          messages.push(d.title + ' · ' + e.message)
        }
      }
    } finally {
      set('')
      refresh()
    }
    show([
      '来源已排队 ' +
        queued +
        ' 个 · 识别任务已排队 ' +
        mediaQueued +
        ' 份 · 已恢复手动资料 ' +
        completed +
        ' 份',
      ...messages,
    ])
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
            将重试 {docs.length} 份托管副本，并对 {sources.length} 个知识源执行「同步并重试」。
          </p>
          {!!sources.length && (
            <p className="k-hint">
              待识别图片会在本机识别，已暂停任务保持暂停。同步会检查这些来源的全部文件，沿用识别和图片解析设置，可能运行拉取脚本或向已授权模型发送资料。
            </p>
          )}
          <div className="k-filequeue scroll">
            {[...new Set(rows.map((r) => r.source || r.title))].map((r) => (
              <p key={r}>{r}</p>
            ))}
          </div>
          {progress && <span role="status">{progress}</span>}
          <Save tip="确认重新处理以上来源和副本" run={retry}>
            确认重试
          </Save>
        </>
      )}
    </Modal>
  )
}
