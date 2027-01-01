// 仅通过隔离 DSH 主会话及可达的真实知识库面板验收迁移后的偏好、停用和授权。
// 外部 Git 仓库仅作合成输入。通过实际导出的迁移文件完成往返。
import { runSession } from './dsh-ui-test.mjs'
import { readdirSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import assert from 'node:assert/strict'

await runSession(async function transferPreferences({ click, button, page, field, fixture }) {
  const repo = join(fixture.cwd, 'git')
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: fixture.cwd, env: { ...fixture.env, GIT_CONFIG_GLOBAL: '/dev/null' } },
    )
  git('init', '-b', 'main', repo)
  writeFileSync(join(repo, '读我.md'), '项目资料')
  git('-C', repo, 'add', '.')
  git('-C', repo, 'commit', '-m', 'fixture')
  await click('知识库')
  await button('新建知识库').waitFor({ timeout: 120000 })
  await click('新建知识库')
  await field('新建知识库').fill('更新偏好')
  await click('创建')
  await click('知识库设置')
  await page.getByText('来源偏好', { exact: true }).click()
  await page.getByLabel('偏好来源类型').selectOption('git')
  await page.getByLabel('本库本机识别').selectOption('off')
  await page.getByText('正在保存…', { exact: true }).waitFor({ state: 'hidden' })
  await click('查看知识源')
  await click('新增知识源')
  await click('接入Git 仓库')
  await field('来源名称').fill('分支资料')
  await field('仓库地址').fill(repo)
  await click('检查来源范围与可读资料')
  await page.locator('.sync-preview').waitFor()
  await click('保存来源并立即同步')
  await page
    .locator('tbody tr')
    .filter({ hasText: '分支资料' })
    .locator('.sync-result')
    .filter({ hasText: '1 份变更' })
    .waitFor({ timeout: 45000 })
  await click('查看知识源详情 分支资料')
  const frequency = page.getByLabel('此来源更新频率')
  const next = page.getByText(/下次检查约在/)
  await next.waitFor()
  assert.match(await next.innerText(), /约在 (59|6[0-5]) 分钟后/)
  await frequency.selectOption('daily')
  await page.getByText('正在保存…', { exact: true }).waitFor({ state: 'hidden' })
  await page.getByText(/下次检查约在 24 小时后/).waitFor()
  await click('返回上一级')
  await click('知识库设置')
  await click('查看数据管理')
  await click('导出知识库')
  await field('导出目录').fill(fixture.cwd)
  await click('生成迁移文件')
  await page
    .getByText(/已导出至/)
    .first()
    .waitFor()
  const file = readdirSync(fixture.cwd).find((n) => n.endsWith('.dshkb'))
  await click('导入知识库')
  await field('迁移文件路径').fill(join(fixture.cwd, file))
  await click('检查迁移文件')
  await click('确认导入')
  await page
    .getByText(/已导入.*1 个来源/)
    .first()
    .waitFor()
  await click('切换知识库')
  await click('更新偏好（副本）')
  await click('查看知识源')
  await button('重新连接 分支资料').waitFor()
  await click('查看知识源详情 分支资料')
  await frequency.waitFor()
  assert.equal(await frequency.inputValue(), 'daily')
  assert.match(await page.getByLabel('此来源本机识别').locator('option:checked').innerText(), /本库.*关闭/)
})
