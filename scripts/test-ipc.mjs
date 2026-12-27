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
const forbidden = /仅供原文|草稿未发布|他库密文/
const name = 'dshkb'
let core

async function readOnly(sdk) {
  const { tools } = await sdk.listTools()
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    'knowledge_neighbors',
    'knowledge_read',
    'knowledge_search',
  ])
  assert(tools.every((t) => t.annotations?.readOnlyHint))
  try {
    const result = await invoke(sdk, 'add', { title: '意外写入', body: '只读连接禁止写入' })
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
  async function publish(title, body, fields = {}) {
    const lib = fields.libraryId || libraryId
    const draft = await op('draft.create', { title, body, ...fields })
    const decision = await op('draft.decide', {
      libraryId: lib,
      id: draft.id,
      expectedRevision: 1,
      state: 'approved',
    })
    return decision.pageId
  }
  const doc = await op('doc.add', { title: '回调规范', text: quote + '仅供原文查看的信息' })
  const source = await op('item.get', { id: doc.id })
  const refs = [{ doc: doc.id, sourceRev: source.revision, quote }]
  const other = await publish('幂等规则', '他库密文', { libraryId: external })
  const adjacent = await publish('重试策略', '最多重试三次。', { refs })
  const links = [{ target: adjacent, type: '参见', evidence: '请核对重试次数' }]
  const pageId = await publish('幂等规则', quote, { refs, links })
  const draft = await op('draft.create', { title: '幂等草稿', body: '草稿未发布' })
  const snapshot = join(temp, '独立快照.json')
  writeFileSync(snapshot, JSON.stringify(await op('snapshot')), { mode: 0o600 })
  const issued = await op('connection.create', { name: '临时验收' })
  assert.equal(issued.items[0].expires, null)
  assert.equal(issued.items[0].status, 'active')
  assert.equal(resolve(issued.bin), bin)
  const { file, id, access } = issued.items[0]
  assert.equal(access, 'read')
  // A connection descriptor issued before access modes were introduced.
  const saved = join(temp, '旧版只读连接.json')
  const descriptor = JSON.parse(readFileSync(file, 'utf8'))
  const legacy = { id: descriptor.id, token: descriptor.token, endpoint: descriptor.endpoint }
  writeFileSync(saved, JSON.stringify(legacy), { mode: 0o600 })
  const json = async (...args) => JSON.parse(await cli(...args, '--connection', file, '--json'))
  const search = await json('search', query)
  const read = await json('read', pageId)
  const neighbors = await json('neighbors', pageId)
  assert.equal(search.library.id, libraryId)
  assert.deepEqual(
    search.results.map((r) => r.id),
    [pageId],
  )
  assert.equal(read.page.text, quote)
  assert.equal(JSON.parse(await cli('read', pageId, '--connection', saved, '--json')).page.text, quote)
  assert.equal(read.sources[0].revision, source.revision)
  assert.equal(read.sources[0].desc, quote)
  assert.equal(neighbors.results[0].page.id, adjacent)
  assert.equal(neighbors.results[0].evidence, links[0].evidence)
  assert.doesNotMatch(JSON.stringify({ search, read, neighbors }), forbidden)
  assert.match(await cli('read', pageId, '--connection', file), /回调规范/)
  assert.match(await cli('neighbors', pageId, '--connection', file), /重试策略/)
  for (const target of [other, doc.id, draft.id]) await assert.rejects(json('read', target))
  await assert.rejects(json('search', query, '--snapshot', snapshot))
  await assert.rejects(cli('search', query))
  if (process.platform !== 'win32') {
    chmodSync(saved, 0o644)
    await assert.rejects(cli('read', pageId, '--connection', saved))
    chmodSync(saved, 0o600)
  }
  await connect(client, file)
  await readOnly(client)
  for (const [key, input, output] of [
    ['search', { query }, search],
    ['read', { pageId }, read],
    ['neighbors', { pageId }, neighbors],
  ]) {
    const res = await tool(key, input)
    assert(!res.isError)
    assert.deepEqual(res.structuredContent, output)
    assert.deepEqual(JSON.parse(res.content[0].text), output)
  }
  for (const args of [
    { pageId: other },
    { pageId, libraryId: external },
    { pageId: doc.id },
    { pageId, connection: saved },
  ]) {
    const denied = await tool('read', args)
    assert(denied.isError && !denied.structuredContent)
  }
  const calls = [
    ['search', { query }, pageId],
    ['read', { pageId }, quote],
    ['neighbors', { pageId }, adjacent],
  ]

  const explicit = (await op('connection.create', { name: '明确只读', access: 'read' })).items.find(
    (c) => c.name === '明确只读',
  )
  assert.equal(explicit.access, 'read')
  const restricted = new Client({ name: 'explicit-read-test', version: '1.0.0' })
  try {
    await connect(restricted, explicit.file)
    await readOnly(restricted)
  } finally {
    await restricted.close()
  }
  await op('connection.revoke', { id: explicit.id })
  assert(!(await op('browse.list', { kind: 'page' })).items.some((p) => p.title === '意外写入'))

  const folderName = '客户端访问测试'
  const folder = await op('folder.save', { name: folderName })
  await op('folder.save', { name: '他库密文', libraryId: external })
  const editable = (await op('connection.create', { name: '管理验收', access: 'manage' })).items.find(
    (c) => c.name === '管理验收',
  )
  assert.equal(editable.access, 'manage')
  assert.equal(editable.expires, null)
  assert.equal(editable.status, 'active')
  await connect(manager, editable.file)
  const { tools } = await manager.listTools()
  for (const key of ['search', 'read', 'neighbors', 'folders', 'add', 'propose']) {
    const entry = tools.find((t) => t.name === 'knowledge_' + key)
    assert(entry, '管理连接缺少工具 ' + key)
    assert.equal(entry.annotations?.readOnlyHint, !['add', 'propose'].includes(key))
  }
  const manageCalls = (agent) => [
    ['folders', {}, folderName],
    [
      'add',
      {
        title: agent + ' 新建知识',
        body: agent + ' 直接发布的正文',
        folderId: folder.id,
        tags: ['客户端验收'],
        requestId: crypto.randomUUID(),
      },
      'published',
    ],
    [
      'propose',
      { pageId, baseVersion: read.page.version, body: agent + ' 草稿未发布', requestId: crypto.randomUUID() },
      'pending',
    ],
  ]
  // Independently verify persisted data through the Host and the reader. A
  // successful tool response alone doesn't prove that the two write paths differ.
  async function verifyWrites(requests) {
    const added = requests[1][1],
      suggested = requests[2][1]
    const matches = (await op('browse.list', { kind: 'page' })).items.filter((p) => p.title === added.title)
    assert.equal(matches.length, 1)
    const published = (await tool('read', { pageId: matches[0].id })).structuredContent.page
    assert.equal(published.text, added.body)
    assert.equal(published.category, folderName)
    assert.deepEqual(published.tags, added.tags)
    const drafts = (await op('draft.list', { state: 'pending' })).items.filter(
      (d) => d.summary === suggested.body,
    )
    assert.equal(drafts.length, 1)
    const pending = await op('draft.get', { id: drafts[0].id })
    assert.equal(pending.state, 'pending')
    assert.equal(pending.page, pageId)
    assert.equal(pending.baseVersion, suggested.baseVersion)
    assert.equal(pending.body, suggested.body)
    assert.equal(pending.refs[0].doc, doc.id)
    assert.equal(pending.refs[0].sourceRev, source.revision)
    assert.equal(pending.links[0].target, adjacent)
    const existing = (await tool('read', { pageId })).structuredContent.page
    assert.equal(existing.version, read.page.version)
    assert.equal(existing.text, quote)
    assert.doesNotMatch(JSON.stringify(await op('snapshot')), forbidden)
    return { published, pending }
  }
  const sdkCalls = manageCalls('SDK')
  const replies = []
  for (const [key, input, expected] of sdkCalls) {
    const result = await manage(key, input)
    assert(!result.isError, '管理工具调用失败 ' + key)
    const data = result.structuredContent
    assert.equal(data.library.id, libraryId)
    assert.deepEqual(JSON.parse(result.content[0].text), data)
    assert(JSON.stringify(data).includes(expected))
    assert.doesNotMatch(JSON.stringify(data), forbidden)
    replies.push(data)
  }
  const [folders, added, proposed] = replies
  assert.deepEqual(
    folders.folders.map((f) => [f.id, f.name, f.path]),
    [[folder.id, folderName, folderName]],
  )
  assert.equal(added.state, 'published')
  assert.equal(proposed.state, 'pending')
  for (const [key, input] of sdkCalls.slice(1)) {
    const repeated = await manage(key, input)
    assert.deepEqual(repeated.structuredContent, { ...(key === 'add' ? added : proposed), replayed: true })
  }
  const { published, pending } = await verifyWrites(sdkCalls)
  assert.equal(added.pageId, published.id)
  assert.equal(added.version, published.version)
  assert.equal(proposed.draftId, pending.id)
  assert(
    (await manage('propose', { ...sdkCalls[2][1], pageId: other, requestId: crypto.randomUUID() })).isError,
  )
  assert(!(await op('draft.list', { libraryId: external })).items.length)
  console.log('MCP 默认和显式只读、管理目录、直接发布、待审核修改、幂等重放和跨库拒绝通过')

  if (process.argv.includes('--clients')) {
    for (const [label, exercise] of [
      ['Claude Code', claude],
      ['Codex', codex],
    ]) {
      await exercise(file, calls)
      const writes = manageCalls(label)
      await exercise(editable.file, writes)
      await verifyWrites(writes)
    }
  }
  const changed = '新版规则已生效。'
  await publish('幂等规则', changed, { pageId, baseVersion: read.page.version, refs, links })
  assert.equal((await tool('read', { pageId })).structuredContent.page.text, changed)
  await core.close()
  assert((await tool('read', { pageId })).isError)
  assert.equal(JSON.parse(await cli('read', pageId, '--snapshot', snapshot, '--json')).page.text, quote)
  core = await start()
  assert.equal((await tool('read', { pageId })).structuredContent.page.text, changed)
  assert.equal((await manage('read', { pageId: added.pageId })).structuredContent.page.text, published.text)
  assert.equal((await op('draft.get', { id: pending.id })).state, 'pending')
  await op('connection.revoke', { id: editable.id })
  assert(!existsSync(editable.file))
  assert((await manage('add', { title: '撤权试写', body: '禁止写入' })).isError)
  assert(!(await op('browse.list', { kind: 'page' })).items.some((p) => p.title === '撤权试写'))
  await op('connection.revoke', { id })
  assert(!existsSync(file))
  assert((await tool('read', { pageId })).isError)
  await assert.rejects(cli('read', pageId, '--connection', saved))
  console.log('通过真实 Host、CLI、SDK、授权撤销、跨库拒绝、重启与离线快照验收')
} finally {
  await manager.close()
  await client.close()
  await core?.close()
  rmSync(temp, { recursive: true, force: true })
}
