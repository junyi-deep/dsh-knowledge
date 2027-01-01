// Public seam only: isolated DSH main conversation, real storage page and
// final files under its displayed path. Simulate an unavailable body folder
// after the original has been published but before the receipt can commit.
import { runSession } from './dsh-ui-test.mjs'
import { mkdirSync, writeFileSync, readdirSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const file = { name: '中断.txt', mimeType: 'text/plain', buffer: Buffer.from('STAGING 4011') }
let home
const copies = () =>
  readdirSync(home, { recursive: true }).filter(
    (name) => name.endsWith('.txt') && readFileSync(join(home, name)).equals(file.buffer),
  )
await runSession([
  async function unavailableVolume({ page, field, button, click }) {
    await click('知识库')
    await button('新建知识库').waitFor({ timeout: 120000 })
    await click('新建知识库')
    await field('新建知识库').fill('接收回退')
    await click('创建')
    await click('知识库设置')
    await click('查看全部知识库设置')
    await click('查看存储空间')
    await click('查看存储位置与移动目录')
    home = await page.locator('[data-storage-scope="library"] code').innerText()
    mkdirSync(home, { recursive: true })
    writeFileSync(join(home, 'excerpts'), '外部文件，禁止覆盖', { flag: 'wx' })
    await click('查看全部资料')
    await click('添加资料')
    await page.getByLabel('选择本地文档').setInputFiles(file)
    await page.getByRole('alert').filter({ hasText: '中断.txt' }).waitFor()
  },
  async function verifyRelease({ page, button, click, until }) {
    await click('知识库')
    await button('添加资料').waitFor({ timeout: 120000 })
    await until(() => copies().length === 0, '重启后未清退未提交的托管原件')
    assert.equal(readFileSync(join(home, 'excerpts'), 'utf8'), '外部文件，禁止覆盖')
    unlinkSync(join(home, 'excerpts'))
    await click('添加资料')
    await page.getByLabel('尚未接收的文件').getByText('中断.txt').waitFor()
    await page.getByLabel('选择本地文档').setInputFiles(file)
    await click('查看已添加的资料')
    await page
      .locator('.k-reader')
      .getByText(/STAGING 4011/)
      .waitFor()
    assert.equal(copies().length, 1)
  },
])
