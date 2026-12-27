// macOS DSH Tauri 0.3.0-rc.4. Run after building and packing the local plugin:
// node scripts/test-live-sync.mjs /absolute/path/to/dsh-knowledge-0.4.0.tgz
// The isolated host owns the timer. The browser never opens the Knowledge panel.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import {
  copyFileSync,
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

const candidate = process.argv[2]
assert(candidate, 'Pass a built candidate .tgz')
const installed = candidate === '--installed'
const fixture = isolated(installed ? process.argv[3] : undefined)
const { cwd, env } = fixture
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
  host = fixture.start(
    ['--profile', 'web', '--patch', overlay(fixture), '--no-open', '--port', String(port)],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  for (const stream of [host.stdout, host.stderr])
    stream.on('data', (data) => {
      diagnostics += String(data)
    })
  const url = await until(() => diagnostics.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+/)?.[0])
  assert.equal(new URL(url).port, String(port))
  page = await browser.newPage({ locale: 'en-US' })
  await page.goto(url)
  await page.waitForFunction(() => typeof globalThis.testKnowledge === 'function')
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
  libraryId = (await call('library.create', { name: '同步 ' + suffix })).id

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
  const moved = join(folder, '新版.md')
  renameSync(path, moved)
  await run(id)
  assert.equal((await detail(first.id)).title, '新版.md')
  assert.equal((await detail(first.id)).text, '政策第一版')
  writeFileSync(moved, '政策第二版')
  copyFileSync(moved, path)
  await run(id)
  assert.equal((await detail(first.id)).text, '政策第二版')
  assert.equal((await detail(first.id, first.revision)).text, '政策第一版')
  assert.notEqual((await rows(id)).find((d) => d.title === '政策.md').id, first.id)
  assert.equal(readFileSync(path, 'utf8'), '政策第二版')
  console.log('E02 DSH 本地接入、PDF、DOC、DOCX、损坏文件、移动复制、历史修订和跨库隔离通过')

  const script = join(base, 'wiki.mjs')
  writeFileSync(
    script,
    `
    import {readFileSync} from 'node:fs'
    if(process.env.ELECTRON_RUN_AS_NODE!=='1'||!process.versions.node)process.exit(3)
    const req=JSON.parse(readFileSync(0,'utf8'))
    const api='http://127.0.0.1:${wikiPort}/?cursor='+encodeURIComponent(req.cursor||'')
    console.log(await (await fetch(api)).text())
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
  payload = encode(3, { type: 'delete' })
  await run(wikiId)
  assert.equal((await rows(wikiId)).length, 0)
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
  await test()
} catch (error) {
  const safe = (value) =>
    String(value)
      .replace(/\?token=\S+/g, '?token=…')
      .slice(-1800)
  console.error(safe(error.stack), safe(diagnostics))
  process.exitCode = 1
} finally {
  await browser?.close()
  await stop()
  wiki.closeAllConnections()
  wiki.close()
  if (!installed) rmSync(fixture.root, { recursive: true, force: true })
}
