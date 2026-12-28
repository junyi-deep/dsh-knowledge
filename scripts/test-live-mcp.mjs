// Run against a packed local candidate, using the macOS DSH 0.3.0-rc.4 runtime.
// node scripts/test-live-mcp.mjs /absolute/path/to/dsh-knowledge-0.7.0.tgz
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { source } from './scoped-fixture.mjs'
import { once } from 'node:events'
import { existsSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { join, sep } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { McpError, ErrorCode } from '@modelcontextprotocol/sdk/types.js'
import { chromium } from 'playwright'
import { isolated } from './dsh-isolated.mjs'
import { modelServer } from './dsh-model.mjs'
import { overlay } from './dsh-probe.mjs'

assert.equal(process.argv.length, 3, 'Provide the local candidate tarball')
const tarball = realpathSync(process.argv[2])
assert.ok(tarball.endsWith('.tgz'))
const provider = modelServer({ generator: '' })
provider.listen(0, '127.0.0.1')
await once(provider, 'listening')
provider.unref()
process.env.DSH_TEST_BASE_URL = 'http://127.0.0.1:' + provider.address().port
const fixture = isolated()
const root = realpathSync(fixture.root)
const clients = []
const pageErrors = []
const libraryName = 'MCP 合成验收'
const foreignText = '仅限独立测试库 FORBIDDEN719'
const title = 'SyntheticTransit311'
const body = '合成线路每班间隔 12 分钟。'
const revision = '合成线路间隔已调整为 9 分钟。PROPOSAL842'
const accessNames = { read: '合成只读', manage: '合成管理' }
const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
const serviceNames = new Set()
let browser,
  page,
  host,
  libraryId,
  logs = ''
const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
const fill = (name, value) => page.getByRole('textbox', { name, exact: true }).last().fill(value)
const click = (name) => button(name).first().click()
async function until(check, label) {
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) {
    if (host.exitCode !== null || host.signalCode !== null) throw new Error('DSH stopped before ' + label)
    const result = await check()
    if (result) return result
    await wait(120)
  }
  throw new Error('Timed out waiting for ' + label)
}
async function call(op, params = {}) {
  const result = await page.evaluate(([op, input]) => globalThis.testKnowledge(op, input), [op, params])
  assert.ok(result.ok, op + ' ' + result.error)
  return result.data
}
async function boot() {
  fixture.run(['plugin', '--profile', 'web', 'add', tarball], { timeout: 240000 })
  const installed = realpathSync(join(fixture.profile, 'node_modules', 'dsh-knowledge'))
  assert.ok(installed.startsWith(realpathSync(fixture.profile) + sep))
  const pkg = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'))
  assert.equal(pkg.name, 'dsh-knowledge')
  assert.equal(pkg.version, version)
  const free = createServer()
  free.listen(0, '127.0.0.1')
  await once(free, 'listening')
  const { port } = free.address()
  await new Promise((resolve) => free.close(resolve))
  host = fixture.start(
    ['--profile', 'web', '--patch', overlay(fixture), '--no-open', '--port', String(port)],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  for (const stream of [host.stdout, host.stderr])
    stream.on('data', (chunk) => {
      logs += String(chunk)
    })
  const url = await until(() => logs.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+/)?.[0], 'DSH Web')
  assert.equal(new URL(url).port, String(port))
  browser = await chromium.launch({ headless: true })
  page = await browser.newPage({ locale: 'en-US', viewport: { width: 1490, height: 960 } })
  page.setDefaultTimeout(20000)
  page.on('pageerror', (err) => pageErrors.push(err.message.slice(0, 160)))
  await page.goto(url)
  await button('知识库').waitFor()
  await page.waitForFunction(() => typeof globalThis.testKnowledge === 'function')
  const notice = page
    .getByRole('dialog')
    .filter({ hasText: 'Preview Notice' })
    .getByRole('button', { name: 'Continue' })
  // The preview notice can arrive after the first knowledge API call.
  await notice.waitFor({ timeout: 3000 }).catch(() => {})
  if (await notice.isVisible()) {
    await notice.click()
    await notice.waitFor({ state: 'hidden' })
  }
  await page.addLocatorHandler(notice.and(page.locator('button:enabled')), async (button) => button.click())
  const signIn = page.getByRole('dialog').getByRole('button', { name: 'Sign in', exact: true }).first()
  await page.addLocatorHandler(signIn, async () => page.keyboard.press('Escape'))
  await until(() => existsSync(join(fixture.cwd, 'deepseek-harness/default-workspace')), 'isolated workspace')
  await until(async () => {
    try {
      return (await call('library.list')).items.length === 0
    } catch {
      return false
    }
  }, 'new profile')
  console.log('Installed', pkg.name, version, 'in isolated DSH', fixture.version)
}
async function stop() {
  await Promise.allSettled(clients.map((client) => client.close()))
  await browser?.close()
  if (host && host.exitCode === null && host.signalCode === null) {
    const exit = once(host, 'exit')
    host.kill('SIGTERM')
    const timer = setTimeout(() => host.kill('SIGKILL'), 15000)
    try {
      await exit
    } finally {
      clearTimeout(timer)
    }
  }
}
async function openConnections() {
  await button('查看使用权限').or(button('查看Agent 接入')).first().click()
  await click('查看CLI 与 MCP')
}
async function createLibraries() {
  await click('知识库')
  await click('新建知识库')
  await fill('新建知识库', libraryName)
  await click('创建')
  await button('查看使用权限').or(button('查看Agent 接入')).first().waitFor()
  const entry = (await call('library.list')).items.find((r) => r.name === libraryName)
  libraryId = entry.id
  // The secondary library provides a real published page for negative checks.
  const { id: other } = await call('library.create', { name: '独立测试库' })
  const { id } = await call('draft.create', { libraryId: other, title: 'OutsideScope', body: foreignText })
  const { pageId } = await call('draft.decide', {
    libraryId: other,
    id,
    state: 'approved',
    expectedRevision: 1,
  })
  await openConnections()
  return { libraryId: other, id: pageId }
}
const connectionButton = (name) => button('查看 ' + name + ' 的接入配置')
async function createConnection(access, name = accessNames[access], sourceName) {
  const manage = access === 'manage'
  await click('新建连接，默认只读，可选管理知识')
  await fill('连接名称', name)
  const radio = (name) => page.getByRole('radio', { name, exact: true })
  await radio('只读').and(page.locator('[aria-checked="true"],input:checked')).waitFor()
  if (manage) await radio('管理知识').click()
  if (sourceName) {
    await click('选择可读取的整个知识源')
    await click(sourceName)
    await page.getByText('当前包含 1 份可用资料').waitFor()
    const deep = page.getByRole('checkbox', { name: '允许按页、章节连续阅读' })
    assert.equal(await deep.isChecked(), false)
    if (!manage) await deep.check()
  }
  await click(manage ? '创建管理连接' : '创建')
  await connectionButton(name).click()
  await connectionButton(name).getByText('长期有效', { exact: true }).waitFor()
  const list = await call('connection.list', { libraryId })
  const stored = list.items.find((row) => row.name === name)
  assert.equal(stored.access, access)
  assert.equal(stored.expires, null)
  assert.equal(stored.status, 'active')
  assert.ok(realpathSync(stored.file).startsWith(root + sep))
  assert.ok(realpathSync(list.bin).startsWith(realpathSync(fixture.profile) + sep))
  const serverName =
    (manage ? 'knowledge_manage_' : 'knowledge_') + stored.id.replaceAll('-', '').slice(0, 12)
  assert.ok(!serviceNames.has(serverName))
  serviceNames.add(serverName)
  if (!sourceName) assert.equal(stored.raw, undefined)
  else {
    assert.equal(stored.sources[0].name, sourceName)
    assert.equal(!!stored.raw.deep, !manage)
  }
  await click('测试连接')
  await page.getByText(/宿主可达 · 尚未收到客户端调用/).waitFor()
  const config = page.locator('.k-connection-code pre')
  await click('查看Claude Code配置')
  const server = JSON.parse(await config.innerText()).mcpServers[serverName]
  assert.equal(server.command, 'node')
  assert.deepEqual(server.args, [list.bin, 'mcp', '--connection', stored.file])
  await click('查看Codex配置')
  const toml = await config.innerText()
  assert.ok(toml.includes('[mcp_servers.' + serverName + ']'))
  assert.deepEqual(JSON.parse(toml.match(/^args\s*=\s*(\[.*\])$/m)[1]), server.args)
  // Start the configuration shown by the actual UI. Do not edit any agent's config.
  const client = new Client({ name: 'knowledge-test-' + access, version: '1.0.0' })
  clients.push(client)
  await client.connect(
    new StdioClientTransport({ ...server, cwd: fixture.cwd, env: fixture.env, stderr: 'ignore' }),
  )
  assert.equal(client.getServerVersion().version, version)
  const tools = (await client.listTools()).tools.map((tool) => tool.name).sort()
  const expected = ['knowledge_read', 'knowledge_search', 'knowledge_neighbors']
  if (manage) expected.push('knowledge_folders', 'knowledge_add', 'knowledge_propose')
  assert.deepEqual(tools, expected.sort())
  await client.callTool({ name: 'knowledge_search', arguments: { query: '未命中' } })
  await click('测试连接')
  await page.getByText(/宿主可达 · 客户端已调用/).waitFor()
  return { name, file: stored.file, client, server }
}
async function revoke(connection) {
  const item = connectionButton(connection.name)
  const row = page.locator('.k-connection').filter({ has: item })
  await button('立即撤销此连接', row).click()
  await item.waitFor({ state: 'detached' })
  const list = await call('connection.list', { libraryId })
  assert.ok(!list.items.some((r) => r.name === connection.name))
  assert.ok(!existsSync(connection.file))
}
const invoke = ({ client }, name, args) => client.callTool({ name: 'knowledge_' + name, arguments: args })
async function tool(connection, name, args) {
  const result = await invoke(connection, name, args)
  assert.ok(
    !result.isError && result.structuredContent,
    name + ' was rejected · ' + (result.content?.[0]?.text || '').slice(0, 180),
  )
  assert.equal(result.structuredContent.library.id, libraryId)
  assert.ok(!JSON.stringify(result).includes(foreignText))
  return result.structuredContent
}
async function denied(connection, name, args) {
  try {
    const result = await invoke(connection, name, args)
    assert.ok(result.isError && !result.structuredContent, name + ' should have been refused')
    assert.ok(!JSON.stringify(result).includes(foreignText))
  } catch (error) {
    // An absent tool can yield a protocol error. Never accept a transport failure.
    if (!(
      error instanceof McpError && [ErrorCode.MethodNotFound, ErrorCode.InvalidParams].includes(error.code)
    ))
      throw error
  }
}
async function scenario() {
  const other = await createLibraries()
  const { id: folderId } = await call('folder.save', { libraryId, name: '合成运营' })
  const outside = await call('folder.save', { libraryId: other.libraryId, name: '其他库目录' })
  const reader = await createConnection('read')
  const codexReader = await createConnection('read', 'Codex 只读')
  const writer = await createConnection('manage')
  const { folders } = await tool(writer, 'folders', {})
  assert.deepEqual(
    folders.map((f) => f.id),
    [folderId],
  )
  const input = {
    title,
    body,
    folderId,
    tags: ['合成验收', '交通'],
    requestId: randomUUID(),
    source: { title: '合成时刻表', text: '合成线路时刻表，工作日适用。', quote: '合成线路时刻表' },
  }
  await denied(reader, 'add', input)
  await denied(codexReader, 'add', input)
  await denied(writer, 'add', { ...input, requestId: randomUUID(), folderId: outside.id })
  await denied(writer, 'add', {
    ...input,
    requestId: randomUUID(),
    links: [{ target: other.id, type: '参见' }],
  })
  // Finish loading the empty list before writing. No navigation, reload or
  // second write may trigger a refresh while we wait for the new row.
  await click('查看知识主题')
  const list = page.locator('.dsk-root .k-list:visible')
  await list.locator('.k-empty').first().waitFor()
  const publishedRow = button('打开「' + title + '」', list)
  assert.equal(await publishedRow.count(), 0)
  const added = await tool(writer, 'add', input)
  assert.equal(added.state, 'published')
  await publishedRow.waitFor({ state: 'visible', timeout: 15000 })
  console.log('The open knowledge list showed the MCP publication without reloading')
  const { pageId } = added
  assert.equal((await tool(writer, 'add', input)).pageId, pageId)
  const hostItem = () => call('item.get', { libraryId, id: pageId })
  const item = await hostItem()
  assert.equal(item.status, 'available')
  assert.equal(item.kind, 'page')
  assert.equal(item.text, body)
  assert.equal(item.version, added.version)
  assert.equal(item.folderId, folderId)
  assert.equal(item.refs[0].quote, input.source.quote)
  assert.deepEqual(item.tags.map((t) => t.label).sort(), input.tags.slice().sort())
  const found = await tool(reader, 'search', { query: title })
  assert.deepEqual(
    found.results.map((r) => r.pageId),
    [pageId],
  )
  assert.equal((await tool(codexReader, 'read', { pageId })).page.text, body)
  await denied(codexReader, 'read', { pageId: item.refs[0].doc })
  await denied(reader, 'read', { pageId: item.refs[0].doc })
  await denied(writer, 'read', { pageId: item.refs[0].doc })
  const read = async () => (await tool(reader, 'read', { pageId })).page
  assert.equal((await read()).text, body)
  assert.equal((await call('library.info', { libraryId })).pages, 1)
  console.log('UI permissions, SDK tool lists, direct publish, idempotency and existing reader passed')
  const proposal = { pageId, baseVersion: item.version, body: revision, requestId: randomUUID() }
  for (const client of [reader, codexReader, writer]) {
    await denied(client, 'read', { pageId: other.id })
    await denied(client, 'neighbors', { pageId: other.id })
    assert.equal((await tool(client, 'search', { query: 'FORBIDDEN719' })).results.length, 0)
  }
  await denied(writer, 'propose', { ...proposal, pageId: other.id, requestId: randomUUID() })
  await denied(reader, 'propose', proposal)
  const proposed = await tool(writer, 'propose', proposal)
  assert.equal(proposed.state, 'pending')
  const pending = (await call('draft.list', { libraryId })).items
  assert.equal(pending.length, 1)
  assert.equal(pending[0].id, proposed.draftId)
  assert.equal(pending[0].page, pageId)
  assert.equal(pending[0].state, 'pending')
  assert.equal((await hostItem()).text, body)
  assert.equal((await read()).text, body)
  assert.equal((await tool(reader, 'search', { query: 'PROPOSAL842' })).results.length, 0)
  assert.equal((await call('library.info', { libraryId: other.libraryId })).drafts, 0)
  for (const op of ['approve', 'delete', 'grant', 'configure']) await denied(writer, op, { pageId })
  await button('查看审核').or(button('查看待处理')).first().click()
  await click('打开「' + title + '」')
  await click('核对引用和修改内容')
  await click('采纳并发布到知识库')
  const updated = await until(async () => {
    const row = await hostItem()
    if (row.version > added.version) return row
  }, 'owner approval')
  assert.equal(updated.text, revision)
  assert.notEqual(updated.revision, item.revision)
  const latest = await read()
  assert.equal(latest.text, revision)
  assert.equal(latest.version, updated.version)
  assert.equal((await call('item.get', { libraryId, id: pageId, revision: item.revision })).text, body)
  await denied(writer, 'propose', { ...proposal, requestId: randomUUID() })
  assert.equal((await call('draft.list', { libraryId })).items.length, 0)
  assert.equal((await call('item.get', other)).text, foreignText)
  console.log('Cross-library rejection, pending draft, owner approval and stale-base rejection passed')
  await openConnections()
  const a = await source(call, fixture, libraryId, '团队一', {
    '范围甲.md': '# 手册\nORCHID734 · 仅限来源一\n# 开通\nBLOSSOM745\n# 回收\n撤销标记',
  })
  const b = await source(call, fixture, libraryId, '团队二', { '范围乙.txt': 'CLOVER215 · 仅限来源二' })
  const scopedRead = await createConnection('read', '读团队一', '团队一')
  const scopedManage = await createConnection('manage', '管理团队二', '团队二')
  for (const [client, allowed] of [
    [reader, null],
    [codexReader, null],
    [writer, null],
    [scopedRead, 'ORCHID734'],
    [scopedManage, 'CLOVER215'],
  ]) {
    for (const query of ['ORCHID734', 'CLOVER215']) {
      const reply = await tool(client, 'search', { query })
      assert.equal(reply.total, allowed === query ? 1 : 0)
      if (allowed !== query) {
        assert.doesNotMatch(JSON.stringify(reply), /范围甲|范围乙|ORCHID734|CLOVER215/)
        continue
      }
      const hit = reply.results[0]
      assert.equal(hit.kind, 'doc')
      assert.equal(hit.docId, query === 'ORCHID734' ? a.docs[0].id : b.docs[0].id)
      const excerpt = (await tool(client, 'read', { pageId: hit.pageId })).page
      assert.equal(excerpt.text, hit.quote)
      assert.ok(excerpt.text.includes(query))
      assert.equal(hit.deepRead, client === scopedRead)
      const expand = { pageId: hit.pageId, chapter: '开通' }
      if (client === scopedRead) {
        assert(!hit.quote.includes('BLOSSOM745'))
        const section = await tool(client, 'read', expand)
        assert.equal(section.page.text, '# 开通\nBLOSSOM745')
        assert.equal(section.sources[0].location, '第 3–4 行')
        await denied(scopedManage, 'read', expand)
        const extra = execFileSync(
          process.execPath,
          [
            client.server.args[0],
            'read',
            hit.pageId,
            '--chapter',
            '开通',
            '--json',
            '--connection',
            client.file,
          ],
          { cwd: fixture.cwd, env: fixture.env, encoding: 'utf8' },
        )
        assert.equal(JSON.parse(extra).page.text, section.page.text)
        console.log('Verified explicit chapter grant, citation and cross-client denial via MCP and CLI')
      } else await denied(client, 'read', { pageId: hit.pageId, context: 0 })
      await denied(reader, 'read', { pageId: hit.pageId })
      await denied(client, 'read', { pageId: hit.docId })
      await denied(client, 'neighbors', { pageId: hit.pageId })
      const printed = execFileSync(
        process.execPath,
        [client.server.args[0], 'search', query, '--connection', client.file],
        { cwd: fixture.cwd, env: fixture.env, encoding: 'utf8' },
      )
      assert.ok(printed.includes(query))
      assert(!printed.includes(root))
    }
  }
  await denied(scopedRead, 'add', input)
  const addedFromScope = await tool(scopedManage, 'add', { title: '范围内新增', body: '管理端新增内容' })
  assert.equal((await tool(reader, 'read', { pageId: addedFromScope.pageId })).page.text, '管理端新增内容')
  await revoke(scopedManage)
  await denied(scopedManage, 'search', { query: 'CLOVER215' })
  await denied(scopedManage, 'read', { pageId })
  await denied(scopedManage, 'add', { title: '拒绝', body: '拒绝' })
  const restarted = new Client({ name: 'restart-denied', version: '1.0.0' })
  await assert.rejects(
    restarted.connect(
      new StdioClientTransport({
        ...scopedManage.server,
        cwd: fixture.cwd,
        env: fixture.env,
        stderr: 'ignore',
      }),
    ),
  )
  await restarted.close()
  await revoke(scopedRead)
  await revoke(codexReader)
  console.log(
    '27–30 · unique client configs, independent raw grants, CLI, read tickets and live revocation passed',
  )
  await revoke(writer)
  await denied(writer, 'read', { pageId })
  await denied(writer, 'add', { ...input, requestId: randomUUID() })
  assert.equal((await read()).text, revision)
  await revoke(reader)
  await denied(reader, 'read', { pageId })
  assert.equal((await call('connection.list', { libraryId })).items.length, 0)
  assert.equal((await call('library.info', { libraryId })).pages, 2)
  assert.deepEqual(pageErrors, [])
  console.log('Both live MCP sessions refused after UI revocation')
}
try {
  await boot()
  await scenario()
} catch (error) {
  const safe = (value) =>
    String(value)
      .replace(/\?token=\S+/g, '?token=…')
      .slice(-1300)
  console.error(safe(error.stack), safe(logs), pageErrors)
  if (process.env.DSH_TEST_DEBUG && page && !page.isClosed())
    console.error(safe(await page.locator('body').innerText()))
  process.exitCode = 1
} finally {
  try {
    await stop()
  } finally {
    provider.close()
    provider.closeAllConnections()
    if (!process.env.DSH_TEST_KEEP) rmSync(root, { recursive: true, force: true })
  }
}
