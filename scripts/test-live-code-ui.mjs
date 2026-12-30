// Exercise the real DSH panel on synthetic sources in a throwaway profile.
// node scripts/test-live-code-ui.mjs /path/to/dsh-knowledge.tgz
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runUI } from './dsh-ui-test.mjs'

await runUI(async function codeUI({ fixture, page, call, click, button, field, until, shot }) {
  const name = '代码与文档'
  const { id: libraryId } = await call('library.create', { name })
  const owner = (op, input = {}) => call(op, { libraryId, ...input })
  const local = await owner('codegraph.status')
  console.log('CodeGraph', local.version, local.available ? 'available' : 'fallback')
  const files = {
    'README.md': '# 订单服务\n订单取消时调用 cancelOrder，随后由 releaseStock 释放库存。\n',
    'src/inventory.ts': 'export function releaseStock(quantity: number) {\n  return quantity + 1\n}\n',
    'src/order.ts':
      "import { releaseStock } from './inventory'\nexport function cancelOrder(n:number) {\n  return releaseStock(n)\n}\n" +
      '// padding\n'.repeat(176) +
      'export function auditOrder() { return true }\n',
  }
  const make = (folder, paths) => {
    const root = join(fixture.cwd, folder)
    mkdirSync(join(root, 'src'), { recursive: true })
    for (const path of paths) writeFileSync(join(root, path), files[path])
    return root
  }
  const repo = make('混合仓', Object.keys(files))
  const git = (...args) => execFileSync('git', args, { cwd: repo, env: fixture.env })
  git('init', '--quiet', '-b', 'main')
  git('add', '.')
  git(
    '-c',
    'user.email=test@example.invalid',
    '-c',
    'user.name=Fixture',
    'commit',
    '--quiet',
    '-m',
    'initial',
  )
  async function check(name, selector) {
    const bad = await page
      .locator('.dsk-root :is(button,[role=menuitem]):visible')
      .evaluateAll((nodes) =>
        nodes
          .filter(
            (b) => b.querySelector('svg') && !(b.getAttribute('data-tip') && b.getAttribute('aria-label')),
          )
          .map((b) => b.innerText),
      )
    assert.deepEqual(bad, [])
    if (selector)
      assert(
        await page
          .locator(selector)
          .first()
          .evaluate((el) => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 2),
        selector + ' overflow',
      )
    await shot('code-' + name)
  }
  const consent = page.getByRole('checkbox', { name: '确认将源码加入知识库' })
  const preview = async (title, location, git = false) => {
    await click('新增知识源')
    if (git) await click('接入Git 仓库')
    await field('来源名称').fill(title)
    await field(git ? '仓库地址' : '目录或文件绝对路径').fill(location)
    assert.equal(await page.getByLabel('索引内容', { exact: true }).inputValue(), 'auto')
    await click('检查来源范围与可读资料')
    await page.locator('.sync-preview').waitFor()
  }
  const sessionId = await until(async () => (await call('session.list')).items[0]?.id, 'Missing session')
  const grant = () => owner('grant.get', { sessionId })
  await owner('grant.set', { sessionId, raw: { all: true }, expectedRevision: 0 })
  const legacy = await grant()
  assert(!legacy.raw.includeCode)
  const save = async () => {
    await click('保存选择')
    await page.getByRole('dialog', { name: '会话知识库' }).waitFor({ state: 'hidden' })
  }
  await click('配置当前会话的知识库')
  await button('授权「' + name + '」读取源码').waitFor()
  await save()
  assert.equal((await grant()).version, legacy.version)
  await click('配置当前会话的知识库')
  await click('授权「' + name + '」读取源码')
  await check('grant', '.k-grant-panel')
  await save()
  assert.equal((await grant()).raw.includeCode, true)
  await click('知识库')
  await click('知识库设置')
  await click('查看CodeGraph')
  await button('打开组件下载网络设置').waitFor()
  await click('重新检测本机 CodeGraph')
  if (local.available) await page.getByText(/本机组件 · CodeGraph|插件已安装 · CodeGraph/).waitFor()
  else await button('下载并校验 CodeGraph').waitFor()
  await check('settings', '.k-code-engine')
  await click('打开组件下载网络设置')
  await page.getByRole('switch', { name: '使用代理' }).waitFor()
  if (local.supported && !local.installed) {
    // The loopback proxy holds CONNECT open so cancellation can be exercised
    // without contacting GitHub or installing anything on the test machine.
    const socks = new Set()
    const proxy = createServer()
    let target = ''
    proxy.on('connect', (req, socket) => {
      target = req.url
      socks.add(socket)
    })
    proxy.listen(0, '127.0.0.1')
    await once(proxy, 'listening')
    try {
      await owner('network.set', {
        mode: 'http',
        proxy: 'http://127.0.0.1:' + proxy.address().port,
        ignoreTls: false,
      })
      await click('查看CodeGraph')
      await button('下载并校验 CodeGraph').waitFor()
      assert.match(await button('打开组件下载网络设置').innerText(), /HTTP 代理.*校验证书/)
      await click('下载并校验 CodeGraph')
      await until(() => target, 'No proxy connection')
      assert.equal(target, 'github.com:443')
      await button('取消安装 CodeGraph').waitFor()
      await check('cancel', '.k-code-engine')
      await click('取消安装 CodeGraph')
      await until(async () => !(await owner('codegraph.status')).phase, 'CodeGraph cancel stalled')
      assert(!(await owner('codegraph.status')).installed)
    } finally {
      for (const socket of socks) socket.destroy()
      proxy.close()
      await owner('network.set', local.network)
    }
  }
  await click('查看知识源')
  await preview('文档', make('文档', ['README.md']))
  await page
    .locator('.sync-preview')
    .getByText(/文档 1 · 代码 0/)
    .waitFor()
  assert.equal(await consent.count(), 0)
  await click('取消来源配置')
  await preview('源码', make('代码', ['src/inventory.ts']))
  await page
    .locator('.sync-preview')
    .getByText(/文档 0 · 代码 1/)
    .waitFor()
  await consent.waitFor()
  assert(await button('保存来源并立即同步').isDisabled())
  await page.locator('.sync-code-options summary').click()
  const graph = page.getByLabel('使用 CodeGraph 建立代码关系', { exact: true })
  const semantic = page.getByLabel('使用本机 XERJ 索引源码', { exact: true })
  assert(await graph.isChecked())
  assert(!(await semantic.isChecked()))
  await consent.check()
  await graph.uncheck()
  await semantic.check()
  assert.equal(await consent.count(), 0)
  await click('检查来源范围与可读资料')
  await consent.waitFor()
  assert(!(await consent.isChecked()))
  await click('取消来源配置')
  await preview('订单服务', repo, true)
  await page
    .locator('.sync-preview')
    .getByText(/文档 1 · 代码 2/)
    .waitFor()
  const content = page.getByLabel('索引内容', { exact: true })
  for (const [key, match] of [
    ['docs', /文档 1 · 代码 0/],
    ['code', /文档 0 · 代码 2/],
    ['auto', /文档 1 · 代码 2/],
  ]) {
    await content.selectOption(key)
    await click('检查来源范围与可读资料')
    await page.locator('.sync-preview').getByText(match).waitFor()
    assert.equal(await consent.count(), key === 'docs' ? 0 : 1)
  }
  await consent.check()
  assert(await button('保存来源并立即同步').isEnabled())
  await check('preview', '.sync-form')
  await page.setViewportSize({ width: 390, height: 670 })
  await consent.scrollIntoViewIfNeeded()
  await check('preview-mobile', '.sync-form')
  await page.setViewportSize({ width: 1360, height: 810 })
  await click('保存来源并立即同步')
  await until(async () => (await owner('library.info')).codeCount === 2, 'Missing synchronized files')
  if (local.available)
    await until(async () => (await owner('code.status')).symbols >= 3, 'CodeGraph extraction stalled')
  await click('查看知识源详情 订单服务')
  await click('按目录查看本页源文件')
  await button('查看源码 src/inventory.ts').waitFor()
  await check('source', '.sync-code-tree')
  assert.equal(await button('用系统应用打开 src/order.ts').count(), 0)
  await click('在资料列表筛选该来源的源码')
  await button('打开「src/order.ts」').waitFor()
  assert.equal(await page.locator('.k-list .k-result').count(), 2)
  await click('仅查看文档')
  await until(async () => (await page.locator('.k-list .k-result').count()) === 1, 'Docs filter')
  await click('仅查看代码')
  await click('打开「src/order.ts」')
  await page.getByLabel('源码', { exact: true }).waitFor()
  await check('reader', '.k-reader')
  await page.getByRole('spinbutton', { name: '跳到源码行号' }).fill('181')
  await click('跳到指定行')
  await page.locator('.k-source-lines .is-match[data-line="181"]').waitFor()
  if (local.available) {
    const symbol = page.getByLabel('跳转到符号')
    await symbol.selectOption({ label: '2 · cancelOrder' })
    await page.locator('.k-source-lines .is-match[data-line="2"]').waitFor()
  }
  await click('关闭详情')
  await click('知识搜索 · ⌘ K / Ctrl K')
  await field('搜索知识').fill('取消订单释放库存')
  await field('搜索知识').press('Enter')
  await page.locator('.k-hits .k-result').filter({ hasText: 'releaseStock' }).first().waitFor()
  await check('search', '.k-hits')
  await page.locator('.k-hits .k-result').filter({ hasText: 'function releaseStock' }).first().click()
  await page.locator('.k-source-lines .is-match').first().waitFor()
  await click('关闭详情')
  await click('查看知识图谱')
  assert.equal(await button('查看联合图谱').getAttribute('aria-pressed'), 'true')
  await click('查看代码关系')
  await page.locator('.kr-point').first().waitFor()
  await check('relations', '.kr-shell')
  await click('查看联合图谱')
  await page.locator('.kr-point').first().waitFor()
  if (local.available) {
    await page.locator('.kr-point[data-kind=doc]').first().waitFor()
    await field('搜索符号或路径').fill('cancelOrder')
    await button('查看节点 cancelOrder').waitFor()
    await click('查看节点 cancelOrder')
  }
  await check('combined', '.kr-shell')
  await page.setViewportSize({ width: 390, height: 670 })
  await check('combined-mobile', '.kr-shell')
  if (local.available) {
    const boxes = await page
      .locator('.kr-point')
      .evaluateAll((buttons) => buttons.map((el) => el.getBoundingClientRect().toJSON()))
    assert(boxes.length >= 3)
    for (const [i, a] of boxes.entries())
      for (const b of boxes.slice(i + 1)) {
        assert(
          a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom,
          'Overlapping graph nodes',
        )
      }
    await click('查看源码 src/order.ts')
    await page.locator('.k-source-lines .is-match[data-line="2"]').waitFor()
    await check('reader-mobile', '.k-reader')
    await click('关闭详情')
  }
  await page.setViewportSize({ width: 1360, height: 810 })
  const listCode = async () => (await owner('browse.list', { kind: 'doc', content: 'code' })).items
  const before = await listCode()
  writeFileSync(
    join(repo, 'src/order.ts'),
    files['src/order.ts'] + 'export function confirmPayment() { return true }\n',
  )
  git('add', '.')
  git(
    '-c',
    'user.email=test@example.invalid',
    '-c',
    'user.name=Fixture',
    'commit',
    '--quiet',
    '-m',
    'payment',
  )
  await click('查看知识源')
  await click('查看知识源详情 订单服务')
  await click('立即执行一次同步，不修改计划时间')
  const latest = await until(async () => {
    const items = await listCode()
    return (
      items.length === 2 &&
      items.some(
        (r) =>
          r.code.path === 'src/order.ts' && before.some((p) => p.id === r.id && p.revision !== r.revision),
      ) &&
      items
    )
  }, 'Incremental sync missed the changed file')
  assert(
    latest.some(
      (r) =>
        r.code.path === 'src/inventory.ts' && before.some((p) => p.id === r.id && p.revision === r.revision),
    ),
  )
  if (local.available)
    await until(async () => (await owner('code.status')).symbols >= 4, 'New symbol not indexed')
  await click('按目录查看本页源文件')
  await field('搜索源码路径或内容').fill('confirmPayment')
  await until(
    async () => (await page.locator('.sync-code-tree details button').count()) === 1,
    'Search should find the changed file',
  )
  await page.locator('.sync-code-tree details button').first().click()
  await click('下一页源码')
  await page
    .locator('.k-source-lines')
    .getByText(/confirmPayment/)
    .waitFor()
  await click('关闭详情')
  await click('查看使用权限')
  await click('查看CLI 与 MCP')
  for (const code of [false, true]) {
    const title = code ? '含源码' : '仅文档'
    await click('新建连接，默认只读，可选管理知识')
    await field('连接名称').fill(title)
    await page.getByRole('checkbox', { name: '整个知识库', exact: true }).check()
    const option = page.getByRole('checkbox', { name: '允许读取所选范围内的源码' })
    assert(await option.isChecked())
    if (!code) await option.uncheck()
    await click('创建')
    await page.getByRole('dialog', { name: '新建连接' }).waitFor({ state: 'hidden' })
    const conn = (await owner('connection.list')).items.find((c) => c.name === title)
    assert.equal(conn.raw.includeCode, code)
  }
  console.log(
    'DSH CodeGraph settings, previews, consent, tree, filters, Chinese search, line viewer, graphs, incremental sync, session upgrade and MCP scopes passed',
  )
})
