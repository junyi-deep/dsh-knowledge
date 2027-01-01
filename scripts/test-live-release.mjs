// Exercise the same visible release check for a packaged install and a pinned Git install.
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { runSession } from './dsh-ui-test.mjs'

const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
async function about({ click, page, fixture }) {
  await click('知识库设置')
  await click('查看高级设置')
  await click('查看关于')
  const panel = page.locator('.k-diagnostic')
  await panel.getByText('DSH Knowledge ' + version + ' · 运行中', { exact: true }).waitFor()
  await panel.getByText('DSH 内核 ' + fixture.version, { exact: true }).waitFor()
  const installed = await panel.getByText(/插件已安装|宿主未提供安装版本/).innerText()
  if (installed.startsWith('插件已安装')) assert.equal(installed, '插件已安装 ' + version)
  console.log((await panel.innerText()).split('\n').slice(0, 6).join(' / '))
}

await runSession([
  async function install(ctx) {
    const { click, button, field } = ctx
    await click('知识库')
    await button('新建知识库').waitFor({ timeout: 120000 })
    await click('新建知识库')
    await field('新建知识库').fill('合成安装验证')
    await click('创建')
    await about(ctx)
  },
  async function restart(ctx) {
    const { click, button, page } = ctx
    await click('知识库')
    await button('知识库设置').waitFor({ timeout: 120000 })
    await page.getByText('合成安装验证', { exact: true }).first().waitFor()
    await about(ctx)
  },
])
