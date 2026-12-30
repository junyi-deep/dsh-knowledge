import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fsPromises from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import {
  mkdtempSync,
  rmSync,
  unlinkSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  renameSync,
  cpSync,
  symlinkSync,
  existsSync,
  readdirSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { join, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { createSync } from '../src/sync/index.ts'
import { timing, upcoming } from '../src/sync/time.ts'

const root = mkdtempSync(join(tmpdir(), '知识 同步-'))
const folder = join(root, '资料')
const dir = join(root, 'profile')
mkdirSync(dir)
mkdirSync(folder)
const db = new DatabaseSync(join(dir, 'catalog.sqlite'))
db.exec(
  'PRAGMA foreign_keys=ON; CREATE TABLE fixture(id TEXT PRIMARY KEY,sourceId TEXT,revision TEXT,status TEXT,data TEXT)',
)
let credential = 'fake-token-one'
const opened = []
const environment = {
  db,
  dir,
  openFile: async (file) => {
    opened.push(file)
  },
  hasLibrary: (l) => ['a', 'b'].includes(l),
  resolveCredential: async (key) => (key === 'TEST_TOKEN' ? credential : undefined),
  ingest: (item) => {
    assert(db.isTransaction)
    db.prepare('INSERT OR REPLACE INTO fixture VALUES (?,?,?,?,?)').run(
      item.id,
      item.sourceId,
      item.revision,
      item.status,
      JSON.stringify(item),
    )
  },
}
let sync = createSync(environment)
const q = (op, arg = {}) => sync.call(op, { libraryId: 'a', requestId: crypto.randomUUID(), ...arg })
const one = (sql, ...args) => db.prepare(sql).get(...args)
const doc = (id, key) => one('SELECT * FROM sync_docs WHERE sourceId=? AND key=?', id, key)
const cursor = (id) => one('SELECT cursor FROM sync_sources WHERE id=?', id).cursor
const body = (id) => JSON.parse(one('SELECT data FROM fixture WHERE id=?', id).data)
async function source(config, extra = {}) {
  const { token } = await q('source.preview', { config, ...extra })
  return (await q('source.save', { token, confirmed: true })).id
}
async function waitFor(probe) {
  const until = Date.now() + 20000
  while (Date.now() < until) {
    const ready = await probe()
    if (ready) return ready
    await delay(20)
  }
  throw new Error('等待同步超时')
}
function finished(id, status = 'success') {
  return waitFor(async () => {
    const job = await q('run.get', { id })
    if (['running', 'queued'].includes(job.status)) return
    assert.equal(job.status, status, JSON.stringify(job))
    return job
  })
}
const run = async (sourceId, status, extra = {}) =>
  finished((await q('run.start', { sourceId, ...extra })).id, status)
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

const service = createServer()
async function files() {
  const markdown = join(folder, '知识.md')
  writeFileSync(markdown, '原始段落')
  writeFileSync(join(folder, '测试.pdf'), pdf())
  writeFileSync(join(folder, '加密或损坏.pdf'), 'invalid')
  writeFileSync(join(folder, '.env.txt'), 'should skip')
  symlinkSync(markdown, join(folder, '链接.md'))
  if (process.platform === 'darwin')
    for (const format of ['doc', 'docx']) {
      const file = execFileSync(
        '/usr/bin/textutil',
        ['-convert', format, '-stdin', '-stdout', '-format', 'txt', '-inputencoding', 'UTF-8'],
        { input: '转换测试文本\n第二段' },
      )
      writeFileSync(join(folder, '文章.' + format), file)
    }
  const id = await source({ name: '资料', kind: 'local', location: folder, keep: true })
  await assert.rejects(q('source.get', { libraryId: 'b', id }))
  await assert.rejects(q('source.preview', { config: { kind: 'local', name: '私有', location: dir } }))
  const initial = await run(id)
  assert.equal(initial.diff.counts['提取失败'], 1)
  assert.equal(initial.diff.counts['跳过'], 2)
  const pdfItem = body(doc(id, '测试.pdf').id)
  assert.match(pdfItem.text, /Evidence 2026/)
  assert.equal(pdfItem.segments[0].location, '第 1 页')
  if (process.platform === 'darwin')
    for (const format of ['doc', 'docx']) {
      const item = body(doc(id, '文章.' + format).id)
      assert.match(item.segments[1].text, /第二段/)
    }
  const first = doc(id, '知识.md')
  assert.equal(readFileSync(first.path, 'utf8'), '原始段落')
  writeFileSync(markdown, '修订后段落')
  await run(id)
  const changed = doc(id, '知识.md')
  assert.equal(changed.id, first.id)
  assert.notEqual(changed.revision, first.revision)
  assert.equal(readFileSync(first.path, 'utf8'), '原始段落')
  const nested = join(folder, '目录')
  mkdirSync(nested)
  renameSync(markdown, join(nested, '更名.md'))
  await run(id)
  assert.equal(doc(id, '目录/更名.md').id, first.id)
  cpSync(join(nested, '更名.md'), markdown)
  await run(id)
  assert.notEqual(doc(id, '知识.md').id, first.id)
  const replacement = join(folder, '替换.tmp')
  writeFileSync(replacement, '替换内容')
  renameSync(replacement, markdown)
  const conflict = await run(id, 'failed')
  const oldId = doc(id, '知识.md').id
  await finished(
    (await q('run.retry', { id: conflict.id, signature: conflict.diff.confirmation.signature, link: false }))
      .id,
  )
  assert.notEqual(doc(id, '知识.md').id, oldId)
  assert.equal(body(oldId).status, 'deleted')
  renameSync(folder, folder + '-offline')
  await run(id, 'failed')
  assert.equal(doc(id, '目录/更名.md').status, 'available')
  renameSync(folder + '-offline', folder)
  assert.equal(readFileSync(markdown, 'utf8'), '替换内容')
  console.log('本地：PDF、Word、修订、移动、复制、人工换件、挂载恢复通过')
  return id
}

async function wiki() {
  let incoming
  let payload
  let stalled = false
  let count = 0
  service.on('request', (req, res) => {
    count++
    if (stalled) return
    incoming = req.headers.authorization
    res.end(payload)
  })
  await new Promise((resolve) => service.listen(0, '127.0.0.1', resolve))
  const path = join(root, 'fetch.mjs')
  const program = `
    import {readFileSync} from 'node:fs'
    const request=JSON.parse(readFileSync(0,'utf8'))
    if (!request.sourceId || !('cursor' in request)) process.exit(3)
    console.error(process.env.DSH_KNOWLEDGE_TOKEN)
    const r=await fetch('http://127.0.0.1:${service.address().port}/',{headers:{Authorization:process.env.DSH_KNOWLEDGE_TOKEN}})
    console.log(await r.text())
  `
  writeFileSync(path, program)
  const config = {
    name: '团队脚本',
    kind: 'wiki',
    location: path,
    credential: 'TEST_TOKEN',
    mode: 'delta',
    timeout: 4,
  }
  const initial = await q('source.preview', { config })
  await assert.rejects(q('source.save', { token: initial.token }))
  assert.equal(count, 0)
  const { id } = await q('source.save', { token: initial.token, confirmed: true })
  const record = {
    type: 'upsert',
    externalId: 'stable',
    revision: '1',
    title: '项目',
    format: 'markdown',
    content: '正文',
  }
  function encode(mode, records, seq) {
    return [
      { type: 'begin', schemaVersion: 1, batchId: 'batch-' + seq, mode },
      ...records,
      { type: 'end', count: records.length, complete: true, nextCursor: String(seq) },
    ]
      .map((r) => JSON.stringify(r))
      .join('\n')
  }
  payload = encode('delta', [record], 1)
  await run(id)
  assert.equal(incoming, credential)
  const first = doc(id, 'stable')
  assert.equal(cursor(id), '1')
  payload = payload.split('\n').slice(0, -1).join('\n')
  credential = 'fake-token-two'
  await run(id, 'failed')
  assert.equal(incoming, credential)
  assert.equal(cursor(id), '1')
  payload = encode('delta', [record, record], 2)
  await run(id, 'failed')
  payload = encode('delta', [{ ...record, content: credential }], 2)
  await run(id, 'failed')
  assert(!JSON.stringify(await q('run.list')).includes('fake-token'))
  assert.equal(cursor(id), '1')
  payload = encode('delta', [{ ...record, title: '项目更名', content: '新正文', revision: '2' }], 2)
  await run(id)
  assert.equal(doc(id, 'stable').id, first.id)
  assert.notEqual(doc(id, 'stable').revision, first.revision)
  assert.equal(cursor(id), '2')
  payload = encode('delta', [{ type: 'delete', externalId: 'stable', revision: '3' }], 3)
  await run(id)
  assert.equal(doc(id, 'stable').status, 'deleted')
  assert.equal(cursor(id), '3')
  // A stale client cannot replay a past upsert over an explicit deletion.
  payload = encode('delta', [{ ...record, revision: '2' }], 4)
  await run(id, 'failed')
  assert.equal(cursor(id), '3')
  assert.equal(doc(id, 'stable').status, 'deleted')
  payload = encode('delta', [{ ...record, revision: '4' }], 4)
  await run(id)
  assert.equal(doc(id, 'stable').id, first.id)
  assert.equal(doc(id, 'stable').status, 'available')
  // Simulate an exception after the first item was ingested in the transaction.
  db.exec(
    `CREATE TRIGGER fail_ingest BEFORE INSERT ON fixture WHEN json_extract(new.data,'$.title')='模拟提交失败' BEGIN SELECT RAISE(ABORT,'fixture'); END`,
  )
  payload = encode(
    'delta',
    [
      { ...record, revision: '5', content: '不应提交' },
      { ...record, externalId: 'second', title: '模拟提交失败' },
    ],
    5,
  )
  await run(id, 'failed')
  db.exec('DROP TRIGGER fail_ingest')
  assert.equal(cursor(id), '4')
  assert.equal(body(first.id).text, '正文')
  assert(!doc(id, 'second'))
  payload = encode('delta', [{ ...record, revision: '5', content: '更正后重试' }], 5)
  await run(id)
  assert.equal(body(first.id).text, '更正后重试')
  const full = await source({ ...config, name: '全量', mode: 'full' })
  payload = encode('full', [record], 1)
  await run(full)
  payload = encode('full', [], 2)
  const reduction = await run(full, 'failed')
  assert(reduction.diff.confirmation)
  assert.equal(cursor(full), '1')
  assert.equal(doc(full, 'stable').status, 'available')
  payload = encode('full', [record], 3)
  stalled = true
  const running = await q('run.start', { sourceId: full })
  await waitFor(() => one("SELECT * FROM sync_runs WHERE id=? AND status='running'", running.id))
  const queued = await q('run.start', { sourceId: full })
  assert.equal((await q('run.start', { sourceId: full })).id, queued.id)
  await q('run.cancel', { id: running.id })
  await finished(running.id, 'canceled')
  await q('source.change', { id: full, action: 'disable', expectedRevision: 1 })
  await finished(queued.id, 'canceled')
  stalled = false
  assert.equal(cursor(full), '1')
  writeFileSync(path, program + '\n// changed')
  assert.match((await run(id, 'failed')).message, /重新/)
  assert.equal(cursor(id), '5')
  console.log('脚本：本地 HTTP、确认、增量、全量、游标、凭据轮换、取消及脚本变化通过')
}

async function streamingPull() {
  const path = join(root, '流式拉取.mjs')
  const control = join(root, '拉取场景')
  const stage = join(dir, 'staging', 'sync')
  writeFileSync(
    path,
    `
    import { readFileSync } from 'node:fs'
    import { once } from 'node:events'
    import { setTimeout as wait } from 'node:timers/promises'
    const mode=()=>readFileSync(process.argv[2],'utf8')
    const task=mode()
    const {cursor}=JSON.parse(readFileSync(0,'utf8'))
    const write=async bytes=>{ if(!process.stdout.write(bytes))await once(process.stdout,'drain') }
    const send=record=>write(JSON.stringify(record)+'\\r\\n')
    const count=task==='large'||task==='hold'?10:1
    const revision=cursor?'2':'1'
    await send({type:'begin',mode:'delta',schemaVersion:1,batchId:'batch-'+revision})
    for(let i=0;i<count;i++){
      const data={type:'upsert',externalId:'doc'+i,revision,title:'跨块记录'+i,format:'text',
        content: count===1?'内容已变化':'文'.repeat(400000)+i}
      const line=Buffer.from(JSON.stringify(data)+'\\r\\n')
      if(i===0){
        const split=line.indexOf('跨')+1
        await write(line.subarray(0,split))
        await wait(20)
        await write(line.subarray(split))
        if(task==='hold')while(mode()==='hold')await wait(20)
        if(task==='hang')await wait(60000)
      }else await write(line)
    }
    if(task==='bad-utf8')await write(Buffer.from([255,10]))
    if(task!=='incomplete')await write(JSON.stringify({type:'end',complete:true,count:task==='wrong-count'?0:count,nextCursor:revision}))
    if(task==='wrong-count'){await write('\\n');await wait(60000)}
    if(task==='extra')await write('\\n{}\\n')
    if(task==='exit')process.exitCode=7
  `,
  )
  const config = {
    kind: 'wiki',
    name: '分批拉取',
    location: path,
    args: [control],
    mode: 'delta',
    timeout: 15,
    maxMB: 1,
  }
  writeFileSync(control, 'large')
  const { token } = await q('source.preview', { config })
  const preview = await q('source.test', { token, confirmed: true })
  assert.equal(preview.count, 10)
  assert.equal(preview.examples[0], '跨块记录0')
  await waitFor(() => !sync.busy())
  assert.deepEqual(readdirSync(stage), [])
  const { id } = await q('source.save', { token, confirmed: true })
  writeFileSync(control, 'hold')
  const running = await q('run.start', { sourceId: id })
  const working = join(stage, running.id)
  // Observe the first body on disk while the child is deliberately withholding
  // all later records. Neither the mapping nor its cursor is published yet.
  await waitFor(() => existsSync(working) && readdirSync(working).length > 0)
  assert(!doc(id, 'doc0'))
  assert.equal(cursor(id), null)
  writeFileSync(control, 'continue')
  await finished(running.id)
  assert.equal(cursor(id), '1')
  const last = doc(id, 'doc9')
  assert(body(last.id).text === '文'.repeat(400000) + '9', '最后一条拉取记录正文必须完整')
  assert(readFileSync(last.path).length > 1024 * 1024)
  assert.equal(one('SELECT count(*) n FROM sync_docs WHERE sourceId=?', id).n, 10)
  for (const test of ['incomplete', 'wrong-count', 'bad-utf8', 'extra', 'exit']) {
    writeFileSync(control, test)
    const failed = await run(id, 'failed')
    if (test === 'wrong-count') assert.match(failed.message, /记录数不匹配/)
    assert.equal(cursor(id), '1')
    assert.equal(doc(id, 'doc0').remote, '1')
    await waitFor(() => !sync.busy())
    assert.deepEqual(readdirSync(stage), [])
  }
  const slow = await source({ ...config, name: '超时拉取', timeout: 1 })
  writeFileSync(control, 'hang')
  assert.match((await run(slow, 'failed')).message, /拉取脚本超时/)
  assert.equal(cursor(slow), null)
  await waitFor(() => !sync.busy())
  assert.deepEqual(readdirSync(stage), [])
  const canceled = await q('run.start', { sourceId: id })
  const temp = join(stage, canceled.id)
  await waitFor(() => existsSync(temp) && readdirSync(temp).length > 0)
  await q('run.cancel', { id: canceled.id })
  await finished(canceled.id, 'canceled')
  await waitFor(() => !sync.busy())
  assert.equal(cursor(id), '1')
  assert.deepEqual(readdirSync(stage), [])
  console.log('拉取脚本：旧 1 MiB 配置接收 12 MB、逐条暂存、UTF-8、协议错误、失败退出、超时与取消通过')
}

async function git() {
  const repo = join(root, '仓库')
  const origin = join(root, 'origin.git')
  mkdirSync(repo)
  const exec = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'init.defaultBranch=main',
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'core.hooksPath=/dev/null',
        ...args,
      ],
      {
        cwd: repo,
        env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
        stdio: 'pipe',
      },
    )
  const publish = () => {
    exec('add', '.')
    exec('commit', '-qm', 'update')
    exec('push', '-q', '--force', origin, 'HEAD:main')
  }
  exec('init', '-q')
  exec('init', '-q', '--bare', origin)
  mkdirSync(join(repo, 'docs'))
  const a = join(repo, 'docs', 'a.md'),
    b = join(repo, 'docs', 'b.md')
  writeFileSync(a, '文档 A')
  writeFileSync(b, '文档 B')
  writeFileSync(join(repo, 'secret.txt'), 'outside')
  publish()
  const id = await source({ kind: 'git', location: origin, subdir: 'docs', name: '规范' })
  await run(id)
  const first = doc(id, 'docs/a.md')
  assert.equal(doc(id, 'secret.txt'), undefined)
  renameSync(a, join(repo, 'docs', '更名.md'))
  unlinkSync(b)
  publish()
  await run(id)
  assert.equal(doc(id, 'docs/更名.md').id, first.id)
  assert.equal(doc(id, 'docs/b.md').status, 'deleted')
  const good = cursor(id)
  renameSync(origin, origin + '.off')
  await run(id, 'failed')
  assert.equal(cursor(id), good)
  renameSync(origin + '.off', origin)
  exec('checkout', '--orphan', 'other')
  writeFileSync(b, '替换')
  publish()
  assert((await run(id, 'failed')).diff.confirmation)
  assert.equal(cursor(id), good)
  assert.equal(exec('status', '--porcelain').toString(), '')
  console.log('Git：独立远端、子目录、重命名、删除、故障隔离和历史改写通过')
}

async function storagePaths() {
  await sync.close()
  const base = join(root, '同步存储测试')
  const cacheDir = join(base, '共享缓存')
  const primary = join(base, '个人库')
  const secondary = join(base, '其他库')
  const backups = join(base, '备份')
  const control = join(base, '控制')
  const alias = join(root, '别名')
  const oldStage = join(dir, 'staging', 'sync')
  const stage = join(cacheDir, 'staging', 'sync')
  const oldFile = join(oldStage, 'legacy.txt')
  for (const path of [cacheDir, primary, secondary, backups, control, oldStage, stage]) {
    mkdirSync(path, { recursive: true })
    writeFileSync(join(path, 'private.md'), '不可导入')
  }
  symlinkSync(base, alias)
  writeFileSync(oldFile, '旧位置')
  writeFileSync(join(base, '新资料.md'), '独立存储的原件')
  if (process.platform === 'darwin') cpSync(join(folder, '文章.docx'), join(base, '文档.docx'))
  let offline = false
  const owner = join(cacheDir, '.dsh-knowledge-owner')
  writeFileSync(owner, 'different disk')
  let swapBeforeCommit = false
  let foreignFile
  const host = {
    ...environment,
    cacheDir,
    checkedCache: () => {
      if (swapBeforeCommit && existsSync(stage) && readdirSync(stage).length) {
        swapBeforeCommit = false
        const runId = readdirSync(stage)[0]
        renameSync(cacheDir, join(root, '离线原缓存'))
        mkdirSync(join(stage, runId), { recursive: true })
        writeFileSync(owner, 'different disk')
        foreignFile = join(stage, runId, '保留.txt')
        writeFileSync(foreignFile, '其他设备')
      }
      if (readFileSync(owner, 'utf8') !== 'mine') throw new Error('wrong owner')
      return cacheDir
    },
    libraryDir: (id) => {
      if (offline) throw new Error('unavailable ' + primary)
      return id === 'a' ? primary : secondary
    },
    privateDirs: () => [control, secondary, join(alias, '备份'), join(base, '尚未创建', '子目录')],
  }
  // Do not follow the path alone if a different external disk is now mounted.
  sync = createSync(host)
  sync.start()
  await waitFor(() => !sync.busy())
  assert.equal(readFileSync(join(stage, 'private.md'), 'utf8'), '不可导入')
  await assert.rejects(
    q('source.preview', { config: { name: '缓存离线', kind: 'local', location: base } }),
    /缓存目录/,
  )
  await sync.close()
  writeFileSync(owner, 'mine')
  // The root is legitimate, but an intermediate symlink must not redirect cleanup.
  const redirected = join(root, '其他暂存')
  const staging = join(cacheDir, 'staging')
  renameSync(staging, redirected)
  symlinkSync(redirected, staging)
  sync = createSync(host)
  sync.start()
  await waitFor(() => !sync.busy())
  assert.equal(readFileSync(join(redirected, 'sync', 'private.md'), 'utf8'), '不可导入')
  await sync.close()
  unlinkSync(staging)
  renameSync(redirected, staging)
  sync = createSync(host)
  sync.start()
  assert(sync.busy())
  await waitFor(() => !sync.busy())
  assert(!existsSync(stage))
  assert.equal(readFileSync(oldFile, 'utf8'), '旧位置')
  for (const path of [
    dir,
    cacheDir,
    primary,
    secondary,
    backups,
    control,
    join(alias, '其他库', 'private.md'),
  ]) {
    await assert.rejects(
      q('source.preview', { config: { name: '私有', kind: 'local', location: path } }),
      /不能导入/,
    )
  }
  await assert.rejects(
    q('source.preview', { config: { name: '备份仓库', kind: 'git', location: backups } }),
    /不能导入/,
  )
  await assert.rejects(
    q('source.preview', {
      config: { name: '内部脚本', kind: 'wiki', location: join(primary, 'private.md') },
    }),
    /不能导入/,
  )
  const checking = q('source.preview', {
    config: { name: '上层目录', kind: 'local', location: base, keep: true },
  })
  assert(sync.busy())
  const preview = await checking
  assert(!sync.busy())
  assert.equal(preview.count, process.platform === 'darwin' ? 2 : 1)
  assert.equal(preview.skipped, 5)
  const { id } = await q('source.save', { token: preview.token })
  // Force only the publication syscall to behave as if cache and library were
  // on different volumes. The fallback still copies and verifies real files.
  const link = fsPromises.link
  let crossings = 0
  try {
    fsPromises.link = async (from, to) => {
      assert(from.startsWith(stage + sep))
      assert(to.startsWith(join(primary, 'raw', 'originals') + sep))
      crossings++
      throw Object.assign(new Error('different volumes'), { code: 'EXDEV' })
    }
    syncBuiltinESMExports()
    const pending = await q('run.start', { sourceId: id })
    assert(sync.busy())
    await finished(pending.id)
  } finally {
    fsPromises.link = link
    syncBuiltinESMExports()
  }
  assert.equal(crossings, preview.count)
  await waitFor(() => !sync.busy())
  assert.deepEqual(readdirSync(stage), [])
  assert.equal(readFileSync(doc(id, '新资料.md').path, 'utf8'), '独立存储的原件')
  if (process.platform === 'darwin') assert.match(body(doc(id, '文档.docx').id).text, /转换测试文本/)
  assert.equal(one('SELECT count(*) AS n FROM sync_docs WHERE sourceId=?', id).n, preview.count)
  const prior = doc(id, '新资料.md').revision
  writeFileSync(join(base, '新资料.md'), '第二版')
  swapBeforeCommit = true
  assert.match((await run(id, 'failed')).message, /缓存目录/)
  await waitFor(() => !sync.busy())
  assert.equal(doc(id, '新资料.md').revision, prior)
  assert.equal(readFileSync(foreignFile, 'utf8'), '其他设备')
  assert.match((await run(id, 'failed')).message, /缓存目录/)
  renameSync(cacheDir, join(root, '外部设备'))
  renameSync(join(root, '离线原缓存'), cacheDir)
  await run(id)
  assert.notEqual(doc(id, '新资料.md').revision, prior)
  console.log('缓存：启动时拒绝错误磁盘与符号链接，提交前换盘保留异盘文件和旧版本，重连成功')
  const gitId = await source({
    name: '新 Git 缓存',
    kind: 'git',
    location: join(root, 'origin.git'),
    subdir: 'docs',
  })
  assert.deepEqual(readdirSync(join(cacheDir, 'repos')), [])
  await run(gitId)
  assert.deepEqual(readdirSync(join(cacheDir, 'repos')), [gitId + '.git'])
  assert(!existsSync(join(dir, 'repos', gitId + '.git')))
  assert(doc(gitId, 'docs/b.md').path.startsWith(primary + sep))
  const config = { name: '移动设备脚本', kind: 'wiki', location: join(root, 'fetch.mjs') }
  const wikiId = await source(config)
  service.once('request', () => {
    offline = true
  })
  assert.match((await run(wikiId, 'failed')).message, /存储设备/)
  assert.equal(cursor(wikiId), null)
  assert(!doc(wikiId, 'stable'))
  await assert.rejects(
    q('source.preview', { config: { name: '离线', kind: 'local', location: base } }),
    /存储设备/,
  )
  offline = false
  await run(wikiId)
  assert.equal(cursor(wikiId), '3')
  assert(doc(wikiId, 'stable').path.startsWith(primary + sep))
  assert.equal(readFileSync(oldFile, 'utf8'), '旧位置')
  await sync.close()
  sync = createSync(environment)
  sync.start()
  console.log('存储：独立库和缓存、跨盘复制、保护路径及别名、迁移拦截、掉线回滚和重连通过')
}

async function plans(id) {
  const zone = 'America/New_York'
  const next = (cron, t) =>
    new Date(
      upcoming(timing.parse({ kind: 'cron', cron, timeZone: zone }), Date.parse(t), 1)[0],
    ).toISOString()
  assert.equal(next('30 2 * * *', '2026-03-08T06:00Z'), '2026-03-09T06:30:00.000Z')
  assert.equal(next('30 1 * * *', '2026-11-01T05:35Z'), '2026-11-02T06:30:00.000Z')
  const data = { sourceId: id, name: '每分钟', rule: { kind: 'interval', minutes: 1 } }
  const plan = await q('schedule.save', data)
  const first = await q('schedule.get', plan)
  assert.equal(first.next.length, 3)
  const requestId = crypto.randomUUID()
  const manual = await q('run.start', { scheduleId: plan.id, requestId })
  assert.equal((await q('run.start', { scheduleId: plan.id, requestId })).id, manual.id)
  const another = await q('schedule.save', { ...data, name: '同源计划' })
  assert.equal((await q('run.start', { scheduleId: another.id })).id, manual.id)
  assert.equal((await q('run.list', { scheduleId: another.id })).items[0].id, manual.id)
  await q('schedule.change', { ...another, action: 'delete', expectedRevision: 1 })
  await finished(manual.id)
  assert.equal((await q('schedule.get', plan)).nextAt, first.nextAt)
  await q('schedule.change', { ...plan, action: 'pause', expectedRevision: 1 })
  await assert.rejects(q('schedule.change', { ...plan, action: 'resume', expectedRevision: 1 }))
  await q('schedule.change', { ...plan, action: 'resume', expectedRevision: 2 })
  await sync.close()
  // Simulate loss of the sole profile writer after a lease was claimed.
  db.prepare(
    `INSERT INTO sync_runs(id,libraryId,sourceId,reason,status,created,readyAt,configRev,lease)
    VALUES('interrupted','a',?,'manual','running',?,?,1,0)`,
  ).run(id, Date.now(), Date.now())
  sync = createSync(environment)
  sync.start()
  const recovered = await finished('interrupted')
  assert.equal(recovered.reason, 'recovery')
  assert(recovered.lease > 0)
  await sync.close()
  db.prepare('UPDATE sync_schedules SET nextAt=? WHERE id=?').run(Date.now() - 185000, plan.id)
  sync = createSync(environment)
  sync.start()
  const caught = await waitFor(() => one("SELECT * FROM sync_runs WHERE reason='catchup'"))
  await finished(caught.id)
  assert.equal(one("SELECT count(*) AS n FROM sync_runs WHERE reason='catchup'").n, 1)
  const scheduled = (await q('schedule.get', plan)).nextAt
  assert(scheduled > Date.now())
  // Keep the same real timer path as production while avoiding a full minute of idle test time.
  await sync.close()
  const due = Date.now() + 800
  db.prepare('UPDATE sync_schedules SET nextAt=? WHERE id=?').run(due, plan.id)
  sync = createSync(environment)
  sync.start()
  const regular = await waitFor(() => one("SELECT * FROM sync_runs WHERE reason='schedule'"))
  assert((await finished(regular.id)).started >= due)
  console.log('计划：真实定时器执行、重启补跑、暂停、去重、时区与夏令时通过')
}
async function scale(id) {
  await sync.close()
  sync = createSync(environment)
  const n = process.argv.includes('--scale') ? 1000000 : 1200
  const over = Date.now() + 86400000
  const start = performance.now()
  db.exec('BEGIN')
  db.prepare(
    `WITH RECURSIVE seed(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seed WHERE i<10000)
    INSERT INTO sync_schedules(id,libraryId,sourceId,name,rule,enabled,nextAt,updated)
    SELECT 'test-'||i,'a',?,'定期核对'||i,?,1,?+i*60000,? FROM seed`,
  ).run(id, JSON.stringify(timing.parse({ kind: 'interval' })), over, over)
  db.prepare(
    `WITH RECURSIVE seed(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seed WHERE i<?)
    INSERT INTO sync_runs(id,libraryId,sourceId,reason,status,created,readyAt,configRev)
    SELECT 'r'||i,'a',?,'schedule','success',?-i,?-i,1 FROM seed`,
  ).run(n, id, over, over)
  db.exec('COMMIT')
  const seconds = (performance.now() - start) / 1000
  console.log('夹具：10000 条计划，' + n + ' 条历史（' + seconds.toFixed(2) + ' 秒）')
  for (const op of ['schedule.list', 'run.list']) {
    let cursor,
      max = 0
    const times = []
    const ids = new Set()
    for (let i = 0; i < 30; i++) {
      const before = performance.now()
      const page = await q(op, { cursor })
      times.push(performance.now() - before)
      assert(page.items.length <= 50)
      for (const row of page.items) {
        assert(!ids.has(row.id))
        ids.add(row.id)
      }
      max = Math.max(max, Buffer.byteLength(JSON.stringify(page)))
      cursor = page.nextCursor
      if (!cursor) break
    }
    const p95 = times.sort((a, b) => a - b)[Math.ceil(times.length * 0.95) - 1]
    console.log(op + ' 后端 p95 ' + p95.toFixed(2) + ' ms，最大 ' + max + ' bytes，' + times.length + ' 次')
    assert(p95 < 500)
  }
  const first = await q('schedule.list', { query: '定期核对', status: 'enabled', kind: 'local' })
  const failed = one("SELECT id FROM sync_runs WHERE status='failed' LIMIT 1")
  const failedSelection = await q('run.freeze', { action: 'retry', ids: [failed.id, 'r1'] })
  assert.equal(failedSelection.count, 1)
  const ticket = await q('schedule.freeze', {
    action: 'pause',
    filters: { query: '定期核对', status: 'enabled' },
    except: ['test-2'],
  })
  assert.equal(ticket.count, 9999)
  await q('schedule.change', { id: 'test-1', expectedRevision: 1, action: 'pause' })
  const page = await q('schedule.batch', { token: ticket.token })
  assert.equal(page.next, 50)
  assert(page.results.some((r) => r.error))
  assert.equal((await q('schedule.get', { id: 'test-2' })).enabled, 1)
  await assert.rejects(
    q('schedule.list', { query: '定期核对', status: 'enabled', kind: 'local', cursor: first.nextCursor }),
  )
  console.log('批量：冻结、例外、失效游标、版本冲突通过')
}

// Exercise the real React component and its data service over a browser binding.
// No user profile, installed host, or generated plugin assets are involved.
async function interfaceCheck() {
  sync.start()
  const files = join(root, '界面资料')
  mkdirSync(files)
  for (let i = 0; i < 45; i++) writeFileSync(join(files, '资料' + i + '.md'), '文档内容' + i)
  writeFileSync(join(files, '损坏.pdf'), 'invalid')
  writeFileSync(join(files, '封面.bmp'), 'skipped')
  writeFileSync(join(files, '.隐藏文件.txt'), 'skipped')
  const { chromium } = await import('playwright')
  const { build } = await import('esbuild')
  const code = await build({
    stdin: {
      contents: `
        import {createRoot} from 'react-dom/client'
        import SourceManager from './src/client/SourceManager'
        import {ensureTips} from './src/tooltip.js'
        ensureTips()
        const call = (op,args) => window.syncCall(op,args)
        createRoot(document.getElementById('app')).render(
          <SourceManager libraryId="a" libraryName="测试" call={call} onFiles={()=>{}}
            pickDirectory={()=>window.pickDirectory()} notify={msg=>window.lastNotice=msg}/>)
      `,
      resolveDir: process.cwd(),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    platform: 'browser',
    jsx: 'automatic',
    tsconfig: 'tsconfig.json',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const css = execFileSync('node_modules/.bin/tailwindcss', ['-i', 'src/style.css', '--minify'], {
    encoding: 'utf8',
    maxBuffer: 2 ** 24,
  })
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1440, height: 576 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(4500)
  const byTip = (name) => page.getByRole('button', { name, exact: true })
  const click = (name) => byTip(name).click()
  const inPage = async () => {
    await page.locator('.sync-detail').waitFor()
    assert.equal(await page.getByRole('dialog').count(), 0)
    assert.equal(await page.locator('.sync-main:visible').count(), 0)
    assert.equal(await page.locator('.sync-page:visible button:not([data-tip])').count(), 0)
  }
  const red = async (selector) => {
    const node = page.locator(selector).first()
    await node.waitFor()
    const [r, g, b] = await node.evaluate((n) => getComputedStyle(n).color.match(/\d+/g).map(Number))
    assert(r > g && r > b, 'Expected a red explanation at ' + selector)
  }
  const ready = (view) =>
    page
      .locator('.sync-' + view + '[aria-busy="false"] tbody tr')
      .first()
      .waitFor()
  try {
    await page.route('https://sync.invalid/', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta charset="utf-8"><div style="height:100dvh" id="app"></div>',
      }),
    )
    await page.goto('https://sync.invalid/')
    let preview
    await page.exposeFunction('pickDirectory', () => files)
    await page.exposeFunction('syncCall', (op, input) => {
      if (op === 'source.preview') preview = input.config
      return sync.call(op, input)
    })
    await page.addStyleTag({ content: css + '\n' + readFileSync('src/client/sync.css', 'utf8') })
    await page.addScriptTag({ content: code.outputFiles[0].text })
    await ready('source')
    await byTip('新增知识源').hover()
    await page.getByRole('tooltip', { name: '新增知识源' }).waitFor()
    await click('新增知识源')
    assert.equal(await page.getByRole('dialog').count(), 0)
    await page.getByLabel('单文件上限 (MiB)').waitFor()
    await page.getByLabel('来源名称').fill('浏览器资料')
    await click('在宿主中选择来源目录')
    await click('检查来源范围与可读资料')
    await page.waitForFunction(() => {
      const summary = document.querySelector('.sync-preview')
      return (
        summary &&
        summary.getBoundingClientRect().bottom <= document.querySelector('footer').getBoundingClientRect().top
      )
    })
    await click('保存来源，暂不执行同步')
    await byTip('查看知识源详情 浏览器资料').waitFor()
    const sourceId = one('SELECT id FROM sync_sources WHERE name=?', '浏览器资料').id
    const firstRun = await run(sourceId)
    await click('查看知识源详情 浏览器资料')
    await inPage()
    await byTip('重新提取上次失败的文件').waitFor()
    const rows = page.locator('.sync-files tbody tr')
    await rows.first().waitFor()
    assert.equal(await rows.count(), 20)
    const bounds = await page.locator('.sync-file-scroll').evaluate((node) => ({
      height: node.clientHeight,
      scroll: node.scrollHeight,
      row: node.querySelector('tbody tr').getBoundingClientRect().height,
    }))
    assert(bounds.height < 320 && bounds.scroll > bounds.height && bounds.row < 32)
    await red('.sync-files .sync-error')
    await page.locator('.sync-files .sync-status[data-tone="error"] svg').first().waitFor()
    await click('下一页文件')
    await page.locator('.sync-files .sync-footer').getByText('第 2 页', { exact: false }).waitFor()
    await page.getByLabel('搜索同步文件').fill('资料44.md')
    const open = '用系统应用打开 资料44.md'
    await byTip(open).hover()
    await page.getByRole('tooltip', { name: open }).waitFor()
    assert.equal(await rows.count(), 1)
    await click(open)
    await waitFor(() => opened.length)
    assert.equal(opened.at(-1), await fsPromises.realpath(join(files, '资料44.md')))
    await page.getByLabel('搜索同步文件').fill('')
    await page.getByLabel('筛选文件状态').selectOption('error')
    await byTip('用系统应用打开 损坏.pdf').waitFor()
    assert.equal(await rows.count(), 1)
    await page.locator('.sync-small').first().click()
    await inPage()
    await page.getByLabel('搜索变更文件').waitFor()
    const overview = page.locator('.sync-overview')
    assert.equal(await byTip('展开运行信息').getAttribute('aria-expanded'), 'false')
    assert.equal(await overview.getByText(firstRun.id).count(), 0)
    await click('展开运行信息')
    await overview.getByText(firstRun.id).waitFor()
    assert.equal(await byTip('收起运行信息').getAttribute('aria-expanded'), 'true')
    await click('收起运行信息')
    assert.equal(await page.locator('.sync-reasons').isVisible(), false)
    await click('展开跳过原因')
    await page.locator('.sync-reasons').getByText(/BMP/).waitFor()
    await click('收起跳过原因')
    await page.locator('.sync-reasons').waitFor({ state: 'hidden' })
    await page.getByLabel('筛选变更类型').selectOption('skipped')
    await page.locator('.sync-files .sync-status[data-tone="warn"] svg').first().waitFor()
    assert.equal(await rows.count(), 2)
    assert.equal(await rows.locator('.sync-open').count(), 0)
    await page.getByLabel('搜索变更文件').fill('封面')
    await page.locator('.sync-files h3').getByText('变更明细 · 1').waitFor()
    await page.getByLabel('搜索变更文件').fill('')
    await page.getByLabel('筛选变更类型').selectOption('error')
    await red('.sync-files .sync-error')
    await click('用系统应用打开 损坏.pdf')
    await waitFor(() => opened.length === 2)
    assert.equal(opened.at(-1), await fsPromises.realpath(join(files, '损坏.pdf')))
    await click('返回上一级')
    await page.getByLabel('搜索同步文件').waitFor()
    await click('返回上一级')
    await ready('source')
    assert.equal((await run(sourceId)).diff.unchangedErrors, 1)
    await click('刷新当前列表')
    const sourceRow = page.locator('.sync-source tbody tr').filter({ hasText: '浏览器资料' })
    await sourceRow.locator('.sync-state [data-tone="error"] svg').waitFor()
    await red('.sync-source tr:has-text("浏览器资料") .sync-result')
    // A legacy record has no per-file skips. An explicit inspection must keep
    // the current directory contents separate from the historical sample.
    db.prepare("UPDATE sync_runs SET diff=json_remove(diff,'$.detailsVersion') WHERE id=?").run(firstRun.id)
    await click('查看知识源详情 浏览器资料')
    await page.locator('.sync-small').last().click()
    await click('按当前规则重新核对本地目录')
    await page.getByLabel('搜索当前跳过项').fill('封面')
    assert.equal(await rows.count(), 1)
    await click('返回历史变更')
    await page.getByLabel('搜索变更文件').waitFor()
    await click('返回上一级')
    await page.getByLabel('搜索同步文件').waitFor()
    await click('返回上一级')
    console.log('页内下钻、分页搜索、旧版核对、提取失败与跳过图标、系统打开回调和逐级返回通过')
    await page.setViewportSize({ width: 320, height: 576 })
    await click('新增知识源')
    await click('接入Git 仓库')
    await page.getByLabel('单文件上限 (MiB)').waitFor()
    await click('接入拉取脚本')
    assert.equal(await page.getByLabel(/上限/).count(), 0)
    await page.getByLabel('来源名称').fill('脚本权限确认')
    await page.getByLabel('脚本绝对路径').fill(join(root, 'fetch.mjs'))
    await click('仅检查脚本配置，不执行脚本')
    assert(await byTip('真实执行脚本并校验输出，不写入知识库').isDisabled())
    assert.equal('maxMB' in preview, false)
    await page.getByLabel('同意使用本机账号权限执行此脚本').check()
    await click('真实执行脚本并校验输出，不写入知识库')
    await page.getByText('校验通过，共 1 条记录').waitFor()
    assert(await page.locator('.sync-form').evaluate((x) => x.scrollWidth <= x.clientWidth))
    await click('取消来源配置')
    assert(!one("SELECT id FROM sync_sources WHERE name='脚本权限确认'"))
    await page.setViewportSize({ width: 1440, height: 576 })
    await click('查看定时任务')
    await ready('schedule')
    await click('新建定时任务')
    await page.getByLabel('任务名称').fill('浏览器计划')
    await page.getByLabel('所属知识源').selectOption(sourceId)
    await click('保存定时任务')
    await byTip('查看定时任务详情 浏览器计划').waitFor()
    assert.equal(one('SELECT sourceId FROM sync_schedules WHERE name=?', '浏览器计划').sourceId, sourceId)
    for (const width of [1440, 1024, 740, 390, 320]) {
      await page.setViewportSize({ width, height: 576 })
      const result = await page.evaluate(() => {
        const container = document.querySelector('.sync-scroll')
        const { bottom } = container.getBoundingClientRect()
        const rows = [...container.querySelectorAll('tbody tr')]
        return {
          overflow: Math.max(
            document.documentElement.scrollWidth - innerWidth,
            ...[...document.querySelectorAll('.sync-head,.sync-tools,.sync-footer,.sync-scroll')].map(
              (x) => x.scrollWidth - x.clientWidth,
            ),
          ),
          visible: rows.filter((x) => x.getBoundingClientRect().bottom <= bottom).length,
          rowHeight: rows[0].getBoundingClientRect().height,
          total: rows.length,
          untipped: document.querySelectorAll('button:not([data-tip]):has(svg)').length,
        }
      })
      console.log('容器 ' + width + ' × 576', result)
      assert.equal(result.overflow, 0)
      assert.equal(result.untipped, 0)
      assert.equal(result.total, 50)
      if (width >= 1024) assert(result.visible >= 12)
    }
    await byTip('查看定时任务详情 浏览器计划').click()
    await inPage()
    await click('查看全部运行记录')
    await click('返回上一列表')
    await inPage()
    await click('返回上一级')
    await page.setViewportSize({ width: 1024, height: 576 })
    for (const [view, label] of [
      ['schedule', '定时任务'],
      ['run', '运行记录'],
    ]) {
      await click('查看' + label)
      await ready(view)
      const times = await page.evaluate(async () => {
        const durations = []
        for (let i = 1; i <= 30; i++) {
          const button = document.querySelector('[data-tip="查看下一页"]')
          if (button.ariaDisabled === 'true') break
          const started = performance.now()
          const before = document.querySelector('tbody tr')
          button.click()
          do {
            await new Promise(requestAnimationFrame)
            if (performance.now() - started > 4000) throw new Error('翻页超时')
          } while (before.isConnected || document.querySelector('table').ariaBusy === 'true')
          await new Promise(requestAnimationFrame)
          durations.push(performance.now() - started)
        }
        return durations.sort((a, b) => a - b)
      })
      if (process.argv.includes('--scale')) assert.equal(times.length, 30)
      const p95 = times[Math.ceil(times.length * 0.95) - 1]
      console.log(label + ' 浏览器翻页 ' + times.length + ' 次，p95 ' + p95.toFixed(1) + ' ms')
      assert(p95 < 500)
    }
    assert.deepEqual(errors, [])
  } catch (e) {
    console.error(
      errors,
      await page.locator('[role="alert"]').allTextContents(),
      await page.evaluate(() => window.lastNotice),
    )
    throw e
  } finally {
    await browser.close()
  }
}
try {
  sync.start()
  const id = await files()
  await wiki()
  await streamingPull()
  await git()
  await storagePaths()
  await plans(id)
  await scale(id)
  if (process.argv.includes('--ui')) await interfaceCheck()
} finally {
  await sync.close()
  service.closeAllConnections()
  service.close()
  db.close()
  rmSync(root, { recursive: true, force: true })
}
