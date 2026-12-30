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
import { assertBridgeOnly, setBridgeSource } from './bridge-fixture.mjs'
import { respond } from './dsh-model.mjs'
import { overlay } from './dsh-probe.mjs'
import { source } from './scoped-fixture.mjs'

const archives = [process.argv[2], process.argv[3]].map((path) => {
  assert(path?.endsWith('.tgz'), 'Provide the local Knowledge and Agent Bridge tarballs')
  return realpathSync(path)
})
const cli = realpathSync(process.env.CLAUDE_BIN || '/opt/homebrew/bin/claude')
const task = 'SyntheticOrbit 的交付代号是什么？请同时检查手册第 2 页与第 3 章最后一页，列出这两个位置的编号。'
const followup = '那它的编号呢？'
const unrelated = '请直接计算 23 加上 17 的结果。'
const skip = '不用查知识库，回复收到。'
const answer = 'SyntheticOrbit is ORBIT-417.'
const pageMarker = 'PAGETWO-926'
const firstMarker = 'STARTSECTION-325'
const lastMarker = 'ENDSECTION-613'
const nextChapter = 'SEPARATE-445'
const finalReply = answer + ' ' + pageMarker + ' ' + lastMarker
const trace = []
let ref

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
  for (const name of names.filter((name) => /(?:^|__)knowledge_/.test(name))) {
    assert.match(name, /^mcp__dshteam_[a-z0-9]+__knowledge_(search|read)$/)
  }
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
  assert.doesNotMatch(JSON.stringify(body), /__knowledge_(?:add|propose|neighbors)|PRIVATE-743/)
  if (!names.includes(search)) {
    assert(names.includes('ToolSearch') && !messages.includes('toolu_select'))
    trace.push('ToolSearch')
    return { type: 'tool_use', name: 'ToolSearch', id: 'toolu_select', input: { query: 'select:' + search } }
  }
  const action = (step, input, name = search) => {
    trace.push(step)
    return { type: 'tool_use', name, id: 'toolu_' + step, input }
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

  assert(!messages.includes(nextChapter), 'Read crossed the next chapter boundary')
  if (!ref) {
    const { ticket, libraryId } = result.hits[0]
    assert(
      messages.includes(ticket) && messages.includes(libraryId),
      'Search ticket missing from tool result',
    )
    ref = { libraryId, pageId: ticket }
  }
  const read = search.replace(/_search$/, '_read')
  if (!names.includes(read)) {
    assert(names.includes('ToolSearch') && !messages.includes('toolu_selectRead'))
    return action('selectRead', { query: 'select:' + read }, 'ToolSearch')
  }
  if (!messages.includes('toolu_crossRead'))
    return action('crossRead', { ...ref, libraryId: 'not-granted', page: 2 }, read)
  if (!messages.includes('toolu_page')) {
    assert(!messages.includes(pageMarker), 'Unauthorized page reached model')
    assert.equal(result.hits.length, 1)
    return action('page', { ...ref, page: 2 }, read)
  }
  assert(messages.includes(pageMarker), 'No second page from knowledge_read')
  if (!messages.includes('toolu_chapter')) {
    assert(!messages.includes(firstMarker) && !messages.includes(lastMarker))
    return action('chapter', { ...ref, chapter: 'Chapter 3' }, read)
  }
  assert(messages.includes(firstMarker), 'No chapter start from knowledge_read')
  if (!messages.includes('toolu_continue')) {
    assert(!messages.includes(lastMarker), 'Expected a paginated response')
    const cursor = messages
      .replaceAll(String.fromCharCode(92), '')
      .match(/"nextCursor"\s*:\s*"([a-f0-9-]{36})"/)?.[1]
    assert(cursor, 'No continuation token in tool result')
    return action('continue', { ...ref, cursor }, read)
  }
  assert(messages.includes(lastMarker), 'Continuation did not reach chapter end')
  complete = true
  return { type: 'text', text: finalReply }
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
  for (let i = 0; i < 500; i++) {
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
  fixture.run(['plugin', '--profile', 'web', 'add', ...archives], { timeout: 240000 })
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

  const book = await browser.newPage()
  const pages = [
    answer,
    pageMarker,
    'Chapter 3',
    firstMarker,
    ...Array.from({ length: 15 }, (_, i) => 'Safety checklist part ' + (i + 1)),
    lastMarker,
    'Chapter 4',
    nextChapter,
  ]
  await book.setContent(
    '<style>div{break-after:page}</style>' + pages.map((t) => '<div>' + t + '</div>').join(''),
  )
  const manual = await source(call, fixture, libraryId, 'Synthetic procedures', {
    'Synthetic source.pdf': await book.pdf(),
  })
  await book.close()
  const docId = manual.docs[0].id
  const document = await call('item.get', { libraryId, id: docId })
  assert.equal(document.segments.length, pages.length)
  await call('doc.add', { libraryId, title: 'Private source', text: 'SyntheticOrbit PRIVATE-743' })
  await assertBridgeOnly(fixture, call, libraryId)
  assert.deepEqual((await status()).tools, [], 'Unapproved session already exposes Knowledge tools')
  await setBridgeSource(page, 'Synthetic procedures')
  const grant = await call('grant.get', { libraryId, sessionId })
  assert(!grant.raw.all)
  assert.deepEqual(grant.raw.sourceIds, [manual.sourceId])
  const before = await status()
  assert.deepEqual(before.backend, { kind: 'bridge', provider: 'acp-claude' })
  assert.deepEqual(before.tools, ['knowledge_search', 'knowledge_read'])
  assert.deepEqual(before.lastSearch, { state: 'never' })
  assert.equal(before.mode, 'smart')
  assert.equal(before.preflight.state, 'idle')
  const button = (name) => page.getByRole('button', { name, exact: typeof name === 'string' }).first()
  assert.equal(await button('配置当前会话的知识库').count(), 1)
  await page.locator('[data-composer-input=true]').fill(task)
  await page.getByRole('button', { name: 'Send message' }).click()
  // Loopback has no Claude server-side auto-approval service. Approve only the
  // synthetic knowledge calls, leaving the profile's permission mode alone.
  const onceButton = page.getByRole('button', { name: 'Allow once', exact: true })
  await until(async () => {
    if (await onceButton.isVisible()) {
      const text = await page.locator('body').innerText()

      const check = text.match(
        /Waiting for approval\s+knowledge_(search|read) Input: (\{[^{}]*\}) Allow once:/,
      )
      assert(check, 'Unexpected tool approval: ' + text.slice(-240))
      const request = JSON.parse(check[2])
      if (check[1] === 'search') {
        assert(['SyntheticOrbit', 'MissingQuasar'].includes(request.query))
        assert(!request.libraryId || request.libraryId === 'not-granted')
      } else {
        assert.equal(request.pageId, ref.pageId)
        assert([ref.libraryId, 'not-granted'].includes(request.libraryId))
      }
      await onceButton.click()
    }
    return complete
  }, 'Missing Claude Code tool round trip')
  await page.getByText(finalReply, { exact: true }).first().waitFor({ timeout: 10000 })
  const after = await status()
  assert.equal(after.hits[0].id, docId)
  assert(after.hits.some((h) => h.quote.includes(lastMarker)))
  assert(after.hits.every((h) => h.id === docId))

  assert(Number.isSafeInteger(after.lastSearch.at))
  assert.deepEqual(after.lastSearch, { state: 'success', hits: 1, at: after.lastSearch.at })
  const citation = await call('grant.citation', { libraryId, sessionId, ticket: ref.pageId })
  assert.equal(citation.quote, answer)
  assert.equal(citation.id, docId)
  console.log(
    'Verified discovery, single composer control, PDF p.2, chapter and cursor, rejection of out-of-scope read',
  )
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
  const other = await ask(unrelated, 'Arithmetic result 40.')
  assert.equal(other.preflight.state, 'skipped')
  assert.deepEqual(other.localHits, [])
  const optedOut = await ask(skip, 'No lookup requested.')
  assert.equal(optedOut.preflight.state, 'skipped')
  assert.deepEqual(optedOut.localHits, [])
  await setBridgeSource(page)
  await assertBridgeOnly(fixture, call, libraryId)
  console.log(
    'Verified transient Bridge tools without an independent Knowledge connection or persistent Claude MCP server',
  )
  const revoked = await status()
  await assert.rejects(call('grant.citation', { libraryId, sessionId, ticket: ref.pageId }))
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
