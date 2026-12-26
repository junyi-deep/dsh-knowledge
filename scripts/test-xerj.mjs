// Real, authenticated XERJ. Uses a disposable local node, never an existing URL.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import {
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { createSearch } from '../src/search/index.ts'
import { createKnowledge } from '../lib/host/service.mjs'

const cache = fileURLToPath(new URL('../.cache/xerj/', import.meta.url))
mkdirSync(cache, { recursive: true, mode: 0o700 })
const asset = readdirSync(cache).find(
  (n) => n.startsWith('xerj-1.0.0-rc.107-') && existsSync(join(cache, n, 'xerj')),
)
const binary = resolve(process.env.XERJ_BIN || join(cache, asset || '', 'xerj'))
const model = resolve(process.env.XERJ_MODEL_DIR || join(cache, 'model'))
assert(existsSync(binary), '请先按 docs/xerj.md 准备已校验的 XERJ 二进制')
for (const [name, expected] of Object.entries({
  'config.json': '953f9c0d463486b10a6871cc2fd59f223b2c70184f49815e7efbcab5d8908b41',
  'tokenizer.json': 'be50c3628f2bf5bb5e3a7f17b1f74611b2561a3a27eeab05e5aa30f411572037',
  'model.safetensors': '53aa51172d142c89d9012cce15ae4d6cc0ca6895895114379cacb4fab128d9db',
})) {
  const hash = createHash('sha256')
  for await (const block of createReadStream(join(model, name))) hash.update(block)
  assert.equal(hash.digest('hex'), expected, name + ' 模型文件校验失败')
}
const dir = mkdtempSync(join(cache, 'run-'))
const data = join(dir, 'data')
const settings = join(dir, 'node.toml')
const report = { questions: [], acceptance: {}, results: {} }
let engine, key, api, db, url, ports

async function launch(backend = 'neural') {
  if (!ports) {
    const sockets = []
    try {
      for (let i = 0; i < 3; i++) {
        const srv = createServer().listen(0, '127.0.0.1')
        sockets.push(srv)
        await once(srv, 'listening')
      }
      ports = sockets.map((s) => s.address().port)
    } finally {
      for (const s of sockets) s.close()
    }
  }
  const testThreshold = process.env.XERJ_TEST_DISK_FLOOD_PCT
  if (testThreshold) {
    assert(['97', '98'].includes(testThreshold))
    const stat = statfsSync(dir)
    assert(stat.bavail * stat.bsize >= 12 * 1024 ** 3, '隔离测试实例需要足够可用空间')
  }
  writeFileSync(
    settings,
    `[server]
bind_address = "127.0.0.1"
data_dir = ${JSON.stringify(data)}
es_compat_port = ${ports[0]}
rest_port = ${ports[1]}
grpc_port = ${ports[2]}
[auth]
enabled = true
[embedding]
mode = "${backend}"
local_model_dir = ${JSON.stringify(model)}
[rerank]
enabled = false
${testThreshold ? '[limits]\ndisk_flood_stage_percent = ' + testThreshold : ''}
`,
    { mode: 0o600 },
  )
  url = 'http://127.0.0.1:' + ports[0]
  engine = spawn(binary, ['--config', settings], {
    cwd: dir,
    stdio: 'ignore',
    env: {
      HOME: dir,
      TMPDIR: dir,
      XDG_CACHE_HOME: dir,
      XERJ_EMBED_DEVICE: 'cpu',
    },
  })
  const limit = Date.now() + 60_000
  while (Date.now() < limit) {
    assert.equal(engine.exitCode, null, '隔离 XERJ 启动失败，请核对模型、版本和端口')
    try {
      key = readFileSync(join(data, 'admin.key'), 'utf8').trim()
      const nodes = await rest('/_nodes')
      if (nodes.nodes) return
    } catch {}
    await sleep(150)
  }
  throw new Error('等待隔离 XERJ 启动超时')
}
async function stop() {
  if (!engine || engine.exitCode != null || engine.signalCode) return
  const exited = once(engine, 'exit')
  const force = setTimeout(() => engine.kill('SIGKILL'), 6000)
  engine.kill('SIGINT')
  try {
    await exited
  } finally {
    clearTimeout(force)
  }
}
async function rest(path) {
  const response = await fetch(url + path, {
    headers: { Authorization: 'ApiKey ' + key, Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(3000),
  })
  assert(response.ok, 'XERJ HTTP ' + response.status)
  return response.json()
}

// The expected document, locator and source sentence are chosen independently
// of the ranking. The first 30 questions are in Chinese.
const examples = [
  ['密码找回', '忘记登录口令时，在登录页选择重置密码并接收邮箱验证码。', '登录密码忘了怎么恢复？'],
  ['订单退款', '退货审核通过后，退款在五个工作日内原路到账。', '退掉商品多久能收到退款？'],
  ['电子发票', '交易完成后，可在订单详情下载电子发票的 PDF 文件。', '开票以后从哪里下载发票？'],
  ['取消预约', '访客如要取消预约，应在到访前一天联系前台。', '明天不去拜访了，找谁取消预约？'],
  ['年度休假', '员工在考勤系统提交年假申请，由直属主管审批。', '年假需要谁批准？'],
  ['差旅报销', '出差结束十天内上传车票和旅店收据，财务月底报销。', '出差回来的车票最迟何时报销？'],
  ['调休登记', '周末值班结束后，团队负责人登记调休时长。', '周六值班后谁来记录补休时间？'],
  ['会议室预订', '在日历中查找空闲会议室，添加资源后发送邀请。', '在哪里看还有哪些会议室能订？'],
  ['来宾网络', '访客无线网络的临时接入码由前台发放，每日更换。', '来访客人的无线网络密码找谁要？'],
  ['实体门卡', '门禁卡丢失后先向保安室挂失，再找行政补卡。', '上班用的门禁卡找不到了，先去哪里？'],
  ['电脑维修', '笔记本电池鼓包时停止使用，联系设备组换机。', '电脑电池膨胀该找哪个小组？'],
  ['打印额度', '彩色打印每人每月限五十页，黑白不限。', '一个月可以彩印多少页？'],
  ['交付代码', '提交合并请求前跑完单元测试，至少一名同事复核。', '合并代码前需要多少人评审？'],
  ['远程办公', '离开办公室后，使用公司的 VPN 客户端连接内部网络。', '家里怎样接入公司内网？'],
  ['数据库备份', '生产数据库每晚两点自动生成快照，副本保留十四天。', '数据库备份多久会被清掉？'],
  ['日志归档', '应用访问日志仅保留三十天，到期自动删除。', '过了一个月还有访问日志吗？'],
  ['双重验证', '更换手机前先导出备用恢复码，重新绑定身份验证器。', '换手机如何继续使用验证器？'],
  ['密钥轮换', '开发者控制台可轮换 API 密钥，新旧密钥并行生效一小时。', '更新 API 密钥后旧的还能用多久？'],
  ['事件重试', '收到 HTTP 429 时按 Retry-After 的秒数等待，再次请求。', '遇到 429 应该等多长时间才重试？'],
  ['通知去重', '支付平台可能重复发送通知，按事件号去重后再入账。', '支付回调发了两次如何避免重复记账？'],
  ['版本回退', '升级失败时通过发布控制台回滚到上一个通过验证的版本。', '上线出错了从哪里回滚？'],
  ['仓库权限', '新增 Git 仓库成员时，由项目负责人审批只读访问申请。', '谁审批代码仓库的查看权限？'],
  [
    '工单升级',
    '客户投诉超过两小时未响应，服务台自动转交值班经理。',
    '用户投诉无人处理，多长时间会升级工单？',
  ],
  ['包裹投递', '快递包裹统一送到一楼收发室，凭取件码领取。', '收到取件短信后去哪拿快递？'],
  ['停车登记', '员工车辆需在物业处登记车牌号后进入地下车库。', '开车上班前到哪里备案车牌？'],
  ['食堂时间', '工作日午餐从十一点半供应到下午一点。', '中午食堂几点停止供餐？'],
  ['资料借阅', '图书角借出的书籍须在四周内归还，可续借一次。', '借阅的书到期后能续几次？'],
  ['入职培训', '新同事入职首周需完成信息安全课程和随堂测验。', '新人什么时候要学完安全培训？'],
  ['紧急联系人', '员工可在个人档案页面更新紧急联系人的电话。', '家属换号码了，哪里改紧急联系人？'],
  ['导出格式', '报表支持导出为 CSV 和 XLSX，两种格式均可保留列名。', '统计报表能存成哪些文件类型？'],
  [
    'Shipping address',
    'Before dispatch you can edit the delivery address in order settings.',
    'How do I change where my parcel will be delivered?',
  ],
  [
    'Cancellation policy',
    'Your booking is fully refundable up to 24 hours before check-in.',
    'Can I get my money back if I cancel the hotel reservation?',
  ],
]
const libraryId = 'alpha'
const line = (n) => '第 ' + n + ' 页'
const rows = examples.map(([title, text], i) => ({
  id: 'd' + String(i + 1).padStart(2, '0'),
  libraryId,
  kind: 'doc',
  revision: 'r1',
  title,
  text,
  segments: [{ text, location: line(i + 1) }],
}))
const questions = examples.map(([title, text, query], i) => ({
  query,
  title,
  expected: rows[i].id,
  quote: text,
  location: line(i + 1),
}))
const negative = [
  { query: '太阳系有几颗行星？', expected: null, reason: '无答案' },
  { query: '谁获得本届奥运会马拉松冠军？', expected: null, reason: '无答案' },
  { query: '海蓝鲸科研项目专属编号是什么？', expected: null, reason: '跨库' },
  { query: 'ORCHID-POLAR-7391', expected: null, reason: '跨库' },
]
function page(id, title, text, links = []) {
  return { libraryId, id, kind: 'page', revision: 'v1', title, text, links }
}
const root = page('p1', '付款指南', '账单采用自然月结算。', [{ target: 'p2', type: '相关' }])
const target = page('p2', '收款指南', '银行转账后保留回执。', [{ target: 'p3', type: '补充' }])
const other = page('p3', '对账记录', '每周五核对交易流水。')
const beta = {
  ...rows[0],
  libraryId: 'beta',
  title: '海蓝鲸科研项目专属编号',
  text: 'ORCHID-POLAR-7391',
  segments: [],
}
const corpus = [...rows, root, target, other, beta]
let validCredential = true
const config = { libraryId, enabled: true, includeRaw: true, credentialRef: 'XERJ_TEST' }
const call = (op, input = {}) => api.call('index.' + op, { libraryId, ...input })
const search = (query, mode = 'hybrid', raw = true, lib = libraryId) =>
  api.search({ libraryId: lib, query, limit: 5, raw, mode })
const nearby = (pageId = 'p1') => api.neighbors({ libraryId, pageId, limit: 20 })
const active = () => db.prepare('SELECT active FROM kb_xerj WHERE libraryId=?').get(libraryId).active
function open() {
  db = new DatabaseSync(join(dir, 'test.sqlite'))
  api = createSearch({
    db,
    dir,
    resolveCredential: async (ref) => (ref === 'XERJ_TEST' && validCredential ? key : undefined),
    getItem: (l, k, id) => corpus.find((r) => r.libraryId === l && r.kind === k && r.id === id),
    listIds: (l, k, c, n) =>
      corpus
        .filter((r) => r.libraryId === l && r.kind === k && !r.deleted && r.id > c)
        .map((r) => r.id)
        .sort()
        .slice(0, n),
  })
  api.start()
}
async function measure() {
  for (const mode of ['keyword', 'semantic', 'hybrid']) {
    let found = 0,
      correct = 0,
      empty = 0
    for (const q of [...questions, ...negative]) {
      const hits = await search(q.query, mode)
      const ids = hits.map((r) => r.id)
      const rank = ids.indexOf(q.expected) + 1
      if (rank) found++
      const citation = !!rank && hits[rank - 1].location === q.location && hits[rank - 1].excerpt === q.quote
      if (citation) correct++
      if (!q.expected && !hits.length) empty++
      assert(
        hits.every((r) =>
          rows.some(
            (s) =>
              s.id === r.id &&
              s.text === r.excerpt &&
              s.revision === r.revision &&
              s.segments[0].location === r.location,
          ),
        ),
        '引用必须来自本库当前原文',
      )
      report.questions.push({ mode, ...q, ids, rank, citation })
    }
    report.results[mode] = {
      answerable: questions.length,
      top5: found,
      correctCitations: correct,
      negative: negative.length,
      empty,
    }
  }
  console.table(report.results)
  for (const r of report.questions.filter((r) => r.expected && !r.rank && r.mode !== 'semantic'))
    console.log(r.mode, r.query, r.ids)
}
async function verifyHostAndStop() {
  const core = await createKnowledge({
    dir: join(dir, 'profile'),
    profile: 'xerj-test',
    resolveCredential: async (name) => (name === 'XERJ_TEST' ? key : undefined),
  })
  try {
    const { id: libraryId } = await core.call('library.create', { name: '索引联调' })
    const host = (op, params = {}) => core.call(op, { libraryId, ...params })
    const quote = 'Your booking is fully refundable up to 24 hours before check-in.'
    const doc = await host('doc.add', { title: '订房原始资料', text: quote })
    const source = await host('item.get', { id: doc.id })
    const refs = [{ doc: doc.id, sourceRev: source.revision, quote }]
    const draft = await host('draft.create', { title: '酒店退款规则', body: quote, refs })
    const initial = await host('index.config', { ...config, url, libraryId })
    assert(initial.ready, initial.error)
    assert.equal(initial.indexed, 1, '草稿不得进入发布索引')
    assert.equal((await host('search', { query: '酒店退款规则' })).items.length, 0)
    const page = await host('draft.decide', { id: draft.id, expectedRevision: 1, state: 'approved' })
    const synced = await host('index.sync')
    assert(synced.ready, synced.error)
    assert.equal(synced.indexed, 2)
    const query = 'Can I get my money back if I cancel a hotel reservation?'
    const live = await host('search', { query })
    assert.equal(live.mode, 'xerj')
    assert.equal(live.items[0].id, page.pageId)
    const connection = await host('connection.create', { name: '检索测试' })
    const { stdout } = await promisify(execFile)(process.execPath, [
      connection.bin,
      'search',
      query,
      '--connection',
      connection.items[0].file,
      '--json',
    ])
    assert.equal(JSON.parse(stdout).results[0].id, page.pageId)
    await stop()
    const fallback = await host('search', { query: '酒店退款规则' })
    assert.equal(fallback.mode, 'local')
    assert.equal(fallback.items[0].id, page.pageId)
    await host('connection.revoke', { id: connection.items[0].id })
    report.acceptance.host = true
  } finally {
    await core.close()
  }
}

async function acceptance() {
  await launch()
  open()
  const initial = await call('config', { ...config, url })
  assert.equal(initial.ready, true, initial.error)
  assert.equal(initial.backend, 'neural')
  assert.equal(initial.version, '1.0.0-rc.107')
  report.version = initial.version
  report.identity = (await rest('/v1/embedding/identity?index=' + active() + '-doc')).data
  report.diskThreshold = process.env.XERJ_TEST_DISK_FLOOD_PCT || 'default'
  console.log('XERJ', initial.version, initial.backend, report.identity.dimensions)
  const second = await call('config', { ...config, url, libraryId: 'beta' })
  assert.equal(second.ready, true, second.error)
  assert.equal((await search('ORCHID-POLAR-7391', 'keyword', true, 'beta'))[0].excerpt, beta.text)
  assert((await search('付款指南', 'keyword', false)).every((h) => h.kind === 'page'))
  await measure()
  report.acceptance.isolation = true

  assert.deepEqual(await nearby(), ['p2'])
  assert.deepEqual((await nearby('p2')).sort(), ['p1', 'p3'])
  const before = active()
  root.links = []
  api.enqueue(root)
  assert.deepEqual(await nearby(), [])
  assert.equal((await call('sync')).ready, true)
  assert.equal(active(), before)
  assert.deepEqual((await rest('/_graph/' + active() + '/ego?node=page:p1')).edges, [])
  root.links = [{ target: 'p2', type: '引用' }]
  api.enqueue(root)
  await call('sync')
  assert.deepEqual(await nearby(), ['p2'])
  const rebuilt = await call('rebuild')
  assert(rebuilt.ready, rebuilt.error)
  assert.notEqual(active(), before)
  assert.deepEqual(await nearby(), ['p2'])
  report.acceptance.graph = true

  db.exec('BEGIN')
  api.enqueue(rows[0])
  db.exec('ROLLBACK')
  assert.equal((await call('status')).pending, 0)
  const doc = rows[0]
  const old = doc.text
  doc.revision = 'r2'
  doc.text = '新版本包含唯一编号 ALPHA-REV-2'
  doc.segments = [
    { text: '文'.repeat(470), location: '首段' },
    { text: doc.text, location: '末段' },
  ]
  api.enqueue(doc)
  assert(!(await search('密码找回', 'keyword')).some((r) => r.excerpt === old))
  validCredential = false
  const preserved = active()
  const failed = await call('rebuild')
  assert(failed.error && failed.pending === 1)
  assert.equal(active(), preserved)
  validCredential = true
  const synced = await call('sync')
  assert(synced.ready, synced.error)
  assert.equal(synced.pending, 0)
  const fresh = (await search('ALPHA-REV-2', 'keyword'))[0]
  assert.equal(fresh.location, '末段')
  assert.equal(fresh.revision, 'r2')
  assert.equal((await rest('/' + active() + '-doc/_count')).count, rows.length + 2)
  doc.revision = 'r3'
  doc.segments = []
  doc.text = '替换内容'
  api.enqueue(doc)
  api.enqueue(doc)
  assert.equal((await call('status')).pending, 1)
  assert.equal((await call('sync')).pending, 0)
  assert.equal((await rest('/' + active() + '-doc/_count')).count, rows.length)
  doc.deleted = true
  api.enqueue(doc)
  assert.equal((await call('sync')).pending, 0)
  assert.equal((await rest('/' + active() + '-doc/_count')).count, rows.length - 1)
  assert(!(await search('替换内容')).some((h) => h.id === doc.id))
  report.acceptance.revisions = true

  await verifyHostAndStop()
  await assert.rejects(nearby())
  await assert.rejects(search('付款指南'))
  root.revision = 'v2'
  root.text = '服务恢复后应能搜索到 REPLAY2026'
  api.enqueue(root)
  const down = await call('sync')
  assert(!down.ready && down.pending === 1 && down.error)
  await api.close()
  db.close()
  await launch()
  open()
  const recovered = await call('sync')
  assert(recovered.ready, recovered.error)
  assert.equal(recovered.pending, 0)
  assert.equal((await search('REPLAY2026', 'keyword', false))[0].revision, 'v2')
  assert.deepEqual(await nearby(), ['p2'])
  report.acceptance.outage = true

  await assert.rejects(call('config', { ...config, url: 'http://example.org' }))
  await assert.rejects(call('config', { ...config, url: 'https://user:pass@example.org' }))
  const onlyPages = await call('config', { ...config, url, includeRaw: false })
  assert(onlyPages.ready, onlyPages.error)
  assert.equal(onlyPages.indexed, 3)
  assert(!api.enqueue(rows[1]))
  assert.equal((await call('status')).pending, 0)
  await assert.rejects(search('电子发票'))
  assert((await search('付款指南', 'keyword', false)).length > 0)
  const disabled = await call('config', { enabled: false })
  assert(!disabled.ready && !disabled.enabled && !disabled.indexed)
  await assert.rejects(nearby())
  await api.close()
  api.start()
  assert(!(await call('status')).ready)
  assert(!readFileSync(join(dir, 'test.sqlite')).includes(key))
  report.acceptance.scope = true

  await stop()
  await launch('lexical')
  const lexical = await call('config', { ...config, url, includeRaw: false })
  assert(lexical.ready, lexical.error)
  assert.equal(lexical.backend, 'lexical')
  assert.equal((await search('REPLAY2026', 'hybrid', false))[0].revision, 'v2')
  assert.deepEqual(await nearby(), ['p2'])
  report.acceptance.lexical = true
  assert(report.results.hybrid.top5 / questions.length >= 0.9, '混合检索 Top-5 未达 90%')
  assert.equal(report.results.hybrid.correctCitations, report.results.hybrid.top5)
  console.log('E05', report.acceptance)
}
try {
  await acceptance()
} finally {
  await api?.close()
  if (db?.isOpen) db.close()
  await stop()
  writeFileSync(join(cache, 'results.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 })
  rmSync(dir, { recursive: true, force: true })
}
