// Public seam: isolated DSH main conversation and its knowledge panel. Synthetic
// DOC/DOCX samples include tracked deletions, comments and a table. No Office.
import { runSession } from './dsh-ui-test.mjs'
import { join } from 'node:path'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import assert from 'node:assert/strict'

const fixture = JSON.parse(readFileSync(new URL('./fixtures/word.json', import.meta.url), 'utf8'))
const sample = (key) => Buffer.from(fixture[key], 'base64')
const upload = (name, buffer) => ({ name, buffer, mimeType: 'application/octet-stream' })
await runSession([
  async function word({ click, button, page, field }) {
    await click('知识库')
    await button('新建知识库').waitFor({ timeout: 120000 })
    await click('新建知识库')
    await field('新建知识库').fill('Word 文档')
    await click('创建')
    await click('添加资料')
    await page
      .getByLabel('选择本地文档')
      .setInputFiles([
        upload('手册.DOCX', sample('docx')),
        upload('旧文件.doc', gunzipSync(sample('doc'))),
        upload('损坏.doc', Buffer.from('Other content')),
        upload('异常.docx', sample('dtd')),
        upload('空白.docx', sample('empty')),
        upload('截断.docx', sample('docx').subarray(0, 100)),
        upload(
          '受保护.docx',
          Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.from('EncryptedPackage', 'utf16le')]),
        ),
      ])
    await page.getByText('新增 7 份 · 已有 0 份 · 可提问 2 份').waitFor({ timeout: 60000 })
    const errors = page.getByRole('dialog').getByRole('alert')
    await errors.getByText(/损坏.doc.*Word 或 WPS.*另存为 .docx/).waitFor()
    await errors.getByText(/受保护.docx.*加密/).waitFor()
    await errors.getByText(/异常.docx.*XML/).waitFor()
    await errors.getByText(/截断.docx.*结构损坏/).waitFor()
    await errors.getByText(/空白.docx.*未找到可读正文/).waitFor()
    await click('查看已添加的资料')
    await page.getByRole('heading', { name: '手册.DOCX', exact: true }).waitFor()
    const body = page.locator('pre.k-original:visible')
    await body.filter({ hasText: '交付手册' }).waitFor()
    assert.equal((await body.innerText()).trim(), '交付手册 & 记录')
    await click('下一段原文')
    await body.filter({ hasText: 'CELL210' }).waitFor()
    assert.equal((await body.innerText()).trim(), '合成表格 CELL210')
    await click('关闭详情')
  },
  async function reopened({ click, button, field, page, fixture }) {
    await click('知识库')
    await button('查看全部资料').waitFor({ timeout: 120000 })
    await click('查看全部资料')
    await click('打开「旧文件.doc」')
    await page.locator('pre.k-original:visible').filter({ hasText: '交付手册 A-710' }).waitFor()
    await click('下一段原文')
    await page.locator('pre.k-original:visible').filter({ hasText: '第二段四月复核 BRANCH924' }).waitFor()
    await click('关闭详情')
    await click('知识搜索 · ⌘ K / Ctrl K')
    await field('搜索知识').fill('CELL210')
    await click('提交知识搜索')
    const hit = page.locator('.k-main .k-hits .k-result').filter({ hasText: '手册.DOCX' }).first()
    assert.match(await hit.innerText(), /第 2 段/)

    const folder = join(fixture.cwd, '同步 资料')
    mkdirSync(folder)
    const doc = gunzipSync(sample('doc'))
    writeFileSync(join(folder, '第一份.doc'), doc)
    writeFileSync(join(folder, '第二份.docx'), sample('docx'))
    writeFileSync(join(folder, '扩展名有误.doc'), sample('docx'))
    await click('查看知识源')
    await click('新增知识源')
    await field('来源名称').fill('旧版资料')
    await field('目录或文件绝对路径').fill(folder)
    await click('检查来源范围与可读资料')
    await page.locator('.sync-preview').waitFor()
    await click('保存来源并立即同步')
    await page
      .locator('tbody tr')
      .filter({ hasText: '旧版资料' })
      .locator('.sync-result')
      .filter({ hasText: '3 份变更' })
      .waitFor({ timeout: 60000 })
    await click('查看全部资料')
    for (const [term, name] of [
      ['CELL210', '扩展名有误.doc'],
      ['CELL210', '第二份.docx'],
      ['BRANCH924', '第一份.doc'],
    ]) {
      await click('打开「' + name + '」')
      await page.locator('pre.k-original:visible').filter({ hasText: '交付手册' }).waitFor()
      await click('下一段原文')
      await page.locator('pre.k-original:visible').filter({ hasText: term }).waitFor()
      await click('关闭详情')
    }
    // Identical excerpts collapse into a single hit with three source links.
    await click('知识搜索 · ⌘ K / Ctrl K')
    await field('搜索知识').fill('CELL210')
    await click('提交知识搜索')
    await page.getByText('3 个出处', { exact: true }).waitFor()
    assert.deepEqual(readFileSync(join(folder, '第一份.doc')), doc)
  },
])
