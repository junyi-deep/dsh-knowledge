// node scripts/test-live-bridge.mjs /path/to/dsh-knowledge.tgz /path/to/dsh-agent-bridge.tgz
// The original DSH, ACP bridge and Claude Code drive a synthetic session. Only
// model replies are scripted. Never write a persistent MCP configuration.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { appendFileSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium } from 'playwright'
import { isolated } from './dsh-isolated.mjs'
import { respond } from './dsh-model.mjs'
import { overlay } from './dsh-probe.mjs'

const archives = [process.argv[2], process.argv[3]].map((path) => {
  assert(path?.endsWith('.tgz'), 'Provide the local Knowledge and Agent Bridge tarballs')
  return realpathSync(path)
})
const cli = realpathSync(process.env.CLAUDE_BIN || '/opt/homebrew/bin/claude')
const task = 'SyntheticOrbit 的交付代号是什么？'
const followup = '那它的编号呢？'
const unrelated = '请直接计算 23 加上 17 的结果。'
const skip = '不用查知识库，回复收到。'
const answer = 'SyntheticOrbit is ORBIT-417.'
const trace = []
let status,
  failure,
  complete = false

// Answer the discovery request using only this session's dynamic DSH MCP name.
// Never select a similarly named external server or an arbitrary Claude tool.
async function nextReply(body) {
  const names = body.tools?.map((t) => t.name) || []
  const messages = JSON.stringify(body.messages)
  if (!messages.includes(task) || !names.length) return { type: 'text', text: 'Synthetic reference' }
  if (messages.includes(skip)) return { type: 'text', text: 'No lookup requested.' }
  if (messages.includes(unrelated)) {
    assert(JSON.stringify(body).includes('Do not search for this turn.'), 'Changed guidance missing')
    return { type: 'text', text: 'Arithmetic result 40.' }
  }
  if (messages.includes(followup)) return { type: 'text', text: 'Follow-up recorded.' }
  const wire = /mcp__dshteam_[a-z0-9]+__knowledge_search/
  const search = names.find((n) => wire.test(n)) || messages.match(wire)?.[0]
  assert(search, 'Missing knowledge_search in Bridge directory')
  const before = await status()
  assert.equal(before.preflight.state, 'matched', JSON.stringify(before.preflight))
  assert.equal(before.preflight.hits, 1)
  assert.equal(before.localHits.length, 1)
  assert.equal(before.localHits[0].quote, answer)
  assert(
    JSON.stringify(body).includes('For the current question, use knowledge_search before answering'),
    'Dynamic guidance did not reach the model',
  )
  if (!messages.includes('toolu_hit')) {
    assert(!JSON.stringify(body).includes('ORBIT-417'), 'Preflight sent a private quote')
    assert(!JSON.stringify(body).includes('Synthetic source'), 'Preflight sent a private title')
    assert.deepEqual(before.hits, [])
  }
  assert.doesNotMatch(JSON.stringify(body), /__knowledge_propose|PRIVATE-743/)
  if (!names.includes(search)) {
    assert(names.includes('ToolSearch') && !messages.includes('toolu_select'))
    trace.push('ToolSearch')
    return { type: 'tool_use', name: 'ToolSearch', id: 'toolu_select', input: { query: 'select:' + search } }
  }
  const action = (step, input) => {
    trace.push(step)
    return { type: 'tool_use', name: search, id: 'toolu_' + step, input }
  }
  const result = await status()
  if (!messages.includes('toolu_empty')) return action('empty', { query: 'MissingQuasar' })
  if (!messages.includes('toolu_denied')) {
    assert.equal(result.lastSearch.state, 'success')
    assert.equal(result.lastSearch.hits, 0)
    return action('denied', { query: 'SyntheticOrbit', libraryId: 'not-granted' })
  }
  if (!messages.includes('toolu_hit')) {
    assert.equal(result.lastSearch.state, 'failed')
    return action('hit', { query: 'SyntheticOrbit' })
  }
  assert(messages.includes('ORBIT-417'), 'Claude Code did not receive the cited excerpt')
  complete = true
  return { type: 'text', text: answer }
}
const endpoint = createServer(async (req, res) => {
  if (
    req.method !== 'POST' ||
    req.headers.origin ||
    !req.url.startsWith('/v1/messages') ||
    req.headers['x-api-key'] !== 'local-fixture'
  )
    return res.writeHead(404).end()
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = JSON.parse(Buffer.concat(chunks).toString())
  try {
    respond(res, body, await nextReply(body))
  } catch (error) {
    failure = error
    respond(res, body, { type: 'text', text: 'Fixture stopped' })
  }
})
async function listen(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server.address().port
}
async function until(check, label) {
  for (let i = 0; i < 200; i++) {
    if (failure) throw failure
    const value = await check()
    if (value) return value
    await wait(100)
  }
  throw new Error(label)
}

let fixture, host, browser
try {
  const local = 'http://127.0.0.1:' + (await listen(endpoint))
  process.env.DSH_TEST_BASE_URL = local
  fixture = isolated()
  for (const file of archives) fixture.run(['plugin', '--profile', 'web', 'add', file], { timeout: 180000 })
  const { root, env } = fixture
  const dir = join(env.HOME, '.claude')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const bin = join(root, 'bin', 'claude')
  // Give the CLI an explicit loopback route even if ACP filters environment variables.
  const route = {
    HOME: env.HOME,
    CLAUDE_CONFIG_DIR: dir,
    ANTHROPIC_API_KEY: 'local-fixture',
    ANTHROPIC_BASE_URL: local,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
    DISABLE_TELEMETRY: '1',
    MAX_RETRIES: '0',
  }
  const quoted = (value) => "'" + value.replaceAll("'", "'\\''") + "'"
  const exports = Object.entries(route)
    .map(([k, v]) => 'export ' + k + '=' + quoted(v))
    .join('\n')
  writeFileSync(bin, '#!/bin/sh\n' + exports + '\nexec ' + quoted(cli) + ' "$@"\n', {
    mode: 0o700,
    flag: 'wx',
  })
  Object.assign(env, route, {
    PATH: join(root, 'bin') + ':/usr/bin:/bin:/usr/sbin:/sbin',
    CLAUDE_CODE_EXECUTABLE: bin,
  })
  const patch = overlay(fixture, { browserOnly: true })
  appendFileSync(patch, '- id: agent-default-model\n  config:\n    provider: acp-claude\n    model: sonnet\n')
  const probe = createServer()
  const port = await listen(probe)
  probe.close()
  host = fixture.start(['--profile', 'web', '--patch', patch, '--no-open', '--port', String(port)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let diagnostics = ''
  for (const stream of [host.stdout, host.stderr]) stream.on('data', (d) => (diagnostics += String(d)))
  const url = await until(
    () => diagnostics.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+/)?.[0],
    'DSH startup timed out',
  )
  assert.equal(new URL(url).port, String(port))
  browser = await chromium.launch()
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1400, height: 960 } })
  await page.goto(url)
  await page.waitForFunction(() => typeof globalThis.testKnowledge === 'function')
  const call = async (op, input = {}) => {
    const r = await page.evaluate(([op, input]) => globalThis.testKnowledge(op, input), [op, input])
    assert(r.ok, op + ' ' + r.error)
    return r.data
  }
  const notice = page
    .getByRole('dialog')
    .filter({ hasText: 'Preview Notice' })
    .getByRole('button', { name: 'Continue' })
  await notice.waitFor({ timeout: 4000 }).catch(() => {})
  if (await notice.isVisible()) await notice.click()
  const sessionId = await until(async () => {
    const id = (await call('session.list')).items[0]?.id
    if (id && (await call('grant.session', { sessionId: id })).backend.provider === 'acp-claude') return id
  }, 'Missing active session')
  status = () => call('grant.session', { sessionId })
  const { id: libraryId } = await call('library.create', { name: 'Bridge fixture' })
  const { id: docId } = await call('doc.add', { libraryId, title: 'Synthetic source', text: answer })
  await call('doc.add', { libraryId, title: 'Private source', text: 'SyntheticOrbit PRIVATE-743' })
  const grant = { libraryId, sessionId, access: 'off' }
  await call('grant.set', { ...grant, raw: { docIds: [docId] }, expectedRevision: 0 })
  const before = await status()
  assert.deepEqual(before.backend, { kind: 'bridge', provider: 'acp-claude' })
  assert.deepEqual(before.tools, ['knowledge_search', 'knowledge_read', 'knowledge_neighbors'])
  assert.deepEqual(before.lastSearch, { state: 'never' })
  assert.equal(before.mode, 'smart')
  assert.equal(before.preflight.state, 'idle')
  const button = (name) => page.getByRole('button', { name, exact: typeof name === 'string' }).first()
  await button('为当前会话添加资料').click()
  for (const [label, mode] of [
    ['优先', 'priority'],
    ['按需', 'manual'],
    ['智能', 'smart'],
  ]) {
    const option = button(new RegExp('^' + label + '检索'))
    await option.click()
    await until(
      async () => (await option.getAttribute('aria-pressed')) === 'true' && (await status()).mode === mode,
      'Waiting for retrieval preference',
    )
  }
  await button('关闭窗口').click()
  await page.locator('[data-composer-input=true]').fill(task)
  await page.getByRole('button', { name: 'Send message' }).click()
  // Loopback has no Claude server-side auto-approval service. Approve only the
  // exact synthetic search once, leaving the profile's permission mode alone.
  const onceButton = page.getByRole('button', { name: 'Allow once', exact: true })
  await until(async () => {
    if (await onceButton.isVisible()) {
      const text = await page.locator('body').innerText()
      assert.match(
        text,
        /Waiting for approval\s+knowledge_search Input: \{ "query": "(MissingQuasar|SyntheticOrbit)"(?:, "libraryId": "not-granted")? \} Allow once:/,
      )
      await onceButton.click()
    }
    return complete
  }, 'Missing Claude Code tool round trip')
  await page.getByText(answer, { exact: true }).first().waitFor({ timeout: 10000 })
  const after = await status()
  assert.equal(after.hits[0].id, docId)
  assert.equal(after.hits[0].quote, answer)
  assert(Number.isSafeInteger(after.lastSearch.at))
  assert.deepEqual(after.lastSearch, { state: 'success', hits: 1, at: after.lastSearch.at })
  await button(/将本轮问答和出处保存/).waitFor({ timeout: 10000 })
  await button(/将本轮问答和出处保存/).click()
  await page.getByRole('textbox', { name: '问答正文' }).waitFor({ timeout: 8000 })
  assert.equal(await page.getByRole('textbox', { name: '问答正文' }).inputValue(), answer)
  await button('将问答保存到待处理，不直接发布').click()
  await page.getByText(/已存入「Bridge fixture/).waitFor({ timeout: 8000 })
  const saved = (await call('draft.list', { libraryId })).items[0]
  const captured = await call('draft.get', { libraryId, id: saved.id })
  assert.equal(captured.state, 'pending')
  assert.equal(captured.origin, '会话问答')
  assert.equal(captured.refs[0].doc, docId)
  assert.equal(captured.refs[0].quote, answer)
  assert.equal((await call('library.info', { libraryId })).pages, 0)
  await button('关闭窗口').click()
  console.log('Verified owner-triggered answer capture, original citation and no direct publication')
  const ask = async (text, reply) => {
    await page.locator('[data-composer-input=true]').fill(text)
    await page.getByRole('button', { name: 'Send message' }).click()
    await until(
      async () => page.getByText(reply, { exact: true }).first().isVisible(),
      'Missing response for ' + text,
    )
    const result = await status()
    assert.deepEqual(result.hits, [])
    assert.deepEqual(result.lastSearch, { state: 'never' })
    return result
  }
  const again = await ask(followup, 'Follow-up recorded.')
  assert.equal(again.preflight.state, 'matched')
  assert.equal(again.localHits.length, 1)
  await page
    .getByRole('button', { name: /查看本机匹配「Synthetic source」/ })
    .first()
    .waitFor({ timeout: 10000 })
  const other = await ask(unrelated, 'Arithmetic result 40.')
  assert.equal(other.preflight.state, 'skipped')
  assert.deepEqual(other.localHits, [])
  const optedOut = await ask(skip, 'No lookup requested.')
  assert.equal(optedOut.preflight.state, 'skipped')
  assert.deepEqual(optedOut.localHits, [])
  await call('grant.set', { ...grant, expectedRevision: 1 })
  const revoked = await status()
  assert.deepEqual(revoked.tools, [])
  assert.deepEqual(revoked.hits, [])
  assert.deepEqual(revoked.localHits, [])
  assert.equal(revoked.preflight.state, 'idle')
  assert.deepEqual(revoked.lastSearch, { state: 'never' })
  console.log(
    'DSH + Agent Bridge + Claude Code (loopback)',
    before.backend,
    trace,
    after.lastSearch,
    [after, again, other, optedOut].map((result) => result.preflight.state),
    'revoked',
  )
} finally {
  await browser?.close()
  if (host && host.exitCode === null && host.signalCode === null) {
    const exit = once(host, 'exit')
    host.kill('SIGTERM')
    const timer = setTimeout(() => host.kill('SIGKILL'), 12000)
    await exit.finally(() => clearTimeout(timer))
  }
  endpoint.close()
  endpoint.closeAllConnections()
  if (fixture) rmSync(fixture.root, { recursive: true, force: true })
}
