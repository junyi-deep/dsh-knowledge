import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-session-query'

// Read the completed turn only on an explicit owner click. Never persist the
// transcript, tool arguments, thinking, attachments or system messages.
export async function sessionAnswer(ctx: Context, id: string) {
  const agent = ctx.agents.list().find((a) => a.session.id === id)
  if (!agent || agent.session.header.origin === 'subagent') throw Error('请回到当前主会话')
  if (agent.status !== 'idle') throw Error('请等本轮回答完成后再保存')
  const snapshot = await ctx.get('sessionQuery')?.readSession(agent.session.id)
  if (!snapshot) throw Error('会话历史暂不可用')
  let answer = ''
  for (let n = snapshot.events.length - 1; n >= Number(snapshot.inheritedEventCount); n--) {
    const e = snapshot.events[n]
    if (e.type === 'assistant/message' && !answer) {
      // The ACP adapter can prepend a transport warning to the answer text.
      // Keep it in chat but exclude this known notice from the editable draft.
      answer = e.data.message.content
        .map((b) => (b.type === 'text' ? b.text : ''))
        .join('\n')
        .trim()
        .replace(
          /^> \*\*Warning:\*\* Auto mode can't check actions in this session\.[^\n]*claude\.com\/docs\/[^\n]+\n+/i,
          '',
        )
        .trim()
    }
    if (e.type === 'user/message' && e.data.source.kind === 'user') {
      const question = e.data.content
        .map((b) => (b.type === 'text' ? b.text : ''))
        .join(' ')
        .trim()
      if (answer && question) return { title: question.slice(0, 256), body: answer.slice(0, 100000) }
      break
    }
  }
  throw Error('本轮还没有可保存的问答')
}
