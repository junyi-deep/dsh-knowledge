// 唯一验收入口为隔离 DSH 主会话及其真实面板。通过 DSH 插件管理器从 0.8.2 升级。
// DSH_MIGRATION_UPGRADE=/absolute/new.tgz node scripts/test-live-preference-upgrade.mjs old.tgz
import { runSession } from './dsh-ui-test.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const next = process.env.DSH_MIGRATION_UPGRADE
assert(next?.endsWith('.tgz'))
await runSession(
  [
    async function legacyPreferences({ page, click, field, button, fixture }) {
      await click('知识库')
      await button('新建知识库').waitFor({ timeout: 60000 })
      await click('新建知识库')
      await field('新建知识库').fill('迁移核对')
      await click('创建')
      await click('查看知识源')
      const dir = join(fixture.cwd, '原有资料')
      mkdirSync(dir)
      writeFileSync(join(dir, '测试.md'), '原始资料')
      await click('新增知识源')
      await field('来源名称').fill('既有目录')
      await field('目录或文件绝对路径').fill(dir)
      await click('检查来源范围与可读资料')
      await page.locator('.sync-preview').waitFor()
      await click('保存来源并立即同步')
      await page
        .locator('tbody tr')
        .filter({ hasText: '既有目录' })
        .locator('.sync-result')
        .filter({ hasText: '1 份变更' })
        .waitFor({ timeout: 45000 })
      await click('查看知识源详情 既有目录')
      await click('查看提取质量、处理图片和补建图谱')
      const local = page.getByRole('checkbox', { name: /在本机自动识别/ })
      await local.check()
      await click('应用此来源的识别与图片设置')
      await page.getByText(/来源设置 · 自动识别/).waitFor()
      await local.uncheck()
      await click('应用此来源的识别与图片设置')
      await page.getByText(/来源设置 · 按需识别/).waitFor()
      await click('返回上一级')
      await click('为此知识源新建计划')
      await field('任务名称').fill('旧计划')
      await click('保存定时任务')
      await click('暂停计划 旧计划')
      await button('恢复计划 旧计划').waitFor()
      await click('查看全部资料')
      await click('打开「测试.md」')
      await click('整理标签和摘要')
      await field('输入标签').fill('人工复核')
      await field('摘要').fill('保留这段手动摘要')
      await click('保存标签和摘要')
      await page
        .locator('.k-reader')
        .getByText(/#人工复核/)
        .waitFor()
      await click('关闭详情')
      await click('保存当前筛选为集合')
      await field('保存智能集合').fill('只在旧版出现')
      await click('保存')
      await button('查看集合 只在旧版出现').waitFor()
    },
    async function verifyUpgrade({ click, page, button, field }) {
      await click('知识库')
      await button('查看知识源').waitFor({ timeout: 120000 })
      await click('查看全部资料')
      await button('打开「测试.md」').waitFor()
      assert.equal(await page.getByRole('button', { name: /集合|只在旧版出现/ }).count(), 0)
      await click('筛选标签')
      await click('切换标签 人工复核')
      await click('关闭标签筛选')
      await button('移除标签条件 人工复核').waitFor()
      await click('打开「测试.md」')
      await click('查看资料信息')
      await click('整理标签和摘要')
      assert.equal(await field('摘要').inputValue(), '保留这段手动摘要')
      await click('取消并放弃标签改动')
      await click('关闭详情')
      await click('查看知识源')
      await click('查看知识源详情 既有目录')
      await page.getByText('定时任务已暂停。', { exact: true }).waitFor()
      assert.equal(await page.getByLabel('此来源本机识别').inputValue(), 'off')
      assert.equal(await page.getByLabel('此来源更新频率').inputValue(), 'off')
      await click('查看定时任务')
      await button('恢复计划 旧计划').waitFor()
      assert.equal(await page.locator('tbody tr').count(), 1)
    },
  ],
  {
    beforeStart(fixture, index) {
      if (index) fixture.run(['plugin', '--profile', 'web', 'add', next], { timeout: 240000 })
    },
  },
)
