// Only the isolated real DSH conversation and the knowledge panel opened there.
// Synthetic repositories are external inputs. All assertions use visible UI.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runSession } from './dsh-ui-test.mjs'

await runSession(async function projects({ fixture, page, click, button, field }) {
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
  assert.match(await preview.innerText(), /代码 4\b/)
})
