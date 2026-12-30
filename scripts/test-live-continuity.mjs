// Local DSH with an isolated, synthetic directory. No changes to the installed library.
import assert from 'node:assert/strict'
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runUI } from './dsh-ui-test.mjs'

await runUI(async function continuity({ fixture, page, call, click, until, shot }) {
  const { id: libraryId } = await call('library.create', { name: '项目手册' })
  const op = (name, input = {}) => call(name, { libraryId, requestId: crypto.randomUUID(), ...input })
  const location = join(fixture.cwd, 'project')
  mkdirSync(location)
  const keys = ['README.md', 'TEST_PLAN.md', 'PRODUCT.md', 'RELEASE.md', 'INSTALLATION.md']
  const original =
    '导入文档后可以在搜索页查询正文和代码，点击引用可回到原始文件。项目发布需保留记录，方便定位每次变更。'
  const replace = (entries) => {
    for (const [name, text] of entries) writeFileSync(join(location, name + '.tmp'), text)
    for (const [name] of entries) renameSync(join(location, name + '.tmp'), join(location, name))
  }
  replace(keys.map((key) => [key, original + '\n' + key]))
  const { token } = await op('source.preview', {
    config: { name: '项目文档', location, kind: 'local', content: 'docs' },
  })
  const { id: sourceId } = await op('source.save', { token })
  assert.equal((await op('source.get', { id: sourceId })).config.trustTextPath, true)
  async function sync() {
    const { id } = await op('run.start', { sourceId })
    return until(async () => {
      const row = await op('run.get', { id })
      return !['queued', 'running'].includes(row.status) && row
    }, '同步没有结束')
  }
  const docs = async () => (await op('browse.list', { kind: 'doc' })).items
  assert.equal((await sync()).status, 'success')
  const before = await docs()
  const first = before.find((r) => r.title === keys[0])
  replace([[keys[0], original + '\n变更 1']])
  const edit = await sync()
  assert.equal(edit.status, 'success')
  assert.equal(edit.diff.autoLinked, 1)
  assert.equal((await docs()).find((r) => r.title === keys[0]).id, first.id)
  for (let i = 0; i < 30; i++)
    writeFileSync(join(location, 'module' + i + '.ts'), 'export const value = ' + i)
  replace(keys.map((key, i) => [key, '本次重新撰写，采用另一套方案。 ' + i]))
  const rewrite = await sync()
  assert.equal(rewrite.status, 'success')
  assert.equal(rewrite.diff.autoLinked, keys.length)
  assert.equal(rewrite.diff.confirmation, undefined)
  assert.deepEqual((await docs()).map((r) => r.id).sort(), before.map((r) => r.id).sort())
  const revision = await op('item.get', { id: first.id })
  assert.match(revision.text, /重新撰写/)

  // Only the tagged document needs a decision. Unguarded edits in the same
  // batch retain their own IDs regardless of the operator's choice.
  await op('item.change', { id: first.id, expectedRevision: revision.version, tags: ['上线检查'] })
  replace(keys.map((key, i) => [key, '第二次重新撰写，补充发布细节。 ' + i]))
  const review = await sync()
  assert.equal(review.diff.confirmation.total, 1)
  assert.equal(review.diff.autoLinked, 4)
  assert.equal(review.diff.counts['跳过'], 30)
  assert.equal((await op('item.get', { id: first.id })).text, revision.text)
  await click('知识库')
  await click('查看知识源')
  await click('查看待确认差异 项目文档')
  const overview = page.locator('.sync-overview')
  await overview.getByText('待确认', { exact: true }).waitFor()
  await overview.getByText(/尚未写入/).waitFor()
  assert.equal(await overview.locator('.sync-reasons').count(), 0)
  await click('只看需要核对身份的文件')
  await page.locator('.sync-files .sync-change').filter({ hasText: 'README.md' }).first().waitFor()
  await until(
    async () => (await page.locator('.sync-files .sync-change').count()) === 1,
    '核对列表包含无关文件',
  )
  await overview.getByText(/系统分配的文件编号/).waitFor()
  await overview.getByText(/沿用原件.*保留历史、标签和单份授权/).waitFor()
  assert.equal(
    await page
      .locator('.sync-files .sync-change')
      .filter({ hasText: '已关联标签、说明或单份授权，需核对' })
      .count(),
    1,
  )
  await shot('review')
  await page.setViewportSize({ width: 390, height: 660 })
  assert(await overview.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await shot('review-narrow')
  await click('确认是同一原件，沿用已有资料标识并同步')
  await overview.getByText('成功', { exact: true }).waitFor()
  assert.deepEqual((await docs()).map((r) => r.id).sort(), before.map((r) => r.id).sort())
  const accepted = await op('item.get', { id: first.id })
  assert.match(accepted.text, /第二次重新撰写/)
  assert.equal(accepted.tags.length, 1)
  console.log('DSH 常规修订、五份同路径重写默认沿用、仅核对有标签的资料、单次确认和版本沿用通过')
})
