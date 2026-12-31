import { useState } from 'react'
import { FolderOpen, Plus, RefreshCw, Undo2, X } from 'lucide-react'
import { Btn, Input } from '../ui'
import { type PanelProps, type Row, Save } from './common'

type Props = Pick<PanelProps, 'call' | 'pickDirectory'> & {
  ensure: () => Promise<string>
  changed: () => void
  open: (id: string) => Promise<void>
}
type Entry = {
  key: string
  input: { location: string; commits: boolean; branch: string; subdir: string }
  state: 'checking' | 'decision' | 'failed' | 'saved' | 'undone' | 'existing'
  check?: Row
  result?: Row
  error?: string
}
export function SourceBatch({ call, pickDirectory, ensure, changed, open }: Props) {
  const [draft, type] = useState('')
  const [commits, track] = useState(false)
  const [branch, setBranch] = useState('')
  const [subdir, setSubdir] = useState('')
  const [items, update] = useState<Entry[]>([])
  const [busy, wait] = useState(false)
  const [error, report] = useState('')
  function set(entry: Entry) {
    update((old) => old.map((x) => (x.key === entry.key ? entry : x)))
  }
  async function process(list: Entry[], docsOnly?: boolean) {
    const libraryId = await ensure()
    for (const entry of list) {
      set({ ...entry, state: 'checking' })
      try {
        const result = await call('source.intake', {
          libraryId,
          intake: entry.input,
          review: entry.state === 'decision' ? entry.check!.review : undefined,
          codeConfirmed: docsOnly === false,
          documentsOnly: docsOnly === true,
        })
        if (result.existing) {
          set({ ...entry, state: 'existing', result: result.existing })
          continue
        }
        if (result.review) {
          set({ ...entry, state: 'decision', check: result })
          continue
        }
        set({ ...entry, state: 'saved', result })
        changed()
      } catch (e: any) {
        set({ ...entry, state: 'failed', error: e.message })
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
      const lines = location
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
      const entries: Entry[] = lines.map((location) => ({
        key: crypto.randomUUID(),
        input: { location, commits, branch, subdir },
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
    await call('source.change', {
      libraryId: await ensure(),
      id: item.result!.id,
      expectedRevision: item.result!.revision,
      action: 'delete',
      confirmed: true,
      requestId: crypto.randomUUID(),
    })
    set({ ...item, state: 'undone' })
    changed()
  }
  const failed = items.filter((x) => x.state === 'failed')
  const decisions = items.filter(
    (x) => x.state === 'decision' && x.check!.content.code && !x.check!.overlaps.length,
  )
  const docs = decisions.filter((x) => x.check!.content.documents || x.check!.content.images)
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
        <Btn tip="选择目录并添加到知识库" onClick={() => add(true)} disabled={busy}>
          <FolderOpen />
          选择并添加目录
        </Btn>
        <Btn
          tip="添加来源"
          className={draft.trim() ? 'primary' : ''}
          onClick={() => add()}
          disabled={!draft.trim() || busy}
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
                    <>
                      <span>
                        文档和图片 {item.check!.content.documents + item.check!.content.images} · 源码{' '}
                        {item.check!.content.code}
                      </span>
                      {!!item.check!.overlaps.length && (
                        <div>
                          {item.check!.overlaps.map((v: Row) => (
                            <p key={v.id}>
                              「{v.name}」已覆盖 {v.count} 份{!v.enabled && ' · 已停用'}
                            </p>
                          ))}
                          <p>保留已有资料和权限，仅跟踪未覆盖范围。</p>
                          {item.check!.content.code ? (
                            <>
                              {!!(item.check!.content.documents || item.check!.content.images) && (
                                <Btn
                                  tip="仅添加未覆盖文档"
                                  disabled={busy}
                                  onClick={() => run(() => process([item], true))}
                                >
                                  仅添加未覆盖文档
                                </Btn>
                              )}
                              <Btn
                                tip="添加未覆盖文档和源码"
                                disabled={busy}
                                onClick={() => run(() => process([item], false))}
                              >
                                添加未覆盖文档和源码
                              </Btn>
                            </>
                          ) : (
                            <Btn
                              tip="仅添加未覆盖范围"
                              disabled={busy}
                              onClick={() => run(() => process([item], true))}
                            >
                              仅添加未覆盖范围
                            </Btn>
                          )}
                        </div>
                      )}
                    </>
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
                      onClick={() => update((old) => old.filter((x) => x.key !== item.key))}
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
      {!!decisions.length && (
        <div>
          <p>
            发现源码 · {decisions.length} 个来源。收录后将在本机索引当前和后续源码，不新增读取或外发授权。
          </p>
          <div className="k-inline">
            {!!docs.length && (
              <Btn tip="仅添加文档" disabled={busy} onClick={() => run(() => process(docs, true))}>
                仅添加文档
              </Btn>
            )}
            <Btn
              className="primary"
              tip="添加文档和源码"
              disabled={busy}
              onClick={() => run(() => process(decisions, false))}
            >
              添加文档和源码
            </Btn>
          </div>
        </div>
      )}
      {!!failed.length && (
        <Btn tip="仅重试失败项" disabled={busy} onClick={() => run(() => process(failed))}>
          <RefreshCw />
          重试失败项 · {failed.length}
        </Btn>
      )}
    </section>
  )
}
