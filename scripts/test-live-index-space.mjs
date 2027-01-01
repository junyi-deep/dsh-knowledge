// Only the isolated DSH conversation and its public panel drive this test.
// Use DSH_TEST_ENGINE=1 on a volume above the engine's disk watermark.
import { runSession } from './dsh-ui-test.mjs'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFileSync, readdirSync, readFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
await runSession(async function indexSpace({ page, button, click, field, until, fixture }) {
  const repo = join(fixture.cwd, '外部仓库')
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'user.name=sample',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: fixture.cwd, env: { ...fixture.env, GIT_CONFIG_GLOBAL: '/dev/null' } },
    )
  git('init', '-b', 'main', repo)
  const sample = 'export function atlas() { return 731 }'
  writeFileSync(join(repo, 'atlas.ts'), sample)
  writeFileSync(join(repo, 'README.md'), '项目说明 NEBULA229')
  git('-C', repo, 'add', '.')
  git('-C', repo, 'commit', '-m', 'v1')
  await click('知识库')
  await button('新建知识库').waitFor({ timeout: 45000 })
  await click('新建知识库')
  await field('新建知识库').fill('代码项目库')
  await click('创建')
  await click('查看知识源')
  await click('新增知识源')
  await click('接入Git 仓库')
  await field('来源名称').fill('代码仓库')
  await field('仓库地址').fill(repo)
  await click('检查来源范围与可读资料')
  await page.locator('.sync-preview').waitFor()
  await page.getByRole('checkbox', { name: '确认将源码加入知识库' }).check()
  await click('保存来源并立即同步')
  const result = page.locator('tbody tr').filter({ hasText: '代码仓库' }).locator('.sync-result')
  await until(async () => /2 份变更/.test(await result.innerText()), 'Git 文档和源码未就绪')
  await click('知识库设置')
  if (process.env.DSH_TEST_ENGINE === '1') {
    await click('查看高级设置')
    await click('查看诊断与记录')
    await click('查看语义检索')
    await page
      .getByText(/XERJ · neural · 已索引 2 · 排队 0/)
      .first()
      .waitFor({ timeout: 45000 })
  }
  await click('查看全部知识库设置')
  await click('查看存储空间')
  await click('查看存储位置与移动目录')
  const library = await page.locator('[data-storage-scope="library"] code').innerText()
  const cache = await page.locator('[data-storage-scope="cache"] code').innerText()
  const root = await page.locator('[data-storage-scope="root"] code').innerText()
  const files = (base) => {
    try {
      return readdirSync(base, { recursive: true })
    } catch (e) {
      if (e.code === 'ENOENT') return []
      throw e
    }
  }
  const graph = () => files(join(cache, 'codegraph')).filter((n) => n.endsWith('atlas.ts'))
  const gitFiles = () => files(join(cache, 'repos')).filter((n) => n.endsWith('.git'))
  await until(() => graph().length === 1, '代码快照未生成')
  assert.equal(gitFiles().length, 1)
  await click('刷新存储统计')
  await click('查看空间明细')
  await page
    .getByText(/Git 缓存.*代码仓库/)
    .first()
    .waitFor()
  await page
    .getByText(/代码快照与索引.*代码仓库/)
    .first()
    .waitFor()
  await click('查看本库设置')
  const generations = () =>
    readdirSync(join(root, 'local-search', 'data')).filter((n) => /^dshkb-[0-9a-f]{24}-doc$/.test(n))
  // Each managed process keeps a temporary config until it exits. Observe
  // only the files in this isolated profile, never process names or secrets.
  const configs = () => readdirSync(join(root, 'local-search')).filter((n) => /^node-.*[.]toml$/.test(n))
  if (process.env.DSH_TEST_ENGINE === '1') {
    assert.equal(configs().length, 1)
    const previous = generations()
    assert.equal(previous.length, 1)
    await click('查看高级设置')
    await click('查看诊断与记录')
    await click('查看语义检索')
    await click('新建索引，成功后切换')
    await until(
      () => generations().length === 1 && generations()[0] !== previous[0],
      '本机语义索引换版后旧代未退役',
    )
  }
  await click('查看本库设置')
  await click('移除知识库并撤销授权')
  await field('输入库名以确认移除').fill('代码项目库')
  await click('移除')
  await button('新建知识库').waitFor()
  await until(() => !gitFiles().length, '已移除库的 Git 缓存仍占用空间')
  await until(() => !graph().length, '已移除库的代码快照仍占用空间')
  if (process.env.DSH_TEST_ENGINE === '1') {
    await until(() => !generations().length, '本机语义索引仍占用空间')
    await until(() => !configs().length, '停用最后一个使用本机索引的库后仍遗留服务配置')
  }
  await until(() => !existsSync(join(library, 'index.sqlite')), '已移除库的全文索引仍占用空间')
  assert.equal(readFileSync(join(repo, 'atlas.ts'), 'utf8'), sample)

  if (process.env.DSH_TEST_ENGINE !== '1') return
  const addLibrary = async (name) => {
    await click('新建知识库')
    await field('新建知识库').fill(name)
    await click('创建')
    await click('添加资料')
    await click('粘贴文字作为原始资料')
    await field('标题').fill(name)
    await field('正文').fill('JUNIPER 711 ' + name)
    await click('保存到原始资料')
    await click('关闭详情')
    await click('知识库设置')
    await click('查看高级设置')
    await click('查看诊断与记录')
    await click('查看语义检索')
    await page
      .getByText(/XERJ · neural · 已索引 1 · 排队 0/)
      .filter({ visible: true })
      .waitFor({ timeout: 45000 })
  }
  const disable = async () => {
    await page.getByRole('checkbox', { name: '启用 XERJ' }).uncheck()
    await click('保存并连接索引服务')
    await page
      .getByText(/本地关键词检索 · 已索引/)
      .filter({ visible: true })
      .waitFor()
  }
  await addLibrary('共享甲')
  const active = generations()
  const processFiles = configs()
  assert.equal(active.length, 1)
  await click('切换知识库')
  await addLibrary('共享乙')
  assert.equal(generations().length, 2)
  await disable()
  await until(() => generations().length === 1, '未清理已停用的本机索引')
  assert.deepEqual(generations(), active)
  assert.deepEqual(configs(), processFiles)
  await click('查看本库设置')
  await click('移除知识库并撤销授权')
  await field('输入库名以确认移除').fill('共享乙')
  await click('移除')
  await button('切换知识库').filter({ hasText: '共享甲' }).waitFor()
  await click('知识库设置')
  await click('查看高级设置')
  await click('查看诊断与记录')
  await click('查看语义检索')
  await disable()
  await click('切换知识库')
  await addLibrary('接续丙')
  await until(() => generations().length === 1 && !generations().includes(active[0]), '新库索引未接续')
  await disable()
  await until(() => !generations().length && !configs().length, '全部停用后本机索引或服务仍未释放')
})
