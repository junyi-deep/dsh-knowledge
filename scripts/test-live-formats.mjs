// node scripts/test-live-formats.mjs /path/to/dsh-knowledge.tgz
import { workbook, legacySlides, slides } from './fixtures/office.mjs'
import assert from 'node:assert/strict'
import { runSession } from './dsh-ui-test.mjs'

import { manual } from './fixtures/manual.mjs'
await runSession(async function formats({ page, click, button, field, fixture }) {
  console.log('DSH', fixture.version)
  await click('知识库')
  await button('新建知识库').waitFor({ timeout: 30000 })
  await click('新建知识库')
  await field('新建知识库').fill('技术资料')
  await click('创建')
  await click('添加资料')
  const input = page.locator('input[aria-label="选择本地文档"]')
  await input.waitFor({ state: 'attached' })
  assert((await input.getAttribute('accept')).split(',').includes('.chm'), 'File picker offers CHM')
  await input.setInputFiles({ name: '维护手册.chm', mimeType: 'application/octet-stream', buffer: manual() })
  await click('确认加入本库')
  await button('针对本文提问').waitFor()
  const reader = page.locator('pre.k-original:visible').first()
  assert.match(await reader.innerText(), /中文试验/)
  await click('下一段原文')
  const text = await reader.innerText()
  assert.match(text, /检查备用泵/)
  assert.doesNotMatch(text, /hiddenActiveCode/)
  await click('知识搜索 · ⌘ K / Ctrl K')
  await field('搜索知识').fill('检查备用泵')
  await click('提交知识搜索')
  const hit = page.locator('.k-main .k-hits .k-result').filter({ hasText: '维护手册.chm' }).first()
  assert.match(await hit.innerText(), /操作.*a\.htm/)
  await hit.click()
  assert.match(await reader.innerText(), /检查备用泵/)
  await click('查看全部资料')
  const choose = async (files) => {
    await click('添加资料或配置知识源')
    await page.getByRole('menuitem', { name: '添加文件', exact: true }).click()
    await input.waitFor({ state: 'attached' })
    const formats = (await input.getAttribute('accept')).split(',')
    for (const f of files) assert(formats.includes('.' + f.name.split('.').at(-1)), f.name)
    await input.setInputFiles(files)
    await click('确认加入本库')
  }
  const upload = (name, data) => ({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(data) })
  const fixtures = {
    json: '{"mode":"quartzMode","api_key":"privateValue123"}',
    yaml: 'port: amberPort\nsecret: |\n  privateValue123',
    yml: 'name: lilacName\npassword: privateValue123',
    xml: '<server><id>opalServer</id><token>privateValue123</token></server>',
    properties: 'host=cobaltHost\nclientSecret=privateValue123',
    toml: 'region="jadeRegion"\nkey_token="privateValue123"',
    ini: '[archive]\npath=ivoryPath\npwd=privateValue123',
    log: 'trace=cedarTrace\nAuthorization: Bearer privateValue123',
  }
  await choose(Object.entries(fixtures).map(([ext, body]) => upload('sample.' + ext, body)))
  await page.getByText('已收录 8 份 · 可提问 8 份').waitFor()
  await click('查看已添加的资料')
  await click('知识搜索 · ⌘ K / Ctrl K')
  const query = async (term) => {
    await field('搜索知识').fill(term)
    await click('提交知识搜索')
  }
  for (const [ext, term] of Object.entries({
    json: 'quartzMode',
    yaml: 'amberPort',
    yml: 'lilacName',
    xml: 'opalServer',
    properties: 'cobaltHost',
    toml: 'jadeRegion',
    ini: 'ivoryPath',
    log: 'cedarTrace',
  })) {
    await query(term)
    const result = page
      .locator('.k-main .k-hits .k-result')
      .filter({ hasText: 'sample.' + ext })
      .first()
    const excerpt = await result.innerText()
    assert.match(excerpt, /第 1.*行/)
    assert.doesNotMatch(excerpt, /privateValue123/)
  }
  await query('privateValue123')
  await page.getByText('没有匹配的资料').first().waitFor()
  await click('查看全部资料')
  await choose([
    upload('新版.xlsx', workbook('xlsx')),
    upload('旧版.xls', workbook('xls')),
    upload('新版.pptx', slides()),
    upload('旧版.ppt', legacySlides()),
  ])
  await page.getByText('已收录 4 份 · 可提问 4 份').waitFor()
  await click('查看已添加的资料')
  await click('知识搜索 · ⌘ K / Ctrl K')
  for (const [term, name, location] of [
    ['青铜机组', '新版.xlsx', /设备.*B2/],
    ['铂金机组', '旧版.xls', /设备.*B2/],
    ['青瓦排水', '新版.pptx', /第 2 张幻灯片/],
    ['旧版水闸', '旧版.ppt', /第 1 张幻灯片/],
  ]) {
    await query(term)
    const result = page.locator('.k-main .k-hits .k-result').filter({ hasText: name }).first()
    assert.match(await result.innerText(), location)
    await result.click()
    await reader.filter({ hasText: term }).waitFor()
    await click('关闭详情')
  }
})
