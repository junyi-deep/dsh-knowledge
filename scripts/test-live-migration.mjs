// The only seam is the isolated DSH main session and its reachable knowledge panel.
// Use synthetic documents, the user-selected destination and exported bytes only.
import { createHash, randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, writeFileSync, statfsSync } from 'node:fs'
import { join } from 'node:path'
import { runSession } from './dsh-ui-test.mjs'
import { manual } from './fixtures/manual.mjs'

await runSession(async function migration({ page, click, button, field, fixture }) {
  await click('知识库')
  await button('新建知识库').waitFor({ timeout: 45000 })
  await click('新建知识库')
  await field('新建知识库').fill('轮机资料')
  await click('创建')
  await click('添加资料')
  await click('粘贴文字作为原始资料')
  await field('标题').fill('轮机指令')
  await field('正文').fill('每周复核 ENGINE-247')
  await click('保存到原始资料')
  await page
    .locator('.k-reader')
    .getByText(/ENGINE-247/)
    .waitFor()
  await click('关闭详情')
  await click('添加资料')
  await page
    .getByLabel('选择本地文档')
    .setInputFiles({ name: '维护手册.chm', mimeType: 'application/octet-stream', buffer: manual() })
  await click('查看已添加的资料')
  await page
    .locator('.k-reader')
    .getByText(/中文试验/)
    .first()
    .waitFor()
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
  const pkg = readFileSync(join(fixture.cwd, files[0]))
  assert(pkg.includes(manual()))
  assert(pkg.includes('每周复核 ENGINE-247'))

  await click('导出知识库')
  await field('导出目录').fill(fixture.cwd)
  await click('生成迁移文件')
  await page
    .getByText(/已导出至/)
    .first()
    .waitFor()
  const next = readdirSync(fixture.cwd).find((name) => name.endsWith('.dshkb') && name !== files[0])
  assert(next)
  assert.deepEqual(readFileSync(join(fixture.cwd, next)), pkg)
  // Recompute the metadata checksum after deleting both an original AND its manifest entry.
  const length = pkg.readUInt32BE(8)
  const manifest = JSON.parse(pkg.subarray(44, 44 + length).toString())
  assert(!('collections' in manifest.libraries[0]), '新导出不含集合规则')
  const extension = (format, name) => {
    const modified = structuredClone(manifest)
    const lib = modified.libraries[0]
    lib.name = '异机资料'
    lib.collections = [{ name: '旧查询', rule: { kind: 'doc', tags: [], query: 'ENGINE-247' } }]
    const p = lib.documents.find((d) => d.content.kind === 'original')
    p.title = '手册.dshexample'
    p.content.format = format
    const header = Buffer.from(JSON.stringify(modified))
    const first = Buffer.from(pkg.subarray(0, 44))
    first.writeUInt32BE(header.length, 8)
    createHash('sha256').update(header).digest().copy(first, 12)
    const path = join(fixture.cwd, name + '.dshkb')
    writeFileSync(path, Buffer.concat([first, header, pkg.subarray(44 + length)]))
    return path
  }
  const badPath = extension('../zip', '错误路径')
  const future = extension('dshexample', '无解析器')
  // A single de-duplicated asset would require one independent copy per
  // destination library. Never fill the test disk, even on a failed check.
  await click('查看全部知识库设置')
  await click('查看存储空间')
  await click('查看存储位置与移动目录')
  const storage = await page.locator('[data-storage-scope="root"] code').innerText()
  await click('查看本库设置')
  await click('查看数据管理')
  const stat = statfsSync(storage)
  const bytes = Buffer.alloc(16 * 1024 * 1024)
  const count = Math.ceil((stat.bavail * stat.bsize) / bytes.length) + 8
  const oversized = join(fixture.cwd, '需要更多空间.dshkb')
  if (count < 4096) {
    const file = { hash: createHash('sha256').update(bytes).digest('hex'), size: bytes.length }
    const lib = manifest.libraries[0]
    const doc = lib.documents.find((d) => d.content.kind === 'original')
    const libraries = Array.from({ length: count }, (_, n) => ({
      ...lib,
      id: randomUUID(),
      name: '容量检查' + n,
      documents: [{ ...doc, content: { kind: 'original', format: 'dshexample', ...file } }],
    }))
    const header = Buffer.from(JSON.stringify({ version: 1, libraries, files: [file] }))
    const first = Buffer.from(pkg.subarray(0, 44))
    first.writeUInt32BE(header.length, 8)
    createHash('sha256').update(header).digest().copy(first, 12)
    writeFileSync(oversized, Buffer.concat([first, header, bytes]))
  }
  const hash = createHash('sha256').update(manual()).digest('hex')
  const offset = manifest.files
    .slice(
      0,
      manifest.files.findIndex((f) => f.hash === hash),
    )
    .reduce((n, f) => n + f.size, 44 + length)
  manifest.files = manifest.files.filter((f) => f.hash !== hash)
  const json = Buffer.from(JSON.stringify(manifest))
  const prefix = Buffer.from(pkg.subarray(0, 44))
  prefix.writeUInt32BE(json.length, 8)
  createHash('sha256').update(json).digest().copy(prefix, 12)
  const incomplete = join(fixture.cwd, '漏项.dshkb')
  writeFileSync(
    incomplete,
    Buffer.concat([prefix, json, pkg.subarray(44 + length, offset), pkg.subarray(offset + manual().length)]),
  )
  await click('导入知识库')
  const inspect = async (path) => {
    await field('迁移文件路径').fill(path)
    await click('检查迁移文件')
  }
  if (count < 4096) {
    await inspect(oversized)
    await page
      .getByText(/可用空间不足/)
      .first()
      .waitFor()
    assert(await button('确认导入').isDisabled())
    await page.getByLabel('选择导入范围').selectOption({ label: '容量检查0' })
    assert(await button('确认导入').isEnabled())
    await click('重新选择迁移文件')
  }
  await inspect(badPath)
  await page
    .getByText(/版本或记录格式不兼容/)
    .first()
    .waitFor()
  await inspect(incomplete)
  await page
    .getByText(/托管内容与清单不一致/)
    .first()
    .waitFor()
  const damaged = Buffer.from(pkg)
  damaged[damaged.length - 1] ^= 1
  const corrupt = join(fixture.cwd, '校验失败.dshkb')
  writeFileSync(corrupt, damaged)
  await inspect(corrupt)
  await page
    .getByText(/摘要校验失败/)
    .first()
    .waitFor()
  await inspect(join(fixture.cwd, files[0]))
  await click('确认导入')
  await page
    .getByText(/已导入.*轮机资料（副本）/)
    .first()
    .waitFor()
  await click('切换知识库')
  await button('轮机资料').waitFor()
  await click('轮机资料（副本）')
  await click('查看全部资料')
  await click('打开「轮机指令」')
  await page
    .locator('.k-reader')
    .getByText(/ENGINE-247/)
    .waitFor()
  await click('关闭详情')
  await click('打开「维护手册.chm」')
  await page
    .locator('.k-reader')
    .getByText(/中文试验/)
    .first()
    .waitFor()
  await click('下一段原文')
  await page
    .locator('.k-reader')
    .getByText(/检查备用泵/)
    .first()
    .waitFor()
  await click('知识库设置')
  await click('查看数据管理')
  await click('导入知识库')
  const previous = readFileSync(future)
  await inspect(future)
  await click('确认导入')
  await click('打开导入的知识库 异机资料')
  await click('查看全部资料')
  await button('打开「轮机指令」').waitFor()
  assert.equal(await page.getByRole('button', { name: /集合|旧查询/ }).count(), 0)
  assert.deepEqual(readFileSync(future), previous)
  await click('知识库设置')
  await click('查看全部知识库设置')
  await click('查看存储空间')
  await click('查看存储位置与移动目录')
  const dir = await page.locator('[data-storage-scope="library"] code').innerText()
  const kept = readdirSync(dir, { recursive: true }).find((name) => name.endsWith('.dshexample'))
  assert(kept)
  assert.deepEqual(readFileSync(join(dir, kept)), manual())
  assert.deepEqual(readFileSync(join(fixture.cwd, files[0])), pkg)
})
