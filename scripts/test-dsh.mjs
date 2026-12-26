// Optional offline integration test against a built checkout of DeepSeek Harness.
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
const root = fileURLToPath(new URL('..', import.meta.url))
const harness = resolve(process.env.DSH_REPO || join(root, '../deepseek-harness'))
const tmp = mkdtempSync(join(tmpdir(), 'kb-config-'))
try {
  const config = execFileSync(
    process.execPath,
    [
      join(harness, 'apps/cli/lib/bin.js'),
      'web',
      '--patch',
      join(root, 'examples/knowledge.cordis.yml'),
      '--dump-config',
    ],
    {
      cwd: root,
      encoding: 'utf8',
      env: { HOME: tmp, DSH_HOME: join(tmp, '.dsh'), PATH: process.env.PATH },
      timeout: 20000,
    },
  )
  assert.match(config, /knowledge-readonly[\s\S]+serverName: kb[\s\S]+bin\/knowledge.mjs/)
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
const requireFromClient = createRequire(join(harness, 'packages/mcp/mcp-client/package.json'))
const load = async (name) => import(requireFromClient.resolve('@deepseek-ai/' + name))
const { Context } = await load('cordis')
const { default: SystemPrompt } = await load('dsh-system-prompt')
const { default: ToolRuntime } = await load('dsh-tools')
const { apply } = await load('dsh-mcp-client')
const ctx = new Context()
let seq = 0
async function call(tool, args) {
  const result = await ctx.tools.execute({
    signal: AbortSignal.timeout(15000),
    callId: 'knowledge-' + ++seq,
    name: 'mcp__kb__knowledge_' + tool,
    arguments: args,
  })
  assert.equal(result.isError, false, JSON.stringify(result.content))
  return JSON.parse(result.content.find((c) => c.type === 'text').text)
}
try {
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await apply(ctx, {
    serverName: 'kb',
    transport: 'stdio',
    command: 'node',
    cwd: root,
    args: ['bin/knowledge.mjs', 'mcp', '--snapshot', 'examples/personal.json'],
    env: {},
    toolCallTimeoutMs: 15000,
    failOnStartupError: true,
  })
  const discovered = ctx.tools
    .schemas()
    .map((t) => t.name)
    .filter((n) => n.startsWith('mcp__kb__'))
    .sort()
  assert.deepEqual(discovered, [
    'mcp__kb__knowledge_neighbors',
    'mcp__kb__knowledge_read',
    'mcp__kb__knowledge_search',
  ])
  const { results } = await call('search', { query: 'LLM Wiki' })
  assert.equal(results[0].id, 'wiki')
  const { page, sources } = await call('read', { pageId: 'wiki' })
  assert.equal(page.name, 'LLM Wiki')
  assert(sources.some((s) => s.id === 'gist'))
  const { results: links } = await call('neighbors', { pageId: 'wiki' })
  assert(links.some((e) => e.page.id === 'rag'))
  assert.equal((await call('search', { query: '回调幂等' })).total, 0)
  console.log('DSH ToolRuntime → dsh-mcp-client → 本地快照的搜索、读取、关联调用通过。')
} finally {
  await ctx.fiber.dispose()
}
