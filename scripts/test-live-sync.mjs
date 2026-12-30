// macOS DSH Tauri. Run after building and packing the local plugin:
// node scripts/test-live-sync.mjs /absolute/path/to/dsh-knowledge-0.6.0.tgz
// The isolated host owns the timer. The panel opens only after the cron test.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium } from 'playwright'
import { isolated } from './dsh-isolated.mjs'
import { overlay } from './dsh-probe.mjs'
import { modelServer } from './dsh-model.mjs'
import { scannedPDF } from './sync-fixtures.mjs'

const candidate = process.argv[2]
assert(candidate, 'Pass a built candidate .tgz')
const installed = candidate === '--installed'
const model = modelServer({ generator: '' })
const modelPort = await listen(model)
model.unref()
process.env.DSH_TEST_BASE_URL = 'http://127.0.0.1:' + modelPort
const fixture = isolated(installed ? process.argv[3] : undefined)
const { cwd, env } = fixture
// The local overlay records the exact file passed to the OS in the test
// worker. Actual LaunchServices verification is a separate opt-in below.
const hook = join(fixture.root, 'capture-open.cjs')
const opened = join(fixture.root, 'opened.jsonl')
const ready = join(fixture.root, 'open-hook-active')
writeFileSync(
  hook,
  `
const fs=require('node:fs')
const threads=require('node:worker_threads')
if (threads.isMainThread) {
 const Original=threads.Worker
 threads.Worker=class extends Original {
   constructor(entry,options){
     if (String(entry).endsWith('/lib/host/worker.mjs') && options?.workerData?.dir)
       options={...options,execArgv:[...(options.execArgv||[]),'--require',__filename]}
     super(entry,options)
   }
 }
 require('node:module').syncBuiltinESMExports()
} else if(threads.workerData?.dir && threads.workerData.profile) {
const cp=require('node:child_process')
const run=cp.execFile
cp.execFile=function(file,argv,...rest){
 if(file!=='/usr/bin/open')return run(file,argv,...rest)
 fs.appendFileSync(${JSON.stringify(opened)},JSON.stringify(argv)+'\\n')
 return run('/usr/bin/true',[],...rest)
}
require('node:module').syncBuiltinESMExports()
fs.writeFileSync(${JSON.stringify(ready)},String(process.pid))
}
`,
  { mode: 0o600 },
)
const observer = overlay(fixture)
const observerEntry = join(fixture.root, 'observer/index.mjs')
writeFileSync(observerEntry, "import '../capture-open.cjs'\n" + readFileSync(observerEntry, 'utf8'))
if (existsSync(opened)) rmSync(opened)
console.log('DSH', fixture.version, fixture.root)
let browser,
  host,
  page,
  libraryId,
  diagnostics = '',
  payload = ''
const calls = []
const wiki = createServer((req, res) => {
  calls.push(new URL(req.url, 'http://localhost').searchParams.get('cursor'))
  res.end(payload)
})
async function listen(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server.address().port
}
async function until(check, timeout = 20000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (host?.exitCode != null) throw new Error('隔离宿主已退出')
    const ok = await check()
    if (ok) return ok
    await wait(100)
  }
  throw new Error('等待 DSH 运行超时')
}
async function start() {
  const free = createServer()
  const port = await listen(free)
  free.close()
  diagnostics = ''
  host = fixture.start(['--profile', 'web', '--patch', observer, '--no-open', '--port', String(port)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  for (const stream of [host.stdout, host.stderr])
    stream.on('data', (data) => {
      diagnostics += String(data)
    })
  const url = await until(() => diagnostics.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+/)?.[0])
  assert.equal(new URL(url).port, String(port))
  page = await browser.newPage({ locale: 'en-US', viewport: { width: 1490, height: 960 } })
  page.setDefaultTimeout(12000)
  await page.goto(url)
  await page.waitForFunction(() => typeof globalThis.testKnowledge === 'function')
  const notice = page
    .getByRole('dialog')
    .filter({ hasText: 'Preview Notice' })
    .getByRole('button', { name: 'Continue' })
  await page.addLocatorHandler(notice, (b) => b.click())
  const sign = page.getByRole('dialog').getByRole('button', { name: 'Sign in', exact: true }).first()
  await page.addLocatorHandler(sign, () => page.keyboard.press('Escape'))
  assert.equal(await page.locator('.sync-root:visible').count(), 0)
}
async function stop() {
  await page?.close().catch(() => {})
  if (host && host.exitCode === null && host.signalCode === null) {
    const exit = once(host, 'exit')
    host.kill('SIGTERM')
    const timer = setTimeout(() => host.kill('SIGKILL'), 10000)
    try {
      await exit
    } finally {
      clearTimeout(timer)
    }
  }
}
async function call(op, params = {}) {
  const data = { requestId: crypto.randomUUID(), ...(libraryId ? { libraryId } : {}), ...params }
  const reply = await page.evaluate(([op, input]) => globalThis.testKnowledge(op, input), [op, data])
  assert(reply.ok, op + ' ' + reply.error)
  return reply.data
}
async function add(config) {
  const { token } = await call('source.preview', { config })
  return (await call('source.save', { token, confirmed: true })).id
}
async function run(sourceId, status = 'success', extra = {}) {
  const { id } = await call('run.start', { sourceId, ...extra })
  const job = await until(async () => {
    const r = await call('run.get', { id })
    if (!['running', 'queued'].includes(r.status)) return r
  })
  assert.equal(job.status, status, JSON.stringify(job))
  return job
}
const rows = async (sourceId) => (await call('browse.list', { sourceId, kind: 'doc' })).items
const detail = (id, revision) => call('item.get', { id, ...(revision ? { revision } : {}) })
function pdf() {
  const stream = 'BT /F1 16 Tf 40 50 Td (Evidence 2026) Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 250] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
  ]
  let content = '%PDF-1.4\n'
  const indexes = []
  for (const [index, value] of objects.entries()) {
    indexes.push(content.length)
    content += index + 1 + ' 0 obj\n' + value + '\nendobj\n'
  }
  return (
    content +
    'xref\n0 6\n0000000000 65535 f \n' +
    indexes.map((v) => String(v).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n' +
    content.length +
    '\n%%EOF\n'
  )
}
async function test() {
  const wikiPort = await listen(wiki)
  await start()
  const suffix = crypto.randomUUID().slice(0, 8)
  const another = (await call('library.create', { name: '隔离 ' + suffix })).id
  libraryId = (await call('library.create', { name: 'A 同步 ' + suffix })).id

  const base = join(cwd, suffix)
  const folder = join(base, '原文')
  mkdirSync(folder, { recursive: true })
  const path = join(folder, '政策.md')
  writeFileSync(path, '政策第一版')
  writeFileSync(join(folder, '报告.pdf'), pdf())
  writeFileSync(join(folder, '损坏.pdf'), 'not a PDF')
  for (const format of ['doc', 'docx']) {
    const file = execFileSync(
      '/usr/bin/textutil',
      ['-convert', format, '-stdin', '-stdout', '-format', 'txt', '-inputencoding', 'UTF-8'],
      { env, input: '文档内容\n第二段' },
    )
    writeFileSync(join(folder, '文章.' + format), file)
  }
  const id = await add({ name: '参考', kind: 'local', location: folder, keep: true })
  await assert.rejects(call('source.get', { id, libraryId: another }))
  writeFileSync(join(folder, '保留.epub'), 'unsupported')
  writeFileSync(join(folder, '.DS_Store'), '')
  const firstJob = await run(id)
  assert.equal(firstJob.diff.counts['跳过'], 2)
  const failures = await call('source.files', { id, query: 'PDF', status: 'error' })
  assert.equal(failures.total, 1)
  assert.equal(failures.items[0].key, '损坏.pdf')
  assert(failures.items[0].error && failures.items[0].canOpen)
  const skipped = await call('run.files', { id: firstJob.id, kind: 'skipped', query: 'EPUB' })
  assert.equal(skipped.total, 1)
  assert.match(skipped.items[0].reason, /EPUB/)
  assert.equal((await call('source.inspect', { id, runId: firstJob.id })).skipped, 2)
  const unchanged = await run(id)
  assert.equal(unchanged.diff.unchanged, 5)
  assert.equal(unchanged.diff.unchangedErrors, 1)
  assert.match(unchanged.message, /上次失败未重试/)
  const retried = await run(id, 'success', { retryErrors: true })
  assert.equal(retried.diff.counts['重试提取'], 1)
  assert.equal(
    (await call('run.files', { id: retried.id, kind: 'error' })).items[0].docId,
    failures.items[0].id,
  )
  const docs = await rows(id)
  assert.equal(docs.length, 5)
  for (const row of docs) {
    const item = await detail(row.id)
    if (row.title === '损坏.pdf') assert.equal(item.status, 'error')
    else if (row.title === '报告.pdf') assert.match(item.text, /Evidence 2026/)
    else if (row.title.startsWith('文章.')) assert.match(item.text, /文档内容/)
  }
  const first = docs.find((d) => d.title === '政策.md')
  await call('item.change', { id: first.id, expectedRevision: first.version, tags: ['交付'] })
  const moved = join(folder, '新版.md')
  renameSync(path, moved)
  await run(id)
  assert.equal((await detail(first.id)).title, '新版.md')
  assert.equal((await detail(first.id)).tags[0].label, '交付')
  assert.equal((await detail(first.id)).text, '政策第一版')
  writeFileSync(moved, '政策第二版')
  copyFileSync(moved, path)
  await run(id)
  assert.equal((await detail(first.id)).text, '政策第二版')
  assert.equal((await detail(first.id, first.revision)).text, '政策第一版')
  assert.notEqual((await rows(id)).find((d) => d.title === '政策.md').id, first.id)
  assert.equal(readFileSync(path, 'utf8'), '政策第二版')
  const current = await detail(first.id)
  const tmp = join(base, '替换.tmp')
  writeFileSync(tmp, '身份不同的新资料')
  renameSync(tmp, moved)
  const conflict = await run(id, 'failed')
  assert.ok(conflict.diff.confirmation.reasons.length)
  assert.equal((await detail(first.id)).revision, current.revision)
  assert.equal((await detail(first.id)).text, '政策第二版')
  const accepted = await call('run.retry', {
    id: conflict.id,
    signature: conflict.diff.confirmation.signature,
    link: true,
  })
  await until(async () => (await call('run.get', { id: accepted.id })).status === 'success')
  assert.equal((await detail(first.id)).text, '身份不同的新资料')
  assert.equal((await detail(first.id, current.revision)).text, '政策第二版')
  console.log('13 改名保留标签，副本独立，换件须确认，确认后旧版可查')
  console.log('E02 DSH 本地接入、PDF、DOC、DOCX、损坏文件、移动复制、历史修订和跨库隔离通过')

  const script = join(base, 'wiki.mjs')
  writeFileSync(
    script,
    `
    import {readFileSync} from 'node:fs'
    if(process.env.ELECTRON_RUN_AS_NODE!=='1'||!process.versions.node)process.exit(3)
    const req=JSON.parse(readFileSync(0,'utf8'))
    const api='http://127.0.0.1:${wikiPort}/?cursor='+encodeURIComponent(req.cursor||'')
    const text=await (await fetch(api)).text()
    console.log(text)
    if(text.includes('partial-test')) {
      console.error('credential=synthetic-must-stay-private')
      process.exitCode=9
    }
  `,
  )
  const wikiId = await add({
    name: 'Wiki',
    kind: 'wiki',
    location: script,
    interpreter: 'node',
    mode: 'delta',
    timeout: 10,
  })
  const encode = (n, record) =>
    [
      { type: 'begin', schemaVersion: 1, mode: 'delta', batchId: 'batch-' + n },
      { externalId: 'stable', revision: String(n), ...record },
      { type: 'end', complete: true, count: 1, nextCursor: String(n) },
    ]
      .map((r) => JSON.stringify(r))
      .join('\n')
  const record = { type: 'upsert', title: '规范', format: 'text', content: 'Wiki v1' }
  payload = encode(1, record)
  await run(wikiId)
  const stable = (await rows(wikiId))[0]
  assert.equal((await detail(stable.id)).text, 'Wiki v1')
  payload = encode(2, record).split('\n').slice(0, 2).join('\n')
  await run(wikiId, 'failed')
  payload = encode(2, { ...record, title: '新规范', content: 'Wiki v2' })
  await run(wikiId)
  assert.deepEqual(calls, ['', '1', '1'])
  assert.equal((await detail(stable.id)).text, 'Wiki v2')
  const batch = [
    { type: 'begin', schemaVersion: 1, mode: 'delta', batchId: 'integrity' },
    { ...record, externalId: 'one', revision: '1', content: '批次一' },
    { ...record, externalId: 'two', revision: '1', content: '批次二' },
    { type: 'end', complete: true, count: 2, nextCursor: 'integrity' },
  ]
  const serialize = (xs) => xs.map((r) => JSON.stringify(r)).join('\n')
  payload = serialize([batch[0], { ...batch[1], content: 'partial-test' }])
  const incomplete = await run(wikiId, 'failed')
  assert.ok(!JSON.stringify(incomplete).includes('synthetic-must-stay-private'))
  assert.equal((await rows(wikiId)).length, 1)
  assert.equal((await detail(stable.id)).text, 'Wiki v2')
  payload = serialize(batch)
  const retry = await call('run.retry', { id: incomplete.id })
  await until(async () => (await call('run.get', { id: retry.id })).status === 'success')
  assert.deepEqual(calls.slice(-2), ['2', '2'])
  const recovered = await rows(wikiId)
  assert.equal(recovered.length, 3)
  const contents = await Promise.all(recovered.map(async (r) => (await detail(r.id)).text))
  assert.deepEqual(contents.sort(), ['Wiki v2', '批次一', '批次二'].sort())
  console.log('14 增量脚本异常退出后无半批数据或凭据泄露，恢复沿用旧游标恰好新增两份')
  payload = encode(3, { type: 'delete' })
  await run(wikiId)
  assert.equal((await rows(wikiId)).length, 2)
  assert.ok(!(await rows(wikiId)).some((r) => r.id === stable.id))
  console.log('E03 DSH Node 脚本、HTTP 增量、游标回滚、改名和删除通过')

  const repo = join(base, 'git')
  mkdirSync(repo)
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=DSH Fixture', '-c', 'user.email=test@example.invalid', ...args], {
      cwd: repo,
      env,
      stdio: 'pipe',
    })
  git('init', '-q', '-b', 'main')
  const origin = join(base, 'origin.git')
  git('init', '-q', '--bare', origin)
  const commit = () => {
    git('add', '-A')
    git('commit', '-qm', 'fixture')
    git('push', '-q', origin, 'main')
  }
  mkdirSync(join(repo, 'manual'))
  writeFileSync(join(repo, 'manual', 'git.md'), 'Git 原件')
  writeFileSync(join(repo, 'skip.md'), '范围之外')
  commit()
  const gitId = await add({ name: 'Git', kind: 'git', location: origin, subdir: 'manual' })
  await run(gitId)
  const imported = await rows(gitId)
  assert.equal(imported.length, 1)
  git('mv', 'manual/git.md', 'manual/new.md')
  commit()
  await run(gitId)
  assert.equal((await detail(imported[0].id)).title, 'new.md')
  assert.equal((await detail(imported[0].id)).text, 'Git 原件')
  console.log('E03 DSH Git 裸远端、子目录和移动追踪通过')

  const planned = await call('schedule.save', {
    name: '实时时钟',
    sourceId: id,
    rule: { kind: 'cron', cron: '* * * * *', timeZone: 'Asia/Shanghai' },
  })
  const due = (await call('schedule.get', { id: planned.id })).nextAt
  writeFileSync(moved, '由定时任务更新的正文')
  console.log('E04 等待真实 UTC 时刻', new Date(due).toISOString())
  await wait(Math.max(0, due - Date.now()))
  const automatic = await until(async () => {
    const result = await call('run.list', { scheduleId: planned.id })
    return result.items.find((r) => r.reason === 'schedule' && r.status === 'success')
  })
  assert(automatic.started >= due)
  assert.equal((await detail(first.id)).text, '由定时任务更新的正文')
  await call('schedule.change', { id: planned.id, expectedRevision: 1, action: 'pause' })
  console.log('E04 DSH 未打开知识面板的真实 Cron 触发通过，偏差', automatic.started - due, 'ms')
  await stop()
  await start()
  assert.equal((await detail(first.id)).text, '由定时任务更新的正文')
  assert.equal((await detail(first.id, first.revision)).text, '政策第一版')
  assert.equal((await call('schedule.get', { id: planned.id })).enabled, 0)
  console.log('E02/E04 DSH 重启后文档、版本、计划和暂停状态保留')
  await diagnosticsTest(base)
}
try {
  if (!installed) {
    const tgz = realpathSync(candidate)
    assert(tgz.endsWith('.tgz'))
    fixture.run(['plugin', '--profile', 'web', 'add', tgz], { timeout: 240000 })
  }
  const path = realpathSync(join(fixture.profile, 'node_modules/dsh-knowledge'))
  assert(path.startsWith(realpathSync(fixture.profile) + '/node_modules/'))
  assert.match(readFileSync(join(path, 'lib/host/worker.mjs'), 'utf8'), /ELECTRON_RUN_AS_NODE/)
  browser = await chromium.launch({ headless: true })
  if (process.argv.includes('--details')) {
    await start()
    libraryId = (await call('library.create', { name: 'A 细节 ' + crypto.randomUUID().slice(0, 6) })).id
    const dir = join(cwd, crypto.randomUUID())
    mkdirSync(dir)
    await diagnosticsTest(dir)
  } else await test()
} catch (error) {
  const safe = (value) =>
    String(value)
      .replace(/\?token=\S+/g, '?token=…')
      .slice(-1800)
  if (process.env.DSH_TEST_DEBUG && page && !page.isClosed())
    console.error(safe(await page.locator('body').innerText()))
  console.error(safe(error.stack), safe(diagnostics))
  process.exitCode = 1
} finally {
  await browser?.close()
  await stop()
  wiki.closeAllConnections()
  wiki.close()
  model.closeAllConnections()
  model.close()
  if (!installed) rmSync(fixture.root, { recursive: true, force: true })
}

async function diagnosticsTest(base) {
  const local = async (name, entries) => {
    const dir = join(base, name)
    mkdirSync(dir)
    for (const [key, body] of entries) writeFileSync(join(dir, key), body)
    const id = await add({ name, kind: 'local', location: dir, keep: false })
    const job = await run(id)
    return { id, dir, job }
  }
  const find = async (query, id) =>
    until(async () =>
      (await call('search', { query, raw: true, localOnly: true })).items.find((r) => r.id === id),
    )
  const files = (id, query = '', page = 1) => call('source.files', { id, query, page })
  const broken = await local('诊断样本', [
    ['手册.md', '交付时间 CEDAR982'],
    ['损坏.pdf', 'bad PDF'],
    ['封面.bmp', 'fake'],
  ])
  const counts = broken.job.diff.counts
  assert.deepEqual([counts['新增'], counts['提取失败'], counts['跳过']], [2, 1, 1])
  assert.match((await call('run.files', { id: broken.job.id, kind: 'error' })).items[0].reason, /损坏/)
  assert.match((await call('run.files', { id: broken.job.id, kind: 'skipped' })).items[0].reason, /BMP/)
  await find('CEDAR982', (await files(broken.id, '手册')).items[0].id)
  const bytes = await scannedPDF(browser)
  const scanned = await local('扫描样本', [['扫描件.pdf', bytes]])
  const path = join(scanned.dir, '扫描件.pdf')
  const initial = (await files(scanned.id)).items[0]
  assert.equal(initial.status, 'error')
  assert.match(initial.error, /文字层/)
  assert.equal(initial.ocr, true)
  assert.equal((await run(scanned.id)).diff.unchangedErrors, 1)
  const retry = await run(scanned.id, 'success', { retryErrors: true })
  assert.equal(retry.diff.counts['重试提取'], 1)
  assert.equal((await call('run.files', { id: retry.id, kind: 'error' })).items[0].docId, initial.id)
  assert.deepEqual(readFileSync(path), bytes)
  writeFileSync(path, pdf())
  await run(scanned.id)
  assert.equal((await call('source.get', { id: scanned.id })).errors, 0)
  await find('Evidence', initial.id)
  assert.equal(readFileSync(path, 'utf8'), pdf())
  const ocr = await local('识别样本', [['双语材料.pdf', bytes]])
  const candidate = (await files(ocr.id)).items[0]
  const input = { id: ocr.id, docId: candidate.id, revision: candidate.revision }
  await assert.rejects(call('source.ocr', input), /确认/)
  await assert.rejects(call('source.ocr', { ...input, confirmed: true, revision: 'stale' }), /更新/)
  const capabilities = await call('source.ocrStatus')
  assert.ok(capabilities.available, capabilities.message)
  const many = await local('分页样本', [
    ...Array.from({ length: 104 }, (_, n) => ['A资料' + n + '.md', '手册数据 ' + n]),
    ['终验报告.txt', '归档样本'],
  ])
  assert.equal((await files(many.id, '', 6)).items.at(-1).key, '终验报告.txt')
  assert.equal((await files(many.id, '终验')).total, 1)
  assert.equal((await call('run.files', { id: many.job.id, query: '终验' })).total, 1)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const click = async (name) => button(name).click()
  const latest = () => page.locator('.sync-small').first().click()
  const back = () => click('返回上一级')
  const source = async (name) => {
    await click('查看知识源详情 ' + name)
    await page.getByLabel('搜索同步文件').waitFor()
    assert.equal(await page.locator('.sync-root [role=dialog]').count(), 0)
  }
  const tooltip = async (name) => {
    const b = button(name)
    const t = page.getByRole('tooltip', { name, exact: true })
    const visible = async () => {
      await t.waitFor()
      const box = await t.boundingBox()
      const viewport = page.viewportSize()
      assert.ok(
        box.x >= 0 &&
          box.y >= 0 &&
          box.x + box.width <= viewport.width &&
          box.y + box.height <= viewport.height,
      )
    }
    await b.hover()
    await visible()
    await page.mouse.move(1, 1)
    await b.evaluate((e) => e.blur())
    await page.keyboard.press('Shift')
    await b.focus()
    await visible()
  }
  await click('知识库')
  const library = await call('library.info')
  await button('切换知识库').first().click()
  await click(library.name)
  await click('查看知识源')
  await page.addStyleTag({
    content: '.dsk-root:has(> .k-app) {width:390px!important;height:660px!important; flex:none!important;}',
  })
  await button('打开知识库导航').waitFor()
  await source('诊断样本')
  await tooltip('重新提取上次失败的文件')
  await click('只看提取失败的文件')
  await button('用系统应用打开 损坏.pdf').waitFor()
  await latest()
  await page.locator('.sync-detail').getByText('完成，有异常', { exact: true }).first().waitFor()
  await page.getByText('可用 1', { exact: true }).waitFor()
  const overview = page.locator('.sync-overview')
  assert(await overview.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  assert.equal(await button('展开运行信息').getAttribute('aria-expanded'), 'false')
  await tooltip('展开跳过原因')
  await page.keyboard.press('Enter')
  await overview.locator('.sync-reasons').getByText(/BMP/).waitFor()
  assert(await overview.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await click('收起跳过原因')
  await click('查看本次提取失败的文件')
  const error = page.locator('.sync-change .sync-error').first()
  await error.locator('svg').waitFor()
  const [red, green, blue] = await error.evaluate((el) =>
    getComputedStyle(el).color.match(/\d+/g).map(Number),
  )
  assert.ok(red > green && red > blue)
  await click('查看本次跳过的文件')
  await page.locator('.sync-change .sync-status[data-tone="warn"] svg').waitFor()
  await page.locator('.sync-change').getByText(/BMP/).waitFor()
  await back()
  assert.equal(await page.getByLabel('筛选文件状态').inputValue(), 'error')
  await back()
  console.log('10 实际面板红字、警告图标、提取失败和跳过原因区分，成功文件可搜')
  await source('识别样本')
  await click('在本机识别 双语材料.pdf')
  await page
    .locator('.sync-recognize')
    .getByText(/macOS Vision/)
    .waitFor()
  await click('取消本机文字识别')
  assert.equal((await detail(candidate.id)).revision, candidate.revision)
  await click('在本机识别 双语材料.pdf')
  await click('确认在本机运行 OCR')
  await page
    .locator('.sync-files [role=status]')
    .getByText(/已识别 1 页/)
    .waitFor({ timeout: 115000 })
  const result = await detail(candidate.id)
  assert.equal(result.status, 'available')
  assert.match(result.text, /Delivery/i)
  assert.match(result.text, /观察|分鐘|分钟/)
  assert.deepEqual(result.extraction.ocrPages, [1])
  assert.equal(result.segments[0].location, '第 1 页')
  assert.equal((await call('source.get', { id: ocr.id })).errors, 0)
  assert.deepEqual(readFileSync(join(ocr.dir, '双语材料.pdf')), bytes)
  await find('Delivery', candidate.id)
  assert.equal((await run(ocr.id)).diff.unchanged, 1)
  assert.equal((await detail(candidate.id)).revision, result.revision)
  await back()
  console.log('11 扫描件常规跳过、手动重试、外部补文字层、本机 Vision 明示确认与识别均通过')
  await source('分页样本')
  const inputs = page.getByLabel('搜索同步文件')
  await inputs.fill('资料')
  await page.locator('.sync-files h3').getByText('同步文件 · 104').waitFor()
  await tooltip('下一页文件')
  await click('下一页文件')
  await page
    .locator('.sync-files .sync-footer')
    .getByText(/第 2 页/)
    .waitFor()
  await latest()
  await page.getByLabel('搜索变更文件').waitFor()
  await tooltip('返回上一级')
  await tooltip('下一页文件')
  await click('下一页文件')
  await page
    .locator('.sync-files .sync-footer')
    .getByText(/第 2 页/)
    .waitFor()
  await page.locator('.sync-change').first().waitFor()
  const bounds = await page.locator('.sync-file-scroll').evaluate((el) => {
    const panel = el.closest('.k-app')
    return [
      el.clientHeight,
      el.scrollHeight,
      el.scrollWidth - el.clientWidth,
      panel.clientWidth,
      panel.clientHeight,
    ]
  })
  assert.ok(bounds[0] < 320 && bounds[1] > bounds[0] && bounds[2] <= 1, JSON.stringify(bounds))
  assert.deepEqual(bounds.slice(3), [390, 660])
  await click('上一页文件')
  await page.getByLabel('搜索变更文件').fill('终验')
  const open = '用系统应用打开 终验报告.txt'
  await button(open).waitFor()
  const captured = () =>
    existsSync(opened)
      ? readFileSync(opened, 'utf8')
          .trim()
          .split('\n')
          .map((x) => JSON.parse(x))
      : []
  assert.ok(
    existsSync(ready) && readFileSync(ready, 'utf8') === String(host.pid),
    'OS open capture must be active inside the worker',
  )
  const original = join(many.dir, '终验报告.txt')
  const real = realpathSync(original)
  await click(open)
  await until(() => captured().length === 1)
  assert.deepEqual(captured()[0], [real])
  await back()
  await inputs.waitFor()
  assert.equal(await inputs.inputValue(), '资料')
  await page
    .locator('.sync-files .sync-footer')
    .getByText(/第 2 页/)
    .waitFor()
  console.log('04 知识库 390 × 660，悬浮和键盘气泡、内部滚动、下钻保留搜索和页码', bounds)
  await inputs.fill('终验')
  await click(open)
  await until(() => captured().length === 2)
  assert.deepEqual(captured()[1], [real])
  renameSync(original, join(base, '已移走.md'))
  await click(open)
  await page
    .locator('.sync-files [role=alert]')
    .getByText(/重新同步/)
    .waitFor()
  writeFileSync(original, '无关同名文件')
  await click(open)
  await page.locator('.sync-files [role=alert]').getByText(/替换/).waitFor()
  assert.equal(captured().length, 2)
  console.log('12 来源和运行均能跨页找到第 105 份原件，系统打开参数已拦截核对，移走和同名替换均拒绝打开')
  if (process.argv.includes('--verify-default-app')) {
    // Explicit opt-in for the real LaunchServices check. Only the synthetic
    // text fixture is restored. No change to the user's default application.
    renameSync(join(base, '已移走.md'), original)
    assert.equal(readFileSync(real, 'utf8'), '归档样本')
    assert.ok(real.startsWith(realpathSync(fixture.cwd) + '/'))
    execFileSync('/usr/bin/open', ['-g', real], { env, timeout: 10000 })
    console.log('12 macOS 已接受使用后台默认应用打开合成「终验报告.txt」的请求')
  }
}
