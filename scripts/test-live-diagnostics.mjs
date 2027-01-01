import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runSession } from './dsh-ui-test.mjs'

const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
await runSession(async function diagnostics({ click, field, page, button, until }) {
  await click('知识库')
  await button('新建知识库').waitFor({ timeout: 120000 })
  await click('新建知识库')
  await field('新建知识库').fill('用户私密资料 AX719')
  await click('创建')
  await click('知识库设置')
  await click('查看高级设置')
  await click('查看关于')
  await page.getByText('DSH Knowledge ' + version + ' · 运行中', { exact: true }).waitFor()
  await page.getByText(/DSH 内核 [0-9]+[.]/).waitFor()
  await page.getByText(/CodeGraph [0-9]+[.]/).waitFor()
  await click('检查插件更新')
  await page.getByText(/请在 DSH 插件管理/).waitFor()
  await click('重新检测核心组件')
  await page.getByText(/最近检测/).waitFor({ timeout: 120000 })
  await click('查看诊断与记录')
  await page
    .context()
    .grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin })
  await click('复制脱敏诊断')
  const text = await until(async () => {
    const result = await page.evaluate(() => navigator.clipboard.readText())
    return result.includes('DSH Knowledge') && result
  }, '未复制诊断')
  assert.match(text, /后台任务/)
  assert.match(text, /存储/)
  assert.match(text, /索引/)
  assert.match(text, /XERJ/)
  assert.doesNotMatch(text, /AX719|用户私密资料|synthetic-test|token|localhost|127[.]0[.]0[.]1|[/\\]/i)
})
