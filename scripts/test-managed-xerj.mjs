// No network access. Simulate the download boundary; use test-live-xerj-install
// for the actual signed-off binary/model and a complete DSH panel run.
import { ManagedXerj, downloadVerified } from '../src/search/managed.ts'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { mock } from 'node:test'
import { tmpdir } from 'node:os'
import { mkdtempSync, realpathSync, rmSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
const root = realpathSync(mkdtempSync(join(tmpdir(), 'managed-search-')))
const component = new ManagedXerj(root)
const reply = (value) => ({ get: async () => value(), close: async () => {} })
const hash = createHash('sha256').update('valid').digest('hex')
const url = 'https://github.com/xerj-org/xerj/releases/download/fixture'
const signal = AbortSignal.timeout(10000)
try {
  const valid = reply(() => new Response('valid'))
  await downloadVerified(url, join(root, 'valid'), hash, signal, () => {}, valid)
  await assert.rejects(
    downloadVerified(url, join(root, 'invalid'), 'bad', signal, () => {}, valid),
    /校验/,
  )
  for (const next of [
    'http://github.com/asset',
    'https://example.invalid',
    'https://user@github.com/asset',
    'https://127.0.0.1/',
    'https://github.com:8443/files',
  ]) {
    let calls = 0
    await assert.rejects(
      downloadVerified(
        url,
        join(root, 'downgraded'),
        hash,
        signal,
        () => {},
        reply(() => {
          calls++
          return Response.redirect(next)
        }),
      ),
      /地址/,
    )
    assert.equal(calls, 1)
    assert(!existsSync(join(root, 'downgraded')))
  }
  if (component.status().supported) {
    // Both failure branches must run even on small CI disks. No binary is downloaded.
    const actual = fs.statfsSync(root)
    let availableGiB = 2
    const space = mock.method(fs, 'statfsSync', () => ({
      ...actual,
      bsize: 4096,
      blocks: (128 * 1024 ** 2) / 4,
      bavail: (availableGiB * 1024 ** 2) / 4,
    }))
    syncBuiltinESMExports()
    let requests = 0
    component.network.open = async () =>
      reply(() => {
        requests++
        return new Response('corrupt')
      })
    try {
      for (const [free, error] of [
        [2, /剩余空间不足/],
        [32, /校验/],
      ]) {
        availableGiB = free
        component.install()
        if (free === 32) {
          // Reading status on another tab and re-entering install must join the same job.
          assert(component.status().phase)
          assert(component.install().phase)
        }
        while (component.status().phase) {
          signal.throwIfAborted()
          await pause(15)
        }
        assert(!component.status().installed)
        assert(!component.status().running)
        assert.equal(readdirSync(component.status().folder).length, 0)
        assert.match(component.status().error, error)
        if (free === 2) assert.equal(requests, 0)
      }
      assert.equal(requests, 1)
    } finally {
      space.mock.restore()
      syncBuiltinESMExports()
    }
    await assert.rejects(component.connect(signal), /安装/)
  }
  console.log('XERJ download integrity, redirect and failed install isolation passed')
} finally {
  await component.close()
  rmSync(root, { recursive: true, force: true })
}
