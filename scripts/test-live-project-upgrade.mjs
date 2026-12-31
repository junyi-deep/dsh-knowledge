// DSH_PROJECT_UPGRADE=/absolute/next.tgz node scripts/test-live-project-upgrade.mjs before.tgz
// Use a pre-project build (0.8.2 with a distinct prerelease version). Only the
// original main conversation and its visible knowledge panel are exercised.
import assert from 'node:assert/strict'
import { runSession } from './dsh-ui-test.mjs'
// Synthetic input for the pre-upgrade DSH host.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

function createRepo(fixture, name) {
  const dir = join(fixture.cwd, name)
  mkdirSync(dir, { recursive: true })
  const git = (...args) => execFileSync('git', args, { cwd: dir, env: fixture.env })
  git('init', '-q', '-b', 'dev')
  writeFileSync(join(dir, 'hidden.ts'), 'export function retainedOldScope(){return "不能自动开放"}\n')
  writeFileSync(join(dir, 'main.ts'), 'export function publicGate(){return "公开闸门"}\n')
  git('add', '.')
  writeFileSync(join(dir, '.gitignore'), 'hidden.ts\n')
  return dir
}
const next = process.env.DSH_PROJECT_UPGRADE
assert(next?.endsWith('.tgz'))
const semantic = (page) => page.getByLabel('使用本机 XERJ 索引源码', { exact: true })
const options = async (page) => page.locator('.sync-code-options summary').click()
async function add({ fixture, click, page, field }, name) {
  await click('新增知识源')
  await field('来源名称').fill(name)
  await field('目录或文件绝对路径').fill(createRepo(fixture, name))
  await options(page)
  await click('检查来源范围与可读资料')
  const preview = page.locator('.sync-preview')
  await preview.waitFor()
  return preview.innerText()
}
await runSession(
  [
    async function oldSource(ui) {
      const { click, field, button, page } = ui
      await click('知识库')
      await button('新建知识库').waitFor({ timeout: 60000 })
      await click('新建知识库')
      await field('新建知识库').fill('旧项目')
      await click('创建')
      await click('查看知识源')
      assert.match(await add(ui, '旧来源'), /代码 1\b/)
      assert(!(await semantic(page).isChecked()))
      await page.getByRole('checkbox', { name: '确认将源码加入知识库' }).check()
      await click('保存来源并立即同步')
      await page
        .getByText(/1 份变更/)
        .filter({ visible: true })
        .first()
        .waitFor({ timeout: 60000 })
      await click('查看知识图谱')
      await click('查看代码关系')
      await button('查看节点 publicGate').waitFor({ timeout: 60000 })
    },
    async function upgraded(ui) {
      const { click, page, button } = ui
      await click('知识库')
      await button('查看知识源').waitFor({ timeout: 60000 })
      await click('查看知识源')
      await click('查看知识源详情 旧来源')
      await click('编辑配置')
      await options(page)
      assert(!(await semantic(page).isChecked()))
      await click('检查来源范围与可读资料')
      const preview = page.locator('.sync-preview')
      await preview.waitFor()
      assert.match(await preview.innerText(), /代码 1\b/)
      await click('取消来源配置')
      await click('立即执行一次同步，不修改计划时间')
      await page
        .getByText(/无变更/)
        .filter({ visible: true })
        .first()
        .waitFor({ timeout: 60000 })
      await click('查看知识图谱')
      await click('查看代码关系')
      await button('查看节点 publicGate').waitFor({ timeout: 60000 })
      assert.equal(await button('查看节点 retainedOldScope').count(), 0)
      await click('查看知识源')
      assert.match(await add(ui, '新来源'), /代码 2\b/)
      assert(await semantic(page).isChecked(), '新代码项目应默认允许本机语义索引')
      console.log('DSH upgrade retained old scope and semantic opt-out, new workspace defaults passed')
    },
  ],
  {
    beforeStart(fixture, i) {
      if (i) fixture.run(['plugin', '--profile', 'web', 'add', next], { timeout: 240000 })
    },
  },
)
