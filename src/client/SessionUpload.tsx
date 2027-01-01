import { useRef, useState, useSyncExternalStore } from 'react'
import { Plus } from 'lucide-react'
import { Btn } from '../ui'
import { fileTypes, importFile, recordBatch } from './upload'
import { Save, type Call, type Row, Paged } from './common'

type Transfer = {
  removed?: Row[]
  control?: AbortController
  progress?: string
  issues?: string[]
  tick: number
}
const idle: Transfer = { tick: 0 }
const queues = new WeakMap<Call, Map<string, Transfer>>()
const listeners = new Set<() => void>()
function subscribe(update: () => void) {
  listeners.add(update)
  return () => {
    listeners.delete(update)
  }
}
export function useTransfer(call: Call, sessionId: string) {
  return useSyncExternalStore(subscribe, () => queues.get(call)?.get(sessionId) || idle)
}

// A browser File belongs to the current page. Closing the picker or moving
// to a different conversation must neither cancel nor redirect this transfer.
export function SessionUpload({
  call,
  sessionId,
  snapshot,
  disabled,
}: {
  call: Call
  sessionId: string
  snapshot: Row
  disabled: boolean
}) {
  const [target, choose] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const { progress, issues, control, removed } = useTransfer(call, sessionId)
  const libraryId = target || snapshot.target
  const ambiguous = snapshot.libraries.length > 1 && !libraryId
  async function add(files: File[]) {
    const jobs = queues.get(call) || new Map<string, Transfer>()
    queues.set(call, jobs)
    if (jobs.get(sessionId)?.control) return
    const errors: string[] = []
    const trash = [...(removed || [])]
    const control = new AbortController()
    const signal = control.signal
    let tick = jobs.get(sessionId)?.tick || 0
    const publish = (progress?: string) => {
      jobs.set(sessionId, {
        control: progress ? control : undefined,
        progress,
        issues: [...errors],
        tick,
        removed: trash,
      })
      for (const update of listeners) update()
    }
    publish('正在添加…')
    let expectedRevision = snapshot.version
    try {
      const library = await call(
        'grant.target',
        { sessionId, expectedRevision, libraryId, explicit: !!target },
        signal,
      )
      const ids = await recordBatch(call, library.id, files, signal, snapshot.unfinished, {
        sessionId,
        expectedRevision,
      })
      const reset = false
      for (const [index, file] of files.entries()) {
        if (signal.aborted) break
        try {
          const result = await importFile(call, library.id, file, {
            signal,
            entryId: ids[index],
            conversation: { sessionId, expectedRevision, reset },
            onProgress: (n) => publish(`${index + 1}/${files.length} · ${n}%`),
          })
          signal.throwIfAborted()
          if (result.status === 'deleted') {
            if (!trash.some((p) => p.id === result.id && p.libraryId === library.id))
              trash.push({ ...result, libraryId: library.id })
            continue
          }
          if (result.selectionVersion == null) throw Error('已入库，请在会话中重新选择')
          expectedRevision = result.selectionVersion
          tick++
          publish('正在添加…')
          if (result.error) errors.push(file.name + ' · ' + result.error)
        } catch (e: any) {
          if (!signal.aborted) errors.push(file.name + ' · ' + e.message)
        }
      }
    } catch (e: any) {
      if (!signal.aborted) errors.push(e.message)
    } finally {
      tick++
      publish()
    }
  }
  return (
    <>
      <div className="k-upload">
        <Btn
          className="icon"
          tip={
            '添加文件并仅关联当前会话 · 保存到' +
            (snapshot.libraries.find((r: Row) => r.id === libraryId)?.name ||
              (ambiguous ? '所选私有库' : '新建个人资料库'))
          }
          disabled={disabled || !!control || ambiguous}
          disabledReason={control ? '正在添加文件' : ambiguous ? '请先选择保存位置' : '正在更新会话选择'}
          onClick={() => picker.current?.click()}
        >
          <Plus />
        </Btn>
        <input
          ref={picker}
          type="file"
          hidden
          aria-label="添加文件到本会话"
          multiple
          accept={fileTypes}
          disabled={disabled || !!control || ambiguous}
          onChange={(e) => {
            const files = Array.from(e.target.files || [])
            e.target.value = ''
            if (files.length) void add(files)
          }}
        />
        {snapshot.libraries.length > 1 && (!snapshot.target || target) && (
          <select
            aria-label="保存位置"
            value={libraryId || ''}
            disabled={!!control}
            onChange={(e) => choose(e.target.value)}
          >
            <option value="" disabled>
              选择私有库
            </option>
            {snapshot.libraries.map((r: Row) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        )}
        {control && (
          <>
            <small role="status">{progress}</small>
            <Btn tip="停止上传，已入库资料保留" onClick={() => control.abort()}>
              停止
            </Btn>
          </>
        )}
      </div>
      {!control && (
        <Paged items={removed || []} size={16} className="k-page-slice">
          {(p) => (
            <div className="k-inline" key={p.libraryId + p.id}>
              <span>回收站 · {p.title}</span>
              <Save
                tip={'恢复并仅将「' + p.title + '」关联当前会话'}
                run={async () => {
                  await call('import.restore', {
                    id: p.id,
                    libraryId: p.libraryId,
                    expectedRevision: p.version,
                    sessionId,
                    expectedSelection: snapshot.version,
                  })
                  const jobs = queues.get(call),
                    current = jobs?.get(sessionId)
                  if (current)
                    jobs?.set(sessionId, {
                      ...current,
                      removed: current.removed?.filter((r) => r !== p),
                      tick: current.tick + 1,
                    })
                  for (const update of listeners) update()
                }}
              >
                恢复并关联
              </Save>
            </div>
          )}
        </Paged>
      )}
      {!control && !!snapshot.unfinished?.length && (
        <section aria-label="会话尚未接收的文件" className="scroll k-upload-issues">
          <b>请重新选择未接收的文件</b>
          <Paged items={snapshot.unfinished} size={16} className="k-page-slice">
            {(file: Row) => (
              <div key={file.entryId}>
                {file.name} · {file.size} 字节 ·{' '}
                {file.unpublished && !snapshot.libraries.length
                  ? '新建个人资料库'
                  : snapshot.libraries.find((lib: Row) => lib.id === file.libraryId)?.name ||
                    '原保存位置已不可用'}
              </div>
            )}
          </Paged>
        </section>
      )}
      {!!issues?.length && (
        <div role="alert" className="scroll k-upload-issues">
          <Paged items={issues} size={16} className="k-page-slice">
            {(e, n) => <div key={n}>{e}</div>}
          </Paged>
        </div>
      )}
    </>
  )
}
