// Public seam: isolated DSH main conversation and the real panel opened from it.
// Repository, delta provider and availability failures are external fixtures.
import { runSession } from './dsh-ui-test.mjs'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const calls = []
await runSession(
  async function upstreamAccess({ page, click, field, button, until, fixture }) {
    await click('知识库')
    await button('新建知识库').waitFor({ timeout: 60000 })
    await click('新建知识库')
    await field('新建知识库').fill('上游有效性')
    await click('创建')
    const result = async (name, pattern) => {
      const row = page.locator('tbody tr').filter({ hasText: name }).locator('.sync-result')
      await until(async () => pattern.test(await row.innerText()), '未收到预期同步结果 ' + pattern)
      await click('查看全部资料')
    }
    const input = join(fixture.cwd, 'batch.json'),
      script = join(fixture.cwd, 'delta.mjs')
    writeFileSync(
      script,
      `import{readFileSync}from'node:fs'
const rows=JSON.parse(readFileSync(new URL('batch.json',import.meta.url),'utf8'))
const emit=row=>console.log(JSON.stringify(row))
emit({type:'begin',schemaVersion:1,batchId:'b',mode:'delta'})
for(const row of rows)emit(row)
emit({type:'end',complete:true,count:rows.length,nextCursor:String(rows.length)})`,
    )
    const doc = {
      type: 'upsert',
      externalId: 'ref',
      revision: '1',
      title: '上游资料',
      format: 'text',
      content: 'SyntheticOrbit ALTA883',
      tags: ['公开', '稳定'],
    }
    writeFileSync(
      input,
      JSON.stringify([
        doc,
        { ...doc, externalId: 'retire', title: '已移除', content: 'SyntheticOrbit RETIRE982' },
        { ...doc, externalId: 'keep', title: '正常资料', content: 'SyntheticOrbit KEEP736' },
      ]),
    )
    await click('查看知识源')
    await click('新增知识源')
    await click('接入拉取脚本')
    await field('来源名称').fill('变更流')
    await field('脚本绝对路径').fill(script)
    await page.getByLabel('同步模式', { exact: true }).selectOption('delta')
    await click('仅检查脚本配置，不执行脚本')
    await page.getByRole('checkbox', { name: '同意使用本机账号权限执行此脚本' }).check()
    await click('保存来源并立即同步')
    await result('变更流', /3 份变更/)
    await click('打开「上游资料」')
    await click('查看资料信息')
    await click('整理标签和摘要')
    await field('输入标签').fill('人工')
    await click('保存标签和摘要')
    const reader = page.locator('.k-reader')
    await reader.getByText(/#人工/).waitFor()
    await click('关闭详情')
    await page.getByText('New Session', { exact: true }).last().click()
    const composer = page.locator('[data-composer-input=true]').first()
    await composer.fill('请查 SyntheticOrbit')
    await click('配置当前会话的知识库')
    await click('打开知识库设置')
    await click('选标签')
    await page.getByRole('checkbox', { name: /公开/ }).check()
    await click('返回会话')
    await click('查看当前会话的读取范围')
    await page.getByText('3 份可用', { exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await click('知识库')
    const failed = {
      ...doc,
      revision: '2',
      format: 'html',
      content: '<script>ALTA912</script>',
      tags: ['稳定', '待验证'],
    }
    // Keep extraction in progress after the complete, verified delta was received.
    const additional = Array.from({ length: 45 }, (_, n) => ({
      ...failed,
      externalId: 'extra' + n,
      title: '附录' + n,
      content: '<p>附录 ' + n + '</p>',
      tags: [],
    }))
    writeFileSync(
      input,
      JSON.stringify([failed, { type: 'delete', externalId: 'retire', revision: '2' }, ...additional]),
    )
    await click('查看知识源')
    await click('立即同步 变更流')
    await page
      .locator('tbody .sync-result')
      .filter({ hasText: /已提取 (?:[1-9]|[1-3]\d|4[0-5]) \/ 46/ })
      .waitFor({ timeout: 30000 })
    await page.getByText('New Session', { exact: true }).last().click()
    await click('配置当前会话的知识库')
    await click('查看当前会话的读取范围')
    const count = page.getByText(/^\d+ 份可用$/).first()
    await count.waitFor()
    assert.equal(await count.innerText(), '1 份可用')
    await page.keyboard.press('Escape')
    await click('知识库')
    await click('查看知识源')
    await result('变更流', /1 份提取失败/)
    await field('按名称查找资料').fill('上游资料')
    await click('打开「上游资料」')
    await click('查看资料信息')
    await reader
      .getByText(/ALTA883/)
      .first()
      .waitFor()
    await reader.getByText(/#人工/).waitFor()
    const labels = await reader.locator('.k-reading-tags').innerText()
    assert.match(labels, /#稳定/)
    assert.doesNotMatch(labels, /#公开|#待验证/)
    await click('关闭详情')
    await page.getByText('New Session', { exact: true }).last().click()
    await composer.press('Enter')
    const resultText = await until(() => calls.find((c) => c.results.length), '没有返回依据')
    assert.match(resultText.results.join(''), /KEEP736/)
    assert.doesNotMatch(resultText.results.join(''), /ALTA883|ALTA912|RETIRE982/)
  },
  { observe: (c) => calls.push(c) },
)
