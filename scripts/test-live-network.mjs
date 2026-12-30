// Isolated DSH. No real downloads. The loopback proxy rejects every CONNECT.
import { runUI } from './dsh-ui-test.mjs'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
await runUI(async function network({ page, button, call, click, field, until, shot }) {
  const { id: libraryId } = await call('library.create', { name: '组件下载测试' })
  const { id: other } = await call('library.create', { name: '其他资料库' })
  const read = async (id = libraryId) => call('network.get', { libraryId: id })
  assert.equal((await read()).mode, 'system')
  assert.equal((await read()).ignoreTls, true)
  await click('知识库')
  await click('知识库设置')
  await click('查看XERJ')
  await click('打开组件下载网络设置')
  const toggle = (name) => page.getByRole('switch', { name, exact: true })
  const enable = toggle('使用代理'),
    ignore = toggle('忽略证书校验')
  const save = button('保存网络设置')
  const check = async (item, yes) => assert.equal(await item.getAttribute('aria-checked'), String(yes))
  await check(enable, true)
  await check(ignore, true)
  await click('重新检测系统代理')
  await until(() => save.isEnabled(), 'System route lookup stalled')
  await enable.focus()
  await enable.press('Space')
  await check(enable, false)
  await ignore.click()
  await check(ignore, false)
  await save.click()
  await until(async () => {
    const result = await read(other)
    return result.mode === 'direct' && !result.ignoreTls
  }, 'No shared direct mode')
  await until(() => save.isEnabled(), 'Network save stalled')
  await shot('network-direct')
  await click('查看XERJ')
  await button('打开组件下载网络设置').waitFor()
  assert.match(await button('打开组件下载网络设置').innerText(), /无代理.*校验证书/)
  await click('查看网络')
  await check(enable, false)
  await enable.click()
  await click('使用 HTTP 代理')
  const url = field('HTTP 代理地址')
  await url.fill('http://name:example@localhost:1234')
  await save.click()
  await page.getByRole('alert').filter({ hasText: '密码' }).waitFor()
  assert.equal((await read()).mode, 'direct')
  const seen = []
  const proxy = createServer()
  proxy.on('connect', (req, socket) => {
    seen.push(req.url)
    socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n')
  })
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  try {
    const addr = '127.0.0.1:' + proxy.address().port
    await url.fill(addr)
    await ignore.click()
    await check(ignore, true)
    await save.click()
    await until(async () => {
      const r = await read()
      return r.mode === 'http' && r.proxy === 'http://' + addr && r.ignoreTls
    }, 'No HTTP mode')
    await until(() => save.isEnabled(), 'HTTP mode not saved')
    await page.getByText('网络设置已保存', { exact: true }).waitFor({ state: 'hidden' })
    await shot('network-http')
    await page.setViewportSize({ width: 390, height: 635 })
    const panel = page.locator('.k-network')
    assert(await panel.evaluate((x) => x.clientWidth > 0 && x.scrollWidth <= x.clientWidth + 1))
    await save.scrollIntoViewIfNeeded()
    await shot('network-narrow')
    await page.setViewportSize({ width: 1360, height: 810 })
    await click('查看XERJ')
    await click('下载并校验 XERJ 与本机模型')
    const result = await until(async () => {
      const state = await call('index.local', { libraryId })
      return state.error && state
    }, 'Expected proxy failure')
    assert.match(result.error, /HTTP 代理/)
    assert(!result.installed)
    assert(seen.length > 0 && seen.every((x) => x === 'github.com:443'))
    await click('打开组件下载网络设置')
    assert.equal(await url.inputValue(), 'http://' + addr)
    await click('使用系统代理')
    await save.click()
    await until(async () => (await read(other)).mode === 'system', 'Unable to switch back')
  } finally {
    proxy.close()
  }
  console.log(
    'DSH network switches, keyboard, shared settings, HTTP CONNECT, proxy error and narrow layout passed',
  )
})
