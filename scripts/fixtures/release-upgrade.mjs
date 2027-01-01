// The fixtures own the originals and the user-visible exports. All plugin state
// is created and verified through the isolated DSH main conversation and panel.
import assert from 'node:assert/strict'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const access = '配置当前会话的知识库'
const original = 'SyntheticOrbit 原始记录 ORBIT617'
const manual = 'SyntheticOrbit 手动记录 PRIVATE921'
const version = JSON.parse(readFileSync('package.json', 'utf8')).version
const openSession = (page) => page.getByText('Synthetic fixture', { exact: true }).first()
const composer = (page) => page.locator('[data-composer-input=true]').first()
const reader = (page) => page.locator('.k-reader')
const wait = { timeout: 120000 }

// v0.8.0 predates .dshkb migration. Its independent export is a JSON snapshot.
async function exportSnapshot({ click, page, fixture }) {
  await click('查看使用权限')
  await click('查看CLI 与 MCP')
  await click('下载原文的独立副本，撤权后仍可使用')
  const pending = page.waitForEvent('download')
  await click('确认下载明文快照')
  const path = join(fixture.cwd, '旧版快照.json')
  await (await pending).saveAs(path)
  return path
}

async function exportLibrary({ click, field, page, fixture }) {
  await click('知识库设置')
  await click('查看数据管理')
  await click('导出知识库')
  await field('导出目录').fill(fixture.cwd)
  await click('生成迁移文件')
  await page
    .getByText(/已导出至/)
    .first()
    .waitFor()
  const files = readdirSync(fixture.cwd).filter((name) => name.endsWith('.dshkb'))
  assert.equal(files.length, 1)
  return join(fixture.cwd, files[0])
}

export function releaseUpgrade(from) {
  const next = process.env.DSH_MIGRATION_UPGRADE
  assert(next?.endsWith('.tgz'))
  const portable = from === '0.9.0'
  const requests = []
  let path, bytes, source
  function originalsUnchanged() {
    assert.deepEqual(readFileSync(path), bytes)
    assert.equal(readFileSync(source, 'utf8'), original)
  }
  async function seed(ui) {
    const { click, page, button, field, fixture, shot } = ui
    await click('知识库')
    await button('新建知识库').waitFor(wait)
    await click('新建知识库')
    await field('新建知识库').fill('旧版核对')
    await click('创建')
    await click('添加资料')
    await click('粘贴文字作为原始资料')
    await field('标题').fill('独立记录')
    await field('正文').fill(manual)
    await click('保存到原始资料')
    await reader(page)
      .getByText(/PRIVATE921/)
      .first()
      .waitFor()
    await click('整理标签和摘要')
    await field('输入标签').fill('人工核对')
    await field('摘要').fill('复核于旧版')
    await click('保存标签和摘要')
    await reader(page)
      .getByText(/#人工核对/)
      .waitFor()
    await click('关闭详情')
    await click('保存当前筛选为集合')
    await field('保存智能集合').fill('旧版筛选')
    await click('保存')
    await button('查看集合 旧版筛选').waitFor()
    await shot('legacy-collection')
    const dir = join(fixture.cwd, '原件')
    mkdirSync(dir)
    source = join(dir, '轨道.md')
    writeFileSync(source, original)
    await click('查看知识源')
    await click('新增知识源')
    await field('来源名称').fill('轨道目录')
    await field('目录或文件绝对路径').fill(dir)
    await click('检查来源范围与可读资料')
    await page.locator('.sync-preview').waitFor()
    await click('保存来源并立即同步')
    await page
      .locator('tbody tr')
      .filter({ hasText: '轨道目录' })
      .locator('.sync-result')
      .filter({ hasText: '1 份变更' })
      .waitFor(wait)
    await click('查看知识源详情 轨道目录')
    await click('为此知识源新建计划')
    await field('任务名称').fill('旧计划')
    await click('保存定时任务')
    await click('暂停计划 旧计划')
    await button('恢复计划 旧计划').waitFor()
    path = portable ? await exportLibrary(ui) : await exportSnapshot(ui)
    bytes = readFileSync(path)
    assert(bytes.includes(manual))
    if (portable) assert(bytes.includes('旧版筛选'))
    await page.getByText('New Session', { exact: true }).last().click()
    await click(access)
    const picker = page.getByRole('dialog', { name: '会话知识库' })
    await picker.getByRole('tab', { name: '知识源', exact: true }).click()
    await picker.getByRole('checkbox', { name: /轨道目录/ }).check()
    await click('保存选择') // Released UI only
    await picker.waitFor({ state: 'hidden' })
    await composer(page).fill('旧版查询 SyntheticOrbit')
    await click('Send message')
    await openSession(page).waitFor()
    await ui.until(
      () => requests.some((r) => r.results.some((t) => t.includes('ORBIT617'))),
      '旧版会话未读取所选来源',
    )
    assert.doesNotMatch(JSON.stringify(requests), /PRIVATE921/)
    writeFileSync(join(dir, '暂停期间.md'), 'SyntheticOrbit DELAY335')
  }

  async function verifyLibrary({ click, page, button }) {
    await click('查看全部资料')
    await button('打开「独立记录」').waitFor()
    assert.equal(await page.getByRole('button', { name: /集合|旧版筛选/ }).count(), 0)
    assert.equal(await button('打开「暂停期间.md」').count(), 0)
    await click('打开「独立记录」')
    await reader(page)
      .getByText(/PRIVATE921/)
      .first()
      .waitFor()
    await click('查看资料信息')
    await reader(page)
      .getByText(/#人工核对/)
      .waitFor()
    await reader(page)
      .getByText(/复核于旧版/)
      .waitFor()
    await click('关闭详情')
  }

  async function verifyOriginal(ui, stage) {
    const { page, button, click, shot, until } = ui
    await openSession(page).click()
    await click(access)
    await button('查看当前会话的读取范围').waitFor(wait)
    await click('查看当前会话的读取范围')
    await page.getByText('1 份可用', { exact: true }).waitFor(wait)
    await button('从会话移除「轨道目录」').waitFor()
    await shot(stage + '-grant')
    await page.keyboard.press('Escape')
    await composer(page).fill(stage + '查询 SyntheticOrbit')
    await click('Send message')
    await until(
      () => requests.some((r) => r.prompt.includes(stage) && r.results.some((t) => t.includes('ORBIT617'))),
      '升级后未收到所选来源',
    )
    assert.doesNotMatch(JSON.stringify(requests), /PRIVATE921|DELAY335/)
    await click('知识库')
    await button('查看知识源').waitFor(wait)
    await verifyLibrary(ui)
    await button('打开「轨道.md」').waitFor()
    await click('查看知识源')
    await click('查看知识源详情 轨道目录')
    await page.getByText('定时任务已暂停。', { exact: true }).waitFor()
    await click('查看定时任务')
    await button('恢复计划 旧计划').waitFor()
    await shot(stage + '-schedule')
    await click('返回全部知识源')
    await click('知识库设置')
    await click('查看高级设置')
    await click('查看关于')
    await page.getByText('DSH Knowledge ' + version + ' · 运行中', { exact: true }).waitFor()
    await shot(stage + '-about')
    originalsUnchanged()
  }

  async function upgraded(ui) {
    await verifyOriginal(ui, '升级')
    if (!portable) return ui.crash()
    const { click, field } = ui
    await click('查看本库设置')
    await click('查看数据管理')
    await click('导入知识库')
    await field('迁移文件路径').fill(path)
    await click('检查迁移文件')
    await click('确认导入')
    await click('打开导入的知识库 旧版核对（副本）')
    await verifyLibrary(ui)
    await click('切换知识库')
    await click('旧版核对')
    await click('查看全部资料')
    await ui.button('打开「轨道.md」').waitFor()
    originalsUnchanged()
    await ui.crash()
  }

  async function restarted(ui) {
    await verifyOriginal(ui, '重启')
    if (portable) {
      await ui.click('切换知识库')
      await ui.click('旧版核对（副本）')
      await verifyLibrary(ui)
    }
    originalsUnchanged()
    console.log('DSH upgrade', from, '→', version, 'host', ui.fixture.version)
  }

  return {
    checks: [seed, upgraded, restarted],
    options: {
      beforeStart(fixture, i) {
        if (i === 1) fixture.run(['plugin', '--profile', 'web', 'add', next], { timeout: 240000 })
      },
      observe(request) {
        requests.push(request)
      },
    },
  }
}
