// Public seam only. Disconnect a custom volume selected through storage settings.
import { runSession } from './dsh-ui-test.mjs'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import {
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  writeFileSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
} from 'node:fs'

let volume, source
const bodies = (dir) => readdirSync(dir, { recursive: true }).filter((n) => n.endsWith('.md'))
const storage = async (click, button) => {
  await click('知识库设置')
  await click('查看全部知识库设置')
  await click('查看存储空间')
  await click('查看存储位置与移动目录')
}
await runSession([
  async function offline({ page, fixture, field, button, click, until }) {
    await click('知识库')
    await button('新建知识库').waitFor({ timeout: 90000 })
    await click('新建知识库')
    await field('新建知识库').fill('可移动磁盘')
    await click('创建')
    source = join(fixture.cwd, '外部')
    mkdirSync(source)
    for (let i = 0; i < 130; i++) writeFileSync(join(source, i + '.txt'), 'HELIOS ' + i)
    await click('查看知识源')
    await click('新增知识源')
    await field('来源名称').fill('合成目录')
    await field('目录或文件绝对路径').fill(source)
    await click('检查来源范围与可读资料')
    await click('保存来源并立即同步')
    await page
      .getByRole('row')
      .filter({ hasText: /130 份变更/ })
      .waitFor({ timeout: 90000 })
    await storage(click, button)
    const here = page.locator('[data-storage-scope="library"] code')
    volume = join(realpathSync(fixture.cwd), '外置盘')
    await click('更改本库目录')
    await field('目标目录').fill(volume)
    await click('预览迁移')
    await click('确认迁移')
    await until(async () => (await here.innerText()) === volume, '本库目录没有移到新位置')
    const files = bodies(volume)
    assert.equal(files.length, 130)
    // Keep all excerpts shared until the drive is offline. Cleanup can run
    // between the first 100 exclusions and the final batch.
    const links = files.map((file, i) => {
      const link = join(fixture.cwd, i + '.shared')
      linkSync(join(volume, file), link)
      return link
    })
    await click('查看全部资料')
    await page.getByRole('checkbox', { name: '选择本页资料' }).check()
    await click('选择所有页匹配的资料')
    await page.getByText('已选 130 份', { exact: true }).waitFor()
    await click('按归属移除所选资料')
    await page.getByText(/排除 130 份/).waitFor({ timeout: 45000 })
    renameSync(volume, volume + '.off')
    assert.equal(bodies(volume + '.off').length, 130)
    await click('切换知识库')
    await click('新建知识库')
    await field('新建知识库').fill('在线')
    await click('创建')
    await click('添加资料')
    await click('粘贴文字作为原始资料')
    await field('标题').fill('可回收')
    await field('正文').fill('ONLINE-387')
    await click('保存到原始资料')
    await click('管理资料有效性与收录')
    await page.getByRole('menuitem', { name: '移除', exact: true }).click()
    await storage(click, button)
    const online = await here.innerText()
    assert.equal(bodies(online).length, 1)
    await click('查看回收站')
    await click('清空回收站')
    await click('确认永久删除')
    await page.getByText(/已永久删除 1 份/).waitFor()
    await click('关闭窗口')
    await until(() => bodies(online).length === 0, '离线库阻塞在线库清理')
    assert.equal(bodies(volume + '.off').length, 130)
    console.log('Before reconnect', {
      online: bodies(online).length,
      offline: bodies(volume + '.off').length,
    })
    for (const link of links) unlinkSync(link)
    for (const file of files) assert.equal(lstatSync(join(volume + '.off', file)).nlink, 1)
    renameSync(volume + '.off', volume)
  },
  async function reconnected({ click, button, until }) {
    await click('知识库')
    await button('知识库设置').waitFor({ timeout: 90000 })
    // A disconnect during file removal can leave a one-minute retry pending
    // across restarts. Observe the next background pass without forcing it.
    const start = Date.now()
    let last
    await until(
      () => {
        const remaining = bodies(volume).length
        if (remaining !== last) console.log('After restart', { elapsedMs: Date.now() - start, remaining })
        last = remaining
        return remaining === 0
      },
      '重启后没有继续清退已排除的资料',
      90000,
    )
    for (let i = 0; i < 130; i++) assert.equal(readFileSync(join(source, i + '.txt'), 'utf8'), 'HELIOS ' + i)
  },
])
