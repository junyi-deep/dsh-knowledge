// Exercise only an isolated main DSH conversation and its real panel. The
// original volume is disposable. Faults and observations use visible paths.
import { runSession } from './dsh-ui-test.mjs'
import assert from 'node:assert/strict'
import {
  lstatSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  mkdirSync,
  existsSync,
  renameSync,
  realpathSync,
} from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

let legacy, home, target, foreign
await runSession([
  async function relocation({ fixture, click, button, field, page, until, crash }) {
    await click('知识库')
    await button('新建知识库').waitFor({ timeout: 60000 })
    await click('新建知识库')
    await field('新建知识库').fill('迁移保护')
    await click('创建')
    await click('添加资料')
    await click('粘贴文字作为原始资料')
    await field('标题').fill('迁移依据')
    await field('正文').fill('回退验证 NORTHERN201')
    await click('保存到原始资料')
    await page
      .locator('.k-reader')
      .getByText(/NORTHERN201/)
      .waitFor()
    await click('知识库设置')
    await click('查看全部知识库设置')
    await click('查看存储空间')
    await click('查看存储位置与移动目录')
    const root = page.locator('[data-storage-scope="root"] code')
    home = await root.innerText()
    const lib = await page.locator('[data-storage-scope="library"] code').innerText()
    foreign = join(lib, 'excerpts', '我的文档.md')
    writeFileSync(foreign, '不要迁移')
    const backup = join(home, 'backups', randomUUID())
    mkdirSync(backup, { recursive: true })
    legacy = join(backup, 'manifest.json')
    writeFileSync(legacy, '原有备份')
    const parent = join(realpathSync(fixture.cwd), '目标盘')
    mkdirSync(parent)
    target = join(parent, '新目录')
    const preview = async () => {
      await field('目标目录').fill(target)
      await click('预览迁移')
      await button('确认迁移').waitFor()
    }
    await click('更改全局数据目录')
    await preview()
    renameSync(parent, parent + '离线')
    await click('确认迁移')
    await page.locator('.k-move [role="alert"]').waitFor()
    assert.equal(await root.innerText(), home)
    renameSync(parent + '离线', parent)
    await preview()
    // Kill only the disposable child immediately after the pointer switch.
    // The destination then becomes unavailable until the next restart.
    // macOS batches fs.watch notifications. Poll the atomically replaced
    // config's inode so the fault lands before the migration has finished.
    const active = join(home, 'storage.json')
    const before = lstatSync(active).ino
    const switched = new Promise((resolve, reject) => {
      const deadline = Date.now() + 30000
      const check = () => {
        if (lstatSync(active).ino !== before) return crash().then(resolve, reject)
        if (Date.now() > deadline) return reject(Error('未发生目录切换'))
        setImmediate(check)
      }
      check()
    })
    await Promise.all([click('确认迁移').catch(() => {}), switched])
    assert(existsSync(join(home, 'migration.json')), '错过迁移中断窗口')
    renameSync(target, target + '断开')
  },
  async function afterInterruption({ click, button, page }) {
    await click('知识库')
    await button('查看全部资料').waitFor({timeout:90000})
    await click('查看全部资料')
    await button('打开「迁移依据」').waitFor({ timeout: 60000 })
    await click('打开「迁移依据」')
    await page
      .locator('.k-reader')
      .getByText(/NORTHERN201/)
      .waitFor()
    await click('知识库设置')
    await click('查看全部知识库设置')
    await click('查看存储空间')
    await click('查看存储位置与移动目录')
    assert.equal(await page.locator('[data-storage-scope="root"] code').innerText(), home)
    renameSync(target + '断开', target)
  },
  async function resumed({ click, button, page, until, field }) {
    await click('知识库')
    await button('知识库设置').waitFor({ timeout: 60000 })
    await click('知识库设置')
    await click('查看全部知识库设置')
    await click('查看存储空间')
    await click('查看存储位置与移动目录')
    const root = page.locator('[data-storage-scope="root"] code')
    assert.equal(await root.innerText(), home)
    assert(!existsSync(join(home, 'migration.json')))
    await click('更改全局数据目录')
    await field('目标目录').fill(target)
    await click('预览迁移')
    await click('确认迁移')
    await until(async () => (await root.innerText()) === target, '切换目录未完成')
    assert.equal(readFileSync(legacy, 'utf8'), '原有备份')
    assert.equal(readFileSync(foreign, 'utf8'), '不要迁移')
    assert(!existsSync(join(home, 'migration.json')))
    assert(!readdirSync(target).some((n) => n.startsWith('.dsh-move-')))
  },
  async function verifyRestart({ click, button, page }) {
    await click('知识库')
    await button('查看全部资料').waitFor({timeout:90000})
    await click('查看全部资料')
    await button('打开「迁移依据」').waitFor({ timeout: 60000 })
    await click('打开「迁移依据」')
    await page
      .locator('.k-reader')
      .getByText(/NORTHERN201/)
      .waitFor()
    await click('知识库设置')
    await click('查看全部知识库设置')
    await click('查看存储空间')
    await click('查看存储位置与移动目录')
    assert.equal(await page.locator('[data-storage-scope="root"] code').innerText(), target)
    assert.equal(readFileSync(legacy, 'utf8'), '原有备份')
    assert.equal(readFileSync(foreign, 'utf8'), '不要迁移')
  },
])
