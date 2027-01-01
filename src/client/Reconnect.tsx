import { useState } from 'react'
import { Btn, Modal } from '../ui'
import type { Call, Row } from './common'

// Freeze the page before showing paths. Each save reuses the same preview,
// version checks and script/exposure controls as a single-source reconnect.
export function Reconnect({ rows, call, refresh }: { rows: Row[]; call: Call; refresh: () => void }) {
  const [review, show] = useState<Row[]>([])
  const [checked, select] = useState<Set<string>>(new Set())
  const [status, report] = useState('')
  const [busy, wait] = useState(false)
  const candidates = rows.filter((r) => r.reconnect != null && r.kind !== 'wiki')
  async function reconnect() {
    const chosen = review.filter((r) => checked.has(r.id))
    show([])
    wait(true)
    let done = 0
    const failures: string[] = []
    for (const [index, row] of chosen.entries()) {
      report('正在核对 ' + (index + 1) + ' / ' + chosen.length + ' · ' + row.name)
      try {
        const old = await call('source.get', { id: row.id })
        if (old.revision !== row.revision || old.reconnect == null || old.config.kind === 'wiki')
          throw Error('来源已变化，请重新选择')
        const preview = await call('source.preview', {
          id: row.id,
          config: old.config,
          expectedRevision: row.revision,
        })
        if (preview.notice) throw Error('共享范围需要单独核对，请使用行内重连')
        const code = ['auto', 'code'].includes(row.content)
        if (preview.content?.code && !code) throw Error('检测到源码，请单独核对')
        await call('source.save', {
          token: preview.token,
          enabled: !!old.reconnect,
          start: !!old.reconnect && (!old.plans || !!row.plans),
          codeConfirmed: code,
          requestId: crypto.randomUUID(),
        })
        done++
      } catch (e: any) {
        failures.push(row.name + ' · ' + e.message)
      }
    }
    wait(false)
    report(
      '已重连 ' +
        done +
        ' 个来源' +
        (failures.length ? '。未连接 ' + failures.length + ' 个。' + failures.slice(0, 3).join('。') : ''),
    )
    refresh()
  }
  if (!status && !candidates.length && !review.length) return null
  return (
    <>
      <div className="sync-line">
        {status && <span role="status">{status}</span>}
        {!!candidates.length && (
          <Btn
            tip="集中重连本机来源和 Git 仓库"
            disabled={busy}
            disabledReason="正在重新连接"
            onClick={() => {
              show(candidates)
              select(new Set(candidates.filter((r) => r.kind === 'local').map((r) => r.id)))
            }}
          >
            按原路径重连（本页 {candidates.length}）
          </Btn>
        )}
      </div>
      {!!review.length && (
        <Modal
          title="核对本机来源"
          close={() => show([])}
          description="仅检查勾选的路径和仓库，按原收录范围重建索引。Git 会访问仓库。停用和暂停状态保持不变。脚本需单独授权。"
        >
          <div className="scroll k-choices">
            {review.map((r) => (
              <label key={r.id} style={{ display: 'block', overflowWrap: 'anywhere', paddingBlock: 6 }}>
                <input
                  type="checkbox"
                  checked={checked.has(r.id)}
                  onChange={(e) => {
                    const next = new Set(checked)
                    if (e.target.checked) next.add(r.id)
                    else next.delete(r.id)
                    select(next)
                  }}
                />{' '}
                {r.name} · {r.kind === 'git' ? 'Git · ' + r.branch : '本机'} ·{' '}
                {r.content === 'code' ? '仅源码' : r.content === 'auto' ? '文档和源码' : '仅文档'}
                {!r.reconnect && ' · 保持停用'}
                <div className="k-hint">{r.location}</div>
              </label>
            ))}
          </div>
          <footer>
            <Btn
              className="primary"
              tip="确认按原路径重连"
              disabled={!checked.size}
              disabledReason="请先选择来源"
              onClick={reconnect}
            >
              确认重连 {checked.size} 个来源
            </Btn>
          </footer>
        </Modal>
      )}
    </>
  )
}
