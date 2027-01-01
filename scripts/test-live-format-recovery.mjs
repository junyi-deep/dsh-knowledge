// Only the isolated DSH main conversation and its reachable knowledge panel.
// node scripts/test-live-format-recovery.mjs /path/to/dsh-knowledge.tgz
import assert from 'node:assert/strict'
import { runSession } from './dsh-ui-test.mjs'

const filename = (name) => '打开「' + name + '」'
const raw = '<p>紫杉手册</p><script>onlyInText</script>'
await runSession([
  async function add({ page, click, button, field }) {
    await click('知识库')
    await button('新建知识库').waitFor({ timeout: 120000 })
    await click('新建知识库')
    await field('新建知识库').fill('格式兼容')
    await click('创建')
    await click('添加资料')
    const input = page.locator('input[aria-label="选择本地文档"]')
    await input.setInputFiles(
      ['raw.txt', 'web.html', 'broken.chm'].map((name) => ({
        name,
        mimeType: 'application/octet-stream',
        buffer: Buffer.from(raw),
      })),
    )
    await page.getByText('新增 3 份 · 已有 0 份 · 可提问 2 份').waitFor()
    await page
      .getByRole('dialog')
      .getByRole('alert')
      .getByText(/broken.chm.*CHM 文件头/)
      .waitFor()
    await click('查看已添加的资料')
    await button(filename('web.html')).waitFor()
  },
  async function reopen({ page, click, button, fixture }) {
    console.log('Restarted DSH', fixture.version)
    await click('知识库')
    await button('查看全部资料').waitFor({ timeout: 120000 })
    await click('查看全部资料')
    await button(filename('raw.txt')).waitFor()
    const reader = page.locator('pre.k-original:visible')
    await click(filename('raw.txt'))
    await reader.filter({ hasText: 'onlyInText' }).waitFor()
    await reader.hover()
    // The reader overlays the right half of the list at this width.
    // Use the visible title on each row, keeping the reader open.
    const title = { position: { x: 48, y: 16 } }
    const web = button(filename('web.html'))
    await web.click(title)
    await page.locator('.k-reader').getByText('web.html', { exact: true }).first().waitFor()
    assert.equal((await reader.innerText()).trim(), '紫杉手册')
    // A row's hoverable tip can cover the center of the row above it.
    // Exercise that state, then return to the reader before choosing the next file.
    await reader.hover()
    await web.hover(title)
    const tip = page.getByRole('tooltip', { name: filename('web.html'), exact: true })
    await tip.waitFor()
    await reader.hover()
    await tip.waitFor({ state: 'hidden' })
    await button(filename('broken.chm')).click(title)
    const retry = button('重新提取此份资料')
    await retry.waitFor()
    assert.equal(await button('使用系统默认应用打开原件').count(), 0)
    await retry.click()
    await page
      .getByRole('alert')
      .filter({ hasText: /CHM 文件头无效/ })
      .first()
      .waitFor()
    await page.getByText(/重试后仍无法提取/).waitFor()
    assert.equal(await page.getByText(/CHM 文件头无效/).count(), 1)
    assert.equal(
      await page
        .getByRole('alert')
        .filter({ hasText: /CHM 文件头无效/ })
        .count(),
      1,
    )
  },
])
