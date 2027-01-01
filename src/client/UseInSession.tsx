import { createContext, useContext, useEffect, useState } from 'react'
import { Ellipsis } from 'lucide-react'
import { Menu, Modal } from '../ui'
import { Save, useData, type Call } from './common'
import { change, entries, same, useScope, type Entry, type SessionScope } from './session'

export const CurrentConversation = createContext<{ session: SessionScope; title?: string } | undefined>(
  undefined,
)

type Choice = { kind: 'doc' | 'project'; id: string; revision: string | number; noExternal?: boolean }

function Confirm({
  call,
  choice,
  close,
  session,
  title,
}: {
  call: Call
  choice: Choice
  close: () => void
  session: SessionScope
  title?: string
}) {
  const { value, error } = useData(call, 'grant.choices', { kind: choice.kind, id: choice.id })
  const { snapshot, pending, error: problem } = useScope(session)
  const [checked, mark] = useState(false)
  useEffect(() => {
    void session.refresh(true).then(() => mark(true))
  }, [session])
  const item: Entry | undefined = value?.items[0]
  const project = choice.kind === 'project'
  const selected = item && entries(snapshot).some((p) => p.added && same(p, item))
  return (
    <Modal title="用于当前会话" close={close}>
      {error || problem ? (
        <span role="alert">{error || problem}</span>
      ) : !checked || !value || !snapshot ? (
        <span role="status">正在核对读取范围…</span>
      ) : !item || String(item.revision) !== String(choice.revision) ? (
        <span role="alert">内容已变化，请重新打开后选择。</span>
      ) : selected ? (
        <p>当前会话已独立选择此{project ? '项目' : '资料'}。</p>
      ) : (
        <>
          <strong>
            {item.libraryName} · {item.name}
          </strong>
          {choice.noExternal && <p>本次禁止外发不适用于会话。确认只授权读取，不会立即发送资料。</p>}
          <p>
            允许「{title || '当前会话'}」读取{project ? '此项目中现有及以后新增的文档和获准源码' : '此资料'}
            。检索片段可能发给会话模型。
          </p>
          <Save
            tip="确认用于当前会话"
            disabled={pending}
            disabledReason="正在更新会话选择"
            run={async () => {
              await session.edit(change(item, true))
              if (!session.get().error) close()
            }}
          >
            用于当前会话
          </Save>
        </>
      )}
    </Modal>
  )
}

export function useSessionAction(call: Call) {
  const current = useContext(CurrentConversation)
  const [target, set] = useState<{ session: SessionScope; choice: Choice }>()
  return {
    items: (choice: Choice) =>
      current ? [{ label: '用于当前会话', action: () => set({ session: current.session, choice }) }] : [],
    dialog: target && current?.session === target.session && (
      <Confirm {...current} call={call} choice={target.choice} close={() => set(undefined)} />
    ),
  }
}

export function SessionMenu({ call, choice, tip }: { call: Call; choice: Choice; tip: string }) {
  const action = useSessionAction(call)
  const items = action.items(choice)
  if (!items.length) return null
  return (
    <>
      <Menu className="icon" tip={tip} items={items} align="end">
        <Ellipsis />
      </Menu>
      {action.dialog}
    </>
  )
}
