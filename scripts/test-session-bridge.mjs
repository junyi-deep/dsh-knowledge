// Optional macOS test. Configure an ACP profile from the main DSH session.
// No real agent, account, probe, or independent Knowledge connection.
import assert from 'node:assert/strict'
import { realpathSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { build } from 'esbuild'
import { runSession } from './dsh-ui-test.mjs'

assert.equal(process.platform, 'darwin')
assert(process.env.DSH_TEST_NPM && process.env.DSH_KNOWLEDGE_COMPONENTS)
assert(!process.env.DSH_TEST_WRAPPER, 'Run directly with the isolated npm DSH host')
assert(process.argv[2]?.endsWith('.tgz') && process.argv[3]?.endsWith('.tgz'))
const core = realpathSync(join(process.env.DSH_TEST_NPM, 'node_modules'))
const bridge = realpathSync(process.argv[3])
const node = realpathSync(process.execPath)
const calls = []
let program
async function beforeStart(fixture, index) {
  if (index) return
  const { root, env, launchPrefix } = fixture
  env.PATH = join(root, 'bin') + ':/usr/bin:/bin'
  fixture.run(['plugin', '--profile', 'web', 'add', bridge], { timeout: 240000 })
  program = join(root, 'bin', 'orbit.mjs')
  await build({
    entryPoints: ['scripts/session-bridge-acp.mjs'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: program,
  })
  // Node resolves the parents of both paths with lstat. Do not grant access
  // to their contents or to the user's home, Keychain or installed clients.
  const ancestors = new Set()
  for (const dir of [core, env.DSH_KNOWLEDGE_COMPONENTS]) {
    for (let p = dirname(dir); p !== '/'; p = dirname(p)) ancestors.add(p)
  }
  const profile =
    readFileSync('scripts/session-bridge.sb', 'utf8') +
    [...ancestors].map((p) => '(allow file-read-metadata (literal ' + JSON.stringify(p) + '))').join('\n')
  launchPrefix.push(
    '/usr/bin/sandbox-exec',
    '-D',
    'NODE=' + node,
    '-D',
    'CORE=' + core,
    '-D',
    'COMPONENTS=' + env.DSH_KNOWLEDGE_COMPONENTS,
    '-D',
    'FIXTURE=' + realpathSync(root),
    '-p',
    profile,
  )
}

async function register({ page, click, field, button, fixture }) {
  await click('Account menu')
  await page.getByRole('menuitem', { name: 'Settings' }).click()
  await click('Agent kernels')
  await button('Scan again').waitFor({ timeout: 45000 })
  await click('Add custom ACP')
  await field('Display name').fill('Orbit')
  await field('Launch command').fill(node)
  await field('Launch arguments').fill(program + '\n' + fixture.env.DEEPSEEK_BASE_URL)
  await click('Save profile')
  await button('Check Orbit').waitFor()
}

async function scope({ page, click, button, until, shot }) {
  await page.getByRole('button', { name: /Select model/ }).click()
  await page.getByRole('menuitem', { name: /^Model / }).click()
  await page
    .getByRole('group', { name: 'Orbit', exact: true })
    .getByRole('menuitemradio')
    .click({ timeout: 30000 })
  await page.getByRole('button', { name: /Select model, current Orbit/ }).waitFor()
  const access = '配置当前会话的知识库'
  const range = '查看当前会话的读取范围'
  await click(access)
  await page.getByLabel('添加文件到本会话').setInputFiles(
    ['ONE537', 'TWO914'].map((mark, i) => ({
      name: '资料' + i + '.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('SyntheticOrbit ' + mark),
    })),
    { timeout: 120000 },
  )
  await click(range)
  await page.getByText('2 份可用', { exact: true }).waitFor()
  async function ask(turn, expected) {
    await page.keyboard.press('Escape')
    const question = 'SyntheticOrbit ' + turn
    await page.locator('[data-composer-input=true]').first().fill(question)
    await click('Send message')
    // This stateless ACP peer cannot restore a previous thread. Acknowledge
    // only the explicit no-history option if Bridge requests a fresh thread.
    const noHistory = page.getByRole('radio', { name: 'Continue without history' })
    const receipt = await until(async () => {
      if (await noHistory.isVisible()) {
        await noHistory.click()
        if (await button('Submit').isVisible()) await click('Submit')
      }
      return calls.find((c) => c.prompt.includes(question) && (!expected.length || c.results.length))
    }, '缺少本轮 Agent Bridge 模型回执 ' + turn)
    assert.deepEqual(receipt.tools.toSorted(), expected.length ? ['knowledge_read', 'knowledge_search'] : [])
    const quotes = receipt.results.flatMap((text) => JSON.parse(text).results.map((item) => item.quote))
    assert.deepEqual(
      quotes.toSorted(),
      expected.map((mark) => 'SyntheticOrbit ' + mark),
    )
    for (const mark of ['ONE537', 'TWO914']) {
      if (!expected.includes(mark)) assert(!JSON.stringify(receipt).includes(mark), '已移出资料仍可见')
    }
    await page
      .getByText(/Synthetic result/)
      .nth(turn - 1)
      .waitFor()
    await shot('bridge-' + turn)
  }
  await ask(1, ['ONE537', 'TWO914'])
  await click(access)
  await click(range)
  await click('从会话移除「资料1.md」')
  await page.getByText('1 份可用', { exact: true }).waitFor()
  await ask(2, ['ONE537'])
  await click(access)
  await click(range)
  await click('清空当前会话的全部知识库选择')
  await button('撤销清空选择').waitFor()
  await ask(3, [])
}
await runSession([register, scope], {
  beforeStart,
  observe: (input, block, model) => {
    if (model === 'orbit') calls.push(input)
  },
})
