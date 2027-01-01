// DSH_MIGRATION_UPGRADE=/absolute/new.tgz node scripts/test-live-upgrade-protection.mjs old.tgz
// Only the isolated DSH main session and its panel. Install both versions via
// the DSH package manager. Fault injection uses the library path shown to users.
import { runSession } from './dsh-ui-test.mjs'
import assert from 'node:assert/strict'
import { readdirSync, renameSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const next = process.env.DSH_MIGRATION_UPGRADE
assert(next?.endsWith('.tgz'))
let root, file
const text = '机组控制文件 DRAGON-916'
await runSession(
  [
    async function oldLibrary({ page, click, field, button }) {
      await click('知识库')
      await button('新建知识库').waitFor({ timeout: 60000 })
      await click('新建知识库')
      await field('新建知识库').fill('升级保留')
      await click('创建')
      await click('添加资料')
      await page
        .getByLabel('选择本地文档')
        .setInputFiles({ name: '唯一文件.txt', mimeType: 'text/plain', buffer: Buffer.from(text) })
      // This step uses the released v0.8.2 plugin, before automatic intake.
      await click('确认加入本库')
      await page
        .locator('.k-reader')
        .getByText(/DRAGON-916/)
        .first()
        .waitFor()
      await click('知识库设置')
      await click('查看存储管理')
      root = await page.locator('[data-storage-scope="root"] code').innerText()
      const dir = await page.locator('[data-storage-scope="library"] code').innerText()
      file = join(
        dir,
        readdirSync(dir, { recursive: true }).find((n) => n.endsWith('.txt')),
      )
      assert.equal(readFileSync(file, 'utf8'), text)
    },
    async function upgradeBlocked({ page, click }) {
      await click('知识库')
      await page
        .getByText(/升级前检查.*托管原件/)
        .first()
        .waitFor({ timeout: 60000 })
      assert.equal(readFileSync(file + '.offline', 'utf8'), text)
    },
    async function upgraded({ page, button, click }) {
      await click('知识库')
      await button('查看全部资料').waitFor({ timeout: 120000 })
      await click('查看全部资料')
      await click('打开「唯一文件.txt」')
      await page
        .locator('.k-reader')
        .getByText(/DRAGON-916/)
        .first()
        .waitFor()
      assert.equal(readFileSync(file, 'utf8'), text)
      assert.deepEqual(
        readdirSync(root).filter((n) => /upgrade/i.test(n)),
        [],
      )
      await click('知识库设置')
      await click('查看数据管理')
      await button('导出知识库').waitFor()
    },
  ],
  {
    beforeStart(fixture, index) {
      if (index === 1) {
        renameSync(file, file + '.offline')
        fixture.run(['plugin', '--profile', 'web', 'add', next], { timeout: 240000 })
      }
      if (index === 2) renameSync(file + '.offline', file)
    },
  },
)
