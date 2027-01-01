// Only the isolated DSH main conversation and its reachable knowledge panel.
// The workspace files are synthetic inputs. Assertions use visible UI after restart.
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { runSession } from './dsh-ui-test.mjs'

await runSession([
  async function add({ click, button, field, fixture }) {
    const parent = join(fixture.cwd, '资料区')
    const child = join(parent, '团队')
    mkdirSync(child, { recursive: true })
    symlinkSync(parent, join(fixture.cwd, '别名'))
    writeFileSync(join(child, '手册.md'), '稳定身份')
    writeFileSync(join(parent, '补充.md'), '新范围')
    await click('知识库')
    await button('添加资料').waitFor({ timeout: 90000 })
    await click('添加资料')
    await field('本地路径或 Git 地址').fill(child)
    await click('添加来源')
    await button('撤销添加 团队').waitFor()
    await click('关闭窗口')
    await button('打开「手册.md」').waitFor({ timeout: 30000 })
    await click('查看知识源')
    await click('停用来源 团队')
    await button('启用来源 团队').waitFor()
  },
  async function overlap({ click, button, field, fixture, page }) {
    await click('知识库')
    await button('添加资料').waitFor({ timeout: 90000 })
    await click('添加资料')
    await field('本地路径或 Git 地址').fill(join(fixture.cwd, '别名', '团队') + '/')
    await click('添加来源')
    await page.getByText(/已有来源 · 团队 · 已停用/).waitFor()
    await click('定位已有来源 团队')
    await button('启用来源').waitFor()
    await click('查看全部资料')
    await click('添加资料')
    const parent = join(fixture.cwd, '资料区')
    await field('本地路径或 Git 地址').fill(parent)
    await click('添加来源')
    await page.getByText(/团队.*覆盖 1 份/).waitFor()
    assert.equal(await button('仅添加未覆盖范围').count(), 0)
    await button('撤销添加 资料区').waitFor()
    await click('关闭窗口')
    await button('打开「补充.md」').waitFor({ timeout: 30000 })
    assert.equal(await page.getByRole('button', { name: '打开「手册.md」' }).count(), 1)
    await click('添加资料')
    await field('本地路径或 Git 地址').fill(join(parent, '补充.md'))
    await click('添加来源')
    await page.getByText(/已由上级来源「资料区」覆盖/).waitFor()
    await click('关闭窗口')
    await click('查看知识源')
    await button('启用来源 团队').waitFor()
    assert.equal(await page.locator('tbody tr').count(), 2)
  },
])
