// Only the isolated real DSH conversation and the knowledge panel opened there.
// Synthetic repositories are external inputs. All assertions use visible UI.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runSession } from './dsh-ui-test.mjs'

await runSession(async function projects({ fixture, page, click, button, field, until }) {
  const root = join(fixture.cwd, '工作区')
  const repo = join(root, '甲')
  const git = (...args) => execFileSync('git', args, { cwd: repo, env: fixture.env })
  mkdirSync(repo, { recursive: true })
  git('init', '-q', '-b', 'develop')
  writeFileSync(join(repo, 'service.ts'), 'export function riverGate(){return 1}\n')
  writeFileSync(join(repo, 'credentials.ts'), 'const sensitive = true\n')
  git('add', '.')
  git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'initial')
  git('worktree', 'add', '-q', '--detach', join(root, '乙'))
  for (const name of ['甲', '乙']) {
    writeFileSync(join(root, name, '.gitignore'), 'service.ts\nskip.ts\n')
    writeFileSync(join(root, name, 'skip.ts'), 'const ignored = true\n')
    writeFileSync(join(root, name, 'service.ts'), 'export function riverGate(){return "' + name + '闸门"}\n')
    writeFileSync(
      join(root, name, 'flow.ts'),
      "import {riverGate} from './service'\nexport function openGate(){return riverGate()}\n",
    )
  }
  const plain = join(root, '丙')
  mkdirSync(plain)
  writeFileSync(join(plain, 'pyproject.toml'), '[project]\nname="river"\n')
  writeFileSync(join(plain, 'gate.py'), 'def riverGate():\n    return "丙闸门"\n')
  await click('知识库')
  await button('新建知识库').waitFor({ timeout: 60000 })
  await click('新建知识库')
  await field('新建知识库').fill('项目集')
  await click('创建')
  await click('查看知识源')
  await click('新增知识源')
  await field('来源名称').fill('工作区')
  await field('目录或文件绝对路径').fill(root)
  await click('检查来源范围与可读资料')
  const preview = page.locator('.sync-preview')
  await preview.waitFor()
  assert.match(await preview.innerText(), /代码 5\b/)
  await page.getByRole('checkbox', { name: '确认将源码加入知识库' }).check()
  await click('保存来源并立即同步')
  await page
    .getByText(/6 份变更/)
    .filter({ visible: true })
    .first()
    .waitFor({ timeout: 60000 })
  const filter = page.getByRole('combobox', { name: '筛选代码项目', exact: true })
  await click('查看全部资料')
  await filter.waitFor()
  assert.deepEqual(
    (await filter.locator('option').allTextContents()).sort(),
    ['全部项目', '工作区 · 甲', '工作区 · 乙', '工作区 · 丙'].sort(),
  )
  await filter.selectOption({ label: '工作区 · 乙' })
  await until(async () => (await page.locator('.k-list .k-result').count()) === 2, '项目资料数')
  await button('打开「乙/service.ts」').waitFor()
  await click('查看知识图谱')
  await click('查看代码关系')
  await filter.selectOption({ label: '工作区 · 甲' })
  const status = page.locator('.kr-meta')
  await until(async () => /已建图 2 \/ 2 份源码/.test(await status.innerText()), '项目图谱未就绪')
  await field('搜索符号或路径').fill('riverGate')
  await button('查看节点 riverGate').waitFor()
  assert.equal(await page.getByRole('button', { name: '查看节点 riverGate', exact: true }).count(), 1)
  await button('查看节点 openGate').waitFor()
  await click('知识搜索 · ⌘ K / Ctrl K')
  const hits = page.locator('.k-main .k-hits')
  const search = async (query, expected) => {
    await field('搜索知识').fill(query)
    await click('提交知识搜索')
    await hits.getByText(expected, { exact: false }).first().waitFor({ timeout: 30000 })
    return await hits.innerText()
  }
  const all = await search('riverGate', '甲/service.ts')
  assert.match(all, /乙\/service.ts/)
  assert.match(all, /丙\/gate.py/)
  assert.match(all, /甲闸门/)
  assert.match(all, /乙闸门/)
  await filter.selectOption({ label: '工作区 · 甲' })
  const callers = await search('谁调用了 riverGate', '甲/flow.ts')
  assert.doesNotMatch(callers, /乙\/|丙\//)
  assert.match(callers, /openGate → riverGate/)
  await filter.selectOption({ label: '工作区 · 丙' })
  const python = await search('丙/gate.py', '丙/gate.py')
  assert.doesNotMatch(python, /甲\/|乙\//)
  assert.match(python, /丙闸门/)
  const added = join(root, '甲', '丁')
  mkdirSync(added)
  execFileSync('git', ['init', '-q', '-b', 'dev'], { cwd: added, env: fixture.env })
  writeFileSync(join(added, 'river.ts'), 'export function riverGate(){return "丁闸门"}\n')
  await click('查看知识源')
  await click('查看知识源详情 工作区')
  await click('立即执行一次同步，不修改计划时间')
  await page
    .getByText(/1 份变更/)
    .filter({ visible: true })
    .first()
    .waitFor({ timeout: 60000 })
  await click('知识搜索 · ⌘ K / Ctrl K')
  await filter.selectOption({ label: '工作区 · 甲/丁' })
  const latest = await search('riverGate', '甲/丁/river.ts')
  assert.match(latest, /丁闸门/)
  assert.doesNotMatch(latest, /甲闸门|乙闸门|丙闸门/)
  console.log(
    'DSH nested repositories, worktrees, plain project, independent graphs, search and rediscovery passed',
  )
})
