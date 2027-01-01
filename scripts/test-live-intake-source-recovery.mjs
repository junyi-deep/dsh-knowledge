// Exercise the packaged host through the main conversation. Only synthetic
// source paths and files are written outside the knowledge panel.
import assert from 'node:assert/strict'
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { runSession } from './dsh-ui-test.mjs'

await runSession([
  async function submitSources({ click, button, field, fixture }) {
    const missing = join(fixture.cwd, '待恢复')
    const ignored = join(fixture.cwd, '已忽略.md')
    await click('知识库')
    await button('添加资料').waitFor({ timeout: 120000 })
    await click('添加资料')
    await field('本地路径或 Git 地址').fill([missing, ignored].join('\n'))
    await click('添加来源')
    await button('仅重试失败项').waitFor()
    await click('移除待添加项 ' + ignored)
    await button('移除待添加项 ' + ignored).waitFor({ state: 'hidden' })
    await field('本地路径或 Git 地址').fill(join(fixture.cwd, '草稿.md'))
    await click('关闭窗口')
    assert.equal(await button('切换知识库').count(), 0)
    await click('添加资料')
    await button('仅重试失败项').waitFor()
  },
  async function addFirstSource({ click, button, field, fixture, page }) {
    const ready = join(fixture.cwd, '已成功.md')
    writeFileSync(ready, 'ATLAS 330')
    await click('知识库')
    await button('添加资料').waitFor({ timeout: 120000 })
    assert.equal(await button('切换知识库').count(), 0)
    await click('添加资料')
    await button('仅重试失败项').waitFor()
    assert.equal(await field('本地路径或 Git 地址').inputValue(), '')
    assert.equal(await page.getByRole('button', { name: /^移除待添加项 / }).count(), 1)
    await field('本地路径或 Git 地址').fill(ready)
    await click('添加来源')
    await button('撤销添加 已成功.md').waitFor()
    await click('关闭窗口')
    await button('查看全部资料').waitFor()
  },
  async function retryOnlyMissing({ click, button, page, fixture }) {
    const missing = join(fixture.cwd, '待恢复')
    await click('知识库')
    await button('查看全部资料').waitFor({ timeout: 120000 })
    await click('查看全部资料')
    await click('查看未添加的来源')
    await button('仅重试失败项').waitFor()
    assert.equal(await page.getByRole('button', { name: /^移除待添加项 / }).count(), 1)
    await button('移除待添加项 ' + missing).waitFor()
    mkdirSync(missing)
    writeFileSync(join(missing, '待恢复.md'), 'BETA 991')
    writeFileSync(join(missing, '源码.ts'), 'export const name=1')
    await click('仅重试失败项')
    await button('仅添加文档').waitFor()
    await click('关闭窗口')
    await click('查看未添加的来源')
    await button('仅添加文档').waitFor()
    await click('仅添加文档')
    await button('撤销添加 待恢复').waitFor()
    assert.equal(await page.getByRole('button', { name: /^撤销添加 / }).count(), 1)
    await click('关闭窗口')
    await button('打开「待恢复.md」').waitFor({ timeout: 30000 })
    await button('打开「已成功.md」').waitFor()
    await button('查看未添加的来源').waitFor({ state: 'hidden' })
  },
])
