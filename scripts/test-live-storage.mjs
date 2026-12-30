// macOS, with the original release tags and a built local candidate tarball.
// node scripts/test-live-storage.mjs /tmp/dsh-knowledge-0.8.0.tgz 0.7.0
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { DatabaseSync } from 'node:sqlite'
import { join, resolve, relative, isAbsolute, sep } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { chromium } from 'playwright'
import { isolated } from './dsh-isolated.mjs'
import { overlay } from './dsh-probe.mjs'
import { modelServer } from './dsh-model.mjs'

const legacy = process.argv[3] || '0.7.0'
assert.ok(['0.1.0', '0.3.0', '0.4.0', '0.5.0', '0.5.1', '0.6.0', '0.7.0'].includes(legacy))
const candidate = realpathSync(process.argv[2])
assert.ok(candidate.endsWith('.tgz'))
// Satisfy first-run setup with a local synthetic provider. No real keys or
// external generator are used for this storage scenario.
const model = modelServer({ generator: '' })
model.listen(0, '127.0.0.1')
await once(model, 'listening')
model.unref()
process.env.DSH_TEST_BASE_URL = 'http://127.0.0.1:' + model.address().port
// A 0.3-only release cannot seed data under a 0.4 core. Keep one isolated
// profile and switch the executable only after the legacy host has stopped.
const legacyCore = process.env.DSH_TEST_LEGACY_CORE
let fixture = legacyCore
  ? isolated(undefined, { corePath: legacyCore, expectedVersion: '0.3.0-rc.4' })
  : isolated()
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
let browser, host, page, logs, sessionId, connection, backupId, primary, secondary, old
const scopedLegacy = legacy === '0.7.0'

// Archive the tagged release, including its committed bundles. Never run a
// checkout, build, lifecycle script or package-manager command in the user's profile.
function oldPackage() {
  const release = join(root, 'legacy')
  mkdirSync(release)
  const archive = join(root, 'legacy.tar')
  execFileSync('git', ['archive', '--format=tar', '--output=' + archive, 'v' + legacy], {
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
  return join(root, 'dsh-knowledge-' + legacy + '.tgz')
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
  fixture.run(['plugin', '--profile', 'web', 'add', path], {
    timeout: 240000,
    env: { ...fixture.env, NO_UPDATE_NOTIFIER: '1', npm_config_prefer_offline: 'true' },
  })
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
  const { id } = await call('draft.create', { libraryId, title: name + ' 合成知识主题', body, refs })
  const { pageId } = await call('draft.decide', { libraryId, id, expectedRevision: 1, state: 'approved' })
  const { id: draftId } = await call('draft.create', {
    libraryId,
    title: name + ' 待审',
    body: '尚未审核的记录',
    refs,
  })
  return { libraryId, docId, pageId, draftId, revision, name, rules, body }
}
async function revise(data) {
  const { libraryId, docId } = data
  const original = await call('item.get', { libraryId, id: docId })
  data.summary = '迁移后新增说明 OVERLAY492。'
  await call('item.change', {
    libraryId,
    id: docId,
    summary: data.summary,
    expectedRevision: original.version,
  })
}
async function verifyRecords(data, beforeUpgrade = false) {
  const { libraryId, docId, pageId, draftId, revision, name, rules, body } = data
  const info = await call('library.info', { libraryId })
  assert.equal(info.name, name)
  assert.equal(info.rules, rules)
  assert.equal(info.budget, 5400)
  const doc = await call('item.get', { libraryId, id: docId })
  assert.equal(doc.revision, revision)
  assert.equal(doc.text, body)
  if (data.summary) assert.equal(doc.summary, data.summary)
  if (beforeUpgrade) {
    assert.equal((await call('draft.get', { libraryId, id: draftId })).state, 'pending')
    const item = await call('item.get', { libraryId, id: pageId })
    assert.equal(item.text, body)
    assert.equal(item.refs[0].doc, docId)
    assert.equal(item.refs[0].quote, body)
    assert.ok(!item.refs[0].stale)
  } else {
    assert.equal('pages' in info || 'drafts' in info || 'folderId' in doc, false)
    assert.equal((await request('item.get', { libraryId, id: pageId })).ok, false)
    assert.equal((await request('draft.get', { libraryId, id: draftId })).ok, false)
    const rows = (await call('browse.list', { libraryId })).items
    assert.deepEqual(
      rows.map((r) => r.id),
      [docId],
    )
    // Inactive historical records stay in a movable, restorable backup, never
    // returned by the new APIs. Read only this disposable profile's database.
    const db = new DatabaseSync(owned(join((await status()).root, 'catalog.sqlite')), { readOnly: true })
    try {
      assert.equal(
        db.prepare('SELECT body FROM kb_drafts WHERE libraryId=? AND id=?').get(libraryId, draftId).body,
        '尚未审核的记录',
      )
      assert.equal(
        db
          .prepare('SELECT quote FROM kb_refs WHERE libraryId=? AND page=? AND doc=?')
          .get(libraryId, pageId, docId).quote,
        body,
      )
    } finally {
      db.close()
    }
  }
  const query = body.match(/\d{4}-[A-Z]/)[0]
  const found = await call('search', { libraryId, query })
  assert.deepEqual(
    found.items.map((row) => row.pageId),
    [beforeUpgrade ? pageId : docId],
  )
}
async function checkConnection(withMcp, beforeUpgrade) {
  const { bin, file } = connection
  owned(bin)
  owned(file)
  const params = ['--connection', file]
  const cli = (op, arg) =>
    JSON.parse(execFileSync(process.execPath, [bin, op, arg, ...params, '--json'], childOptions))
  const ticket = beforeUpgrade ? primary.pageId : cli('search', '合成回调').results[0].pageId
  const read = cli('read', ticket)
  assert.equal(read.page.text, primary.body)
  assert.equal(read.sources[0].id, primary.docId)
  if (!beforeUpgrade) assert.equal(read.page.docId, primary.docId)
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
    const result = await client.callTool({ name: 'knowledge_read', arguments: { pageId: ticket } })
    assert.equal(result.structuredContent.page.text, primary.body)
    const denied = await client.callTool({ name: 'knowledge_read', arguments: { pageId: secondary.pageId } })
    assert.equal(denied.isError, true)
    assert.ok(!JSON.stringify(denied).includes(secondary.body))
  } finally {
    await client.close()
  }
}
async function verifyData(mcp = false, beforeUpgrade = false) {
  await verifyRecords(primary, beforeUpgrade)
  await verifyRecords(secondary, beforeUpgrade)
  assert.equal((await call('grant.get', { libraryId: primary.libraryId, sessionId })).access, 'read')
  const second = await call('grant.get', { libraryId: secondary.libraryId, sessionId })
  assert.equal(second.access, !beforeUpgrade && scopedLegacy ? 'read' : 'off')
  if (scopedLegacy) {
    assert.deepEqual(second.raw.docIds, [secondary.docId])
    assert.ok(!second.raw.all)
  }
  assert.ok((await call('backup.list')).items.some((b) => b.id === backupId))
  await checkConnection(mcp, beforeUpgrade)
}
async function seedLegacy() {
  assert.equal((await call('library.list')).items.length, 0)
  sessionId = await until(async () => (await call('session.list')).items[0]?.id, 'session id')
  primary = await seed('A 合成支付', '合成回调 2026-A，按通知号去重。')
  secondary = await seed('B 合成运维', '独立原文 2026-B，巡检时间为周三。')
  const { libraryId } = primary
  await call('grant.set', { libraryId, sessionId, access: 'read', expectedRevision: 0 })
  if (scopedLegacy)
    await call('grant.set', {
      libraryId: secondary.libraryId,
      sessionId,
      access: 'off',
      raw: { docIds: [secondary.docId], deep: false },
      expectedRevision: 0,
    })
  const { bin, items } = await call('connection.create', { libraryId, name: '升级前连接', days: 2 })
  connection = { bin, file: items[0].file, id: items[0].id }
  if (legacy !== '0.1.0') await seedSource()
  backupId = (await call('backup.create')).id
  await verifyData(true, true)
  console.log(legacy, 'data, grants, pending reviews, backup, CLI and MCP verified')
}
async function syncOnce(libraryId, sourceId) {
  const { id } = await call('run.start', { libraryId, sourceId, requestId: crypto.randomUUID() })
  const result = await until(async () => {
    const r = await call('run.get', { libraryId, id })
    return ['running', 'queued'].includes(r.status) ? null : r
  }, 'sync')
  assert.equal(result.status, 'success', result.message)
  return result
}
async function seedSource() {
  const { libraryId } = primary
  const { createdId: manage } = await call('connection.create', {
    libraryId,
    name: '旧管理',
    access: 'manage',
    ...(scopedLegacy ? { raw: { docIds: [primary.docId] } } : {}),
  })
  const { createdId: revoked } = await call('connection.create', {
    libraryId,
    name: '旧撤销',
    access: 'read',
  })
  assert.ok(manage && revoked)
  await call('connection.revoke', { libraryId, id: revoked })
  const { id: folderId } = await call('folder.save', { libraryId, name: '归档' })
  const doc = await call('item.get', { libraryId, id: primary.docId })
  await call('item.change', {
    libraryId,
    id: doc.id,
    folderId,
    tags: ['交付'],
    expectedRevision: doc.version,
  })
  const { id: l } = await call('library.create', { name: 'C 原文库' })
  const location = join(root, '旧版目录')
  mkdirSync(location)
  for (let n = 0; n < 123; n++)
    writeFileSync(join(location, '手册' + n + '.md'), '合成文档 ' + n + ' 公开日志编号 CEDAR' + n)
  for (let n = 0; n < 19; n++) writeFileSync(join(location, '空文件' + n + '.txt'), '')
  writeFileSync(join(location, '旧图.bmp'), '')
  const config = { kind: 'local', name: '旧来源', location, keep: false }
  const { token } = await call('source.preview', { libraryId: l, config })
  const { id } = await call('source.save', {
    libraryId: l,
    token,
    confirmed: true,
    requestId: crypto.randomUUID(),
  })
  if (scopedLegacy)
    await call('grant.set', {
      libraryId: l,
      sessionId,
      access: 'read',
      raw: { sourceIds: [id] },
      expectedRevision: 0,
    })
  const run = await syncOnce(l, id)
  assert.equal(run.diff.counts['跳过'], 1)
  assert.equal(run.diff.counts['提取失败'], 19)
  const before = await call('library.info', { libraryId: l })
  assert.equal(before.docs, 142)
  assert.equal(before.pages, 0)
  const sample = (await call('browse.list', { libraryId: l, sourceId: id, kind: 'doc' })).items[0]
  const actual = (await call('source.get', { libraryId: l, id })).config
  old = { manage, revoked, folderId, l, location, id, runId: run.id, config: actual, sample }
}
async function verifySource() {
  const { libraryId } = primary
  const { l, id, runId, location, config, sample } = old
  const doc = await call('item.get', { libraryId, id: primary.docId })
  assert.equal('folderId' in doc, false)
  assert.equal(doc.tags[0].label, '交付')
  const grant = await call('grant.get', { libraryId, sessionId })
  assert.equal(grant.access, 'off')
  assert.ok(!grant.raw && !grant.documents && !grant.sources)
  const clients = (await call('connection.list', { libraryId })).items
  assert.equal(clients.length, 2)
  assert.equal(clients.find((r) => r.id === connection.id).status, 'unscoped')
  const oldManager = clients.find((r) => r.id === old.manage)
  assert.equal(oldManager.access, scopedLegacy ? 'read' : 'off')
  assert.ok(clients.every((r) => r.id !== old.revoked && !r.raw?.all))
  if (scopedLegacy) {
    assert.deepEqual(oldManager.raw.docIds, [primary.docId])
    const sourceGrant = await call('grant.get', { libraryId: l, sessionId })
    assert.equal(sourceGrant.access, 'read')
    assert.deepEqual(sourceGrant.raw.sourceIds, [id])
    assert.ok(!sourceGrant.raw.all)
  }
  const source = await call('source.get', { libraryId: l, id })
  for (const key of ['name', 'kind', 'location', 'keep', 'include', 'exclude'])
    assert.equal(source.config[key], config[key])
  assert.equal(source.errors, 19)
  const graph = await until(async () => {
    const g = await call('concept.graph', { libraryId: l })
    return g.pending === 0 ? g : null
  }, '后台为旧资料生成图谱')
  assert.equal(graph.documents, 123)
  assert.equal(graph.failed, 0)
  assert.equal((await request('publish.policy', { libraryId: l, sourceId: id })).ok, false)
  console.log('旧库 123 份原文完成本机建图，旧发布接口已停用')
  assert.equal((await call('source.files', { libraryId: l, id, status: 'available' })).total, 123)
  assert.equal((await call('item.get', { libraryId: l, id: sample.id })).revision, sample.revision)
  const history = { libraryId: l, id: runId, kind: 'skipped' }
  const previous = await call('run.files', history)
  if (legacy === '0.3.0') {
    assert.equal(previous.legacy, true)
    assert.equal(previous.total, 0)
    writeFileSync(join(owned(location), '新增图.bmp'), '')
    const now = await call('source.inspect', { libraryId: l, id, runId })
    assert.equal(now.skipped, 2)
    assert.ok(now.skippedItems.some((r) => r.to === '新增图.bmp'))
    assert.equal((await call('run.files', { ...history, query: '新增图' })).total, 0)
    assert.equal((await call('run.get', { libraryId: l, id: runId })).diff.counts['跳过'], 1)
    await button('知识库').click()
    await button('切换知识库').first().click()
    await button('C 原文库').click()
    await button('查看知识源').click()
    await button('查看知识源详情 旧来源').click()
    await page.locator('.sync-small').first().click()
    await page
      .locator('.sync-legacy')
      .getByText(/旧版运行/)
      .waitFor()
    await button('按当前规则重新核对本地目录').click()
    await page.getByLabel('搜索当前跳过项').fill('新增图')
    await page.locator('.sync-change').getByText('新增图.bmp').waitFor()
    assert.equal(await page.locator('.sync-change').count(), 1)
    await button('返回历史变更').click()
    await page.getByLabel('搜索变更文件').fill('新增图')
    await page.locator('.sync-files-empty').getByText('没有匹配的文件').waitFor()
    await page.locator('.sync-summary').getByText('跳过 1', { exact: true }).waitFor()
    await stop()
    await start()
    console.log('32 旧历史仅计数，当前重新核对与历史分离')
  } else assert.equal(previous.total, 1)
  const job = await syncOnce(l, id)
  assert.equal(job.diff.unchanged, 142)
  assert.equal(job.diff.unchangedErrors, 19)
  const info = await call('library.info', { libraryId: l })
  assert.deepEqual([info.docs, info.issues], [142, 19])
  assert.equal((await call('item.get', { libraryId: l, id: sample.id })).revision, sample.revision)
  console.log('31 已验证标签、来源、142 份原文与 19 份失败记录、MCP 旧权限及撤销，未扩大原文授权')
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
  if (old) await verifySource()
  const { libraryId } = primary
  const prior = await call('grant.get', { libraryId, sessionId })
  assert.equal(prior.access, 'off')
  // A legacy published-page grant must never turn into document access.
  assert.throws(() =>
    execFileSync(
      process.execPath,
      [connection.bin, 'search', '合成回调', '--connection', connection.file, '--json'],
      { ...childOptions, stdio: 'pipe' },
    ),
  )
  const raw = { all: true }
  await call('grant.set', { libraryId, sessionId, raw, expectedRevision: prior.version })
  const { bin, items, createdId } = await call('connection.create', { libraryId, raw, name: '明确授权原文' })
  connection = { bin, file: items.find((item) => item.id === createdId).file, id: createdId }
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
  console.log('Plugin upgrade, global moves, independent library, cache and backup moves verified')
  await stop()
  const detached = join(root, '临时断开')
  renameSync(owned(custom), detached)
  await start()
  const disconnected = await call('library.info', { libraryId: primary.libraryId })
  assert.ok(disconnected.offline)
  assert.ok((await status()).libraries.find((r) => r.id === primary.libraryId).offline)
  await button('知识库').click()
  await button('重新检查知识库存储').waitFor()
  await button('重新检查知识库存储').click()
  await button('使用其他知识库').waitFor()
  await verifyRecords(secondary)
  assert.ok(!existsSync(custom))
  await stop()
  assert.ok(!existsSync(custom))
  renameSync(owned(detached), custom)
  await start()
  assert.ok(!(await call('library.info', { libraryId: primary.libraryId })).offline)
  current = locations(await status())
  assert.equal(current.a.path, custom)
  assert.ok(current.a.custom && inside(destinations.second, current.b.path))
  await verifyData()
  console.log('33 外置库离线有提示，未在空位置建库，另一库可用，接回后原文和摘要恢复')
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
  console.log('Restored inheritance, two restarts, preserved scoped grants, CLI and MCP verified')
}
try {
  console.log('Isolated DSH storage upgrade fixture', root)
  for (const path of Object.values(destinations)) mkdirSync(path, { mode: 0o700 })
  install(oldPackage(), legacy)
  browser = await chromium.launch({ headless: true })
  await start()
  await seedLegacy()
  await stop()
  if (legacyCore) fixture = isolated(root)
  install(candidate, JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version)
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
