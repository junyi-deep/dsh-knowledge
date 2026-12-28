// Opt-in integration test with the user's configured Claude Code model. Only
// synthetic questions and synthetic documents in an isolated DSH profile.
// Real model usage is billable. No MCP settings or API keys are copied.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { appendFileSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium } from 'playwright'
import { isolated } from './dsh-isolated.mjs'
import { homedir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { overlay } from './dsh-probe.mjs'

const archives = [process.argv[2], process.argv[3]].map((path) => {
  assert(path?.endsWith('.tgz'), 'Provide the local Knowledge and Agent Bridge tarballs')
  return realpathSync(path)
})
const cli = realpathSync(process.env.CLAUDE_BIN || '/opt/homebrew/bin/claude')

assert(process.argv.includes('--live'), 'Pass --live explicitly to use a configured model')
let status
async function listen(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server.address().port
}
async function until(check, label) {
  for (let i = 0; i < 1200; i++) {
    const value = await check()
    if (value) return value
    await wait(100)
  }
  throw new Error(label)
}

let fixture, host, browser
try {
  fixture = isolated()
  for (const file of archives) fixture.run(['plugin', '--profile', 'web', 'add', file], { timeout: 180000 })
  const { root, env } = fixture
  const dir = join(env.HOME, '.claude')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const bin = join(root, 'bin', 'claude')
  // Give the CLI an explicit loopback route even if ACP filters environment variables.

  const configuration = join(homedir(), '.claude', 'settings.json')
  const allow = [
    'ANTHROPIC_BASE_URL',
    'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_MODEL',
    'ANTHROPIC_DEFAULT_SONNET_MODEL',
    'ANTHROPIC_DEFAULT_HAIKU_MODEL',
    'ANTHROPIC_DEFAULT_OPUS_MODEL',
  ]
  const route = {
    HOME: env.HOME,
    CLAUDE_CONFIG_DIR: dir,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
    DISABLE_TELEMETRY: '1',
  }
  // Read only the allow-listed CLI provider settings in the child process;
  // DSH, the Bridge and the files of the fixture never get a credential.
  const script = [
    '#!' + process.execPath,
    'const fs = require("node:fs")',
    'const src = JSON.parse(fs.readFileSync(' + JSON.stringify(configuration) + ',"utf8")).env',
    'const env = {...process.env,...' + JSON.stringify(route) + '}',
    'for (const key of ' + JSON.stringify(allow) + ') if (src[key]) env[key]=src[key]',
    'process.execve(' + JSON.stringify(cli) + ',[' + JSON.stringify(cli) + ',...process.argv.slice(2)],env)',
  ]
  writeFileSync(bin, script.join('\n') + '\n', { mode: 0o700, flag: 'wx' })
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

  const label = 'AuroraPier'
  const code = 'AP-' + randomBytes(5).toString('hex').toUpperCase()
  const { id: docId } = await call('doc.add', {
    libraryId,
    title: '航站验收手册',
    text: label + ' 项目的验收编号为 ' + code + '。',
  })
  await call('doc.add', {
    libraryId,
    title: '不可访问的手册',
    text: label + ' 项目的验收编号为 PRIVATE-WRONG。',
  })
  const grant = { libraryId, sessionId, access: 'off' }
  await call('grant.set', { ...grant, raw: { docIds: [docId] }, expectedRevision: 0 })
  const before = await status()
  assert.equal(before.backend.provider, 'acp-claude')
  assert.equal(before.mode, 'smart')
  const onceButton = page.getByRole('button', { name: 'Allow once', exact: true })
  let approvals = 0
  let prev = ''
  async function ask(question, want) {
    await page.locator('[data-composer-input=true]').fill(question)
    await page.getByRole('button', { name: 'Send message' }).click()
    const answer = await until(async () => {
      if (await onceButton.isVisible()) {
        const text = await page.locator('body').innerText()
        assert(
          /Waiting for approval\s+knowledge_(search|read|neighbors) Input:/.test(text),
          'Unexpected approval prompt',
        )
        assert(++approvals <= 8)
        await onceButton.click()
      }
      const current = await status()
      const report = JSON.stringify({
        state: current.preflight.state,
        tool: current.lastSearch.state,
        count: current.lastSearch.hits,
      })
      if (report !== prev) {
        prev = report
        console.log(report)
      }
      const res = await page.evaluate(
        (id) => globalThis.testKnowledge('session.answer', { sessionId: id }),
        sessionId,
      )
      if (res.ok && res.data.title === question) {
        const a = res.data.body
        assert(!a.includes('PRIVATE-WRONG'))
        if (!a.includes(want)) console.log('Answer did not contain synthetic value. Length', a.length)
        assert(a.includes(want), 'Answer must contain the generated value')
        return current
      }
      const text = await page.locator('body').innerText()
      if (/authentication failed|401 Unauthorized|Invalid API key|credit balance is too low/i.test(text))
        throw Error('Provider unavailable')
    }, 'No completed live answer')
    return answer
  }
  const hit = await ask('AuroraPier 项目的验收编号是多少？', code)
  assert.equal(hit.preflight.state, 'matched')
  assert(hit.hits.length && hit.hits.every((r) => r.id === docId))
  assert.equal(hit.lastSearch.state, 'success')
  console.log(
    'Real Claude Code via Bridge, no tool name, correct random value and source, approvals',
    approvals,
  )
  const other = await ask('计算 43 加 28，只输出数字。', '71')
  assert.equal(other.lastSearch.state, 'never')
  assert.deepEqual(other.hits, [])
  await call('grant.set', { ...grant, expectedRevision: 1 })
  assert.deepEqual((await status()).tools, [])
  console.log('Unrelated arithmetic skipped, revocation removed tools')
} finally {
  await browser?.close()
  if (host && host.exitCode === null && host.signalCode === null) {
    const exit = once(host, 'exit')
    host.kill('SIGTERM')
    const timer = setTimeout(() => host.kill('SIGKILL'), 12000)
    await exit.finally(() => clearTimeout(timer))
  }
  if (fixture) rmSync(fixture.root, { recursive: true, force: true })
}
