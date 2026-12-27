// macOS. Run from a checkout containing v0.1.0 with a built local 0.2.0 tarball.
// node scripts/test-live-storage.mjs /tmp/dsh-knowledge-0.2.0.tgz
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { join, resolve, relative, isAbsolute, sep } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { chromium } from 'playwright'
import { isolated } from './dsh-isolated.mjs'
import { overlay } from './dsh-probe.mjs'
import { modelServer } from './dsh-model.mjs'

assert.equal(process.argv.length, 3, 'Provide the absolute path of a local 0.2.0 tarball')
const candidate = realpathSync(process.argv[2])
assert.ok(candidate.endsWith('.tgz'))
// Satisfy first-run setup with a local synthetic provider. No real keys or
// external generator are used for this storage scenario.
const model = modelServer({ generator: '' })
model.listen(0, '127.0.0.1')
await once(model, 'listening')
model.unref()
process.env.DSH_TEST_BASE_URL = 'http://127.0.0.1:' + model.address().port
const fixture = isolated()
const root = realpathSync(fixture.root)
const source = resolve(import.meta.dirname, '..')
const profilePackage = join(fixture.profile, 'node_modules', 'dsh-knowledge')
const observer = overlay(fixture)
const errors = []
const destinations = {
  first: join(root, '合成 数据目录 A'),
  second: join(root, '合成 数据目录 B'),
  single: join(root, '合成 库内独立资料'),
  cache: join(root, '合成 缓存'),
  backup: join(root, '合成 备份'),
}
const childOptions = {
  cwd: fixture.cwd,
  encoding: 'utf8',
  timeout: 30000,
  env: { ...fixture.env, PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null' },
}
let browser, host, page, logs, sessionId, connection, backupId, primary, secondary

// Archive the tagged release, including its committed bundles. Never run a
// checkout, build, lifecycle script or package-manager command in the user's profile.
function oldPackage() {
  const release = join(root, 'legacy')
  mkdirSync(release)
  const archive = join(root, 'legacy.tar')
  execFileSync('git', ['archive', '--format=tar', '--output=' + archive, 'v0.1.0'], {
    ...childOptions,
    cwd: source,
  })
  execFileSync('tar', ['-xf', archive, '-C', release], childOptions)
  execFileSync('npm', ['pack', '--offline', '--silent', '--ignore-scripts', '--pack-destination', root], {
    ...childOptions,
    cwd: release,
  })
  rmSync(release, { recursive: true })
  rmSync(archive)
  return join(root, 'dsh-knowledge-0.1.0.tgz')
}
function inside(parent, child) {
  const rel = relative(parent, child)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
}
function owned(path) {
  const canonical = realpathSync(path)
  assert.ok(inside(root, canonical), 'A path escaped the disposable profile')
  return canonical
}
function install(path, expected) {
  const bundles = () =>
    JSON.parse(readFileSync(join(fixture.profile, 'package.json'), 'utf8')).dsh.profile.bundles
  const before = bundles()
  fixture.run(['plugin', '--profile', 'web', 'add', path], { timeout: 240000 })
  const installed = owned(profilePackage)
  assert.ok(inside(realpathSync(fixture.profile), installed))
  const manifest = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'))
  assert.equal(manifest.name, 'dsh-knowledge')
  assert.equal(manifest.version, expected)
  assert.deepEqual(bundles(), before.includes(manifest.name) ? before : [...before, manifest.name])
  console.log('Installed', manifest.version, 'in DSH', fixture.version)
}
async function until(check, label, timeout = 30000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (host.exitCode !== null || host.signalCode !== null) throw new Error('DSH stopped before ' + label)
    const result = await check()
    if (result) return result
    await wait(140)
  }
  throw new Error('Timed out waiting for ' + label)
}
const request = (op, input = {}) =>
  page.evaluate(([op, data]) => globalThis.testKnowledge(op, data), [op, input])
async function call(op, input) {
  const response = await request(op, input)
  assert.ok(response.ok, op + ' ' + response.error)
  return response.data
}
const button = (name) => page.getByRole('button', { name, exact: true })
async function start() {
  const free = createServer()
  free.listen(0, '127.0.0.1')
  await once(free, 'listening')
  const { port } = free.address()
  await new Promise((resolve) => free.close(resolve))
  logs = ''
  host = fixture.start(['--profile', 'web', '--patch', observer, '--no-open', '--port', String(port)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  for (const stream of [host.stdout, host.stderr])
    stream.on('data', (data) => {
      logs += data.toString()
    })
  const address = await until(
    () => logs.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+/)?.[0],
    'DSH Web URL',
  )
  assert.equal(new URL(address).port, String(port))
  page = await browser.newPage({ locale: 'en-US', viewport: { width: 1490, height: 960 } })
  page.setDefaultTimeout(20000)
  page.on('pageerror', (err) => errors.push(err.message.slice(0, 200)))
  await page.goto(address)
  await button('知识库').waitFor()
  await page.waitForFunction(() => typeof globalThis.testKnowledge === 'function')
  await until(async () => {
    try {
      return (await request('library.list')).ok
    } catch {
      return false
    }
  }, 'authenticated remote')
  const notice = page
    .getByRole('dialog')
    .filter({ hasText: 'Preview Notice' })
    .getByRole('button', { name: 'Continue' })
  await notice.waitFor({ timeout: 2000 }).catch(() => {})
  if (await notice.isVisible()) await notice.click()
  await until(
    () => existsSync(join(fixture.cwd, 'deepseek-harness/default-workspace')),
    'isolated default workspace',
  )
  assert.equal(await button('知识库').count(), 1)
}
async function stop() {
  await page?.close().catch(() => {})
  if (host && host.exitCode === null && host.signalCode === null) {
    const exit = once(host, 'exit')
    host.kill('SIGTERM')
    const timer = setTimeout(() => host.kill('SIGKILL'), 15000)
    try {
      await exit
    } finally {
      clearTimeout(timer)
    }
    assert.notEqual(host.signalCode, 'SIGKILL', 'DSH did not stop cleanly')
  }
}
async function seed(name, body) {
  const { id: libraryId } = await call('library.create', { name })
  const rules = '只读迁移样本 · ' + name
  await call('library.save', { libraryId, name, rules, model: false, budget: 5400, expectedRevision: 1 })
  const { id: docId } = await call('doc.add', { libraryId, title: name + ' 原文', text: body })
  const { revision } = await call('item.get', { libraryId, id: docId })
  const refs = [{ doc: docId, sourceRev: revision, quote: body }]
  const { id } = await call('draft.create', { libraryId, title: name + ' 合成知识页', body, refs })
  const { pageId } = await call('draft.decide', { libraryId, id, expectedRevision: 1, state: 'approved' })
  const { id: draftId } = await call('draft.create', {
    libraryId,
    title: name + ' 待审',
    body: '尚未审核的记录',
    refs,
  })
  return { libraryId, docId, pageId, draftId, revision, name, rules, body, published: body }
}
async function revise(data) {
  const { libraryId, pageId, body } = data
  const original = await call('item.get', { libraryId, id: pageId })
  const revised = body + ' 迁移后新增说明 OVERLAY492。'
  const { id } = await call('draft.create', {
    libraryId,
    pageId,
    baseVersion: original.version,
    title: original.title,
    body: revised,
    refs: original.refs,
  })
  await call('draft.decide', { libraryId, id, expectedRevision: 1, state: 'approved' })
  data.previousRevision = original.revision
  data.published = revised
}
async function verifyRecords(data) {
  const { libraryId, docId, pageId, draftId, revision, name, rules, body } = data
  const info = await call('library.info', { libraryId })
  assert.equal(info.name, name)
  assert.equal(info.rules, rules)
  assert.equal(info.budget, 5400)
  assert.equal((await call('draft.get', { libraryId, id: draftId })).state, 'pending')
  const doc = await call('item.get', { libraryId, id: docId })
  assert.equal(doc.revision, revision)
  assert.equal(doc.text, body)
  const item = await call('item.get', { libraryId, id: pageId })
  assert.equal(item.text, data.published)
  assert.equal(item.refs[0].doc, docId)
  assert.equal(item.refs[0].quote, body)
  assert.ok(!item.refs[0].stale)
  const query = data.previousRevision ? 'OVERLAY492' : body.match(/\d{4}-[A-Z]/)[0]
  const found = await call('search', { libraryId, query })
  assert.deepEqual(
    found.items.map((row) => row.pageId),
    [pageId],
  )
  if (data.previousRevision) {
    const prior = await call('item.get', { libraryId, id: pageId, revision: data.previousRevision })
    assert.equal(prior.text, body)
  }
}
async function checkOriginalConnection(withMcp = false) {
  const { bin, file } = connection
  owned(bin)
  owned(file)
  const params = ['--connection', file]
  const read = JSON.parse(
    execFileSync(process.execPath, [bin, 'read', primary.pageId, ...params, '--json'], childOptions),
  )
  assert.equal(read.page.text, primary.published)
  assert.equal(read.sources[0].id, primary.docId)
  assert.equal(read.library.id, primary.libraryId)
  if (!withMcp) return
  const client = new Client({ name: 'storage-test', version: '1.0.0' })
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [bin, 'mcp', ...params],
        cwd: fixture.cwd,
        env: childOptions.env,
        stderr: 'ignore',
      }),
    )
    const result = await client.callTool({ name: 'knowledge_read', arguments: { pageId: primary.pageId } })
    assert.equal(result.structuredContent.page.text, primary.published)
    const denied = await client.callTool({ name: 'knowledge_read', arguments: { pageId: secondary.pageId } })
    assert.equal(denied.isError, true)
    assert.ok(!JSON.stringify(denied).includes(secondary.body))
  } finally {
    await client.close()
  }
}
async function verifyData(mcp = false) {
  await verifyRecords(primary)
  await verifyRecords(secondary)
  assert.equal((await call('grant.get', { libraryId: primary.libraryId, sessionId })).access, 'read')
  assert.equal((await call('grant.get', { libraryId: secondary.libraryId, sessionId })).access, 'off')
  assert.ok((await call('backup.list')).items.some((b) => b.id === backupId))
  await checkOriginalConnection(mcp)
}
async function seedLegacy() {
  assert.equal((await call('library.list')).items.length, 0)
  sessionId = await until(async () => (await call('session.list')).items[0]?.id, 'session id')
  primary = await seed('A 合成支付', '合成回调 2026-A，按通知号去重。')
  secondary = await seed('B 合成运维', '独立原文 2026-B，巡检时间为周三。')
  const { libraryId } = primary
  await call('grant.set', { libraryId, sessionId, access: 'read', expectedRevision: 0 })
  const { bin, items } = await call('connection.create', { libraryId, name: '升级前连接', days: 2 })
  connection = { bin, file: items[0].file }
  backupId = (await call('backup.create')).id
  await verifyData(true)
  console.log('0.1.0 data, grants, pending reviews, backup, CLI and MCP verified')
}
const status = () => call('storage.status', { libraryId: primary.libraryId })
async function storagePage() {
  await button('知识库').click()
  await button('知识库设置').click()
  await button('查看存储管理').click()
  await page.locator('.k-storage [data-storage-scope="library"]').waitFor()
}
function locations(data) {
  const library = (seed) => {
    const row = data.libraries.find((item) => item.id === seed.libraryId)
    assert.ok(row && !row.offline && row.bytes > 0, 'Library storage unavailable')
    const path = owned(row.path)
    const files = readdirSync(path, { recursive: true }).filter((f) => f.endsWith('.md'))
    assert.ok(
      files.some((f) => readFileSync(owned(join(path, f)), 'utf8') === seed.body),
      'Missing physical library files',
    )
    return { ...row, path }
  }
  return { a: library(primary), b: library(secondary), root: owned(data.root) }
}
async function throughUI(label, path) {
  const before = await status()
  await button(label).click()
  if (path) {
    await page.getByLabel('目标目录', { exact: true }).fill(path)
    await button('预览迁移').click()
  }
  await button('确认迁移').waitFor()
  assert.equal((await status()).revision, before.revision, 'Preview unexpectedly changed storage')
  await button('确认迁移').click()
  await button('确认迁移').waitFor({ state: 'hidden' })
  const after = await until(async () => {
    const result = await request('storage.status', { libraryId: primary.libraryId })
    if (result.ok && result.data.revision !== before.revision) return result.data
  }, label)
  await page.locator('.k-storage').first().waitFor()
  return locations(after)
}
async function moveAuxiliary(scope, path) {
  const before = await status()
  const move = await call('storage.preview', { scope, path, revision: before.revision })
  assert.ok(move.token && move.files >= 0 && move.bytes >= 0)
  assert.equal(move.from, before[scope])
  assert.equal((await status()).revision, before.revision)
  const done = await call('storage.move', { token: move.token, confirmed: true })
  assert.equal(done.ok, true)
  const after = await status()
  assert.notEqual(after.revision, before.revision)
  assert.equal(owned(after[scope]), owned(move.to))
  assert.ok(inside(path, owned(after[scope])))
  assert.ok(after.custom[scope])
}
async function verifyUpgrade() {
  await verifyData(true)
  let current = locations(await status())
  assert.ok(!current.a.custom && !current.b.custom)
  await storagePage()
  current = await throughUI('更改全局数据目录', destinations.first)
  assert.ok(inside(destinations.first, current.root))
  assert.ok(inside(current.root, current.a.path) && inside(current.root, current.b.path))
  await verifyData()
  const previousB = current.b.path
  current = await throughUI('更改本库目录', destinations.single)
  assert.ok(current.a.custom && inside(destinations.single, current.a.path))
  assert.equal(current.b.path, previousB)
  const custom = current.a.path
  await revise(primary)
  await verifyData()
  current = await throughUI('更改全局数据目录', destinations.second)
  assert.ok(inside(destinations.second, current.root))
  assert.equal(current.a.path, custom)
  assert.ok(!current.b.custom && inside(current.root, current.b.path))
  await moveAuxiliary('cache', destinations.cache)
  await moveAuxiliary('backup', destinations.backup)
  await verifyData(true)
  console.log('0.2.0 upgrade, global moves, independent library, cache and backup moves verified')
  await stop()
  await start()
  current = locations(await status())
  assert.equal(current.a.path, custom)
  assert.ok(current.a.custom && inside(destinations.second, current.b.path))
  await verifyData()
  await storagePage()
  current = await throughUI('恢复本库跟随全局目录')
  assert.ok(!current.a.custom && inside(current.root, current.a.path))
  await stop()
  await start()
  const persisted = await status()
  const final = locations(persisted)
  assert.ok(inside(destinations.second, final.root))
  assert.equal(final.a.path, current.a.path)
  assert.ok(!final.a.custom && !final.b.custom)
  assert.ok(inside(destinations.cache, owned(persisted.cache)))
  assert.ok(inside(destinations.backup, owned(persisted.backup)))
  await verifyData(true)
  assert.deepEqual(errors, [])
  console.log('Restored inheritance, two restarts, original grants, CLI and MCP verified')
}
try {
  console.log('Isolated DSH storage upgrade fixture', root)
  for (const path of Object.values(destinations)) mkdirSync(path, { mode: 0o700 })
  install(oldPackage(), '0.1.0')
  browser = await chromium.launch({ headless: true })
  await start()
  await seedLegacy()
  await stop()
  install(candidate, '0.2.0')
  await start()
  await verifyUpgrade()
} catch (error) {
  const safe = (value) =>
    String(value)
      .replace(/\?token=\S+/g, '?token=…')
      .slice(-1500)
  if (process.env.DSH_TEST_DEBUG && page && !page.isClosed())
    console.error(safe(await page.locator('body').innerText()))
  console.error(safe(error.stack), safe(logs), errors)
  process.exitCode = 1
} finally {
  try {
    await stop()
  } finally {
    await browser?.close()
    model.close()
    model.closeAllConnections()
    if (!process.env.DSH_TEST_KEEP) rmSync(root, { recursive: true, force: true })
  }
}
