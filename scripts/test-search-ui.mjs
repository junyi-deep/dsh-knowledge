import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const { outputFiles } = await build({
  stdin: {
    loader: 'tsx',
    resolveDir: process.cwd(),
    contents: `
import {createRoot} from 'react-dom/client'
import {useState} from 'react'
import {Lookup} from './src/client/Lookup'
import {Original} from './src/client/Original'
import {Processing} from './src/client/Processing'
const call=(op,i)=>window.api(op,i)
Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>window.copied=text}})
const root=createRoot(document.getElementById('mount'))
function App(){
  const [state,keep]=useState({query:''})
  const [hit,open]=useState()
  const props={lib:{name:'开发文档',codeCount:1},epoch:1,call,notify:message=>window.message=message}
  if(hit) return <div className="k-reading scroll" style={{overflow:'auto',width:'100%'}}><Original {...props} target={hit} data={{...hit,selectedRevision:hit.revision,status:'available',text:window.file}}/></div>
  return <Lookup {...props} state={state} keep={keep} open={open} focusKey={1}/>
}
window.policy=()=>root.render(<Processing sourceId="test" call={call}/>)
root.render(<App/>)
`,
  },
  bundle: true,
  write: false,
  jsx: 'automatic',
  platform: 'browser',
  define: { 'process.env.NODE_ENV': '"production"' },
})

const excerpt = [
  'export function parseOrder(id: number) {',
  '  // Keep the original customer reference.',
  '  const label = "<img src=x onerror=alert(1)>"',
  '  if (!id) return null',
  '  const order = orders.get(id)',
  '  const price = 120',
  '  order.refresh()',
  '  return [order.refresh(), label, price]',
  '}',
].join('\n')
const lines = Array(200).fill('// orders')
lines.splice(9, 9, ...excerpt.split('\n'))
lines[180] = 'const result = order.refresh()'
const browser = await chromium.launch({
  channel: process.env.PLAYWRIGHT_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined),
})
const page = await browser.newPage({ viewport: { width: 610, height: 700 } })
try {
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', (e) => {
    errors.push(e)
    console.error(e.message)
  })
  let searches = 0
  const config = { ocr: true, vision: 'missing', autoVision: true, provider: 'test', model: 'v', daily: 21 }
  const status = { config, version: 1, paused: 15, failed: 0, active: 0, usage: 21, items: [], total: 0 }
  await page.exposeFunction('api', async (op, args) => {
    switch (op) {
      case 'search':
        searches++
        if (searches === 1) throw Error('暂时不可用')
        return {
          items: [
            {
              id: 'c',
              name: 'order.ts',
              revision: '1',
              excerpt,
              source: '商城服务',
              locator: '第 10–18 行',
              code: {
                language: 'TypeScript',
                path: 'src/order.ts',
                symbol: 'parseOrder',
                start: 10,
                end: 18,
              },
            },
            { id: 'd', name: '订单接口', excerpt: '调用 order.refresh() 后更新价格。', locator: '第 1 页' },
          ],
        }
      case 'code.relations':
        return { nodes: [] }
      case 'media.status':
        return status
      case 'media.models':
        return { items: [{ ...config, label: 'Test' }] }
      case 'source.ocrStatus':
        return { message: '可用' }
      case 'media.save':
        assert.equal(args.allowImages, true)
        status.config = args.config
        status.version++
        return {}
      default:
        throw Error(op)
    }
  })
  await page.setContent(
    '<body style="margin:0"><div class="dsk-root" style="height:100vh"><div id="mount" class="k-app"></div></div></body>',
  )
  await page.addStyleTag({ path: '.cache/knowledge.css' })
  await page.evaluate((text) => (window.file = text), lines.join('\n'))
  await page.addScriptTag({ content: outputFiles[0].text })
  const btn = (name) => page.getByRole('button', { name, exact: true })
  const search = page.getByLabel('搜索知识')
  await search.fill('order.refresh()')
  await search.press('Enter')
  await btn('重试当前搜索').click()
  await page.locator('.k-snippet').waitFor()
  assert.equal(await page.locator('.k-snippet-line').count(), 6)
  assert.equal(await page.locator('.k-snippet-line').first().getAttribute('data-line'), '13')
  assert.equal(
    (await page.locator('.k-snippet mark').allTextContents()).join(''),
    'order.refresh()'.repeat(2),
  )
  assert.equal(await page.locator('.k-hit-body mark').count(), 1)
  await btn('筛选当前结果 · 源码').click()
  assert.equal(await page.locator('.k-result').count(), 1)
  await btn('筛选当前结果 · 全部').click()
  await btn('展开完整代码片段').click()
  assert.equal(await page.locator('.k-snippet').textContent(), excerpt)
  assert.equal(await page.locator('.k-snippet img').count(), 0)
  const colors = await page
    .locator('.k-snippet')
    .evaluate((el) =>
      ['keyword', 'string', 'number'].map((k) => getComputedStyle(el.querySelector('.hljs-' + k)).color),
    )
  assert.equal(new Set(colors).size, 3)
  await btn('复制完整代码片段').click()
  assert.equal(await page.evaluate(() => window.copied), excerpt)
  assert.equal(searches, 2)
  if (process.env.KB_SCREENSHOT) await page.screenshot({ path: '.cache/search-ui.png' })
  await page.setViewportSize({ width: 355, height: 690 })
  assert(await page.locator('.k-hits').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await page.locator('.k-result').first().click()
  const find = page.getByLabel('在源码中查找')
  assert.equal(await find.inputValue(), 'order.refresh()')
  for (const n of [16, 17, 181, 16]) {
    await find.press('Enter')
    await page.locator('.is-match[data-line="' + n + '"]').waitFor()
  }
  await find.press('Shift+Enter')
  await page.locator('.is-match[data-line="181"]').waitFor()
  assert(await find.evaluate((el) => el.getBoundingClientRect().top >= 0))
  await btn('切换源码自动换行').click()
  await page.locator('.k-wrapped [data-line="182"]').click()
  await page.locator('.k-wrapped [data-line="180"]').click({ modifiers: ['Shift'] })
  await btn('复制源码第 180–182 行').click()
  assert.equal(await page.evaluate(() => window.copied), lines.slice(179, 182).join('\n'))
  await btn('复制源码相对路径与定位行号').click()
  assert.equal(await page.evaluate(() => window.copied), 'src/order.ts#L180-L182')
  await find.press('Escape')
  assert.equal(await find.inputValue(), '')
  await page.evaluate(() => window.policy())
  const unlimited = page.getByLabel('不限制每日图片调用次数')
  await unlimited.check()
  await page.getByText(/只修改额度会保留进度/).waitFor()
  await unlimited.uncheck()
  assert.equal(await page.getByLabel('每日图片调用上限').inputValue(), '21')
  await unlimited.check()
  await page.getByLabel(/授权当前来源/).check()
  await btn('应用此来源的识别与图片设置').click()
  await page.locator('summary').filter({ hasText: '不限次数' }).waitFor()
  assert.equal(status.config.daily, null)
  assert.deepEqual(errors, [])
  console.log(
    'Search preview, literal matches, filters, navigation, Shift selection, clipboard and quota UI passed.',
  )
} finally {
  await browser.close()
}
