import { useState } from 'react'
import { BookPlus } from 'lucide-react'
import { Btn, Input, Modal, Textarea } from '../ui'
import { Save, type Row, type Call } from './common'
export function Remember({ call, sessionId }: { call: Call; sessionId: string }) {
  const [open, show] = useState(false),
    [data, set] = useState<Row>(),
    [error, fail] = useState(''),
    [done, saved] = useState(false)
  async function begin() {
    set(undefined)
    fail('')
    saved(false)
    show(true)
    try {
      const before = await call('grant.session', { sessionId })
      const answer = await call('session.answer', { sessionId })
      const hits = before.hits as Row[]
      const g = before.grants.find((row: Row) => row.libraryId === hits[0]?.libraryId)
      if (!g || hits.some((h) => h.libraryId !== g.libraryId))
        throw Error('请使用仅引用一个知识库的回答，避免把其他库的资料写入当前库。')
      set({ ...answer, libraryId: g.libraryId, name: g.name, hits, requestId: crypto.randomUUID() })
    } catch (e: any) {
      fail(e.message)
    }
  }
  return (
    <>
      <Btn className="icon" tip="将本轮问答和出处保存为待审核的知识主题" onClick={() => void begin()}>
        <BookPlus />
      </Btn>
      {open && (
        <Modal
          title="保存本轮问答"
          close={() => show(false)}
          description={
            data
              ? '目标库 · ' + data.name + '。请核对回答和引文，移除不希望保存的会话内容。'
              : '只读取本轮问题和最终回答。'
          }
        >
          {error ? (
            <p role="alert">{error}</p>
          ) : done ? (
            <p role="status">已存入「{data?.name} → 待处理」。采纳后，获准读取主题的会话和连接可见。</p>
          ) : data ? (
            <>
              <Input
                aria-label="知识主题标题"
                value={data.title}
                maxLength={256}
                onChange={(e) => set({ ...data, title: e.target.value })}
              />
              <Textarea
                aria-label="问答正文"
                rows={8}
                value={data.body}
                maxLength={100000}
                onChange={(e) => set({ ...data, body: e.target.value })}
              />
              <div className="scroll" style={{ maxHeight: 156 }}>
                {data.hits.map((h: Row) => (
                  <p key={h.ticket} className="k-hint">
                    {h.title} · {h.locator}
                    <br />
                    {h.quote}
                  </p>
                ))}
              </div>
              <footer>
                <Save
                  tip="将问答保存到待处理，不直接发布"
                  run={async () => {
                    await call('answer.save', {
                      sessionId,
                      libraryId: data.libraryId,
                      title: data.title,
                      body: data.body,
                      tickets: data.hits.map((h: Row) => h.ticket),
                      requestId: data.requestId,
                    })
                    saved(true)
                  }}
                >
                  存为主题草稿
                </Save>
              </footer>
            </>
          ) : (
            <p role="status">正在读取本轮问答…</p>
          )}
        </Modal>
      )}
    </>
  )
}
