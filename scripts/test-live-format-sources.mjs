// DSH conversation → knowledge panel → source → search. Only public UI.
import { mkdirSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { runSession } from './dsh-ui-test.mjs'
import { manual } from './fixtures/manual.mjs'
await runSession(async function sources({ fixture, page, click, button, field }) {
  const dir = join(fixture.cwd, '多格式')
  mkdirSync(dir)
  writeFileSync(
    join(dir, '无目录.chm'),
    manual({ '/contents.hhc': '', '/a.htm': '<p>无目录的铜榫</p>', '/bad.htm': Buffer.from([0]) }),
  )
  writeFileSync(join(dir, 'telemetry.log'), ' '.repeat(11 * 1024 * 1024) + '\n水位警报标记')
  writeFileSync(join(dir, 'guide.txt'), '<p>桃木结构</p><script>inSourceText</script>')
  await click('知识库')
  await button('新建知识库').waitFor({ timeout: 30000 })
  await click('新建知识库')
  await field('新建知识库').fill('多格式')
  await click('创建')
  await click('查看知识源')
  await click('新增知识源')
  await field('来源名称').fill('手册集')
  await field('目录或文件绝对路径').fill(dir)
  await click('检查来源范围与可读资料')
  await page.locator('.sync-preview').waitFor()
  assert.match(await page.locator('.sync-preview').innerText(), /匹配 3 份资料/)
  await click('保存来源并立即同步')
  await page
    .getByText(/3 份变更/)
    .filter({ visible: true })
    .first()
    .waitFor({ timeout: 60000 })
  await click('查看全部资料')
  const row = button('打开「无目录.chm」')
  await row.waitFor()
  assert.match(await row.innerText(), /部分收录/)
  const query = async (term, name) => {
    await field('搜索知识').fill(term)
    await click('提交知识搜索')
    const hit = page.locator('.k-main .k-hits .k-result').filter({ hasText: name }).first()
    await hit.waitFor({ timeout: 30000 })
    return hit
  }
  await click('知识搜索 · ⌘ K / Ctrl K')
  const large = await query('水位警报标记', 'telemetry.log')
  assert.match(await large.innerText(), /第 2.*行/)
  await (await query('无目录的铜榫', '无目录.chm')).click()
  await page
    .locator('.k-reader')
    .getByText(/1 个主题损坏/)
    .waitFor()
  await click('关闭详情')
  await query('inSourceText', 'guide.txt')
  renameSync(join(dir, 'guide.txt'), join(dir, 'guide.html'))
  await click('查看知识源')
  await click('立即同步 手册集')
  await page
    .getByText(/1 份变更/)
    .filter({ visible: true })
    .first()
    .waitFor()
  await click('知识搜索 · ⌘ K / Ctrl K')
  await (await query('桃木结构', 'guide.html')).click()
  assert.equal((await page.locator('.k-original').innerText()).trim(), '桃木结构')
})
