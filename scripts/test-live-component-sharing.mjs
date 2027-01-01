// Only public session UI and the final system-owned component files.
import { runSession } from './dsh-ui-test.mjs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { realpathSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import assert from 'node:assert/strict'
const cache = realpathSync(process.env.DSH_KNOWLEDGE_COMPONENTS)
const target = process.platform + '-' + process.arch
const { targets } = JSON.parse(
  execFileSync(process.execPath, ['scripts/dsh-components.mjs', 'manifest'], { encoding: 'utf8' }),
)
const { engine, graph } = targets[target]
const setting = async ({ page, click }) => {
  await click('知识库设置')
  await click('查看高级设置')
  await click('查看诊断与记录')
  await click('查看语义检索')
  const box = page.getByRole('checkbox', { name: '启用 XERJ' })
  await box.waitFor()
  return box
}
await runSession(
  [
    async function twoLibraries({ fixture, page, click, field, button }) {
      await click('知识库')
      await button('新建知识库').waitFor({ timeout: 120000 })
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
          await page.getByText(/本地关键词检索 · 已索引/).waitFor()
        }
      }
      const project = join(fixture.cwd, '服务')
      mkdirSync(project)
      writeFileSync(join(project, 'inventory.ts'), 'export function stock(){return 2}\n')
      await click('查看知识源')
      await click('新增知识源')
      await field('来源名称').fill('仓库服务')
      await field('目录或文件绝对路径').fill(project)
      await click('检查来源范围与可读资料')
      await page.getByRole('checkbox', { name: '确认将源码加入知识库' }).check()
      await click('保存来源并立即同步')
      await click('查看知识源详情 仓库服务')
      await page
        .getByText(/已建图 1 \/ 1 份源码/)
        .first()
        .waitFor({ timeout: 45000 })
      assert(!existsSync(join(project, '.codegraph')))
    },
    async function persisted({ fixture, page, click, button }) {
      await click('知识库')
      await button('知识库设置').waitFor({ timeout: 120000 })
      assert.equal(await button('切换知识库').innerText(), 'B-操作手册')
      assert(await (await setting({ page, click })).isChecked(), '其他库继续启用本机组件')
      await click('切换知识库')
      await click('A-研发')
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
      for (const { name } of [engine, graph]) execFileSync('tar', ['-xf', join(cache, name), '-C', dir])
      const folder = engine.name.replace(/\.(?:tar\.gz|zip)$/, '')
      fixture.env.XERJ_BIN = join(dir, folder, process.platform === 'win32' ? 'xerj.exe' : 'xerj')
      fixture.env.XERJ_MODEL_DIR = cache
      fixture.env.CODEGRAPH_INSTALL_DIR = join(dir, 'codegraph-' + target)
    },
  },
)
