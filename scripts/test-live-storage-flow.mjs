// Isolated main DSH conversation. All locations come from the panel or fixture.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { runSession } from './dsh-ui-test.mjs'

let dir, path, bytes
const settings = async (click) => {
  await click('知识库设置')
  await click('查看数据管理')
}
await runSession([
  async function storageFlow({ page, click, field, button, fixture }) {
    dir = join(fixture.cwd, '迁移文件')
    mkdirSync(dir)
    await click('知识库')
    await button('新建知识库').waitFor({ timeout: 90000 })
    await click('新建知识库')
    await field('新建知识库').fill('位置记忆')
    await click('创建')
    await click('添加资料')
    await click('粘贴文字作为原始资料')
    await field('标题').fill('位置样本')
    await field('正文').fill('TRANSFER-028')
    await click('保存到原始资料')
    await click('关闭详情')
    await settings(click)
    await click('导出知识库')
    await field('导出目录').fill(dir)
    await page.getByText(/目标可用/).waitFor()
    await click('生成迁移文件')
    await page.getByText(/已导出至/).waitFor()
    path = join(
      dir,
      readdirSync(dir).find((n) => n.endsWith('.dshkb')),
    )
    bytes = readFileSync(path)
    await click('导入知识库')
    await field('迁移文件路径').fill(path)
    await click('检查迁移文件')
    await button('确认导入').waitFor()
    // The accepted file was changed after review. No stale installation.
    writeFileSync(path, Buffer.from('broken'))
    await click('确认导入')
    await page.locator('.k-move [role=alert]').waitFor()
    assert.equal(await button('确认导入').count(), 0)
    writeFileSync(path, bytes)
    await click('检查迁移文件')
    await click('确认导入')
    await click('打开导入的知识库 位置记忆（副本）')
    await click('查看全部资料')
    await button('打开「位置样本」').waitFor()
  },
  async function directoryPreferences({ page, click, field, button, until }) {
    await click('知识库')
    await button('知识库设置').waitFor({ timeout: 90000 })
    await settings(click)
    await click('导出知识库')
    await until(async () => (await field('导出目录').inputValue()) === dir, '导出目录未记住')
    await click('恢复自动选择导出目录')
    assert.equal(await field('导出目录').inputValue(), '')
    await click('关闭窗口')
    await click('导入知识库')
    await until(async () => (await field('迁移文件路径').inputValue()) === dir, '导入目录未记住')
    await click('恢复自动选择导入目录')
    assert.equal(await field('迁移文件路径').inputValue(), '')
    await click('关闭窗口')
    assert.deepEqual(readFileSync(path), bytes)
    assert.equal(readdirSync(dir).length, 1)
    await click('查看全部知识库设置')
    await click('查看存储空间')
    await button('清理无引用数据').waitFor()
    const text = await page.locator('.k-storage').innerText()
    for (const label of ['资料原件', '正文与索引', '缓存', '回收站', '组件与模型', '可安全释放'])
      assert(text.includes(label), label)
    assert.equal(await page.locator('[data-storage-scope]').count(), 0)
    await click('查看存储位置与移动目录')
    await page.locator('[data-storage-scope="root"] code').waitFor()
  },
])
