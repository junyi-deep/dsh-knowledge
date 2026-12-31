// Agreed seam: isolated real DSH main conversation and the knowledge panel it opens.
// Synthetic files are external inputs. Assert only user-visible results and originals.
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runSession } from './dsh-ui-test.mjs'

await runSession(async function intake({ fixture, page, click, button, field }) {
  const docs = join(fixture.cwd, '手册')
  mkdirSync(docs)
  const original = join(docs, '指南.md')
  writeFileSync(original, '流程一')
  await click('知识库')
  await button('添加资料').waitFor({ timeout: 60000 })
  await click('添加资料')
  const locations = field('本地路径或 Git 地址')
  await locations.fill(docs)
  await click('添加来源')
  await button('撤销添加 手册').waitFor({ timeout: 30000 })
  await click('撤销添加 手册')
  await page.getByText('已撤销 · 手册', { exact: true }).waitFor()
  assert.equal(readFileSync(original, 'utf8'), '流程一')

  const repo = join(fixture.cwd, '甲', '项目')
  const plain = join(fixture.cwd, '乙', '项目')
  const missing = join(fixture.cwd, '缺失资料')
  for (const dir of [repo, plain]) mkdirSync(dir, { recursive: true })
  const git = (...args) => execFileSync('git', args, { cwd: repo, env: fixture.env })
  git('init', '-q', '-b', 'release-not-main')
  writeFileSync(join(repo, '已提交.md'), '首页')
  writeFileSync(join(repo, 'river.ts'), 'export const river = 1')
  git('add', '.')
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'init')
  writeFileSync(join(repo, '工作区.md'), '草稿')
  writeFileSync(join(plain, '本地.md'), '独立资料')
  writeFileSync(join(plain, 'river.py'), 'river = 2')
  await locations.fill([repo, plain, pathToFileURL(repo).href, missing].join('\n'))
  await click('添加来源')
  await button('仅重试失败项').waitFor({ timeout: 30000 })
  await page
    .getByText(/release-not-main/)
    .first()
    .waitFor()
  await click('添加文档和源码')
  for (const name of ['项目', '项目 (2)', '项目 (3)']) await button('撤销添加 ' + name).waitFor()
  mkdirSync(missing)
  writeFileSync(join(missing, '恢复后.md'), '重新添加')
  await click('仅重试失败项')
  await button('撤销添加 缺失资料').waitFor()
  assert.equal(await page.getByRole('button', { name: /^撤销添加 / }).count(), 4)
  await click('关闭窗口')
  await button('打开「恢复后.md」').waitFor({ timeout: 30000 })
  await button('打开「river.py」').waitFor()
  assert.equal(await page.getByRole('button', { name: '打开「工作区.md」' }).count(), 1)
  assert.equal(await page.getByRole('button', { name: '打开「已提交.md」' }).count(), 2)
})
