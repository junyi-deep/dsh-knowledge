import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  BookOpen,
  Clipboard,
  Database,
  FilePlus2,
  FileText,
  FlaskConical,
  Upload,
  X,
} from 'lucide-react'
import { Btn, Modal } from '../ui'
import { type Call, type Row, Save, useData, usePages, Filter } from './common'
import { fileTypes, importFile, waitingForImage, hasMedia, autoImageNotice, checkImagePolicy } from './upload'

type UploadProps = {
  call: Call
  lib?: Row
  folder?: string
  files?: File[]
  close: () => void
  done: (l: string, r: Row) => void
  paste?: () => void
  source?: () => void
}
export function Intake({ call, lib, folder, files = [], close, done, paste, source }: UploadProps) {
  const [ocr, recognize] = useState(false)
  const [batch, pick] = useState(files)
  const { value: policy } = useData(call, lib ? 'publish.policy' : '', { sourceId: 'manual' })
  const [epoch, reload] = useState(0)
  const media = useData(
    call,
    lib && batch.some(hasMedia) ? 'media.policy' : '',
    { sourceId: 'manual' },
    epoch,
  )
  const [state, set] = useState<Row>({})
  const [busy, wait] = useState(false)
  const [failed, errors] = useState<string[]>([])
  const [rows, results] = useState<Row[]>([])
  const [hover, drag] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const ctrl = useRef<AbortController | null>(null)
  const library = useRef<string>(lib?.id)
  useEffect(() => () => ctrl.current?.abort(), [])
  const ensure = async () =>
    (library.current ??= (
      await call('library.create', { name: '个人资料', requestId: crypto.randomUUID() })
    ).id)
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
      for (const [i, file] of batch.entries()) {
        if (c.signal.aborted) break
        const progress = (value: number) => set({ file: file.name, index: i + 1, value })
        progress(0)
        try {
          const r = await importFile(call, l, file, {
            ocr: ocr && /\.(jpe?g|png|webp)$/i.test(file.name),
            folderId: folder,
            signal: c.signal,
            onProgress: progress,
          })
          added.push(r)
          if (r.status !== 'available' && !waitingForImage(r))
            issues.push(file.name + ' · ' + (r.error || '提取失败'))
        } catch (e: any) {
          if (!c.signal.aborted) issues.push(file.name + ' · ' + e.message)
        }
      }
      if (added.length === 1 && !issues.length && !c.signal.aborted) done(l, added[0])
      else {
        results(added)
        errors(issues)
        pick([])
      }
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      title="添加资料"
      className="reading"
      close={() => {
        if (busy) ctrl.current?.abort()
        else if (library.current && !lib) done(library.current, rows[0] || {})
        else close()
      }}
      description={'保存托管副本至「' + (lib?.name || '个人资料 · 自动创建') + '」。不会自动授权会话。'}
    >
      {autoImageNotice(media.value) && (
        <p className="k-scope-alert" role="status">
          {autoImageNotice(media.value)}
        </p>
      )}
      {policy?.enabled && (
        <p className="k-hint">
          本库已开启「{policy.config.mode === 'auto' ? '自动发布' : '整理后审核'}」。新内容将交给 DSH
          默认模型，
          {policy.config.mode === 'auto' ? '审核规则通过后对本库获准读者可见。' : '整理后进入待处理。'}
        </p>
      )}
      {rows.length ? (
        <>
          <b>
            已收录 {rows.length} 份 · 可提问 {rows.filter((r) => r.status === 'available').length} 份
          </b>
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
            <span className="k-hint">PDF、Word、图片、Markdown、文本等 · 单份最多 100 MB</span>
          </Btn>
          {batch.some((f) => /\.(jpe?g|png|webp)$/i.test(f.name)) && (
            <label className="k-proc-toggle">
              <input type="checkbox" checked={ocr} onChange={(e) => recognize(e.target.checked)} />
              使用本机识别图片文字，保留原图作为出处
            </label>
          )}
          {busy ? (
            <div role="status" className="k-upload">
              <span>
                {state.index} / {batch.length}　{state.file} ·{' '}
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
              {source && (
                <Btn tip="连接本地目录、Git 或拉取脚本" onClick={source}>
                  <Database />
                  连接来源
                </Btn>
              )}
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

export function EvidenceGraph({
  call,
  epoch,
  open,
  source,
}: {
  call: Call
  epoch: number
  open: (r: Row) => void
  source: (id: string) => void
}) {
  const [query, type] = useState(''),
    [selected, select] = useState('')
  const { items, pager, loading } = usePages(call, 'browse.list', { query, kind: 'doc', limit: 16 }, epoch)
  const current = items.find((r) => r.id === selected) || items[0]
  const { value } = useData(call, current ? 'item.get' : '', { id: current?.id }, epoch)
  return (
    <div className="k-evidence-map scroll">
      <Filter query={query} set={type} hint="搜索资料关系" />
      {current ? (
        <>
          <div className="k-branch">
            <Btn tip="查看同一来源收录的资料" onClick={() => source(current.sourceId)}>
              <Database />
              {current.source || '手动添加'}
            </Btn>
            <Btn
              tip={'查看来源与「' + current.title + '」的收录记录'}
              className="k-edge"
              onClick={() => open(current)}
            >
              收录
            </Btn>
            <Btn tip={'打开资料 ' + current.title} className="k-node" onClick={() => open(current)}>
              <FileText />
              <span className="k-truncate">{current.title}</span>
            </Btn>
            {value?.citedBy.map((r: Row, i: number) => (
              <div key={i} className="k-leaf">
                <Btn
                  className="k-edge"
                  tip="查看被引用的原文和版本"
                  onClick={() =>
                    open({ id: current.id, revision: r.sourceRev, quote: r.quote, locator: r.locator })
                  }
                >
                  引用 · {r.locator}
                </Btn>
                <Btn tip={'查看知识主题 ' + r.title} onClick={() => open(r)}>
                  <BookOpen />
                  {r.title}
                </Btn>
                <blockquote>{r.quote}</blockquote>
              </div>
            ))}
            {value && !value.citedBy.length && <p className="k-hint">尚无知识主题引用，可直接问原文。</p>}
          </div>
          <h3>切换中心资料</h3>
          {items.map((r) => (
            <Btn
              className="nav"
              key={r.id}
              tip={'展开关系 ' + r.title}
              aria-pressed={current.id === r.id}
              onClick={() => select(r.id)}
            >
              <FileText />
              <span className="k-truncate">{r.title}</span>
              <small>{r.citations} 次引用</small>
            </Btn>
          ))}
        </>
      ) : (
        <p className="k-hint">{loading ? '正在读取…' : '没有匹配资料'}</p>
      )}
      {pager}
    </div>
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
          const result = await call('import.retry', { id: d.id })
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
    show(['来源已排队 ' + queued + ' 个 · 已恢复手动资料 ' + completed + ' 份', ...messages])
  }
  return (
    <Modal
      title="重试本页异常项"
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
              同步会检查这些来源的全部文件，沿用识别、图片解析和发布设置，可能运行拉取脚本或向已授权模型发送资料。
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
