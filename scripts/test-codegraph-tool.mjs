// Default: offline, using a synthetic project and optional local 1.6.x bundle.
// --live additionally installs a fresh pinned release in the temporary profile.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as pause } from 'node:timers/promises'
import { CodeGraphTool } from '../src/search/codegraph-tool.ts'
import { NetworkPreferences } from '../src/search/download-network.ts'

const live = process.argv.includes('--live')
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'dsh-codegraph-')))
const network = new NetworkPreferences(dir)
const tool = new CodeGraphTool(dir, network)
const signal = AbortSignal.timeout(live ? 650000 : 30000)
async function idle() {
  let status
  while ((status = await tool.status()).phase) await pause(20, undefined, { signal })
  return status
}

async function exercise() {
  const key = randomBytes(32).toString('hex')
  const project = join(dir, key, 'project')
  mkdirSync(project, { recursive: true })
  const source = join(project, 'main.ts')
  const run = (...args) => tool.run(project, args, signal)
  const inspect = (symbol, absent) => {
    const db = new DatabaseSync(join(project, '.codegraph', 'codegraph.db'), { readOnly: true })
    try {
      const names = db
        .prepare('select name from nodes')
        .all()
        .map((r) => r.name)
      assert(names.includes(symbol) && !names.includes(absent))
      assert(db.prepare("select 1 from edges where kind='calls'").get())
    } finally {
      db.close()
    }
  }
  await assert.rejects(run('init', '--yes'), /快照/)
  writeFileSync(join(dir, key, '.dsh-managed'), key)
  await assert.rejects(run('install', '--yes'), /不支持/)
  await assert.rejects(tool.run(project, ['init', '--yes'], AbortSignal.abort()), { name: 'AbortError' })
  const write = (fn) =>
    writeFileSync(
      source,
      'export function ' +
        fn +
        '(item:string){return item}\nexport function cancelOrder(item:string){return ' +
        fn +
        '(item)}\n',
    )
  write('releaseStock')
  await run('init', '--yes')
  const state = JSON.parse(await run('status', '--json'))
  assert.equal(state.fileCount, 1)
  assert.equal(state.version, (await tool.status()).version)
  inspect('releaseStock', 'restoreInventory')
  write('restoreInventory')
  await run('sync', '--quiet')
  inspect('restoreInventory', 'releaseStock')
  assert.deepEqual(readdirSync(project).sort(), ['.codegraph', 'main.ts'])
}

try {
  const previous = await tool.status()
  let installed = 0
  tool.afterInstall = () => installed++
  if (previous.supported) {
    const open = network.open
    const requests = []
    let closes = 0
    network.open = async () => ({
      async get(url) {
        requests.push(url.href)
        return new Response('invalid')
      },
      async close() {
        closes++
      },
    })
    try {
      const status = await tool.install()
      assert.deepEqual(status.network, network.current())
      const failed = await idle()
      assert.match(failed.error, /SHA-256/)
      assert.equal(failed.installed, false)
      assert.equal(failed.external, previous.external)
      assert.equal(failed.bytes, 7)
      assert.match(
        requests[0],
        /^https:\/\/github\.com\/colbymchenry\/codegraph\/releases\/download\/v1\.6\.0\/codegraph-/,
      )
      network.open = async () => ({
        get: (_, signal) => pause(5000, undefined, { signal }),
        async close() {
          closes++
        },
      })
      await Promise.all([tool.install(), tool.install()])
      tool.cancel()
      assert.match((await idle()).error, /取消/)
      assert.equal(closes, 2)
      assert.equal(installed, 0)
      assert.deepEqual(readdirSync(previous.folder), [])
    } finally {
      network.open = open
    }
  }
  if (previous.external) await exercise()
  if (live) {
    await tool.install()
    const done = await idle()
    assert.equal(done.error, '')
    assert(done.installed && done.available && done.bytes > 0)
    assert.equal(installed, 1)
    assert.equal((await tool.install()).phase, '')
    assert.equal(installed, 1)
    await exercise()
    const bin = join(
      previous.folder,
      '1.6.0-' + process.platform + '-' + process.arch,
      'lib',
      'dist',
      'bin',
      'codegraph.js',
    )
    writeFileSync(bin, 'broken')
    assert.equal((await tool.status()).installed, false)
    console.log('CodeGraph managed download, verification and snapshot indexing passed:', done.bytes, 'bytes')
  }
  console.log('CodeGraph integrity, cancellation, cleanup passed. External bundle tested:', previous.external)
} finally {
  await tool.close()
  rmSync(dir, { recursive: true, force: true })
}
