// pnpm test:live project-upgrade installs v0.8.2 before the candidate.
// Only the original main conversation and its visible knowledge panel are exercised.
import assert from 'node:assert/strict'
import { runSession } from './dsh-ui-test.mjs'
// Synthetic input for the pre-upgrade DSH host.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// v0.8.2 predates the managed component cache. Give it a real, verified
// external installation without depending on a developer's global CodeGraph.
function prepareLegacyGraph(fixture) {
  const { targets } = JSON.parse(
    execFileSync(process.execPath, ['scripts/dsh-components.mjs', 'manifest'], { encoding: 'utf8' }),
  )
  const target = process.platform + '-' + process.arch
  const { graph } = targets[target]
  const archive = readFileSync(join(fixture.env.DSH_KNOWLEDGE_COMPONENTS, graph.name))
  assert.equal(archive.length, graph.bytes, graph.name)
  assert.equal(createHash('sha256').update(archive).digest('hex'), graph.digest, graph.name)
  const dir = join(fixture.root, 'legacy-tools')
  mkdirSync(dir)
  execFileSync('tar', ['-xf', '-', '-C', dir], { input: archive })
  fixture.env.CODEGRAPH_INSTALL_DIR = join(dir, 'codegraph-' + target)
}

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
const options = async (page) => page.getByText('源码索引选项', { exact: true }).click()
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
      const graph = page.getByText(/已检测到 CodeGraph|可先检索源码全文/)
      assert.match(await graph.innerText(), /已检测到 CodeGraph/)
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
      await click('查看全部资料')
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
      if (!i) {
        // Keep both hosts independent of Homebrew's global installs.
        if (process.platform === 'darwin')
          fixture.env.PATH = [join(fixture.root, 'bin'), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':')
        return prepareLegacyGraph(fixture)
      }
      delete fixture.env.CODEGRAPH_INSTALL_DIR
      fixture.run(['plugin', '--profile', 'web', 'add', next], { timeout: 240000 })
    },
  },
)
