import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { SidebarPanelIconOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { MainPanelId, PanelInfo, UsePanelInfo } from '@deepseek-ai/dsh-client-ui-layout/client'
import { useState, useId, useEffect, useRef, useSyncExternalStore, type ComponentProps } from 'react'
import { createPortal } from 'react-dom'
import { Library, LibraryBig } from 'lucide-react'
import { bundleName, contribution, type KnowledgeRemote } from '../shared/remote'
import Panel from './Panel'
import { install } from '../tooltip.js'
import { ConversationDock, ConversationGrant } from './Grant'

export const name = 'dsh-knowledge-client'
export const inject = ['remote', 'slots', 'layout', 'uiWorkspace']
const panelId = bundleName as MainPanelId

function caller(remote: KnowledgeRemote) {
  return async (op: string, input: Record<string, unknown> = {}, signal?: AbortSignal) => {
    const result = await remote.call({ op, input: JSON.parse(JSON.stringify(input)) }, signal)
    if (!result.ok) throw new Error(result.error.message)
    const reply = result.value
    if (!reply.ok) throw Object.assign(new Error(reply.error), { code: reply.code })
    return reply.data
  }
}
type Target = { sessionId: string; sessionLibraryId?: string }
type Props = Pick<ComponentProps<typeof Panel>, 'call' | 'pickDirectory'> & {
  usePanelInfo: UsePanelInfo
  target: () => Target | undefined
  subscribe: (notify: () => void) => () => void
}
function Seat({ usePanelInfo, target, subscribe, ...props }: Props) {
  const active = usePanelInfo((state: PanelInfo) => state.activePanelId === panelId)
  const selection = useSyncExternalStore(subscribe, target)
  return (
    <div hidden={!active} style={{ height: '100%', minHeight: 0, minWidth: 0, overflow: 'hidden' }}>
      <Panel {...props} active={active} {...selection} />
    </div>
  )
}
function Tip({ anchor, id, label }: { anchor: DOMRect; id?: string; label: string }) {
  return createPortal(
    <span
      id={id}
      role="tooltip"
      style={{
        position: 'fixed',
        zIndex: 2147483646,
        top: Math.min(anchor.bottom + 6, window.innerHeight - 40),
        left: Math.max(6, Math.min(anchor.left + anchor.width / 2 - 82, window.innerWidth - 190)),
        color: 'white',
        background: '#262626',
        padding: '6px 10px',
        borderRadius: 7,
        fontSize: 12,
        width: 'max-content',
        pointerEvents: 'none',
      }}
    >
      {label}
    </span>,
    document.body,
  )
}
function Mark({ size }: SidebarPanelIconOwnerProps) {
  const icon = useRef<SVGSVGElement>(null)
  const [anchor, setAnchor] = useState<DOMRect>()
  useEffect(() => {
    // DSH supplies its own tooltip for the collapsed rail. On a wide row it
    // disables that tooltip, so track the button owning this icon slot.
    const row = icon.current?.closest('button')
    if (!row || !row.textContent?.trim()) return
    const show = () => setAnchor(row.getBoundingClientRect())
    const focus = () => {
      if (row.matches(':focus-visible')) show()
    }
    const hover = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') show()
    }
    const hide = () => setAnchor(undefined)
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hide()
    }
    row.addEventListener('pointerenter', hover)
    row.addEventListener('pointerleave', hide)
    row.addEventListener('focus', focus)
    row.addEventListener('blur', hide)
    row.addEventListener('click', hide)
    row.addEventListener('keydown', key)
    return () => {
      row.removeEventListener('pointerenter', hover)
      row.removeEventListener('pointerleave', hide)
      row.removeEventListener('focus', focus)
      row.removeEventListener('blur', hide)
      row.removeEventListener('click', hide)
      row.removeEventListener('keydown', key)
      hide()
    }
  }, [size])
  return (
    <>
      <Library ref={icon} size={size} aria-hidden />
      {anchor && <Tip anchor={anchor} label="打开知识库，管理资料与权限" />}
    </>
  )
}
function Access({
  sessionId,
  open,
  call,
}: {
  sessionId: string
  open: (id: string, libraryId?: string) => void
  call: Props['call']
}) {
  const [dialog, show] = useState(false)
  useEffect(() => show(false), [sessionId])
  const id = useId()
  const [anchor, setAnchor] = useState<DOMRect>()
  const label = '为当前会话添加资料'
  return (
    <>
      <button
        type="button"
        aria-label={label}
        aria-describedby={anchor ? id : undefined}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          height: 28,
          width: 28,
          flexShrink: 0,
          cursor: 'pointer',
          borderRadius: 7,
          background: anchor ? 'color-mix(in srgb,currentColor 8%,transparent)' : 'transparent',
          color: 'inherit',
        }}
        onPointerEnter={(e) => {
          if (e.pointerType === 'mouse') setAnchor(e.currentTarget.getBoundingClientRect())
        }}
        onPointerLeave={() => setAnchor(undefined)}
        onFocus={(e) => {
          if (e.currentTarget.matches(':focus-visible')) setAnchor(e.currentTarget.getBoundingClientRect())
        }}
        onBlur={() => setAnchor(undefined)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setAnchor(undefined)
        }}
        onClick={() => {
          setAnchor(undefined)
          show(true)
        }}
      >
        <LibraryBig size={17} aria-hidden />
        {anchor && <Tip anchor={anchor} id={id} label={label} />}
      </button>
      {dialog && (
        <ConversationGrant
          sessionId={sessionId}
          call={call}
          close={() => show(false)}
          manage={(libraryId) => open(sessionId, libraryId)}
        />
      )}
    </>
  )
}

export async function apply(ctx: Context) {
  await ctx.remote.$mount(contribution)
  // The composer and its dialogs also need tips while the library panel is hidden.
  ctx.effect(() => {
    const tips = install('.dsk-root')
    return () => tips.dispose()
  })
  ctx.inject(['remote.knowledge'], (scope) => {
    let session: Target | undefined
    const listeners = new Set<() => void>()
    const open = (id: string | undefined, libraryId?: string) => {
      session = id ? { sessionId: id, sessionLibraryId: libraryId } : undefined
      for (const notify of listeners) notify()
      if (id) scope.layout.selectPanel(panelId)
    }
    const call = caller(scope.remote.knowledge)
    const seat = {
      call,
      pickDirectory: async () => (await scope.uiWorkspace.pickDirectory()) ?? undefined,
      target: () => session,
      subscribe: (notify: () => void) => {
        listeners.add(notify)
        return () => {
          listeners.delete(notify)
        }
      },
    }
    scope.slots.inject('main', function* () {
      yield scope.slots.register({ name: 'main', key: panelId, inject: () => seat }, Seat)
      yield scope.layout.panelInfo.subscribe(() => {
        if (session && scope.layout.panelInfo.getSnapshot().activePanelId !== panelId) open(undefined)
      })
    })
    scope.slots.inject('sidebar.panellist', () =>
      scope.slots.register(
        {
          name: 'sidebar.panellist',
          id: panelId,
          order: 13,
          label: () => '知识库',
        },
        Mark,
      ),
    )
    scope.slots.inject('conversation.input.left', () =>
      scope.slots.register(
        {
          name: 'conversation.input.left',
          id: bundleName,
          order: 12,
          inject: () => ({ open, call }),
        },
        Access,
      ),
    )
    scope.slots.inject('conversation.input.dock', () =>
      scope.slots.register(
        { name: 'conversation.input.dock', id: bundleName, order: 6, inject: () => ({ call }) },
        ConversationDock,
      ),
    )
  })
}
