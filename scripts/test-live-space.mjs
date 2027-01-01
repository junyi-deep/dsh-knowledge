// The only seam is an isolated DSH main session and its knowledge panel.
// Inspect final files only at storage locations exposed by that panel.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFileSync, mkdirSync, writeFileSync, unlinkSync, renameSync, utimesSync } from 'node:fs'
import { runSession } from './dsh-ui-test.mjs'
import { readLibraryFiles } from './session-storage.mjs'

const text = '同一份正文 ATLAS-781'
const copies = (dir, body) => readLibraryFiles(dir, '.md', 'utf8').filter((text) => text === body).length
let dir, foreign, backup, outside
const name = '空间核对'
await runSession([
  async function space({ page, click, button, field, fixture, until }) {
    await click('知识库')
    await button('新建知识库').waitFor({ timeout: 30000 })
    await click('新建知识库')
    await field('新建知识库').fill(name)
    await click('创建')
    for (const title of ['第一份', '第二份']) {
      await click('添加资料')
      await click('粘贴文字作为原始资料')
      await field('标题').fill(title)
      await field('正文').fill(text)
      await click('保存到原始资料')
      await page
        .locator('.k-reader')
        .getByText(/ATLAS-781/)
        .waitFor()
      await click('关闭详情')
    }
    await button('打开「第一份」').waitFor()
    await button('打开「第二份」').waitFor()
    await click('知识库设置')
    await click('查看全部知识库设置')
    await click('查看存储空间')
    await click('查看存储位置与移动目录')
    dir = await page.locator('[data-storage-scope="library"] code').innerText()
    assert.equal(copies(dir, text), 1, '同库正文应复用同一物理文件')
    const source = join(fixture.cwd, '空间' + Date.now())
    const nested = join(source, '子目录')
    mkdirSync(nested, { recursive: true })
    const file = join(nested, '旧名.txt'),
      renamed = join(nested, '新名.txt')
    writeFileSync(file, text)
    writeFileSync(join(source, '保留.txt'), '始终保留')
    await click('查看知识源')
    await click('新增知识源')
    await field('来源名称').fill('空间目录')
    await field('目录或文件绝对路径').fill(source)
    await click('检查来源范围与可读资料')
    await page.locator('.sync-preview').waitFor()
    await click('保存来源并立即同步')
    const result = page.locator('tbody tr').filter({ hasText: '空间目录' }).locator('.sync-result')
    await until(async () => /2 份变更/.test(await result.innerText()), '首次同步未完成')
    assert.equal(copies(dir, text), 1, '同步与手动资料共享相同正文')
    const sync = async (expected) => {
      await click('立即同步 空间目录')
      await until(async () => expected.test(await result.innerText()), '未得到 ' + expected)
    }
    utimesSync(file, new Date(), new Date())
    await sync(/无变更/)
    renameSync(file, renamed)
    await sync(/1 份变更/)
    let prior = text
    for (const body of ['同步更新 MARS123', '同步更新 VENUS789', '同步更新 EARTH100']) {
      writeFileSync(renamed, body)
      await sync(/1 份变更/)
      await until(() => copies(dir, body) === 1, '新版未发布')
      if (prior !== text) await until(() => copies(dir, prior) === 0, '旧正文未回收')
      prior = body
    }
    writeFileSync(renamed, Buffer.from([255, 255, 255]))
    await sync(/提取失败/)
    assert.equal(copies(dir, prior), 1, '解析失败应保留上一版')
    writeFileSync(renamed, '修复 NEPTUNE103')
    await sync(/1 份变更/)
    await until(() => copies(dir, prior) === 0, '验证新版后应回收旧正文')
    prior = '修复 NEPTUNE103'
    renameSync(source, source + '断开')
    await sync(/挂载|不可用|不存在|失败/)
    assert.equal(copies(dir, prior), 1)
    renameSync(source + '断开', source)
    unlinkSync(renamed)
    await sync(/1 份变更/)
    await until(() => copies(dir, prior) === 0, '已确认上游删除仍保留正文')
    assert.equal(copies(dir, text), 1)
    assert.equal(readFileSync(join(source, '保留.txt'), 'utf8'), '始终保留')
    await click('知识库设置')
    await click('查看全部知识库设置')
    await click('查看存储空间')
    await click('查看存储位置与移动目录')
    const storage = page.locator('.k-storage')
    await storage
      .getByText(/可安全释放/)
      .first()
      .waitFor()
    await click('查看空间明细')
    for (const label of [
      '逻辑大小',
      '实际占用',
      '操作临时峰值',
      '全文索引',
      '语义索引',
      '空间目录',
      '组件与模型',
      '同库共享',
    ])
      assert.ok((await storage.innerText()).includes(label), label)
    const root = await storage.locator('[data-storage-scope="root"] code').innerText()
    const cache = await storage.locator('[data-storage-scope="cache"] code').innerText()
    const stage = join(cache, 'staging', 'sync')
    mkdirSync(stage, { recursive: true })
    foreign = join(stage, '用户文件.md')
    backup = join(root, '备份-旧版.sqlite')
    outside = join(fixture.cwd, '导出-保留.zip')
    for (const path of [foreign, backup, outside]) writeFileSync(path, '不属于插件')
    // The unplugged source must not hold the writer while waiting. Rollback
    // collection below must still release the first of three manual originals.
    await click('查看知识源')
    renameSync(source, source + '等待')
    await sync(/自动等待/)
    await click('查看全部资料')
    const upload = (body) => ({ name: '托管.txt', mimeType: 'text/plain', buffer: Buffer.from(body) })
    await click('添加资料')
    await page.getByLabel('选择本地文档').setInputFiles(upload('初始 IRIS001'))
    await click('查看已添加的资料')
    const reader = page.locator('.k-reader')
    await reader.getByText(/IRIS001/).waitFor()
    for (const next of ['修订 IRIS002', '修订 IRIS003']) {
      await click('管理资料有效性与收录')
      await page.getByRole('menuitem', { name: '更新托管原件' }).click()
      await page.getByLabel('选择新版原件').setInputFiles(upload(next))
      await click('验证并更新原件')
      await reader.getByText(new RegExp(next)).waitFor()
    }
    const originals = () => readLibraryFiles(dir, '.txt', 'utf8').sort()
    const retained = ['修订 IRIS002', '修订 IRIS003']
    await until(() => {
      if (originals().length !== 2) return false
      const bodies = readLibraryFiles(dir, '.md', 'utf8')
      return !bodies.includes('初始 IRIS001') && !bodies.includes('')
    }, '手动更新只保留一次回退，并清退提取前的空正文')
    assert.deepEqual(originals(), retained)
    for (const body of retained) assert.equal(copies(dir, body), 1, '当前版和回退版均应保留正文')
    renameSync(source + '等待', source)
    await click('管理资料有效性与收录')
    await page.getByRole('menuitem', { name: '恢复上一版' }).click()
    await reader.getByText(/IRIS002/).waitFor()
    await click('关闭详情')
    await click('打开「第一份」')
    await click('管理资料有效性与收录')
    await page.getByRole('menuitem', { name: '移除' }).click()
    await click('查看回收站')
    await click('永久删除「第一份」')
    await click('确认永久删除')
    await button('永久删除「第一份」').waitFor({ state: 'hidden' })
    await click('关闭窗口')
    await click('查看全部资料')
    await click('打开「第二份」')
    await page
      .locator('.k-reader')
      .getByText(/ATLAS-781/)
      .waitFor()
    await click('知识库设置')
    await click('移除知识库并撤销授权')
    await field('输入库名以确认移除').fill(name)
    await click('移除')
    await button('新建知识库').waitFor()
    await click('新建知识库')
    await field('新建知识库').fill('工作库')
    await click('创建')
    await click('知识库设置')
    await click('查看全部知识库设置')
    await click('查看存储空间')
    await click('查看存储位置与移动目录')
    await click('查看空间明细')
    await storage
      .getByText(/空间核对.*已移除/)
      .first()
      .waitFor()
    assert.match(await storage.innerText(), /回收站/)
    await click('清理无引用数据')
    await storage
      .getByText(/本次释放/)
      .first()
      .waitFor()
    assert.equal(copies(dir, text), 1)
  },
  async function restart({ click, button, page }) {
    await click('知识库')
    await button('查看回收站').waitFor({ timeout: 45000 })
    await click('查看回收站')
    await click('恢复「第二份」')
    await click('打开恢复的知识库')
    await click('查看全部资料')
    await click('打开「第二份」')
    await page
      .locator('.k-reader')
      .getByText(/ATLAS-781/)
      .waitFor()
    assert.equal(copies(dir, text), 1)
    assert.equal(copies(dir, '修订 IRIS002'), 1)
    assert.equal(copies(dir, '修订 IRIS003'), 0)
    for (const path of [foreign, backup, outside]) assert.equal(readFileSync(path, 'utf8'), '不属于插件')
  },
])
