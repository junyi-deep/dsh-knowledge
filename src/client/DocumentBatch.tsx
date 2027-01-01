import { useState, useRef, useEffect } from 'react'
import { X, ChevronDown } from 'lucide-react'
import { Btn, Input, Menu, Modal } from '../ui'
import { type Call, type Row } from './common'
import { endDate } from './Lifecycle'

type Batch = { name: string; options: Row; rows: Row[] }

async function retry(call: Call, row: Row) {
  const page = await call('browse.list', { ids: [row.id] })
  const d = page.items[0]
  if (!d || d.version !== row.version || d.status !== 'error') throw Error('资料已变化，请重新选择')
  const target = {
    sourceId: d.sourceId,
    docId: d.id,
    revision: d.revision,
    expectedRevision: d.version,
    token: d.mediaToken ?? null,
  }
  if (d.mediaState) {
    if (d.mediaUncertain) throw Error('请先核对上次请求的结果')
    if (d.mediaState !== 'failed' && (d.mediaState !== 'waiting' || d.mediaToken))
      throw Error('请在资料详情核对任务')
    const r =
      d.mediaState === 'failed'
        ? await call('media.control', { ...target, action: 'retry' })
        : await call('media.start', { ...target, mode: 'ocr', confirmed: true })
    if (!r.count) throw Error('识别任务已变化')
  } else {
    const r = await call('import.retry', {
      id: d.id,
      revision: d.revision,
      expectedRevision: d.version,
      confirmed: true,
    })
    if (!r.queued && r.status !== 'available') throw Error(r.error || '未能恢复资料')
  }
  return { id: d.id }
}

export function useDocumentBatch(
  call: Call,
  refresh: () => void,
  rule: Row,
  more: boolean,
  approve: (readers: Row[]) => Promise<void>,
) {
  const [selected, select] = useState(new Map<string, Row>())
  const [progress, report] = useState('')
  const [message, tell] = useState('')
  const [failure, failed] = useState<Batch>()
  const [removed, remember] = useState<Row[]>([])
  const [tag, setTag] = useState<string>()
  const [date, setDate] = useState<string>()
  const stop = useRef(false)
  // A source's list must never offer to retry or undo work from another source.
  const source = rule.fixedSource ? rule.sourceId : ''
  const scope = useRef(source)
  scope.current = source
  useEffect(() => {
    tell('')
    failed(undefined)
    remember([])
  }, [source])
  const key = JSON.stringify(rule)
  const current = useRef(key)
  current.current = key
  useEffect(() => {
    select(new Map())
    setDate(undefined)
    setTag(undefined)
  }, [key])
  const toggle = (rows: Row[], checked: boolean) => {
    const next = new Map(selected)
    for (const r of rows) {
      if (!checked) next.delete(r.id)
      else if (!next.has(r.id)) next.set(r.id, r)
    }
    select(next)
  }
  async function all() {
    stop.current = false
    report('正在选择…')
    const next = new Map(selected)
    let cursor
    try {
      do {
        const page = await call('browse.list', { ...rule, nameOnly: true, selection: true, cursor })
        if (stop.current || key !== current.current) return
        for (const r of page.items) if (!next.has(r.id)) next.set(r.id, r)
        cursor = page.nextCursor
        report('已选择 ' + next.size + ' 份')
      } while (cursor)
      select(next)
    } catch (e: any) {
      tell(e.message)
    } finally {
      report('')
    }
  }
  async function execute({ name, options, rows }: Batch, retryFailed = false) {
    if (progress || !rows.length) return
    stop.current = false
    select(new Map())
    tell('')
    failed(undefined)
    setTag(undefined)
    setDate(undefined)
    const errors: Row[] = []
    const deleted: Row[] = []
    const reasons = new Set<string>()
    const size = options.retry ? 1 : 100
    const restored = new Set<Row>()
    const confirmations = new Map<number, string>()
    const targets = (start: number) =>
      rows.slice(start, start + size).map(({ id, version, expectedUse }) => ({ id, version, expectedUse }))
    // Preview each transfer under a savepoint. No document changes before
    // the single review. Each group rechecks its exact readers on commit.
    if (options.tag && !options.untag && rows.length > size) {
      const readers = new Map<string, Row>()
      try {
        for (let start = 0; start < rows.length; start += size) {
          report('核对新增读取范围 ' + start + ' / ' + rows.length)
          const result = await call('item.batch', { ...options, rows: targets(start), preview: true })
          if (stop.current || scope.current !== source) throw Error('已停止，未修改标签。')
          confirmations.set(start, result.confirmation)
          for (const reader of result.readers) {
            const key = reader.kind + ':' + reader.id
            readers.set(key, { ...reader, count: (readers.get(key)?.count || 0) + reader.count })
          }
        }
        if (readers.size) await approve([...readers.values()])
      } catch (e: any) {
        if (current.current === key) select(new Map(rows.map((r) => [r.id, r])))
        if (scope.current === source) tell(e.message)
        report('')
        return
      }
    }
    let done = 0
    for (let i = 0; i < rows.length && !stop.current; i += size) {
      report(name + ' ' + done + ' / ' + rows.length)
      const group = rows.slice(i, i + size)
      try {
        const results = options.retry
          ? [await retry(call, group[0])]
          : await call('item.batch', { rows: targets(i), ...options, confirmation: confirmations.get(i) })
        for (const [index, r] of results.entries()) {
          if (r.error) {
            reasons.add(r.error)
            errors.push(group[index])
          } else if (options.remove) deleted.push(r)
          else if (options.undo) restored.add(group[index])
        }
        done += group.length
      } catch (e: any) {
        reasons.add(e.message)
        errors.push(...group)
        done += group.length
        if (!options.retry) break
      }
    }
    if (scope.current !== source) {
      report('')
      refresh()
      return
    }
    const managed = deleted.filter((r) => r.ownership === 'managed').length
    if (options.remove) remember((old) => (retryFailed ? [...old, ...deleted] : deleted))
    if (options.undo) remember((old) => old.filter((row) => !restored.has(row)))
    const summary = options.remove
      ? '回收站 ' + managed + ' 份 · 排除 ' + (deleted.length - managed) + ' 份，保留外部原件'
      : name +
        (options.reinclude || options.undo || options.retry ? '已提交 ' : '成功 ') +
        (done - errors.length) +
        ' 份'
    tell(
      [
        summary,
        errors.length ? '失败 ' + errors.length + ' 份' : '',
        ...Array.from(reasons).slice(0, 2),
        done < rows.length ? '未执行 ' + (rows.length - done) + ' 份' : '',
      ]
        .filter(Boolean)
        .join(' · '),
    )
    if (errors.length) failed({ name, options, rows: errors })
    if (done < rows.length && current.current === key && !options.undo)
      select(new Map(rows.slice(done).map((r) => [r.id, r])))
    report('')
    refresh()
  }
  const run = (name: string, options: Row, rows = [...selected.values()]) =>
    void execute({ name, options, rows })
  const checkbox = (rows: Row[], label: string) => {
    const count = rows.filter((r) => selected.has(r.id)).length
    return (
      <label className="k-doc-select" data-tip={label}>
        <input
          type="checkbox"
          aria-label={label}
          data-tip={label}
          checked={!!count && count === rows.length}
          ref={(el) => {
            if (el) el.indeterminate = count > 0 && count < rows.length
          }}
          disabled={!!progress}
          onChange={(e) => toggle(rows, e.target.checked)}
        />
      </label>
    )
  }
  return {
    checkbox,
    busy: !!progress,
    reinclude: (r: Row) => run('重新收录', { reinclude: true }, [r]),
    remember,
    bar: (
      <>
        {!!selected.size && !progress && (
          <div className="k-docbar">
            <strong>已选 {selected.size} 份</strong>
            {more && (
              <Btn tip="选择所有页匹配的资料" onClick={all}>
                全选所有匹配
              </Btn>
            )}
            <Btn tip="清空资料选择" onClick={() => select(new Map())}>
              清空
            </Btn>
            {rule.excluded ? (
              <Btn tip="重新收录所选资料" onClick={() => run('重新收录', { reinclude: true })}>
                重新收录
              </Btn>
            ) : (
              <>
                <Btn tip="归档所选资料" onClick={() => run('归档', { archived: true })}>
                  归档
                </Btn>
                <Btn tip="取消所选资料归档" onClick={() => run('取消归档', { archived: false })}>
                  取消归档
                </Btn>
                <Menu
                  tip="管理所选资料有效性"
                  items={[
                    { label: '标记过期', action: () => run('标记过期', { expires: Date.now() }) },
                    { label: '设置有效期', action: () => setDate('') },
                    { label: '清除有效期', action: () => run('清除有效期', { expires: 0 }) },
                  ]}
                >
                  有效性
                  <ChevronDown />
                </Menu>
                {Array.from(selected.values()).some((r) => r.status === 'error') && (
                  <Btn
                    tip="重试所选异常资料，待识别图片使用本机识别"
                    onClick={() =>
                      run(
                        '重试',
                        { retry: true },
                        Array.from(selected.values()).filter((r) => r.status === 'error'),
                      )
                    }
                  >
                    重试异常
                  </Btn>
                )}
                <Btn tip="批量管理标签" onClick={() => setTag('')}>
                  标签
                </Btn>
                <Btn
                  className="k-danger"
                  tip="按归属移除所选资料"
                  onClick={() => run('移除', { remove: true })}
                >
                  移除
                </Btn>
              </>
            )}
          </div>
        )}
        {progress ? (
          <div className="k-docbar" role="status">
            {progress}
            <Btn
              tip="停止后续批次"
              onClick={() => {
                stop.current = true
              }}
            >
              取消
            </Btn>
          </div>
        ) : (
          (message || !!removed.length) && (
            <div className="k-docbar" role="status">
              {message}
              {!!removed.length && (
                <Btn tip="撤销移除资料" onClick={() => run('撤销移除', { undo: true }, removed)}>
                  撤销移除
                </Btn>
              )}
              {failure && (
                <Btn tip="仅重试失败的资料" onClick={() => void execute(failure, true)}>
                  只重试失败项
                </Btn>
              )}
              <Btn
                className="icon"
                tip="关闭批量结果"
                onClick={() => {
                  tell('')
                  failed(undefined)
                  remember([])
                }}
              >
                <X />
              </Btn>
            </div>
          )
        )}
        {tag !== undefined && (
          <Modal
            title="管理标签"
            description="只更改手动标签，来源标签仍随原件同步。"
            close={() => setTag(undefined)}
          >
            <Input
              aria-label="批量标签"
              maxLength={64}
              value={tag}
              onChange={(e) => setTag(e.target.value)}
            />
            <footer>
              <Btn
                tip="从所选资料移除标签"
                disabled={!tag.trim()}
                disabledReason="请先输入标签"
                onClick={() => run('移除标签', { tag, untag: true })}
              >
                移除标签
              </Btn>
              <Btn
                tip="给所选资料添加标签"
                disabled={!tag.trim()}
                disabledReason="请先输入标签"
                onClick={() => run('添加标签', { tag })}
              >
                添加标签
              </Btn>
            </footer>
          </Modal>
        )}
        {date !== undefined && (
          <Modal
            title="设置有效期"
            description="截止日当天仍有效。到期后退出默认问答。"
            close={() => setDate(undefined)}
          >
            <Input
              type="date"
              aria-label="有效期截止日"
              data-tip="选择有效期截止日期"
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
            <Btn
              tip="保存有效期"
              disabled={!date}
              disabledReason="请选择日期"
              onClick={() => run('设置有效期', { expires: endDate(date) })}
            >
              保存
            </Btn>
          </Modal>
        )}
      </>
    ),
  }
}
