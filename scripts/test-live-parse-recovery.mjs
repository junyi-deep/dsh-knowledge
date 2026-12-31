// 唯一验收入口为隔离 DSH 主会话及其真实插件面板。
// 首次同步中途退出，离线期间修改第一份原件，重启后核对正文与续跑进度。
import { runSession } from './dsh-ui-test.mjs'
import { join } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
const summary = (page) => page.locator('tbody tr').filter({ hasText: '主题集合' }).locator('.sync-result')
let dir
await runSession(
  [
    async function interruptParsing({ page, fixture, button, field, click, crash }) {
      await click('知识库')
      await button('新建知识库').waitFor({ timeout: 120000 })
      await click('新建知识库')
      await field('新建知识库').fill('提取断点')
      await click('创建')
      dir = join(fixture.cwd, '按主题')
      mkdirSync(dir)
      for (let n = 0; n < 45; n++)
        writeFileSync(join(dir, String(n).padStart(2, '0') + '.html'), '<h1>TOPIC ' + n + '</h1>')
      await click('查看知识源')
      await click('新增知识源')
      await field('来源名称').fill('主题集合')
      await field('目录或文件绝对路径').fill(dir)
      await click('检查来源范围与可读资料')
      await page.locator('.sync-preview').waitFor()
      await click('保存来源并立即同步')
      // 重启前会改写一份原件，至少要有两份已提取，才能保证另有断点可复用。
      await summary(page)
        .filter({ hasText: /已提取 (?:[2-9]|[1-3]\d|4[0-4]) \/ 45/ })
        .waitFor({ timeout: 20000 })
      await crash()
    },
    async function resumeParsing({ page, button, click }) {
      await click('知识库')
      await button('查看知识源').waitFor({ timeout: 120000 })
      await click('查看知识源')
      await summary(page)
        .filter({ hasText: /45 份变更.*复用 [1-9]\d* 份/ })
        .waitFor({ timeout: 120000 })
      await click('查看全部资料')
      for (let n = 0; n < 4; n++) {
        await page.locator('.k-list .k-result').first().waitFor()
        if (await button('打开「00.html」').isVisible()) break
        await click('下一页')
      }
      await click('打开「00.html」')
      await page
        .locator('.k-reader')
        .getByText(/REV 8027/)
        .first()
        .waitFor()
    },
  ],
  {
    beforeStart(_, index) {
      if (index) writeFileSync(join(dir, '00.html'), '<h1>REV 8027</h1>')
    },
  },
)
