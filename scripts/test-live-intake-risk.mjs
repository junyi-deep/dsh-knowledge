// Only isolated DSH main conversation and its actual reachable knowledge panel.
// The disposable local socket observes connection attempts, never application state.
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { writeFileSync, mkdirSync, truncateSync } from 'node:fs'
import { join } from 'node:path'
import { runSession } from './dsh-ui-test.mjs'

await runSession(async function risk({ fixture, page, click, button, field, until, shot }) {
  const composer = page.locator('[data-composer-input=true]').first()
  const draft = '保留的草稿 7326'
  await composer.fill(draft)
  await click('配置当前会话的知识库')
  await page
    .getByLabel('添加文件到本会话')
    .setInputFiles(
      { name: '首页.md', mimeType: 'text/markdown', buffer: Buffer.from('已有资料') },
      { timeout: 90000 },
    )
  await click('查看当前会话的读取范围')
  await page.getByText('1 份可用', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  // A stale intake panel must detect sharing granted in another window.
  const peer = await page.context().newPage()
  await peer.goto(page.url())
  const other = (name) => peer.getByRole('button', { name, exact: true }).first()
  await other('知识库').click()
  await other('添加资料').click()
  await peer.getByLabel('本地路径或 Git 地址').fill('/未提交')
  await other('粘贴文字作为原始资料').click()
  await peer.getByRole('textbox', { name: '标题', exact: true }).fill('共享前粘贴')
  const text = peer.getByRole('textbox', { name: '正文', exact: true })
  await text.fill('待核对的正文')
  await click('配置当前会话的知识库')
  const picker = page.getByRole('dialog').last()
  await picker.getByRole('checkbox', { name: /个人资料/ }).check()
  await page.keyboard.press('Escape')
  assert.equal(await composer.innerText(), draft)
  await click('知识库')
  await click('添加资料')
  const dir = join(fixture.cwd, '新增')
  mkdirSync(dir)
  writeFileSync(join(dir, '报告.md'), '未确认前不可见')
  const input = field('本地路径或 Git 地址')
  await input.fill(dir)
  await click('添加来源')
  await page
    .getByText(/整库授权/)
    .first()
    .waitFor()
  assert(!(await button('撤销添加 新增').isVisible()))
  await other('保存到原始资料').click()
  await peer
    .getByRole('dialog', { name: '添加原始资料' })
    .getByText(/整库授权/)
    .waitFor()
  assert.equal(await text.inputValue(), '待核对的正文')
  await other('关闭窗口').click()
  await other('放弃本次修改').click()
  assert.equal(await peer.getByLabel('本地路径或 Git 地址').inputValue(), '/未提交')
  await peer.getByLabel('选择本地文档').setInputFiles({
    name: '共享前打开.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('本批不可自动分享'),
  })
  await other('确认本批文件的共享或外发范围').waitFor()
  assert.equal(await other('查看已添加的资料').count(), 0)
  await other('放弃本批文件').click()
  await other('关闭窗口').click()
  await other('查看全部资料').click()
  await other('打开「首页.md」').waitFor()
  assert.equal(await other('打开「共享前打开.md」').count(), 0)
  assert.equal(await other('打开「共享前粘贴」').count(), 0)
  await peer.close()
  // A changed decision cannot turn a documents-only preview into source approval.
  writeFileSync(join(dir, 'later.ts'), 'export const later = true')
  const oversized = join(dir, '超限.md')
  writeFileSync(oversized, '')
  truncateSync(oversized, 101 * 1024 * 1024)
  await click('确认添加到共享库')
  await button('仅添加文档').waitFor()
  assert(!(await button('撤销添加 新增').isVisible()))
  await click('仅添加文档')
  await button('撤销添加 新增').waitFor()
  await page.getByText(/超出单份上限 1 份/).waitFor()
  await button('查看同步进度 新增').waitFor()
  let attempts = 0
  const server = createServer((socket) => {
    attempts++
    socket.destroy()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    await input.fill('https://127.0.0.1:' + server.address().port + '/remote.git')
    await input.blur()
    await page.waitForTimeout(650)
    assert.equal(attempts, 0)
    await click('添加来源')
    await until(() => attempts > 0, '用户提交后应连接 Git')
    await button('仅重试失败项').waitFor()
  } finally {
    server.close()
  }
  await page.setViewportSize({ width: 390, height: 670 })
  await shot('intake-narrow')
  assert(
    await page
      .getByRole('dialog', { name: '添加资料' })
      .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  )
})
