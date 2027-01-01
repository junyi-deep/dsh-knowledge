import { useEffect, useState } from 'react'
import { FolderOpen, Plus, RefreshCw, Undo2, X } from 'lucide-react'
import { Btn, Input } from '../ui'
import { type PanelProps, type Row, Save } from './common'

type Props = Pick<PanelProps, 'call' | 'pickDirectory'> & {
  libraryId?: string
  pendingChanged?: () => void
  ensure: () => Promise<string>
  changed?: () => void
  open: (id: string) => Promise<void>
}
type Entry = {
  key: string
  input: { location: string; commits: boolean; branch: string; subdir: string }
  state: 'checking' | 'decision' | 'failed' | 'saved' | 'undone' | 'existing'
  docsOnly?: boolean
  check?: Row
  result?: Row
  error?: string
}
export function SourceBatch({
  call,
  libraryId,
  pickDirectory,
  ensure,
  changed,
  pendingChanged,
  open,
}: Props) {
  const [draft, type] = useState('')
  const [commits, track] = useState(false)
  const [branch, setBranch] = useState('')
  const [subdir, setSubdir] = useState('')
  const [items, update] = useState<Entry[]>([])
  const [busy, wait] = useState(false)
  const [error, report] = useState('')
  useEffect(() => {
    const c = new AbortController()
    void call('intake.failures', { libraryId }, c.signal).then(
      ({ items }) => {
        if (c.signal.aborted) return
        update((current) => {
          const seen = new Set(current.map((entry) => entry.key))
          const pending = items.filter((entry: Row) => !seen.has(entry.key))
          return [...pending.map((entry: Row) => ({ ...entry, state: 'failed' })), ...current]
        })
      },
      (e) => {
        if (!c.signal.aborted) report(e.message)
      },
    )
    return () => c.abort()
  }, [call, libraryId])
  function set(entry: Entry) {
    update((old) => old.map((x) => (x.key === entry.key ? entry : x)))
  }
  async function process(list: Entry[], docsOnly?: boolean) {
    const libraryId = await ensure()
    for (const entry of list) {
      const choice = docsOnly ?? entry.docsOnly
      set({ ...entry, state: 'checking' })
      try {
        const result = await call('source.intake', {
          libraryId,
          intake: entry.input,
          entryId: entry.key,
          review: choice === undefined ? undefined : entry.check?.review,
          codeConfirmed: choice === false,
          documentsOnly: choice === true,
        })
        if (entry.state === 'failed') pendingChanged?.()
        if (result.existing) {
          set({ ...entry, state: 'existing', result: result.existing })
          continue
        }
        if (result.review) {
          set({ ...entry, state: 'decision', check: result })
          continue
        }
        set({ ...entry, state: 'saved', result })
        changed?.()
      } catch (e: any) {
        set({ ...entry, state: 'failed', docsOnly: choice, error: e.message })
        pendingChanged?.()
      }
    }
  }
  async function run(action: () => Promise<void>) {
    if (busy) return
    wait(true)
    report('')
    try {
      await action()
    } catch (e: any) {
      report(e.message)
    } finally {
      wait(false)
    }
  }
  function add(choose = false) {
    return run(async () => {
      const location = choose ? await pickDirectory() : draft
      if (!location) return
      const lines = choose
        ? [location]
        : location
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean)
      const entries: Entry[] = lines.map((location) => ({
        key: crypto.randomUUID(),
        input: choose
          ? { location, commits: false, branch: '', subdir: '' }
          : { location, commits, branch, subdir },
        state: 'checking',
      }))
      if (!entries.length) return
      await ensure()
      update((old) => [...old, ...entries])
      if (!choose) type('')
      await process(entries)
    })
  }
  async function undo(item: Entry) {
    const reply = await call('source.change', {
      libraryId: await ensure(),
      id: item.result!.id,
      expectedRevision: item.result!.revision,
      action: 'delete',
      confirmed: true,
      requestId: crypto.randomUUID(),
    })
    if (reply.removal) throw Error('来源授权已变化，请在知识源详情核对后移除。')
    set({ ...item, state: 'undone' })
    changed?.()
  }
  const failed = items.filter((x) => x.state === 'failed')
  const groups = new Map<string, Entry[]>()
  for (const item of items) {
    if (item.state !== 'decision') continue
    const { content, notice, scale, overlaps } = item.check!
    const key = JSON.stringify([!!content.code, notice, scale, overlaps])
    const group = groups.get(key) ?? []
    group.push(item)
    groups.set(key, group)
  }
  return (
    <section className="k-source-batch" aria-label="跟随来源更新">
      <label>
        本地路径或 Git 地址
        <textarea
          aria-label="本地路径或 Git 地址"
          rows={2}
          value={draft}
          disabled={busy}
          onChange={(e) => type(e.target.value)}
          placeholder="每行一个文件或目录的绝对路径，也可粘贴 Git 地址"
        />
      </label>
      <div className="k-inline">
        <Btn
          tip="选择目录并添加到知识库"
          onClick={() => add(true)}
          disabled={busy}
          disabledReason="正在检查或添加资料"
        >
          <FolderOpen />
          选择并添加目录
        </Btn>
        <Btn
          tip="添加来源"
          className={draft.trim() ? 'primary' : ''}
          onClick={() => add()}
          disabled={!draft.trim() || busy}
          disabledReason={busy ? '正在检查或添加资料' : '请先填写本地路径或 Git 地址'}
        >
          <Plus />
          {busy ? '检查中…' : '添加来源'}
        </Btn>
      </div>
      <details>
        <summary data-tip="设置本地仓库跟踪方式、Git 分支和子目录">Git 选项</summary>
        <label>
          <input type="checkbox" checked={commits} onChange={(e) => track(e.target.checked)} />{' '}
          本地仓库跟踪提交，忽略未提交修改
        </label>
        <div className="k-inline">
          <Input
            aria-label="Git 分支或引用"
            placeholder="自动识别默认分支"
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
          />
          <Input
            aria-label="Git 子目录"
            placeholder="整个仓库"
            value={subdir}
            onChange={(e) => setSubdir(e.target.value)}
          />
        </div>
      </details>
      {error && (
        <p role="alert" className="k-danger">
          {error}
        </p>
      )}
      {!!items.length && (
        <div className="scroll k-filequeue" role="status">
          {items.map((item) => (
            <div key={item.key} className="k-inline">
              {item.state === 'existing' ? (
                <>
                  <span>
                    {item.result!.parent
                      ? '已由上级来源「' + item.result!.name + '」覆盖'
                      : '已有来源 · ' + item.result!.name}
                    {!item.result!.enabled && ' · 已停用'}
                  </span>
                  <Save
                    className=""
                    tip={'定位已有来源 ' + item.result!.name}
                    run={() => open(item.result!.id)}
                  >
                    查看来源
                  </Save>
                </>
              ) : item.state === 'undone' ? (
                <span>已撤销 · {item.result!.name}</span>
              ) : item.state === 'saved' ? (
                <>
                  <span>已添加 · {item.result!.name} · 后台同步</span>
                  {item.result!.overlaps?.map((v: Row) => (
                    <span key={v.id}>
                      「{v.name}」已覆盖 {v.count} 份{!v.enabled && ' · 已停用'}，仅添加未覆盖范围。
                    </span>
                  ))}
                  {!!item.result!.oversized && (
                    <span className="k-danger">超出单份上限 {item.result!.oversized} 份，已跳过</span>
                  )}
                  <Save
                    className=""
                    tip={'查看同步进度 ' + item.result!.name}
                    run={() => open(item.result!.id)}
                  >
                    查看进度
                  </Save>
                  <Save tip={'撤销添加 ' + item.result!.name} className="" run={() => undo(item)}>
                    <Undo2 />
                    撤销
                  </Save>
                </>
              ) : (
                <>
                  <span>
                    {item.input.location} {item.check?.branch && ' · ' + item.check.branch}
                  </span>
                  {item.state === 'decision' ? (
                    <span>
                      文档和图片 {item.check!.content.documents + item.check!.content.images} · 源码{' '}
                      {item.check!.content.code}
                    </span>
                  ) : item.state === 'failed' ? (
                    <span className="k-danger">{item.error}</span>
                  ) : (
                    <span>检查中…</span>
                  )}
                  {item.state !== 'checking' && (
                    <Btn
                      className="icon"
                      tip={'移除待添加项 ' + item.input.location}
                      disabled={busy}
                      disabledReason="正在检查或添加资料"
                      onClick={() =>
                        run(async () => {
                          if (item.state === 'failed') {
                            await call('intake.forget', { libraryId, entryId: item.key })
                            pendingChanged?.()
                          }
                          update((old) => old.filter((x) => x.key !== item.key))
                        })
                      }
                    >
                      <X />
                    </Btn>
                  )}
                </>
              )}
            </div>
          ))}
        </div>
      )}
      {[...groups.entries()].map(([key, group]) => {
        const { notice, scale, overlaps, content } = group[0].check!
        const docs = group.filter((x) => x.check!.content.documents || x.check!.content.images)
        const label = overlaps.length
          ? '仅添加未覆盖范围'
          : notice?.includes('整库授权')
            ? '确认添加到共享库'
            : notice
              ? '确认添加并使用外部索引'
              : '确认添加此批资料'
        return (
          <section key={key} className="k-intake-review">
            <strong>
              {group.map((x) => x.input.location.split(/[\\/]/).filter(Boolean).at(-1)).join('、')}
            </strong>
            {scale && <p>{scale}</p>}
            {notice && <p className="k-scope-alert">{notice}</p>}
            {overlaps.map((v: Row) => (
              <p key={v.id}>
                「{v.name}」已覆盖 {v.count} 份{!v.enabled && ' · 已停用'}
                。保留已有资料和权限，仅跟踪未覆盖范围。
              </p>
            ))}
            {content.code ? (
              <>
                <p>本机索引当前和后续源码。不新增读取或外发授权。</p>
                <div className="k-inline">
                  {!!docs.length && (
                    <Btn
                      tip="仅添加文档"
                      disabled={busy}
                      disabledReason="正在检查或添加资料"
                      onClick={() => run(() => process(docs, true))}
                    >
                      仅添加文档
                    </Btn>
                  )}
                  <Btn
                    tip="添加文档和源码"
                    className="primary"
                    disabled={busy}
                    disabledReason="正在检查或添加资料"
                    onClick={() => run(() => process(group, false))}
                  >
                    添加文档和源码
                  </Btn>
                </div>
              </>
            ) : (
              <Btn
                tip={label}
                className="primary"
                disabled={busy}
                disabledReason="正在检查或添加资料"
                onClick={() => run(() => process(group, true))}
              >
                {label}
              </Btn>
            )}
          </section>
        )
      })}
      {!!failed.length && (
        <Btn
          tip="仅重试失败项"
          disabled={busy}
          disabledReason="正在检查或添加资料"
          onClick={() => run(() => process(failed))}
        >
          <RefreshCw />
          重试失败项 · {failed.length}
        </Btn>
      )}
    </section>
  )
}
