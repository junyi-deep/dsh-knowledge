import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { SidebarPanelIconOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { UseSessions } from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { MainPanelId, PanelInfo, UsePanelInfo } from '@deepseek-ai/dsh-client-ui-layout/client'
import { useState, useEffect, useRef, useMemo, type ComponentProps } from 'react'
import { Library, LibraryBig } from 'lucide-react'
import { bundleName, contribution, type KnowledgeRemote } from '../shared/remote'
import Panel from './Panel'
import { Prepared } from './Preparation'
import { install } from '../tooltip.js'
import { useTransfer } from './SessionUpload'
import { ConversationGrant } from './ConversationGrant'
import { CurrentConversation } from './UseInSession'
import { SessionScope, useScope } from './session'
import type { ComposerBlocks } from '@deepseek-ai/dsh-client-ui-conversation/client'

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
// DSH keeps the selected conversation while a global panel is active. Use
// that selection, never the last mounted composer, as the authorization target.
function navigation(ctx: Context) {
  let sequence = 0
  let destination: { settingsRequest: number; sessionId: string; sessionLibraryId?: string } | undefined
  let returning: string | undefined
  const sessions = new Map<string, SessionScope>()
  ctx.effect(() =>
    ctx.layout.panelInfo.subscribe(() => {
      const panel = ctx.layout.panelInfo.getSnapshot().activePanelId
      if (panel !== panelId) destination = undefined
      if (panel !== null) returning = undefined
    }),
  )
  return {
    session(call: ComponentProps<typeof Panel>['call'], id: string, blocks?: ComposerBlocks) {
      if (!sessions.has(id))
        sessions.set(id, new SessionScope(call, id, blocks || ctx.get('conversation')?.blocks))
      return sessions.get(id)!
    },
    open(sessionId: string, sessionLibraryId?: string) {
      destination = { sessionId, sessionLibraryId, settingsRequest: ++sequence }
      ctx.layout.selectPanel(panelId)
    },
    target(id?: string) {
      if (!destination || destination.sessionId !== id) return
      return {
        ...destination,
        returnToChat() {
          returning = id
          ctx.layout.selectPanel(null)
        },
      }
    },
    resume(id: string) {
      const reopen = returning === id
      returning = undefined
      return reopen
    },
  }
}
type Props = Pick<ComponentProps<typeof Panel>, 'call' | 'pickDirectory'> & {
  usePanelInfo: UsePanelInfo
  useSessions: UseSessions
  nav: ReturnType<typeof navigation>
}
type MainConversation = { id: string; title?: string; retainedBy: { mainView?: number } }
function Seat({ usePanelInfo, useSessions, nav, call, pickDirectory }: Props) {
  const current = useSessions((state: { byId: Record<string, MainConversation> }) =>
    Object.values(state.byId).find((s) => (s.retainedBy.mainView ?? 0) > 0),
  )
  const active = usePanelInfo((state: PanelInfo) => state.activePanelId === panelId)
  return (
    <div hidden={!active} style={{ height: '100%', minHeight: 0, minWidth: 0, overflow: 'hidden' }}>
      <Prepared call={call} active={active}>
        <CurrentConversation.Provider
          value={current ? { session: nav.session(call, current.id), title: current.title } : undefined}
        >
          <Panel call={call} pickDirectory={pickDirectory} {...nav.target(current?.id)} active={active} />
        </CurrentConversation.Provider>
      </Prepared>
    </div>
  )
}
function Mark({ size }: SidebarPanelIconOwnerProps) {
  const icon = useRef<SVGSVGElement>(null)
  useEffect(() => {
    // DSH provides its own tooltip on the collapsed rail.
    const row = icon.current?.closest('button')
    if (!row || !row.textContent?.trim()) return
    row.dataset.knowledgeEntry = ''
    row.dataset.tip = '打开知识库，管理资料与权限'
    return () => {
      delete row.dataset.knowledgeEntry
      delete row.dataset.tip
    }
  }, [size])
  return <Library ref={icon} size={size} aria-hidden />
}
// Store offsets only. The editor can replace its DOM when DSH switches
// panels and remains the sole owner of draft text and attachments.
const composer = () => document.querySelector<HTMLElement>('[data-composer-input=true]')
function captureCaret() {
  const root = composer()
  const selection = document.getSelection()
  if (
    !root ||
    !selection?.rangeCount ||
    !root.contains(selection.anchorNode) ||
    !root.contains(selection.focusNode)
  )
    return
  function offset(node: Node, index: number) {
    const range = document.createRange()
    range.selectNodeContents(root!)
    range.setEnd(node, index)
    return range.toString().length
  }
  return [
    offset(selection.anchorNode!, selection.anchorOffset),
    offset(selection.focusNode!, selection.focusOffset),
  ]
}
function focusComposer(caret?: number[]) {
  const root = composer()
  if (!root) return
  root.focus({ preventScroll: true })
  if (!caret) return
  function point(index: number): [Node, number] {
    const nodes = document.createTreeWalker(root!, NodeFilter.SHOW_TEXT)
    for (let text = nodes.nextNode(); text; text = nodes.nextNode()) {
      const length = text.textContent?.length || 0
      if (length >= index) return [text, index]
      index -= length
    }
    return [root!, root!.childNodes.length]
  }
  document.getSelection()?.setBaseAndExtent(...point(caret[0]), ...point(caret[1]))
}
function Access({
  sessionId,
  call,
  blocks,
  nav,
  usePanelInfo,
}: {
  nav: Props['nav']
  usePanelInfo: UsePanelInfo
  sessionId: string
  call: Props['call']
  blocks?: ComposerBlocks
}) {
  const session = useMemo(() => nav.session(call, sessionId, blocks), [call, sessionId, blocks, nav])
  const active = usePanelInfo((state: PanelInfo) => state.activePanelId === null)
  const { error, pending } = useScope(session)
  const anchor = useRef<HTMLButtonElement>(null)
  const close = (focus = true) => {
    show(undefined)
    if (focus)
      requestAnimationFrame(() => {
        if (anchor.current?.getClientRects().length) focusComposer(session.view.caret)
      })
  }

  const [dialog, show] = useState<string>()
  // Capture before the editor releases its selection, including when the
  // user tabs to the picker instead of clicking it.
  useEffect(() => {
    if (!active || dialog) return
    const remember = (event: FocusEvent) => {
      if (event.target === composer() && anchor.current?.getClientRects().length)
        session.view.caret = captureCaret()
    }
    document.addEventListener('blur', remember, true)
    return () => document.removeEventListener('blur', remember, true)
  }, [active, dialog, session])
  useEffect(() => {
    if (!active) show(undefined)
    else if (nav.resume(sessionId)) {
      session.reopen()
      show(sessionId)
    } else show((id) => (id === sessionId ? id : undefined))
  }, [session, sessionId, active, nav])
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
      update({
        sessionId,
        value: !r?.selected ? '' : String(r.selected) + (!tools || !r.count ? '!' : ''),
        tip,
      })
      timer = setTimeout(poll, !r || r.pending ? 3000 : 15000)
    }
    if (!dialog) void poll()
    return () => {
      c.abort()
      clearTimeout(timer)
    }
  }, [sessionId, dialog, call, tick, pending])
  const here = badge?.sessionId === sessionId ? badge : undefined
  const count = error ? '!' : control || pending ? '…' : here?.value || (issues?.length ? '!' : '')
  const label = '配置当前会话的知识库'
  const tip = [label, error || (control ? '正在添加' : here?.tip), issues?.length ? '有未完成项' : '']
    .filter(Boolean)
    .join(' · ')
  return (
    <>
      <button
        type="button"
        ref={anchor}
        aria-label={label}
        data-tip={tip}
        data-knowledge-entry=""
        aria-haspopup="dialog"
        aria-expanded={!!dialog && dialog === sessionId}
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
          background: 'transparent',
          color: 'var(--dsw-alias-label-secondary, inherit)',
        }}
        onClick={() => {
          if (dialog === sessionId) return close()
          session.view.page = 'library'
          session.reopen()
          show(sessionId)
        }}
      >
        <LibraryBig size={17} aria-hidden />
        {count && (
          <small aria-hidden style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums', paddingRight: 3 }}>
            {count}
          </small>
        )}
      </button>
      {!dialog && error && (
        <span role="alert" style={{ maxWidth: 200, fontSize: 12, overflowWrap: 'anywhere' }}>
          {error}
        </span>
      )}
      {!!dialog && dialog === sessionId && (
        <Prepared call={call} close={() => close()}>
          <ConversationGrant
            session={session}
            anchor={anchor}
            close={close}
            settings={(id) => {
              close(false)
              nav.open(sessionId, id)
            }}
          />
        </Prepared>
      )}
    </>
  )
}

export async function apply(ctx: Context) {
  await ctx.remote.$mount(contribution)
  // The composer and its dialogs also need tips while the library panel is hidden.
  ctx.effect(() => {
    const tips = install('.dsk-root, [data-knowledge-entry]')
    return () => tips.dispose()
  })
  ctx.inject(['remote.knowledge'], (scope) => {
    const call = caller(scope.remote.knowledge)
    const nav = navigation(scope)
    const seat = {
      nav,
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
    scope.inject(['conversation'], (thread) => {
      const blocks = thread.conversation.blocks
      thread.slots.inject('conversation.input.left', () =>
        thread.slots.register(
          {
            name: 'conversation.input.left',
            id: bundleName,
            order: 12,
            inject: () => ({ call, blocks, nav }),
          },
          Access,
        ),
      )
    })
  })
}
