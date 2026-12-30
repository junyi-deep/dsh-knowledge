// Synthetic repositories only. A packaged test installs pinned engine builds in a private DSH profile.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, renameSync, rmSync, existsSync, realpathSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { runUI } from './dsh-ui-test.mjs'
import { createKnowledge } from '../lib/host/service.mjs'

async function until(fn, label, ms = 30000) {
  const timeout = Date.now() + ms
  while (Date.now() < timeout) {
    const result = await fn()
    if (result) return result
    await sleep(180)
  }
  throw Error(label)
}
function git(dir, ...args) {
  return execFileSync(
    'git',
    [
      '-C',
      dir,
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      ...args,
    ],
    {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    },
  ).trim()
}
function put(directory, path, body) {
  const full = join(directory, path)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, body)
}
function commit(dir) {
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', 'test snapshot')
  return git(dir, 'rev-parse', 'HEAD')
}
function repo(root, name, files) {
  const path = join(root, name)
  mkdirSync(path)
  git(path, 'init', '-q', '-b', 'main')
  for (const [file, body] of Object.entries(files)) put(path, file, body)
  commit(path)
  return path
}
const docs = { README: '# 说明\n原始说明文档 DOC903', 'docs/spec.md': '# 配送\n物流范围为市区。' }
const files = {
  'src/stock.ts':
    'export function releaseInventory(orderId: string) {\n  return "RELEASEA917" + orderId\n}\n',
  'src/order.ts':
    "import { releaseInventory } from './stock'\nexport function cancelOrder(orderId: string) {\n  return releaseInventory(orderId)\n}\n",
  'src/users.py': 'def verifyLoginToken(token):\n    return token == "USERCHECK392"\n',
  'src/other.py': 'def unrelatedFunction():\n    return "OTHER721"\n',
}
const mixed = {
  ...files,
  'docs/order.md':
    '# 订单取消\n订单取消后立即释放库存。实现见 cancelOrder 和 releaseInventory，详见 [库存](../src/stock.ts)。',
  'dist/out.js': 'throw Error("NEVER812")',
  '.private/key.ts': 'export const hidden="NEVER812"',
  'src/secrets.ts': 'export const key="NEVER812"',
  'config.json': '{"private":"NEVER812"}',
  'src/packed.min.js': 'let x="NEVER812"',
}
async function verify({ fixture, call, host }) {
  const root = realpathSync(mkdtempSync(join(fixture.cwd, 'repos-')))
  const d = repo(root, 'docs', docs),
    c = repo(root, 'code', files),
    mix = repo(root, 'mixed', mixed)
  const create = async (name) => (await call('library.create', { name: name + ' ' + Date.now() })).id
  const dlib = await create('纯文档'),
    clib = await create('纯源码'),
    lib = await create('混合')
  const api =
    (l) =>
    (op, args = {}) =>
      call(op, {
        libraryId: l,
        ...(/^(source|run)\./.test(op) ? { requestId: crypto.randomUUID() } : {}),
        ...args,
      })
  const owner = api(lib)
  const network = await owner('network.get')
  const cg = () => owner('codegraph.status')
  const check = await cg()
  console.log('CodeGraph', check.version, 'external', check.external, 'managed', check.installed)
  assert(check.network && network)
  await assert.rejects(owner('codegraph.install'), /确认/)
  const tester = async (libraryId, location, name, counts, config = {}) => {
    const q = api(libraryId)
    const prev = await q('source.preview', {
      config: { kind: 'git', location, name, content: 'auto', ...config },
    })
    assert.deepEqual([prev.content.documents, prev.content.code], counts)
    if (counts[1]) await assert.rejects(q('source.save', { token: prev.token }), /确认/)
    const { id } = await q('source.save', { token: prev.token, codeConfirmed: true })
    const run = async () => {
      const job = await q('run.start', { sourceId: id })
      const done = await until(async () => {
        const r = await q('run.get', { id: job.id })
        if (!['running', 'queued', 'pending', 'waiting'].includes(r.status)) return r
      }, 'sync timeout')
      assert.equal(
        done.status,
        'success',
        JSON.stringify([done.status, done.message, done.diff?.confirmation]),
      )
      assert(!done.diff.counts['提取失败'], done.message)
      return done
    }
    const first = await run()
    const list = async (content = 'all', query = '') =>
      (await q('browse.list', { content, query, sourceId: id, onlyAvailable: true })).items
    const status = () => q('code.status', { sourceId: id })
    const search = async (query, localOnly = true, limit = 5) =>
      (await q('search', { query, localOnly, limit })).items
    assert.equal((await list()).length, counts[0] + counts[1])
    assert.equal((await list('code')).length, counts[1])
    assert.equal((await list('docs')).length, counts[0])
    console.log(name, first.message)
    return { id, run, list, status, search, q }
  }
  const doc = await tester(dlib, d, '纯文档', [2, 0])
  assert.equal((await doc.status()).total, 0)
  assert((await doc.search('DOC903')).length)
  const pure = await tester(clib, c, '纯源码', [0, 4])
  assert.equal((await pure.search('登录令牌校验'))[0]?.code?.path, 'src/users.py')
  assert.equal((await pure.search('释放库存'))[0]?.code?.path, 'src/stock.ts')
  const legacy = await owner('connection.create', { name: '旧授权', raw: { all: true } })
  const m = await tester(lib, mix, '混合', [1, 4], { codeSemantic: true })
  assert.equal((await m.list('code', 'src/stock')).length, 1)
  assert.equal((await m.search('NEVER812')).length, 0)
  assert.equal((await owner('snapshot')).documents.length, 1)
  assert.equal((await owner('library.info')).codeCount, 4)
  const query = '订单取消后如何释放库存？'
  async function joint(localOnly) {
    const hits = await m.search(query, localOnly)
    console.log(
      localOnly ? 'local joint' : 'XERJ joint',
      hits.map((r) => [r.code?.path || r.name, r.code?.symbol, r.locator]),
    )
    assert(!hits.some((r) => r.code && !['src/stock.ts', 'src/order.ts'].includes(r.code.path)))
    assert(hits.some((r) => !r.code && r.quote.includes('立即释放库存')))
    assert(hits.some((r) => r.code?.path === 'src/stock.ts' && r.quote.includes('releaseInventory')))
    assert(hits.some((r) => r.code?.path === 'src/order.ts' && r.quote.includes('cancelOrder')))
    for (const r of hits.filter((r) => r.code)) {
      assert.match(r.locator, /行/)
      assert.equal(r.code.remote, git(mix, 'rev-parse', 'HEAD'))
      const doc = await owner('item.get', { id: r.id })
      assert.equal(doc.segments[r.segment].text.slice(r.offset, r.offset + r.quote.length), r.quote)
    }
  }
  await joint(true)
  const installers = []
  async function install(prefix, status) {
    await owner(prefix + '.install', { confirmed: true })
    const end = await until(
      async () => {
        const st = await status()
        assert(!st.error, st.error)
        if (!st.phase && st.installed) return st
      },
      prefix + ' install',
      480000,
    )
    console.log(prefix, 'installed', end.bytes)
  }
  if (!host && !check.installed) {
    await owner('codegraph.install', { confirmed: true })
    await owner('codegraph.cancel')
    await until(async () => !(await cg()).phase, 'cancel')
    assert(!(await cg()).installed)
    installers.push(install('codegraph', cg))
  }
  if (!host && !(await owner('index.local')).installed)
    installers.push(install('index', () => owner('index.local')))
  await Promise.all(installers)
  if (!host || check.available) {
    const ready = async (x) =>
      until(async () => {
        const status = await x.status()
        if (status.error && !status.busy && !/不可用/.test(status.error)) throw Error(status.error)
        return status.indexed === status.total && !status.pending && status.symbols > 0 && status
      }, 'graph timeout')
    const initial = await ready(m)
    console.log('graph', initial)
    assert(initial.edges > 0)
    await ready(pure)
    await joint(true)
    const symbols = await m.search('谁调用了 releaseInventory？')
    console.log(
      'callers',
      symbols.map((h) => h.code?.via),
    )
    assert(symbols.some((r) => r.code?.via?.includes('cancelOrder') && r.quote.includes('releaseInventory')))
    const relations = await owner('code.relations', { sourceId: m.id, combined: true, query: 'cancelOrder' })
    assert(JSON.stringify(relations).includes('order.md'))
    assert.equal((await m.search('登录令牌校验'))[0]?.code?.symbol, 'verifyLoginToken')
    if (!host) {
      await owner('index.config', { enabled: true, managed: true, includeRaw: true })
      const state = await until(
        async () => {
          const st = await owner('index.status')
          assert(!st.error, st.error)
          return st.managed && st.ready && st.indexed === 5 && st
        },
        'XERJ not ready',
        90000,
      )
      console.log('local XERJ', state.backend, state.indexed)
      assert.equal((await owner('search', { query })).mode, 'xerj')
      await joint(false)
    }
    assert.equal((await m.run()).diff.unchanged, 5)
    assert.equal((await m.status()).updated, initial.updated)
    const connection = await owner('connection.create', {
      name: '限定来源',
      raw: { sourceIds: [m.id], includeCode: true },
    })
    const clients = []
    async function use(conn) {
      const client = new Client({ name: 'fixture', version: '1.0.0' })
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [conn.bin, 'mcp', '--connection', conn.items.find((r) => r.id === conn.createdId).file],
          cwd: fixture.cwd,
          env: fixture.env,
        }),
      )
      clients.push(client)
      return async (name, args, deny = false) => {
        const r = await client.callTool({ name: 'knowledge_' + name, arguments: args })
        if (deny) {
          assert(r.isError)
          return
        }
        assert(!r.isError, JSON.stringify(r.content))
        return r.structuredContent
      }
    }
    try {
      const old = await use(legacy)
      assert(!(await old('search', { query: 'RELEASEA917' })).results.some((r) => r.code))
      const agent = await use(connection)
      const results = (await agent('search', { query: '释放库存' })).results
      assert(!JSON.stringify(results).includes(root))
      const hit = results.find((r) => r.code?.path === 'src/stock.ts')
      assert(hit)
      assert((await agent('read', { pageId: hit.pageId, context: 1 })).page.text.includes('RELEASEA917'))
      if (host) {
        const actor = { sessionId: 'codechat' }
        const g = await owner('grant.set', {
          ...actor,
          raw: { sourceIds: [m.id], includeCode: true },
          expectedRevision: 0,
        })
        const pre = await host.call('knowledge_preflight', { question: query }, actor)
        assert.equal(pre.state, 'matched')
        const found = await host.call('knowledge_search', { query }, actor)
        assert(found.results.some((r) => r.code))
        await owner('grant.set', { ...actor, raw: null, access: 'off', expectedRevision: g.version })
        await assert.rejects(host.call('knowledge_read', { pageId: found.results[0].pageId }, actor))
      }
      const before = await m.list('code')
      put(mix, 'src/stock.ts', files['src/stock.ts'].replace('RELEASEA917', 'RELEASEB295'))
      const head = commit(mix)
      const delta = await m.run()
      assert.equal(delta.diff.unchanged, 4)
      assert.equal(delta.diff.counts['更新'], 1)
      const after = await m.list('code')
      assert(after.every((r) => r.code.remote === head))
      assert.equal(
        before.filter((b) => after.find((a) => a.id === b.id && b.revision === a.revision)).length,
        3,
      )
      await agent('read', { pageId: hit.pageId }, true)
      assert(!(await m.search('RELEASEA917')).length)
      assert((await m.search('RELEASEB295')).some((r) => r.code?.path === 'src/stock.ts'))
      await ready(m)
      renameSync(join(mix, 'src/users.py'), join(mix, 'src/auth.py'))
      rmSync(join(mix, 'src/other.py'))
      commit(mix)
      const change = await m.run()
      assert.equal(change.diff.counts['移动'], 1)
      assert.equal(change.diff.counts['移除'], 1)
      await ready(m)
      assert.equal((await m.search('登录令牌校验'))[0].code.path, 'src/auth.py')
      assert(!(await m.search('OTHER721')).length)
      put(mix, 'src/local.py', 'def onlyLocal():\n    return "LOCALONLY995"\n')
      assert.equal((await m.run()).diff.unchanged, 4)
      assert(!(await m.search('LOCALONLY995')).length)
      const local = await tester(lib, mix, '本地目录', [1, 4], { kind: 'local', codeGraph: false })
      assert.equal((await local.search('LOCALONLY995'))[0].code.sourceId, local.id)
      assert(!(await agent('search', { query: 'LOCALONLY995' })).results.length)
      assert(!(await agent('search', { query: 'UNRELATED404XYZ' })).results.length)
      assert(!(await agent('search', { query: 'RELEASEA917' })).results.length)
      const fresh = (await agent('search', { query: 'RELEASEB295' })).results[0]
      assert(fresh)
      await owner('connection.revoke', { id: connection.createdId })
      await agent('read', { pageId: fresh.pageId }, true)
      const prev = await pure.q('source.get', { id: pure.id })
      git(c, 'switch', '-qc', 'alternate')
      put(c, 'src/other.py', 'def alternateBranch():\n    return "BRANCH913"\n')
      commit(c)
      const branch = await pure.q('source.preview', {
        id: pure.id,
        expectedRevision: prev.revision,
        config: { ...prev.config, branch: 'alternate' },
      })
      await pure.q('source.save', { token: branch.token, codeConfirmed: true })
      assert(!(await pure.search('OTHER721')).length)
      await pure.run()
      assert((await pure.search('BRANCH913')).length)
      assert(!(await pure.search('OTHER721')).length)
      put(d, 'src/new.ts', 'export function futureCode(){ return "NOTYET391" }')
      commit(d)
      const newFile = await doc.run()
      assert.equal(newFile.diff.content.detectedCode, 1)
      assert.equal(newFile.diff.content.code, 0)
      assert(!(await doc.search('NOTYET391')).length)
      assert(!existsSync(join(mix, '.codegraph')))
      console.log('MCP and incremental update, rename, deletion, local/Git isolation, stale ticket denial OK')
    } finally {
      await Promise.allSettled(clients.map((c) => c.close()))
    }
  }
}
if (process.argv[2] === '--core') {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'kb-code-test-')))
  const host = await createKnowledge({
    dir: join(cwd, 'profile'),
    profile: 'web',
    resolveCredential: async () => undefined,
  })
  try {
    await verify({ fixture: { cwd }, host, call: (op, x) => host.call(op, x) })
  } finally {
    await host.close()
    rmSync(cwd, { recursive: true, force: true })
  }
} else await runUI(verify)
