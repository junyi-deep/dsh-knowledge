// Launch an isolated DSH profile and interact with it using the real composer,
// knowledge panel and dialogs. The test probe is only mounted in this fixture.
import { chromium } from 'playwright'
import { isolated } from './dsh-isolated.mjs'
import { overlay } from './dsh-probe.mjs'
import { modelServer } from './dsh-model.mjs'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { realpathSync, rmSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { setTimeout as wait } from 'node:timers/promises'

// A DSH URL can carry the login token. Error messages and stacks may contain
// document text or file paths, so report only known categories and positions.
function pageFailure(event, phase, elapsedMs) {
  const { name, message } = event.error()
  const { url, line, column } = event.location()
  const path = URL.parse(url)?.pathname
  let source = url ? 'other' : 'unknown'
  if (path === '/plugins/')
    source = url.includes('dsh-knowledge') ? 'bundle including dsh-knowledge' : 'plugin bundle'
  else if (path?.startsWith('/plugins/')) source = 'plugin script'
  else if (path?.startsWith('/assets/')) source = 'host asset'
  const type = ['TypeError', 'ReferenceError', 'SyntaxError', 'RangeError'].includes(name) ? name : 'Error'
  const reason = message?.match(
    /^(Unexpected identifier|Unexpected token|Unexpected end of input|Invalid or unexpected token|Failed to fetch)\b/,
  )?.[0]
  return { phase, elapsedMs, type, reason, source, ...(url && { line: line + 1, column: column + 1 }) }
}

// Public session tests never install the browser or host test probe.
// Pass an array of checks to restart the packaged host between checks.
export async function runSession(
  verify,
  { beforeStart, observe, generator = '', subagent, components = process.env.DSH_KNOWLEDGE_COMPONENTS } = {},
) {
  const server = modelServer({ observe, generator, subagent })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    await runUI(verify, {
      publicOnly: true,
      async prepare(fixture, index) {
        fixture.env.DEEPSEEK_BASE_URL = 'http://127.0.0.1:' + server.address().port
        fixture.env.DEEPSEEK_API_KEY = 'synthetic-test'
        if (components) fixture.env.DSH_KNOWLEDGE_COMPONENTS = realpathSync(components)
        await beforeStart?.(fixture, index)
      },
    })
  } finally {
    server.closeAllConnections()
    server.close()
  }
}
export async function runUI(checks, { publicOnly = false, prepare } = {}) {
  const prepared = process.argv[2] === '--installed'
  const spec = process.argv[2]
  const pinned =
    publicOnly && /^git\+https:\/\/github\.com\/junyi-deep\/dsh-knowledge\.git#[0-9a-f]{40}$/.test(spec)
  if (!prepared && !pinned) assert(spec?.endsWith('.tgz'), 'Provide the local Knowledge tarball')
  const fixture = isolated(prepared ? process.argv[3] : undefined)
  let host, browser, page
  const errors = []
  const directory = process.env.DSH_TEST_SCREENSHOTS
  async function until(test, message, timeout = 30000) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      if (host.exitCode !== null || host.signalCode !== null) throw Error('DSH exited early')
      const result = await test()
      if (result) return result
      await wait(100)
    }
    throw Error(message)
  }
  async function shot(name) {
    if (!directory || !page || page.isClosed()) return
    mkdirSync(directory, { recursive: true })
    await page.mouse.move(1, 1)
    await wait(250)
    await page.screenshot({ path: join(directory, name + '.png') })
  }
  try {
    if (!prepared)
      fixture.run(['plugin', '--profile', 'web', 'add', pinned ? spec : realpathSync(spec)], {
        timeout: 240000,
      })
    for (const [index, verify] of [checks].flat().entries()) {
      host = browser = page = undefined
      await prepare?.(fixture, index)
      try {
        const socket = createServer()
        socket.listen(0, '127.0.0.1')
        await once(socket, 'listening')
        const port = socket.address().port
        await new Promise((done) => socket.close(done))
        host = fixture.start(
          [
            '--profile',
            'web',
            ...(publicOnly ? [] : ['--patch', overlay(fixture, { browserOnly: true })]),
            '--no-open',
            '--port',
            String(port),
          ],
          { stdio: ['ignore', 'pipe', 'pipe'] },
        )
        let logs = ''
        for (const stream of [host.stdout, host.stderr]) stream.on('data', (d) => (logs += d))
        const url = await until(
          () => logs.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=\S+/)?.[0],
          'Missing DSH URL',
        )
        assert.equal(new URL(url).port, String(port))
        browser = await chromium.launch()
        const context = await browser.newContext({
          locale: 'en-US',
          reducedMotion: 'reduce',
          viewport: { width: 1360, height: 810 },
        })
        page = await context.newPage()
        // Playwright emits the same pageerror as a WebError with source coordinates.
        const started = performance.now()
        let phase = 'navigation'
        context.on('weberror', (event) => {
          if (event.page() === page)
            errors.push(pageFailure(event, phase, Math.round(performance.now() - started)))
        })
        page.setDefaultTimeout(12000)
        const call = async (op, input = {}) => {
          const reply = await page.evaluate(([op, input]) => globalThis.testKnowledge(op, input), [op, input])
          assert(reply.ok, op + ' ' + reply.error)
          return reply.data
        }
        const button = (name) => page.getByRole('button', { name, exact: true }).first()
        const click = (name) => button(name).click()
        const field = (name) => page.getByRole('textbox', { name, exact: true }).last()
        await page.goto(url)
        phase = 'startup'
        if (publicOnly) await button('知识库').waitFor()
        else await page.waitForFunction(() => typeof globalThis.testKnowledge === 'function')
        const notice = page
          .getByRole('dialog')
          .filter({ hasText: 'Preview Notice' })
          .getByRole('button', { name: 'Continue' })
        const accept = async () => {
          try {
            await notice.click({ timeout: 6000 })
          } catch (e) {
            if (await notice.isVisible()) throw e
          }
        }
        await notice.waitFor({ timeout: prepared ? 800 : 4500 }).catch(() => {})
        if (await notice.isVisible()) await accept()
        await page.addLocatorHandler(notice, accept)
        const signIn = page.getByRole('dialog').getByRole('button', { name: 'Sign in', exact: true }).first()
        await page.addLocatorHandler(signIn, async () => page.keyboard.press('Escape'))
        if (publicOnly)
          await page.locator('[data-composer-input=true][contenteditable=true]').first().waitFor()
        phase = 'scenario'
        if (publicOnly) {
          // Fault injection for interrupted migrations. Only this test's
          // disposable child is signalled, never a discovered process.
          const crash = async () => {
            assert(host && host.pid && host.exitCode === null && host.signalCode === null)
            const exit = once(host, 'exit')
            assert(host.kill('SIGKILL'))
            await exit
          }
          await verify({ fixture, page, click, button, field, until, shot, crash })
        } else await verify({ fixture, page, call, click, button, field, until, shot })
        assert.deepEqual(errors, [])
      } catch (error) {
        // A startup error can also prevent the scenario from reaching the final assertion.
        if (errors.length && error.actual !== errors) console.error('DSH page errors', errors)
        await shot('error-' + verify.name).catch(() => {})
        throw error
      } finally {
        await browser?.close()
        if (host && host.exitCode === null && host.signalCode === null) {
          const exit = once(host, 'exit')
          host.kill('SIGTERM')
          const timer = setTimeout(() => host.kill('SIGKILL'), 12000)
          await exit.finally(() => clearTimeout(timer))
        }
      }
    }
  } finally {
    if (!prepared) rmSync(fixture.root, { recursive: true, force: true, maxRetries: 5 })
  }
}
