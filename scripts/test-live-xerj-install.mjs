// Opt-in. Downloads public, checksum-pinned binaries into a disposable profile.
import assert from 'node:assert/strict'
import { setTimeout as pause } from 'node:timers/promises'
import { runUI } from './dsh-ui-test.mjs'
await runUI(async function localXerj({ page, click, call, until, shot, button }) {
  const { id: libraryId } = await call('library.create', { name: '本机检索验证' })
  const query = '交付验收流程'
  const { id } = await call('doc.add', { libraryId, title: query, text: '交付验收流程。每批观察 30 分钟。' })
  const local = () => call('index.local', { libraryId })
  const status = () => call('index.status', { libraryId })
  assert.equal((await local()).installed, false)
  await assert.rejects(call('index.install', { libraryId }), /确认/)
  await click('知识库')
  await click('知识搜索 · ⌘ K / Ctrl K')
  await click('前往库设置，安装或连接 XERJ')
  const install = '下载并校验 XERJ 与本机模型'
  await button(install).waitFor()
  await shot('xerj-initial')
  await click(install)
  await click('取消本次安装')
  await until(async () => !(await local()).phase, 'Cancel failed')
  assert.equal((await local()).installed, false)
  await click(install)
  await until(async () => (await local()).phase, 'No download')
  await shot('xerj-downloading')
  let previous = ''
  for (let i = 0; i < 1200; i++) {
    const s = await local()
    assert(!s.error, s.error)
    if (s.installed && !s.phase) break
    const text = s.phase + ' ' + Math.floor(s.bytes / 10485760) * 10 + ' MiB'
    if (previous !== text) console.log(text)
    previous = text
    await pause(1000)
  }
  assert((await local()).installed)
  assert(!(await status()).enabled)
  assert(!(await local()).running)
  await page.getByRole('checkbox', { name: '启用 XERJ' }).check()
  await page.getByRole('checkbox', { name: '允许在本机为本库原文建立索引' }).check()
  await click('保存并连接索引服务')
  await until(async () => {
    const s = await status()
    assert(!s.error, s.error)
    return s.ready && s.indexed === 1 && s.managed
  }, 'No local neural index')
  const rows = await call('search', { libraryId, query })
  assert.equal(rows.mode, 'xerj')
  assert.equal(rows.items[0].id, id)
  await shot('xerj-enabled')
  await page.getByRole('checkbox', { name: '启用 XERJ' }).uncheck()
  await click('保存并连接索引服务')
  await until(async () => !(await status()).enabled, 'Disable failed')
  await until(async () => !(await local()).running, 'Last local library did not stop XERJ')
  assert.equal((await call('search', { libraryId, query })).mode, 'local')
  console.log('DSH local XERJ installed, canceled, retried, enabled, searched and disabled')
})
