// npm pack --ignore-scripts --pack-destination /tmp
// node scripts/test-live-dsh.mjs /tmp/dsh-knowledge.tgz
// Optional live inference: DSH_TEST_GENERATOR="$PWD/scripts/dsh-generator.mjs"
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync, rmSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium } from 'playwright'
import { isolated } from './dsh-isolated.mjs'
import { overlay } from './dsh-probe.mjs'
import { modelServer } from './dsh-model.mjs'
import { documents } from './session-documents.mjs'

const title = 'SyntheticOrbit'
const question = 'SyntheticOrbit 的演练口令是什么？'
const evidence = 'SyntheticOrbit 的演练口令是 ORBIT-417。'
const live = !!process.env.DSH_TEST_GENERATOR
const observed = []
const model = modelServer({ observe: (input, block) => observed.push({ input, block }) })
const pending = Promise.withResolvers()
const release = Promise.withResolvers()
// A one-document XERJ protocol fixture, only for an in-flight revocation barrier.
// Search quality and the real engine are tested separately in test-xerj.mjs.
const barrier = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  const p = url.pathname
  let response
  if (p === '/_nodes') response = { nodes: { x: { build_hash: 'xerj', jvm: { vm_version: 'fixture' } } } }
  else if (req.method === 'PUT') response = { acknowledged: true }
  else if (p === '/v1/embedding/identity')
    response = { data: { scope: { index: url.searchParams.get('index') }, backend: 'neural' } }
  else if (p.endsWith('/_count')) response = { count: 0 }
  else if (p.endsWith('/_search')) {
    pending.resolve()
    await release.promise
    response = { hits: { hits: [] } }
  } else return res.writeHead(404).end()
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(response))
})

async function listen(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server.address().port
}
async function until(fn, message, timeout = 18000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const result = await fn()
    if (result) return result
    await wait(100)
  }
  throw new Error(message)
}
let fixture, host, browser, page
let diagnostics = ''
const events = []
async function boot(withProbe) {
  const free = createServer()
  const port = await listen(free)
  free.close()
  diagnostics = ''
  const args = ['--profile', 'web']
  if (withProbe) args.push('--patch', overlay(fixture))
  args.push('--no-open', '--port', String(port))
  host = fixture.start(args, { stdio: ['ignore', 'pipe', 'pipe'] })
  const record = (data) => {
    diagnostics += data.toString()
  }
  host.stdout.on('data', record)
  host.stderr.on('data', record)
  const url = await until(() => {
    if (host.exitCode !== null) throw new Error('DSH failed to start')
    return diagnostics.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+/)?.[0]
  }, 'Waiting for isolated DSH')
  assert.equal(new URL(url).port, String(port))
  page = await browser.newPage({ viewport: { width: 1450, height: 900 }, locale: 'en-US' })
  page.setDefaultTimeout(20000)
  page.on('pageerror', (e) => events.push(e.message.slice(0, 170)))
  await page.goto(url)
  const entry = page.getByRole('button', { name: '知识库', exact: true })
  await entry.waitFor()
  const notice = page
    .getByRole('dialog')
    .filter({ hasText: 'Preview Notice' })
    .getByRole('button', { name: 'Continue' })
  await until(
    async () => (await notice.isVisible()) || (await page.locator('[data-composer-input=true]').isVisible()),
    'Waiting for DSH composer',
  )
  if (withProbe) await notice.waitFor({ timeout: 3500 }).catch(() => {})
  await notice.waitFor({ timeout: 3000 }).catch(() => {})
  if (await notice.isVisible()) {
    await notice.click()
    await notice.waitFor({ state: 'hidden' })
  }
  await page.addLocatorHandler(notice.and(page.locator('button:enabled')), async (button) => button.click())
  assert.equal(await entry.count(), 1)
  if (withProbe) await page.waitForFunction(() => typeof globalThis.testKnowledge === 'function')
  return entry
}
async function stop() {
  await page?.close().catch(() => {})
  if (host && host.exitCode === null && host.signalCode === null) {
    const exit = once(host, 'exit')
    host.kill('SIGTERM')
    const timeout = setTimeout(() => host.kill('SIGKILL'), 12000)
    try {
      await exit
    } finally {
      clearTimeout(timeout)
    }
  }
}
const request = (op, input = {}) => page.evaluate(([op, i]) => globalThis.testKnowledge(op, i), [op, input])
async function call(op, input) {
  const response = await request(op, input)
  assert.ok(response.ok, op + ' ' + response.error)
  return response.data
}
async function seed(name, text) {
  const { id: libraryId } = await call('library.create', { name })

  const { id: docId } = await call('doc.add', { libraryId, title, text })
  return { libraryId, docId }
}
function traces() {
  return diagnostics
    .split('\n')
    .filter((r) => r.startsWith('DSH_TEST '))
    .flatMap((line) => {
      try {
        return [JSON.parse(line.slice('DSH_TEST '.length))]
      } catch {
        return []
      }
    })
}
async function check(test) {
  return until(() => {
    const log = traces()
    const error = log.find((x) => typeof x.error === 'string')
    if (error) throw new Error(error.error)
    return log.find(test)
  }, 'Missing host test event')
}
function trigger(name) {
  writeFileSync(join(fixture.cwd, 'command'), name)
  return check((row) => row.action === name)
}
async function turn(allowed) {
  const count = observed.length
  const notice = page
    .getByRole('dialog')
    .filter({ hasText: 'Preview Notice' })
    .getByRole('button', { name: 'Continue' })
  if (await notice.isVisible()) await notice.click()
  const composer = page.locator('[data-composer-input=true]')
  const send = page.getByRole('button', { name: 'Send message' })
  // Session activation and draft restoration are separate in DSH 0.4.
  // Restore the synthetic question only if the new, empty draft replaced it.
  await until(async () => {
    const draft = await composer.evaluate((el) => el.value ?? el.innerText)
    if (!draft.trim()) await composer.fill(question)
    return (
      (await send.isEnabled()) && (await composer.evaluate((el) => el.value ?? el.innerText)) === question
    )
  }, 'Waiting for the active composer to accept the question')
  await send.click()
  const expected = allowed ? 'ORBIT-417' : live ? '无已授权知识库' : 'no knowledge access'
  await page
    .getByText(expected, { exact: false })
    .last()
    .waitFor({ timeout: live ? 240000 : 25000 })
  const requests = observed.slice(count).filter((e) => e.input.kind === 'agent')
  assert.ok(requests.length)
  assert.ok(requests.every((r) => r.input.prompt === question))
  assert.ok(!JSON.stringify(requests).includes('PRIVATE-743'))
  if (allowed) {
    assert.deepEqual(requests[0].input.tools.sort(), ['knowledge_read', 'knowledge_search'])
    assert.equal(requests[0].block.name, 'knowledge_search')
    assert.match(requests.at(-1).block.text, /ORBIT-417/)
    if (live) {
      assert.ok(requests.some((e) => e.block.name === 'knowledge_read'))
      assert.match(requests.at(-1).block.text, /\[1\]/)
    }
  } else {
    assert.ok(requests.every((r) => !r.input.tools.length && !r.input.results.length))
    assert.ok(!JSON.stringify(requests).includes('ORBIT-417'))
  }
  console.log(
    JSON.stringify({
      session: allowed ? 'A' : 'B',
      steps: requests.map((r) => r.block.name || 'answer'),
      answer: live ? requests.at(-1).block.text : expected,
    }),
  )
}

async function verify(indexURL) {
  const entry = await boot(true)
  assert.ok(existsSync(join(fixture.state, 'knowledge/web/catalog.sqlite')))
  await until(
    () => existsSync(join(fixture.cwd, 'deepseek-harness/default-workspace')),
    'Workspace failed isolation check',
  )
  for (const op of ['system.ready', 'system.close', 'knowledge_search', 'grant.check']) {
    assert.equal((await request(op)).code, 'FORBIDDEN')
  }
  const sessionId = await until(async () => (await call('session.list')).items[0]?.id, 'No primary session')
  const own = await seed('Synthetic office', evidence)
  const secondary = await seed('Synthetic private', 'PRIVATE-743')
  const other = { libraryId: secondary.libraryId, pageId: secondary.docId }
  writeFileSync(join(fixture.cwd, 'synthetic.json'), JSON.stringify({ own, other, sessionId }))
  const { libraryId, docId } = own
  await call('library.save', { libraryId, name: 'Synthetic office', expectedRevision: 1, model: true })
  const reply = await call('model.ask', { libraryId, docId, question })
  assert.equal(reply.mode, 'model')
  assert.equal(reply.evidence[0].id, docId)
  if (live) {
    assert.match(reply.answer, /ORBIT-417/)
    assert.match(reply.answer, /\[1\]/)
  }
  console.log('E06', reply.answer)
  const grant = (access, expectedRevision) =>
    call('grant.set', {
      libraryId,
      sessionId,
      raw: access === 'read' ? { all: true } : null,
      expectedRevision,
    })
  await grant('read', 0)
  await turn(true)
  const child = await check((x) => x.child)
  assert.equal(child.child, 'subagent')
  assert.deepEqual(child.visible, [])
  assert.equal(child.childDenied, true)
  assert.deepEqual(child.denied, ['knowledge_search', 'knowledge_read'])
  assert.equal(await page.getByRole('button', { name: '管理当前会话的知识库权限' }).count(), 0)
  const shortcut = page.getByRole('button', { name: '配置当前会话的知识库', exact: true })
  assert.equal(await shortcut.count(), 1)
  await page.keyboard.press('Tab')
  await shortcut.focus()
  const tip = page.getByRole('tooltip').filter({ hasText: '配置当前会话的知识库' })
  await tip.waitFor({ timeout: 2000 })
  await page.keyboard.press('Escape')
  await shortcut.hover()
  await tip.waitFor({ timeout: 2000 })
  await shortcut.click()

  const selected = page.getByRole('checkbox', { name: 'Synthetic office', exact: true })
  await selected.waitFor()
  assert.equal(await selected.isChecked(), true)
  await page.getByRole('checkbox', { name: 'Synthetic private', exact: true }).check()
  await page.getByRole('button', { name: '取消更改', exact: true }).click()
  assert.equal((await call('grant.get', { libraryId: other.libraryId, sessionId })).access, 'off')
  await page.getByRole('dialog').last().waitFor({ state: 'hidden', timeout: 4000 })
  await page.getByRole('button', { name: 'New session', exact: true }).first().click({ timeout: 4000 })
  await until(
    async () => ((await call('session.list', { limit: 1 })).items[0]?.id || sessionId) !== sessionId,
    'new session activation',
  )
  await page.locator('[data-composer-input=true]').waitFor()
  await turn(false)
  const first = await call('session.list', { limit: 1 })
  assert.ok(first.nextCursor)
  const next = await call('session.list', { limit: 1, cursor: first.nextCursor })
  assert.equal(next.items[0].id, sessionId)
  assert.notEqual(first.items[0].id, sessionId)

  assert.equal((await call('item.get', { libraryId, id: own.docId })).text, evidence)
  // A second, empty library delays retrieval while both grants are revoked.
  const { id: delayId } = await call('library.create', { name: 'Synthetic barrier' })
  const config = await call('index.config', {
    libraryId: delayId,
    url: indexURL,
    includeRaw: true,
    enabled: true,
    credentialRef: 'DEEPSEEK_API_KEY',
  })
  if (config.error) throw new Error(config.error)
  const slowGrant = (access, expectedRevision) =>
    call('grant.set', {
      libraryId: delayId,
      sessionId,
      raw: access === 'read' ? { all: true } : null,
      expectedRevision,
    })
  await slowGrant('read', 0)
  const race = trigger('search')
  let reached = false
  void pending.promise.then(() => {
    reached = true
  })
  await until(() => reached, 'Suspended search was not reached', 11000)
  await grant('off', 1)
  await slowGrant('off', 1)
  release.resolve()
  assert.ok((await race).revoked)
  const stale = await trigger('stale')
  assert.deepEqual(stale.visible, [])
  assert.ok(stale.refused)
  console.log('E07', JSON.stringify({ child, inFlightRevoked: true, stale: stale.refused }))
  await page.getByRole('button', { name: 'Plugins', exact: true }).click()
  // In 0.4 the switch lives on the selected package's detail page.
  if (fixture.version.startsWith('0.4.'))
    await page.getByText('dsh-knowledge', { exact: true }).first().click()
  const toggle = page.getByRole('switch', { name: /^Enable (?:dsh-knowledge|Knowledge|知识库)$/i })
  await toggle.click()
  await entry.waitFor({ state: 'detached' })
  await toggle.click()
  await entry.waitFor()
  assert.equal(await entry.count(), 1)
  // A sidebar row can mount before the gateway has acknowledged the new service.
  const libraries = await until(async () => {
    try {
      return (await call('library.list')).items
    } catch {
      return undefined
    }
  }, 'The Knowledge Remote did not return after enabling the plugin')
  assert.equal(libraries.length, 3)
  await entry.hover()
  await page.getByRole('tooltip').filter({ hasText: '打开知识库' }).first().waitFor({ timeout: 3000 })
  await stop()
  // Restart without the test overlay, using only the installed candidate.
  const actual = await boot(false)
  await actual.click()
  await page.locator('.dsk-root').getByText('Synthetic barrier', { exact: true }).first().waitFor()
  assert.equal(await page.locator('.dsk-root:visible').count(), 1)
  assert.deepEqual(events, [])
  console.log('E01 Web panel, management toggle and restart passed')
}
try {
  const port = await listen(model)
  process.env.DSH_TEST_BASE_URL = 'http://127.0.0.1:' + port
  const indexURL = 'http://127.0.0.1:' + (await listen(barrier))
  const path = process.argv[2]
  if (!path) throw new Error('Provide a local candidate .tgz')
  const prepared = process.argv[2] === '--installed'
  fixture = isolated(prepared ? process.argv[3] : undefined)
  console.log(
    JSON.stringify({ root: fixture.root, version: fixture.version, mode: live ? 'generator' : 'fixture' }),
  )
  if (!prepared) {
    const file = realpathSync(path)
    assert.ok(file.endsWith('.tgz'))
    fixture.run(['plugin', '--profile', 'web', 'add', file], { timeout: 240000 })
  }
  const installed = realpathSync(join(fixture.profile, 'node_modules', 'dsh-knowledge'))
  assert.ok(installed.startsWith(realpathSync(fixture.profile) + '/node_modules/'))
  assert.ok(!existsSync(join(fixture.state, 'knowledge/web/catalog.sqlite')), 'Use a clean profile')
  browser = await chromium.launch({ headless: true })
  if (process.argv.includes('--documents')) {
    assert(!live, 'Use the deterministic loopback model with --documents')
    await documents({ call, boot, stop, fixture, browser, observed, until, getPage: () => page })
  } else await verify(indexURL)
} catch (err) {
  const safe = (text) =>
    String(text)
      .replace(/\?token=\S+/g, '?token=…')
      .slice(-1800)
  if (process.env.DSH_TEST_DEBUG && page && !page.isClosed())
    console.error(safe(await page.locator('body').innerText()))
  console.error(safe(err.stack), safe(diagnostics), events)
  process.exitCode = 1
} finally {
  release.resolve()
  await browser?.close()
  await stop()
  for (const server of [model, barrier]) {
    server.close()
    server.closeAllConnections()
  }
  if (fixture && process.argv[2] !== '--installed' && !process.env.DSH_TEST_KEEP)
    rmSync(fixture.root, { recursive: true, force: true })
}
