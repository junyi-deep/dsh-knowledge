// Real DSH, synthetic source, deterministic loopback model. No Bridge or cloud credentials.
import { runUI } from './dsh-ui-test.mjs'
import { modelServer } from './dsh-model.mjs'
import { once } from 'node:events'
import { join } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'

delete process.env.DSH_TEST_GENERATOR
const observed = []
const model = modelServer({ observe: (input, block) => observed.push({ input, block }) })
model.listen(0, '127.0.0.1')
await once(model, 'listening')
process.env.DSH_TEST_BASE_URL = 'http://127.0.0.1:' + model.address().port
try {
  await runUI(async function codeChat({ fixture, page, call, until, shot }) {
    const sessionId = await until(async () => (await call('session.list')).items[0]?.id, 'No primary session')
    const location = join(fixture.cwd, 'chat-code-' + crypto.randomUUID())
    mkdirSync(location)
    writeFileSync(
      join(location, 'auth.ts'),
      'export function verifyLoginToken(t:string) {\n return t==="TOKEN8742"\n}',
    )
    const { id: libraryId } = await call('library.create', { name: '登录系统 ' + Date.now() })
    const q = (op, args) => call(op, { libraryId, requestId: crypto.randomUUID(), ...args })
    const { token } = await q('source.preview', {
      config: { kind: 'local', name: '认证', content: 'auto', location },
    })
    const { id: sourceId } = await q('source.save', { token, codeConfirmed: true })
    const { id } = await q('run.start', { sourceId })
    await until(async () => (await q('run.get', { id })).status === 'success', 'sync')
    const grant = await q('grant.set', {
      sessionId,
      expectedRevision: 0,
      raw: { sourceIds: [sourceId], includeCode: true },
    })
    await page.locator('[data-composer-input=true]').fill('登录令牌校验逻辑是怎样的？')
    await page.getByRole('button', { name: 'Send message' }).click()
    await until(
      () =>
        observed.some(
          (r) => r.input.kind === 'agent' && r.input.results.some((t) => t.includes('TOKEN8742')),
        ),
      'No source evidence',
    )
    const round = observed.filter((r) => r.input.kind === 'agent')
    assert.equal(round[0].block.name, 'knowledge_search')
    assert(round[0].input.tools.includes('knowledge_read'))
    const result = JSON.stringify(round.at(-1).input.results)
    assert.match(result, /auth\.ts/)
    assert.match(result, /第 1–3 行/)
    assert(!result.includes(location))
    await shot('code-chat')
    const session = await q('grant.session', { sessionId })
    assert(session.hits.length)
    await q('grant.set', { sessionId, expectedRevision: grant.version, raw: null, access: 'off' })
    assert.equal((await q('grant.session', { sessionId })).grants.length, 0)
    console.log(
      'DSH native session Chinese → authorized English TypeScript, relative path + lines, revoke OK',
    )
  })
} finally {
  model.closeAllConnections()
  model.close()
}
