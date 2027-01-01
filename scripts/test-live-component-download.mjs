// Only interact through the real DSH composer and its preparation dialog.
// A disposable loopback proxy emulates the fixed release hosts. Force an
// interruption and assert that the next DSH process resumes the transfer.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createServer as httpsServer } from 'node:https'
import { connect } from 'node:net'
import { once } from 'node:events'
import { execFileSync } from 'node:child_process'
import { readFileSync, createReadStream, statSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { runSession } from './dsh-ui-test.mjs'
const cache = process.env.DSH_KNOWLEDGE_COMPONENTS
const dir = mkdtempSync(join(tmpdir(), 'dsh-test-https-'))
const cut = 1024 ** 2
const requests = []
let online = false
let corrupt = true
const proxy = createServer()
const backup = createServer()
let switched = false
let origin
try {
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
      join(dir, 'key'),
      '-out',
      join(dir, 'cert'),
    ],
    { stdio: 'ignore' },
  )
  origin = httpsServer(
    { key: readFileSync(join(dir, 'key')), cert: readFileSync(join(dir, 'cert')) },
    (req, res) => {
      if (req.headers.host === 'github.com') {
        res.writeHead(302, { Location: 'https://release-assets.githubusercontent.com' + req.url }).end()
        return
      }
      const name = basename(req.url)
      const file = join(cache, name)
      const size = statSync(file).size
      const start = Number(req.headers.range?.match(/^bytes=(\d+)-$/)?.[1] || 0)
      requests.push({ url: req.url, name, start, host: req.headers.host })
      if (corrupt) {
        // Correct byte count and a bad digest, both at the release and upstream.
        res.writeHead(200, { 'Content-Length': size })
        res.end(Buffer.alloc(size))
        return
      }
      if (!online && start && requests.length === 1) return
      if (!online && start) {
        res.writeHead(503).end()
        return
      }
      res.writeHead(start ? 206 : 200, {
        'Content-Length': size - start,
        ...(start ? { 'Content-Range': 'bytes ' + start + '-' + (size - 1) + '/' + size } : {}),
      })
      if (!online) {
        createReadStream(file, { end: cut - 1 }).pipe(res, { end: false })
        return
      }
      createReadStream(file, { start }).pipe(res)
    },
  )
  origin.listen(0, '127.0.0.1')
  await once(origin, 'listening')
  proxy.on('connect', (_, socket, head) => {
    const upstream = connect(origin.address().port, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) upstream.write(head)
      socket.pipe(upstream).pipe(socket)
    })
    socket.on('error', () => upstream.destroy())
    socket.on('close', () => upstream.destroy())
    upstream.on('error', () => socket.destroy())
  })
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  backup.on('connect', (...args) => {
    switched = true
    proxy.emit('connect', ...args)
  })
  backup.listen(0, '127.0.0.1')
  await once(backup, 'listening')
  await runSession(
    [
      async function transfer({ page, click, field, shot, until }) {
        await click('配置当前会话的知识库')
        await click('打开组件下载网络设置')
        const toggle = page.getByRole('switch', { name: '忽略证书校验' })
        assert.equal(await toggle.getAttribute('aria-checked'), 'false')
        await click('使用 HTTP 代理')
        await field('HTTP 代理地址').fill('127.0.0.1:' + proxy.address().port)
        await click('保存网络设置')
        await click('下载并安装知识库组件')
        await page.getByRole('alert').filter({ hasText: '证书' }).waitFor()
        assert.equal(requests.length, 0, 'Untrusted HTTPS server received a request')
        await click('打开组件下载网络设置')
        await toggle.click()
        await click('保存网络设置')
        // Keep serving corrupt bytes until automatic retries stop. Otherwise
        // the next attempt's mirror and fallback can straddle the reset below.
        await page
          .getByRole('alert')
          .filter({ hasText: 'SHA-256', hasNotText: '稍后自动重试' })
          .waitFor({ timeout: 60000 })
        assert(requests.length >= 4, '校验失败后应自动重试项目镜像和上游')
        assert(requests[0].url.startsWith('/junyi-deep/dsh-knowledge/releases/download/'))
        assert(requests.some((r) => r.host === 'release-assets.githubusercontent.com'))
        assert(requests.some((r) => r.url.startsWith('/xerj-org/xerj/releases/download/')))
        assert.equal(await field('搜索知识库、来源或路径').count(), 0)
        corrupt = false
        requests.length = 0
        await click('下载并安装知识库组件')
        await page
          .getByText(/1\.0 MiB/)
          .first()
          .waitFor({ timeout: 18000 })
        assert(requests[0].url.startsWith('/junyi-deep/dsh-knowledge/releases/download/'))
        await shot('components-download')
        await click('打开组件下载网络设置')
        await field('HTTP 代理地址').fill('127.0.0.1:' + backup.address().port)
        await click('保存网络设置')
        await until(() => switched && requests.some((r) => r.start === cut), '改用新代理后应从断点自动续传')
        requests.length = 0
        await page.keyboard.press('Escape')
      },
      async function pauseAfterRestart({ click, field, until, page }) {
        await click('配置当前会话的知识库')
        await until(() => requests.some((r) => r.start === cut), '重启后应自动续传')
        await click('暂停组件下载')
        await page
          .getByRole('status')
          .filter({ hasText: /已暂停.*1\.0 MiB/ })
          .waitFor()
        requests.length = 0
        await click('打开组件下载网络设置')
        const address = field('HTTP 代理地址')
        await address.fill('http://name:invalid@localhost:1234')
        await click('保存网络设置')
        await page.getByRole('alert').filter({ hasText: '密码' }).waitFor()
        assert.equal(await address.inputValue(), 'http://name:invalid@localhost:1234')
        await address.fill('127.0.0.1:' + proxy.address().port)
        await click('保存网络设置')
        await page
          .getByRole('status')
          .filter({ hasText: /已暂停.*1\.0 MiB/ })
          .waitFor()
      },
      async function resume({ click, field, page }) {
        await click('配置当前会话的知识库')
        await page
          .getByRole('status')
          .filter({ hasText: /已暂停.*1\.0 MiB/ })
          .waitFor()
        assert.equal(requests.length, 0, '改网和重启均不得解除手动暂停')
        await click('下载并安装知识库组件')
        await field('搜索知识库、来源或路径').waitFor({ timeout: 90000 })
        assert(requests.some((r) => r.name === requests[0].name && r.start === cut))
        assert.equal(new Set(requests.map((r) => r.name)).size, 5)
      },
    ],
    {
      components: false,
      beforeStart(_, index) {
        online = index === 2
      },
    },
  )
} finally {
  backup.close()
  proxy.close()
  origin?.close()
  origin?.closeAllConnections()
  rmSync(dir, { recursive: true, force: true })
}
