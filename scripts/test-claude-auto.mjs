// Opt-in integration test with the user's configured Claude Code model. Only
// synthetic questions and synthetic documents in an isolated DSH profile.
// Real model usage is billable. No MCP settings or API keys are copied.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { appendFileSync, readFileSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium } from 'playwright'
import { isolated } from './dsh-isolated.mjs'
import { assertBridgeOnly, setBridgeSource } from './bridge-fixture.mjs'
import { homedir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { overlay } from './dsh-probe.mjs'
import { source } from './scoped-fixture.mjs'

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
  fixture.run(['plugin', '--profile', 'web', 'add', ...archives], { timeout: 240000 })
  const { root, env } = fixture
  const dir = join(env.HOME, '.claude')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const bin = join(root, 'bin', 'claude')
  // Only the Claude Code child resolves the user's configured model route.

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
  // Only the temporary test observer reads its own synthetic transcript.
  // No product API for reading a conversation is needed.
  const observed = join(fixture.root, 'observed.json')
  writeFileSync(
    join(fixture.root, 'observer', 'index.mjs'),
    `
    import {writeFileSync} from 'node:fs'
    export const name='dsh-knowledge-test-probe'
    export const inject=['agents','sessionQuery','tools']
    export function apply(ctx){

      const calls=[]
      ctx.on('tools/result',(exec,result)=>{
        if(!['knowledge_read','knowledge_search'].includes(exec.name)||result.isError)return
        const locations=(result.value?.sources||[]).map(s=>s.locator)
        calls.push({tool:exec.name,locations})
      })
      const timer=setInterval(async()=>{
        const agent=ctx.agents.list().find(a=>a.session.header.origin!=='subagent')
        if(!agent||agent.status!=='idle')return
        const data=await ctx.get('sessionQuery')?.readSession(agent.session.id)
        if(!data)return
        const events=data.events.slice(Number(data.inheritedEventCount)||0)
        const q=events.findLastIndex(e=>e.type==='user/message'&&e.data.source.kind==='user')
        if(q<0)return
        const a=events.slice(q+1).findLast(e=>e.type==='assistant/message')
        if(!a)return
        const text=blocks=>blocks.filter(b=>b.type==='text').map(b=>b.text).join(' ').trim()
        writeFileSync(${JSON.stringify(observed)},JSON.stringify({title:text(events[q].data.content),body:text(a.data.message.content),calls}),{mode:0o600})
      },300)
      ctx.effect(()=>()=>clearInterval(timer))
    }
  `,
  )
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

  const code = () => randomBytes(5).toString('hex').toUpperCase()
  const markers = ['AP-' + code(), 'P2-' + code(), 'Q3-' + code()]
  const pages = [
    label + ' 项目的验收编号为 ' + markers[0] + '。',
    markers[1],
    'Chapter 3',
    'Pre-launch checklist',
    'Complete the required checks.',
    markers[2],
    'Chapter 4',
    'Unrelated appendix',
  ]
  const book = await browser.newPage()
  await book.setContent(
    '<style>div{break-after:page}</style>' + pages.map((t) => '<div>' + t + '</div>').join(''),
  )
  const manual = await source(call, fixture, libraryId, '验收材料', { '航站验收手册.pdf': await book.pdf() })
  await book.close()
  const docId = manual.docs[0].id
  const document = await call('item.get', { libraryId, id: docId })
  assert.equal(document.segments.length, pages.length)
  for (const [i, marker] of [
    [0, markers[0]],
    [1, markers[1]],
    [5, markers[2]],
  ])
    assert(document.segments[i].text.includes(marker), 'Unreadable synthetic PDF')
  await call('doc.add', {
    libraryId,
    title: '不可访问的手册',
    text: label + ' 项目的验收编号为 PRIVATE-WRONG。',
  })
  await assertBridgeOnly(fixture, call, libraryId)
  assert.deepEqual((await status()).tools, [], 'Unapproved session already exposes Knowledge tools')
  await setBridgeSource(page, '验收材料')
  const grant = await call('grant.get', { libraryId, sessionId })
  assert(!grant.raw.all)
  assert.deepEqual(grant.raw.sourceIds, [manual.sourceId])
  const before = await status()
  assert.deepEqual(before.backend, { kind: 'bridge', provider: 'acp-claude' })
  assert.deepEqual(before.tools, ['knowledge_search', 'knowledge_read'])
  assert.equal(before.mode, 'smart')
  const onceButton = page.getByRole('button', { name: 'Allow once', exact: true })
  let approvals = 0
  let prev = ''
  async function ask(question) {
    await page.locator('[data-composer-input=true]').fill(question)
    await page.getByRole('button', { name: 'Send message' }).click()
    const answer = await until(async () => {
      if (await onceButton.isVisible()) {
        const text = await page.locator('body').innerText()
        assert(
          /Waiting for approval\s+knowledge_(search|read) Input:/.test(text),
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
      let res
      try {
        res = JSON.parse(readFileSync(observed, 'utf8'))
      } catch {}
      if (res?.title === question) {
        const a = res.body
        assert(!a.includes('PRIVATE-WRONG'))

        const verified = markers.map((marker) => a.includes(marker))
        const reads = res.calls.filter((c) => c.tool === 'knowledge_read')
        const pages = [...new Set(reads.flatMap((c) => c.locations).filter((v) => /^第 \d+ 页$/.test(v)))]
        console.log(
          JSON.stringify({
            verified,
            searches: res.calls.filter((c) => c.tool === 'knowledge_search').length,
            reads: reads.length,
            pages,
          }),
        )
        assert(verified.every(Boolean), 'Missing one or more generated values')
        assert(
          res.calls.some((c) => c.tool === 'knowledge_search'),
          'Missing successful authorized lookup',
        )
        assert(reads.length, 'Cross-page reading was not exercised')
        assert(
          pages.includes('第 2 页') && pages.includes('第 6 页'),
          'No read evidence on both target pages',
        )
        return current
      }
      const text = await page.locator('body').innerText()
      if (/authentication failed|401 Unauthorized|Invalid API key|credit balance is too low/i.test(text))
        throw Error('Provider unavailable')
    }, 'No completed live answer')
    return answer
  }

  const hit = await ask(
    'AuroraPier 项目验收编号是什么？请在航站验收手册原文中核对首页，再翻到第 2 页并从 Chapter 3 开头读到本章结束。分别列出首页验收编号、第 2 页的标记和 Chapter 3 最后一页的标记，附对应物理页码。',
  )
  assert.equal(hit.preflight.state, 'matched')
  assert(hit.hits.length && hit.hits.every((r) => r.id === docId))
  assert.equal(hit.lastSearch.state, 'success')
  console.log(
    'Real Claude Code via Bridge, no tool name, synthetic PDF and page navigation, approvals',
    approvals,
  )
  await setBridgeSource(page)
  await assertBridgeOnly(fixture, call, libraryId)
  console.log(
    'Verified transient Bridge tools without an independent Knowledge connection or persistent Claude MCP server',
  )
  assert.deepEqual((await status()).tools, [])
  console.log('Revocation removed tools')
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
