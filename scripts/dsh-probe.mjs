// A second plugin mounted as a test overlay. Never shipped in the Knowledge tarball.
import { mkdirSync, writeFileSync, copyFileSync, readFileSync, watchFile, unwatchFile } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

export const name = 'dsh-knowledge-test-probe'
export const inject = ['agents', 'tools']
function browser(scope) {
  if (location.hostname !== '127.0.0.1') throw new Error('Run the test client on loopback only')
  scope.inject(['remote.knowledge'], (ctx) => {
    globalThis.testKnowledge = async (op, input = {}) => {
      const reply = await ctx.remote.knowledge.call({ op, input })
      if (!reply.ok) throw new Error(reply.error.message)
      return reply.value
    }
    ctx.effect(() => () => {
      delete globalThis.testKnowledge
    })
  })
}
export function overlay(fixture, { browserOnly = false } = {}) {
  const dir = join(fixture.root, 'observer')
  mkdirSync(dir, { recursive: true })
  const entry = join(dir, 'index.mjs')
  if (browserOnly)
    writeFileSync(entry, `export const name = ${JSON.stringify(name)}; export function apply() {}`)
  else copyFileSync(new URL(import.meta.url), entry)
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({
      name,
      version: '0.0.0',
      type: 'module',
      exports: { '.': './index.mjs', './client': './client.js' },
      dsh: { client: { platform: 'web', immediately: true, inject: ['@deepseek-ai/dsh-api-remotes'] } },
    }),
  )
  writeFileSync(
    join(dir, 'client.js'),
    `window.__ModuleLoader__.load({
    id:${JSON.stringify(name)},factory(){return {name:${JSON.stringify(name)},inject:['remote'],apply:${browser.toString()}}},meta:()=>({stylesheets:{}})
  });`,
  )
  const path = join(fixture.root, 'test-overlay.yml')
  writeFileSync(path, '- insert:\n    - id: ' + name + '\n      name: ' + JSON.stringify(entry) + '\n')
  return path
}

export function apply(ctx) {
  const cwd = process.cwd()
  if (!/^\/(?:private\/)?tmp\/dsh-knowledge-[\w]{6}\/工作区 workspace$/.test(cwd))
    throw new Error('Fixture required')
  let tested = false
  const emit = (data) => console.log('DSH_TEST ' + JSON.stringify(data))
  const visible = (agent) =>
    ctx.tools
      .getAll(agent)
      .map((t) => t.name)
      .filter((n) => n.startsWith('knowledge_'))
  async function run(agent, name, args) {
    const { results } = await ctx.tools.execute({
      agent,
      signal: AbortSignal.timeout(10000),
      calls: [{ id: 'call_' + randomUUID(), type: 'tool-call', name, arguments: JSON.stringify(args) }],
    })
    return results[0].result
  }
  async function inspect(agent) {
    const parentSession = agent.session.id
    const child = await agent.ctx.agents.create({
      sessionId: 'session-' + randomUUID(),
      meta: {
        cwd,
        origin: 'subagent',
        parentSession,
        delegationDepth: 1,
      },
    })
    try {
      const { other } = JSON.parse(readFileSync(join(cwd, 'synthetic.json'), 'utf8'))
      const childDenied = await run(child.agent, 'knowledge_search', { query: 'SyntheticOrbit' })
      const denied = []
      for (const tool of ['knowledge_search', 'knowledge_read', 'knowledge_neighbors']) {
        const params =
          tool === 'knowledge_search' ? { query: 'SyntheticOrbit', libraryId: other.libraryId } : other
        const result = await run(agent, tool, params)
        if (result.isError && !JSON.stringify(result).includes('PRIVATE-743')) denied.push(tool)
      }
      emit({
        child: child.agent.session.header.origin,
        visible: visible(child.agent),
        childDenied: childDenied.isError,
        denied,
      })
    } finally {
      await child.dispose()
    }
  }
  let saved
  const trigger = join(cwd, 'command')
  async function dispatch(action) {
    const {
      sessionId,
      own: { libraryId, pageId },
    } = JSON.parse(readFileSync(join(cwd, 'synthetic.json'), 'utf8'))
    const agent = ctx.agents.list().find((a) => a.session.id === sessionId)
    if (!agent) throw new Error('Missing active session')
    if (action === 'propose') {
      const result = await run(agent, 'knowledge_propose', {
        libraryId,
        pageId,
        baseVersion: 1,
        body: 'Synthetic proposal',
      })
      emit({ action, proposed: !result.isError && result.value.state === 'pending', visible: visible(agent) })
    }
    if (action === 'search') {
      saved = ctx.tools.get('knowledge_search', agent)
      const result = await run(agent, 'knowledge_search', { query: 'SyntheticOrbit' })
      emit({ action, revoked: result.isError && !JSON.stringify(result).includes('ORBIT-417') })
    }
    if (action === 'stale') {
      let refused = false
      if (typeof saved?.execute !== 'function') throw new Error('No cached tool')
      try {
        await saved.execute({ query: 'SyntheticOrbit' }, { agent, signal: AbortSignal.timeout(5000) })
      } catch {
        refused = true
      }
      emit({ action, refused, visible: visible(agent) })
    }
  }
  const observe = () => {
    let action
    try {
      action = readFileSync(trigger, 'utf8').trim()
    } catch {
      return
    }
    void dispatch(action).catch((err) => emit({ error: err.message.slice(0, 160) }))
  }
  watchFile(trigger, { interval: 100, persistent: false }, observe)
  ctx.effect(() => () => unwatchFile(trigger, observe))
  ctx.on('tools/result', (exec, result) => {
    if (!exec.name.startsWith('knowledge_')) return
    emit({ tool: exec.name, error: result.isError })
    if (!tested && !result.isError && exec.name === 'knowledge_search') {
      tested = true
      void inspect(exec.agent).catch((err) => emit({ error: err.message.slice(0, 160) }))
    }
  })
}
