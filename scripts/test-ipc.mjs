import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { createKnowledge } from '../lib/host/service.mjs'

const bin = fileURLToPath(new URL('../bin/knowledge.mjs', import.meta.url))
const temp = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-knowledge-ipc-')))
const dir = join(temp, 'profile')
const env = {
  HOME: temp,
  PATH: process.env.PATH,
  USER: 'isolated',
  TMPDIR: join(temp, 'tmp'),
  CODEX_HOME: join(temp, '.codex'),
  CLAUDE_CONFIG_DIR: join(temp, '.claude'),
  DISABLE_AUTOUPDATER: '1',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
}
for (const path of [env.TMPDIR, env.CODEX_HOME, env.CLAUDE_CONFIG_DIR]) mkdirSync(path, { mode: 0o700 })
const options = { cwd: temp, env, timeout: 30_000 }
const launch = promisify(execFile)
const run = async (command, args) => (await launch(command, args, options)).stdout
const cli = (...args) => run(process.execPath, [bin, ...args])
const start = () => createKnowledge({ dir, profile: 'ipc-test', resolveCredential: async () => undefined })
const client = new Client({ name: 'live-test', version: '1.0.0' })
const manager = new Client({ name: 'manage-test', version: '1.0.0' })
const connect = (sdk, file) =>
  sdk.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [bin, 'mcp', '--connection', file],
      env,
      cwd: temp,
    }),
  )
const invoke = (sdk, name, args) => sdk.callTool({ name: 'knowledge_' + name, arguments: args })
const tool = (name, args) => invoke(client, name, args)
const manage = (name, args) => invoke(manager, name, args)
const quote = '重复通知按事件号去重。'
const query = '幂等'
const forbidden = /他库密文/
const name = 'dshkb'
let core

async function readOnly(sdk) {
  const { tools } = await sdk.listTools()
  assert.deepEqual(tools.map((t) => t.name).sort(), ['knowledge_read', 'knowledge_search'])
  assert(tools.every((t) => t.annotations?.readOnlyHint))
  try {
    const result = await invoke(sdk, 'add', { title: '意外写入', text: '只读连接禁止写入' })
    assert(result.isError && !result.structuredContent)
  } catch (error) {
    // Unknown tools are rejected as protocol errors by some SDK versions.
    assert([-32601, -32602].includes(error.code), error.message)
  }
}

// Deterministic local Messages fixture. The real Claude Code process discovers
// and invokes the requested tools. No real model service or login is required.
async function claude(file, calls) {
  const command = process.env.CLAUDE_BIN || 'claude'
  const version = (await run(command, ['--version'])).trim()
  const prefix = 'mcp__' + name + '__knowledge_'
  const observed = []
  let discovered = false
  const server = createServer(async (req, res) => {
    if (!req.url.startsWith('/v1/messages')) {
      res.writeHead(404).end()
      return
    }
    const blocks = []
    for await (const b of req) blocks.push(b)
    const incoming = JSON.parse(Buffer.concat(blocks).toString())
    const tools = new Set(incoming.tools?.map((t) => t.name))
    if (calls.every(([op]) => tools.has(prefix + op))) discovered = true
    const messages = incoming.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : []))
    const results = messages.filter((m) => m.type === 'tool_result')
    for (const row of results)
      if (!observed.some((r) => r.tool_use_id === row.tool_use_id)) observed.push(row)
    const step = observed.length
    const next = calls[step]
    const output = next
      ? { type: 'tool_use', id: 'toolu_local' + step, name: prefix + next[0], input: next[1] }
      : { type: 'text', text: 'done' }
    const msg = {
      id: 'msg_local' + step,
      type: 'message',
      role: 'assistant',
      model: incoming.model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 200, output_tokens: 10 },
    }
    const finish = { stop_reason: next ? 'tool_use' : 'end_turn', stop_sequence: null }
    if (!incoming.stream) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ...msg, ...finish, content: [output] }))
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (type, fields = {}) =>
      res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...fields }) + '\n\n')
    send('message_start', { message: msg })
    send('content_block_start', {
      index: 0,
      content_block: next ? { ...output, input: {} } : { type: 'text', text: '' },
    })
    send('content_block_delta', {
      index: 0,
      delta: next
        ? { type: 'input_json_delta', partial_json: JSON.stringify(output.input) }
        : { type: 'text_delta', text: output.text },
    })
    send('content_block_stop', { index: 0 })
    send('message_delta', { delta: finish, usage: { output_tokens: 10 } })
    send('message_stop')
    res.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const config = JSON.stringify({
    mcpServers: {
      [name]: { type: 'stdio', command: process.execPath, args: [bin, 'mcp', '--connection', file] },
    },
  })
  try {
    await launch(
      command,
      [
        '-p',
        'Test the knowledge tools',
        '--tools',
        '',
        '--mcp-config',
        config,
        '--strict-mcp-config',
        '--allowedTools',
        ...calls.map(([op]) => prefix + op),
        '--no-session-persistence',
        '--disable-slash-commands',
        '--max-turns',
        '5',
        '--output-format',
        'json',
        '--model',
        'sonnet',
      ],
      {
        ...options,
        env: {
          ...env,
          CLAUDE_CONFIG_DIR: mkdtempSync(join(env.CLAUDE_CONFIG_DIR, 'profile-')),
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + server.address().port,
          ANTHROPIC_API_KEY: 'local-fixture',
          ENABLE_TOOL_SEARCH: 'false',
          MAX_RETRIES: '0',
        },
      },
    )
    assert(discovered, 'Claude Code 没有发现预期的知识库工具')
    assert.equal(observed.length, calls.length)
    for (const [i, r] of observed.entries()) {
      assert(!r.is_error, 'Claude Code 工具调用失败 ' + calls[i][0])
      const data = JSON.stringify(r.content)
      assert(data.includes(calls[i][2]), 'Claude Code 缺少预期内容')
      assert.doesNotMatch(data, forbidden)
    }
    console.log(version, '真实 stdio 发现与调用通过，使用本地定序响应', calls.map((c) => c[0]).join(', '))
  } finally {
    server.closeAllConnections()
    server.close()
  }
}

// Codex app-server can invoke MCP directly in an ephemeral thread without a turn.
async function codex(file, calls) {
  const command = process.env.CODEX_BIN || 'codex'
  const version = (await run(command, ['--version'])).trim()
  const local = { ...env, CODEX_HOME: mkdtempSync(join(env.CODEX_HOME, 'profile-')) }
  await launch(command, ['mcp', 'add', name, '--', process.execPath, bin, 'mcp', '--connection', file], {
    ...options,
    env: local,
  })
  assert(existsSync(join(local.CODEX_HOME, 'config.toml')))
  const child = spawn(command, ['app-server'], { cwd: temp, env: local, stdio: ['pipe', 'pipe', 'ignore'] })
  const pending = new Map()
  let seq = 0
  const send = (payload) => child.stdin.write(JSON.stringify(payload) + '\n')
  const lines = createInterface({ input: child.stdout })
  lines.on('line', (line) => {
    const msg = JSON.parse(line)
    if (!msg.method) pending.get(msg.id)?.(msg)
  })
  function request(method, params) {
    const id = ++seq
    return new Promise((ok, fail) => {
      const t = setTimeout(() => fail(new Error(method + ' 超时')), 15_000)
      pending.set(id, (message) => {
        clearTimeout(t)
        pending.delete(id)
        if (message.error) fail(new Error(method + ' 失败'))
        else ok(message.result)
      })
      send({ id, method, params })
    })
  }
  try {
    const init = await request('initialize', {
      clientInfo: { name: 'dsh_kb_ipc', version: '1.0.0' },
      capabilities: { experimentalApi: true },
    })
    assert.equal(realpathSync(init.codexHome), local.CODEX_HOME)
    send({ method: 'initialized' })
    const { thread } = await request('thread/start', { cwd: temp, ephemeral: true })
    const { data } = await request('mcpServerStatus/list', { threadId: thread.id, serverName: name })
    const server = data.find((item) => item.name === name)
    assert.equal(server?.runtimeStatus, 'connected')
    for (const [op, args, expected] of calls) {
      assert(Object.hasOwn(server.tools, 'knowledge_' + op))
      const result = await request('mcpServer/tool/call', {
        threadId: thread.id,
        server: name,
        tool: 'knowledge_' + op,
        arguments: args,
      })
      assert(!result.isError && JSON.stringify(result.content).includes(expected), 'Codex 工具调用失败 ' + op)
      assert.doesNotMatch(JSON.stringify(result), forbidden)
    }
    console.log(version, '真实 stdio 发现与调用通过，未发起模型会话', calls.map((c) => c[0]).join(', '))
  } finally {
    lines.close()
    const exit = once(child, 'close')
    child.stdin.end()
    child.kill()
    await exit
  }
}
try {
  core = await start()
  const libraryId = (await core.call('library.create', { name: '业务知识库' })).id
  const external = (await core.call('library.create', { name: '其他库' })).id
  const op = (name, args = {}) => core.call(name, { libraryId, ...args })

  const doc = await op('doc.add', { title: '幂等规则', text: quote })
  const foreign = await op('doc.add', { title: '幂等规则', text: '他库密文', libraryId: external })
  const snapshot = join(temp, '独立快照.json')
  const snapshotData = await op('snapshot')
  assert.doesNotMatch(JSON.stringify(snapshotData), forbidden)
  writeFileSync(snapshot, JSON.stringify(snapshotData), { mode: 0o600 })
  const raw = { all: true }
  const issued = await op('connection.create', { name: '临时验收', raw })
  const { file, id, access } = issued.items[0]
  assert.equal(access, 'read')
  const saved = join(temp, '旧版只读连接.json')
  const descriptor = JSON.parse(readFileSync(file, 'utf8'))
  assert.deepEqual(Object.keys(descriptor).sort(), ['endpoint', 'id', 'token'])
  writeFileSync(saved, JSON.stringify(descriptor), { mode: 0o600 })
  const json = async (...args) => JSON.parse(await cli(...args, '--connection', file, '--json'))
  const search = await json('search', query)
  assert.equal(search.library.id, libraryId)
  assert.equal(search.total, 1)
  assert.equal(search.results[0].docId, doc.id)
  const { pageId } = search.results[0]
  assert.notEqual(pageId, doc.id)
  const read = await json('read', pageId)
  assert.equal(read.page.text, quote)
  assert.equal(read.sources[0].id, doc.id)
  for (const item of [search.results[0], read.page, read.sources[0]]) {
    assert.equal(item.source, '手动添加')
    assert.equal(item.sourceKind, 'manual')
  }
  assert.equal((await json('read', pageId, '--segment', '0')).page.text, quote)
  assert.equal((await json('search', '他库密文')).total, 0)
  assert.doesNotMatch(JSON.stringify({ search, read }), forbidden)
  await assert.rejects(json('read', doc.id))
  await assert.rejects(json('read', foreign.id))
  await assert.rejects(json('search', query, '--snapshot', snapshot))
  if (process.platform !== 'win32') {
    chmodSync(file, 0o644)
    await assert.rejects(json('read', pageId))
    chmodSync(file, 0o600)
  }
  await connect(client, file)
  await readOnly(client)
  const found = await tool('search', { query })
  assert.equal(found.structuredContent.results[0].docId, doc.id)
  assert.deepEqual((await tool('read', { pageId })).structuredContent, read)
  assert((await tool('read', { pageId: foreign.id })).isError)
  assert((await tool('search', { libraryId: external, query })).isError)
  const editing = await op('connection.create', { name: '管理验收', access: 'manage', raw })
  const editable = editing.items.find((row) => row.id === editing.createdId)
  assert.equal(editable.access, 'manage')
  await connect(manager, editable.file)
  const tools = (await manager.listTools()).tools
  assert.deepEqual(tools.map((t) => t.name).sort(), ['knowledge_add', 'knowledge_read', 'knowledge_search'])
  for (const tool of tools) assert.equal(tool.annotations.readOnlyHint, tool.name !== 'knowledge_add')
  assert((await manage('read', { pageId })).isError)
  const writeData = (agent) => ({
    title: agent + ' 新增资料',
    text: agent + ' 操作记录',
    tags: ['操作'],
    requestId: 'add-' + agent,
  })
  const data = writeData('SDK')
  assert((await manage('add', { ...data, libraryId: external })).isError)
  const added = (await manage('add', data)).structuredContent
  assert.equal(added.state, 'added')
  assert.equal((await manage('add', data)).structuredContent.replayed, true)
  assert((await manage('add', { ...data, text: 'changed' })).isError)
  const latest = (await tool('search', { query: 'SDK' })).structuredContent
  assert.equal(latest.total, 1)
  assert.equal(latest.results[0].docId, added.docId)
  assert.equal(
    (await tool('read', { pageId: latest.results[0].pageId })).structuredContent.page.text,
    data.text,
  )
  if (process.argv.includes('--clients')) {
    for (const [agent, exercise] of [
      ['Claude', claude],
      ['Codex', codex],
    ]) {
      await exercise(file, [
        ['search', { query }, doc.id],
        ['read', { pageId, segment: 0 }, quote],
      ])
      await exercise(editable.file, [['add', writeData(agent), 'added']])
      const written = (await tool('search', { query: agent })).structuredContent
      assert.equal(written.total, 1)
      assert.equal(
        (await tool('read', { pageId: written.results[0].pageId })).structuredContent.page.text,
        writeData(agent).text,
      )
    }
  }
  await core.close()
  assert((await tool('read', { pageId })).isError)
  assert.equal(JSON.parse(await cli('read', doc.id, '--snapshot', snapshot, '--json')).page.text, quote)
  core = await start()
  assert((await tool('read', { pageId })).isError)
  assert.equal((await manage('add', data)).structuredContent.replayed, true)
  const refreshed = (await tool('search', { query })).structuredContent.results[0].pageId
  assert.equal((await tool('read', { pageId: refreshed })).structuredContent.page.text, quote)
  await op('connection.revoke', { id: editable.id })
  assert(!existsSync(editable.file))
  assert((await manage('add', { title: '撤权试写', text: '禁止写入' })).isError)
  assert.equal((await json('search', '撤权试写')).total, 0)
  await op('connection.revoke', { id })
  assert(!existsSync(file))
  assert((await tool('read', { pageId: refreshed })).isError)
  await assert.rejects(cli('read', refreshed, '--connection', saved))
  console.log('通过真实 Host、CLI、SDK、授权撤销、跨库拒绝、重启与离线快照验收')
} finally {
  await manager.close()
  await client.close()
  await core?.close()
  rmSync(temp, { recursive: true, force: true })
}
