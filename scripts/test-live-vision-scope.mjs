// Only the packaged DSH main session, a local directory and synthetic model receipts.
import { runSession } from './dsh-ui-test.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { receipts, installProvider, image } from './vision-fixture.mjs'

let dir
await runSession(
  [
    async function restrict({ page, fixture, click, button, field }) {
      await click('知识库')
      await button('新建知识库').waitFor({ timeout: 120000 })
      await click('新建知识库')
      await field('新建知识库').fill('图片授权')
      await click('创建')
      dir = join(fixture.cwd, '图册')
      mkdirSync(dir)
      writeFileSync(join(dir, '说明.txt'), 'SyntheticOrbit')
      await click('查看知识源')
      await click('新增知识源')
      await field('来源名称').fill('图册')
      await field('目录或文件绝对路径').fill(dir)
      await click('检查来源范围与可读资料')
      await click('保存来源并立即同步')
      await page.locator('.sync-result').filter({ hasText: '1 份变更' }).waitFor()
      await click('查看知识源详情 图册')
      await click('查看提取质量、处理图片和补建图谱')
      const ocr = page.getByRole('checkbox', { name: /在本机自动识别/ })
      assert(await ocr.isChecked())
      await click('图片解析范围')
      await page.getByRole('menuitem', { name: '图片和扫描页', exact: true }).click()
      await page.getByText('正在读取模型…').waitFor({ state: 'hidden' })
      await click('选择 DSH 视觉模型')
      await page.getByRole('menuitem', { name: /Diagram.*diagram/ }).click()
      await page.getByRole('checkbox', { name: /自动解析新增和更新/ }).check()
      await page.getByRole('checkbox', { name: /授权当前来源/ }).check()
      await click('应用此来源的识别与图片设置')
      await page
        .locator('.k-proc-policy summary')
        .filter({ hasText: /自动解析.*diagram/ })
        .waitFor()
      await ocr.uncheck()
      await page
        .locator('.k-proc-policy summary')
        .filter({ hasText: /按需识别.*手动解析/ })
        .waitFor()
      await ocr.check()
      await page
        .locator('.k-proc-policy summary')
        .filter({ hasText: /自动识别.*手动解析/ })
        .waitFor()
      await page.getByRole('checkbox', { name: /自动解析新增和更新/ }).check()
      await page.getByRole('checkbox', { name: /授权当前来源/ }).check()
      await click('应用此来源的识别与图片设置')
      await page
        .locator('.k-proc-policy summary')
        .filter({ hasText: /自动解析.*diagram/ })
        .waitFor()
      await click('返回上一级')
      await page.getByLabel('此来源本机识别').selectOption('')
      await page.getByText('正在保存…', { exact: true }).waitFor({ state: 'hidden' })
      await click('返回上一级')
      await click('知识库设置')
      await page.getByText('来源偏好', { exact: true }).click()
      await page.getByLabel('本库本机识别').selectOption('off')
      await page.getByText('正在保存…', { exact: true }).waitFor({ state: 'hidden' })
    },
    async function verifyScope({ page, button, click }) {
      writeFileSync(join(dir, '海报.png'), image('海报.png', 'blue').buffer)
      await click('知识库')
      await button('查看知识源').waitFor({ timeout: 120000 })
      await click('查看知识源')
      await click('立即同步 图册')
      await click('查看知识源详情 图册')
      await click('查看提取质量、处理图片和补建图谱')
      await page
        .locator('.k-proc-policy summary')
        .filter({ hasText: /按需识别.*手动解析/ })
        .waitFor()
      await page.getByText('图片待识别 1').waitFor()
      assert.deepEqual(receipts(), [])
    },
  ],
  { beforeStart: installProvider },
)
