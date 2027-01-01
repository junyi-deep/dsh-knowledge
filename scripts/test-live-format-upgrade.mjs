// node scripts/test-live-format-upgrade.mjs
// Build the ordinary plugin twice in a disposable tree with just one extra
// parser module. All assertions use DSH's main session and visible panel.
import { mkdtempSync, writeFileSync, readFileSync, cpSync, rmSync, symlinkSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { runSession } from './dsh-ui-test.mjs'
import assert from 'node:assert/strict'

mkdirSync('.cache', { recursive: true })
const cwd = mkdtempSync(resolve('.cache/parser-build-'))
const manifest = JSON.parse(readFileSync('package.json', 'utf-8'))
const pack = (version) => {
  // Make the package versions distinct so DSH installs both builds.
  writeFileSync(
    join(cwd, 'package.json'),
    JSON.stringify({ ...manifest, version: manifest.version + '-parser.' + version }),
  )
  writeFileSync(
    join(cwd, 'src/sync/parsers/probe.parser.ts'),
    `
    export default [{label:'实验文档',extensions:['dshexample'],version:${version},kind:'isolated',
      parse(bytes) {
        const text=bytes.toString('utf8')
        if (!text.startsWith('FORMAT:')) throw new Error()
        return {text,segments:[{location:'第 ${version} 节',text}]}
      }}]
  `,
  )
  for (const script of ['build-plugin', 'build-dsh'])
    execFileSync(process.execPath, ['scripts/' + script + '.mjs'], { cwd })
  return join(
    cwd,
    execFileSync('npm', ['pack', '--silent', '--ignore-scripts'], { cwd, encoding: 'utf8' }).trim(),
  )
}
try {
  for (const name of ['src', 'scripts', ...manifest.files.filter((file) => file !== 'lib')])
    cpSync(name, join(cwd, name), { recursive: true })
  symlinkSync(resolve('node_modules'), join(cwd, 'node_modules'), 'dir')
  const prepared = process.argv[2] === '--installed'
  const first = pack(1)
  if (!prepared) process.argv[2] = first
  const next = pack(2)
  const filename = '测试.dshexample'
  await runSession(
    [
      async function add({ page, field, button, click }) {
        await click('知识库')
        await button('新建知识库').waitFor({ timeout: 30000 })
        await click('新建知识库')
        await field('新建知识库').fill('解析升级')
        await click('创建')
        await click('添加资料')
        const input = page.locator('input[aria-label="选择本地文档"]')
        assert((await input.getAttribute('accept')).includes('.dshexample'))
        await input.setInputFiles({
          name: filename,
          mimeType: 'application/octet-stream',
          buffer: Buffer.from('FORMAT:紫檀试件'),
        })
        await click('查看已添加的资料')
        await page.locator('.k-parts').getByText('第 1 节').waitFor()
        assert.equal(await button('使用系统默认应用打开原件').count(), 0)
      },
      async function updated({ page, field, button, click }) {
        await click('知识库')
        await button('知识搜索 · ⌘ K / Ctrl K').waitFor({ timeout: 30000 })
        await click('知识搜索 · ⌘ K / Ctrl K')
        await field('搜索知识').fill('紫檀试件')
        await click('提交知识搜索')
        const result = page.locator('.k-hits .k-result').filter({ hasText: filename }).first()
        assert.match(await result.innerText(), /第 2 节/)
        await result.click()
        await page.locator('.k-parts').getByText('第 2 节').waitFor()
      },
    ],
    {
      beforeStart(fixture, index) {
        if (index || prepared)
          fixture.run(['plugin', '--profile', 'web', 'add', index ? next : first], { timeout: 240000 })
      },
    },
  )
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
