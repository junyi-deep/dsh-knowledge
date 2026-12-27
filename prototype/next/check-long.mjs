import { chromium } from 'playwright'
import assert from 'node:assert/strict'
const b = await chromium.launch()
try {
  const p = await b.newPage()
  p.setDefaultTimeout(15000)
  const url = new URL('./index.html', import.meta.url).href
  await p.setContent(
    '<style>div{break-after:page;font:12px/1.5 monospace;max-width:600px}</style>' +
      Array.from(
        { length: 120 },
        (_, i) =>
          '<div>part ' + (i + 1) + ' ' + 'Reference paragraph with ordinary text. '.repeat(28) + '</div>',
      ).join('') +
      '<div>Last sentence only. Release check code LQ731</div>',
  )
  const data = await p.pdf()
  await p.goto(url)
  const click = (name) => p.getByRole('button', { name, exact: true }).click()
  await click('添加文件并带到当前会话')
  await p
    .locator('.app:not([hidden]) input[type=file]')
    .setInputFiles({ name: 'Long-document.pdf', mimeType: 'application/pdf', buffer: data })
  await p.getByRole('textbox', { name: '提问' }).fill('LQ731')
  await click('查找答案并显示出处')
  await click('定位原文 Long-document.pdf 第 121 页')
  assert.match(await p.locator('main:visible .highlight').innerText(), /LQ731/)
  const n = (await p.locator('main:visible .passage p').allTextContents()).join('').length
  assert(n > 120000)
  console.log('PDF browser extraction', n, 'characters, session answer and citation found page 121')
} finally {
  await b.close()
}
