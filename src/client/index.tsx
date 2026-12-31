import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { SidebarPanelIconOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { MainPanelId, PanelInfo, UsePanelInfo } from '@deepseek-ai/dsh-client-ui-layout/client'
import { useState, useId, useEffect, useLayoutEffect, useRef, type ComponentProps } from 'react'
import { createPortal } from 'react-dom'
import { Library, LibraryBig } from 'lucide-react'
import { bundleName, contribution, type KnowledgeRemote } from '../shared/remote'
import Panel from './Panel'
import { Prepared } from './Preparation'
import { install } from '../tooltip.js'
import { useTransfer } from './SessionUpload'
import { ConversationGrant } from './Grant'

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
type Props = Pick<ComponentProps<typeof Panel>, 'call' | 'pickDirectory'> & {
  usePanelInfo: UsePanelInfo
}
function Seat({ usePanelInfo, ...props }: Props) {
  const active = usePanelInfo((state: PanelInfo) => state.activePanelId === panelId)
  return (
    <div hidden={!active} style={{ height: '100%', minHeight: 0, minWidth: 0, overflow: 'hidden' }}>
      <Prepared call={props.call} active={active}>
        <Panel {...props} active={active} />
      </Prepared>
    </div>
  )
}
function Tip({ anchor, id, label }: { anchor: DOMRect; id?: string; label: string }) {
  const bubble = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const tip = bubble.current
    if (!tip) return
    const { width, height } = tip.getBoundingClientRect()
    const left = anchor.left + (anchor.width - width) / 2
    const top = anchor.top - height - 6
    tip.style.left = Math.max(6, Math.min(left, window.innerWidth - width - 6)) + 'px'
    tip.style.top =
      Math.max(6, Math.min(top >= 6 ? top : anchor.bottom + 6, window.innerHeight - height - 6)) + 'px'
  }, [anchor, label])
  return createPortal(
    <span
      ref={bubble}
      id={id}
      role="tooltip"
      style={{
        position: 'fixed',
        zIndex: 2147483646,
        maxWidth: 'calc(100vw - 12px)',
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
function Access({ sessionId, call }: { sessionId: string; call: Props['call'] }) {
  const [dialog, show] = useState<string>()
  useEffect(() => {
    show(undefined)
    setAnchor(undefined)
  }, [sessionId])
  const id = useId()
  const [anchor, setAnchor] = useState<DOMRect>()
  const { tick, control, issues } = useTransfer(call, sessionId)
  const [badge, update] = useState<{ sessionId: string; value: string; tip: string }>()
  useEffect(() => {
    const c = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      const r = await call('grant.summary', { sessionId }, c.signal).catch(() => undefined)
      if (c.signal.aborted) return
      const tools = r?.tools?.includes('knowledge_search') && r.tools.includes('knowledge_read')
      const tip = !r?.associated
        ? ''
        : !tools
          ? '会话工具不可用'
          : r.count + ' 份可用' + (r.partial ? '，其中 ' + r.partial + ' 份仅部分可用' : '')
      update({ sessionId, value: !tip ? '' : !tools ? '!' : r.count > 99 ? '99+' : String(r.count), tip })
      timer = setTimeout(poll, !r || r.pending ? 3000 : 15000)
    }
    if (!dialog) void poll()
    return () => {
      c.abort()
      clearTimeout(timer)
    }
  }, [sessionId, dialog, call, tick])
  const here = badge?.sessionId === sessionId ? badge : undefined
  const count = control ? '…' : here?.value || (issues?.length ? '!' : '')
  const label = '配置当前会话的知识库'
  const tip = [label, control ? '正在添加' : here?.tip, issues?.length ? '有未完成项' : '']
    .filter(Boolean)
    .join(' · ')
  return (
    <>
      <button
        type="button"
        aria-label={label}
        data-tip={label}
        aria-haspopup="dialog"
        aria-expanded={!!dialog && dialog === sessionId}
        aria-describedby={anchor ? id : undefined}
        style={{
          // This DSH slot lives outside .dsk-root. Native button chrome would
          // shrink the icon inside the 28px control. Keep the focus outline.
          appearance: 'none',
          WebkitAppearance: 'none',
          boxSizing: 'border-box',
          border: 0,
          padding: 0,
          margin: 0,
          boxShadow: 'none',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          height: 28,
          width: count ? undefined : 28,
          minWidth: 28,
          gap: 2,
          flexShrink: 0,
          cursor: 'pointer',
          borderRadius: 'var(--dsw-radius-sm, 7px)',
          background: anchor
            ? 'var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 8%, transparent))'
            : 'transparent',
          color: 'var(--dsw-alias-label-secondary, inherit)',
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
          show(sessionId)
        }}
      >
        <LibraryBig size={17} aria-hidden />
        {count && (
          <small aria-hidden style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums', paddingRight: 3 }}>
            {count}
          </small>
        )}
        {anchor && <Tip anchor={anchor} id={id} label={tip} />}
      </button>
      {!!dialog && dialog === sessionId && (
        <Prepared call={call} close={() => show(undefined)}>
          <ConversationGrant sessionId={sessionId} call={call} close={() => show(undefined)} />
        </Prepared>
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
    const call = caller(scope.remote.knowledge)
    const seat = {
      call,
      pickDirectory: async () => (await scope.uiWorkspace.pickDirectory()) ?? undefined,
    }
    scope.slots.inject('main', () =>
      scope.slots.register({ name: 'main', key: panelId, inject: () => seat }, Seat),
    )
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
          inject: () => ({ call }),
        },
        Access,
      ),
    )
  })
}
