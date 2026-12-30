// Local fixtures only. No DNS or public connections. The CONNECT tunnel
// forwards both simulated release hosts to the same self-signed TLS server.
import { createServer as proxyServer } from 'node:http'
import { createServer as tlsServer } from 'node:https'
import { connect } from 'node:net'
import { once } from 'node:events'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { NetworkPreferences, downloadClient, httpProxy } from '../src/search/download-network.ts'
import { downloadVerified } from '../src/search/managed.ts'
import { createKnowledge } from '../lib/host/service.mjs'

const home = mkdtempSync(join(tmpdir(), 'dsh-net-'))
const path = (f) => join(home, f)
const signal = AbortSignal.timeout(20000)
const before = process.env.NODE_TLS_REJECT_UNAUTHORIZED
const sockets = new Set()
const received = []
const clients = []
let origin, proxy, api
const start = () => createKnowledge({ dir: home, profile: 'test', resolveCredential: async () => undefined })
const listen = async (server) => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  server.on('connection', (s) => {
    sockets.add(s)
    s.on('close', () => sockets.delete(s))
  })
  return '127.0.0.1:' + server.address().port
}
try {
  for (const url of [
    '',
    'file://tmp',
    'http://example.com/b',
    'http://host:0',
    'https://host:443',
    'socks5://host',
    'user:pass@localhost',
    'example.com?query',
    'localhost:65536',
    'localhost:42#',
    '127.0.0.1:',
  ])
    assert.throws(() => httpProxy(url), /HTTP/)
  assert.equal(httpProxy('127.0.0.1:1234'), 'http://127.0.0.1:1234')
  assert.equal(httpProxy('http://[::1]:1080/'), 'http://[::1]:1080')
  const prefs = new NetworkPreferences(home)
  assert.deepEqual(prefs.current(), { mode: 'system', proxy: '', ignoreTls: true })
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-keyout',
      path('key'),
      '-out',
      path('cert'),
    ],
    { stdio: 'ignore' },
  )
  origin = tlsServer({ key: readFileSync(path('key')), cert: readFileSync(path('cert')) }, (req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: 'https://release-assets.githubusercontent.com/fixture' })
      res.end()
      return
    }
    res.end('component')
  })
  const direct = 'https://' + (await listen(origin))
  proxy = proxyServer()
  proxy.on('connect', (req, socket, head) => {
    received.push(req.url)
    const upstream = connect(origin.address().port, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) upstream.write(head)
      socket.pipe(upstream).pipe(socket)
    })
    upstream.on('error', () => socket.destroy())
    socket.on('error', () => upstream.destroy())
    socket.on('close', () => upstream.destroy())
  })
  const address = 'http://' + (await listen(proxy))
  const open = async (mode, ignoreTls) => {
    const client = await downloadClient({ mode, proxy: address, ignoreTls })
    clients.push(client)
    return client
  }
  const unrestricted = await open('direct', true)
  assert.equal(await (await unrestricted.get(new URL(direct), signal)).text(), 'component')
  const strict = await open('direct', false)
  await assert.rejects(strict.get(new URL(direct), signal), /证书/)
  assert.equal(received.length, 0)
  const pass = await open('http', true)
  const sha = createHash('sha256').update('component').digest('hex')
  const test = (client, file, expected = sha) =>
    downloadVerified('https://github.com/redirect', path(file), expected, signal, () => {}, client)
  await test(pass, 'valid')
  assert.equal(readFileSync(path('valid'), 'utf8'), 'component')
  assert.deepEqual(received, ['github.com:443', 'release-assets.githubusercontent.com:443'])
  await assert.rejects(test(pass, 'corrupt', 'a'.repeat(64)), /SHA-256/)
  await assert.rejects(test(await open('http', false), 'strict'), /证书/)
  assert.equal(process.env.NODE_TLS_REJECT_UNAUTHORIZED, before)
  const aborted = new AbortController()
  aborted.abort()
  await assert.rejects(pass.get(new URL(direct), aborted.signal), { name: 'AbortError' })
  api = await start()
  const { id: libraryId } = await api.call('library.create', { name: '一' })
  const { id: other } = await api.call('library.create', { name: '二' })
  await api.call('network.set', { libraryId, mode: 'http', ignoreTls: false, proxy: address })
  await assert.rejects(api.call('network.set', { libraryId, mode: 'system', ignoreTls: 1, proxy: '' }))
  await assert.rejects(api.call('network.get', { libraryId }, { sessionId: 'not-owner' }))
  await assert.rejects(
    api.call(
      'network.set',
      { libraryId, mode: 'direct', ignoreTls: true, proxy: '' },
      { sessionId: 'not-owner' },
    ),
  )
  await api.close()
  api = await start()
  const value = await api.call('network.get', { libraryId: other })
  assert.equal(value.proxy, address)
  assert.equal(value.mode, 'http')
  assert.equal(value.ignoreTls, false)
  await api.close()
  api = undefined
  writeFileSync(path('download-network.json'), '{broken')
  const bad = new NetworkPreferences(home)
  assert((await bad.detail()).error)
  await assert.rejects(bad.open(), /重新保存/)
  await bad.save({ mode: 'direct', ignoreTls: false, proxy: '' })
  assert.equal((await bad.detail()).error, undefined)
  console.log(
    'Direct, HTTP CONNECT across redirect, TLS both ways, integrity, owner isolation, restart and repair passed',
  )
} finally {
  await api?.close()
  await Promise.allSettled(clients.map((client) => client.close()))
  for (const socket of sockets) socket.destroy()
  proxy?.close()
  origin?.close()
  rmSync(home, { recursive: true, force: true })
}
