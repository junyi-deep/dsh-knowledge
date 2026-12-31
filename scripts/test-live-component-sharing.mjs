// Only public session UI and the final system-owned component files.
import { runSession } from './dsh-ui-test.mjs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { realpathSync, readdirSync, mkdirSync, existsSync } from 'node:fs'
import assert from 'node:assert/strict'
const cache = realpathSync(process.env.DSH_KNOWLEDGE_COMPONENTS)
const target = process.platform + '-' + process.arch
const files = readdirSync(cache)
const engine = files.find((p) => p.startsWith('xerj-') && p.endsWith('.tar.gz'))
const graph = 'codegraph-' + target + '.tar.gz'
const setting = async ({ page, click }) => {
  await click('知识库设置')
  await click('查看XERJ')
  const box = page.getByRole('checkbox', { name: '启用 XERJ' })
  await box.waitFor()
  return box
}
await runSession(
  [
    async function twoLibraries({ page, click, field, button }) {
      await click('知识库')
      await button('新建知识库').waitFor({ timeout: 45000 })
      for (const name of ['A-研发', 'B-操作手册']) {
        if (name.startsWith('B')) await click('切换知识库')
        await click('新建知识库')
        await field('新建知识库').fill(name)
        await click('创建')
        const enabled = await setting({ page, click })
        assert(await enabled.isChecked(), '新建库自动使用本机组件')
        if (name.startsWith('A')) {
          await enabled.uncheck()
          await click('保存并连接索引服务')
          await page.getByText('索引状态已更新', { exact: true }).waitFor()
        }
      }
    },
    async function persisted({ fixture, page, click }) {
      await click('知识库')
      const enabled = await setting({ page, click })
      assert.equal(await enabled.isChecked(), false, '重启不得恢复用户关闭的索引')
      assert(existsSync(fixture.env.XERJ_BIN))
      assert(existsSync(fixture.env.CODEGRAPH_INSTALL_DIR))
    },
  ],
  {
    components: false,
    beforeStart(fixture, index) {
      if (index) return
      const dir = join(fixture.root, 'installed')
      mkdirSync(dir)
      for (const file of [engine, graph]) execFileSync('tar', ['-xf', join(cache, file), '-C', dir])
      fixture.env.XERJ_BIN = join(dir, engine.replace(/\.tar\.gz$/, ''), 'xerj')
      fixture.env.XERJ_MODEL_DIR = cache
      fixture.env.CODEGRAPH_INSTALL_DIR = join(dir, 'codegraph-' + target)
    },
  },
)
