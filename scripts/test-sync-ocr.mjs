// Standalone smoke test. No system document, persistent configuration or remote model.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { extract } from '../src/sync/files.ts'
import { ocrStatus, recognizePages } from '../src/sync/ocr.ts'
import { scannedPDF } from './sync-fixtures.mjs'

const browser = await chromium.launch()
try {
  const signal = new AbortController().signal
  const read = (bytes, ocr = false) => extract({ format: 'pdf' }, bytes, '.', signal, { ocr })
  const mixed = await scannedPDF(browser, true)
  const raster = await scannedPDF(browser)
  await assert.rejects(read(raster), /未提取到文字层/)
  await assert.rejects(read(Buffer.from('invalid')), /格式无效|文件损坏/)
  await assert.rejects(read(Buffer.alloc(0)), /文件为空/)
  const before = await read(mixed)
  assert.deepEqual(before.emptyPages, [2])
  assert.deepEqual(before.segments, [{ text: 'Existing text 628', location: '第 1 页' }])
  const status = await ocrStatus(signal)
  assert.equal(status.maxPages, 32)
  await assert.rejects(
    recognizePages(
      mixed,
      Array.from({ length: 33 }, (_, i) => i),
      signal,
    ),
    /超过/,
  )
  if (!status.available) {
    await assert.rejects(read(mixed, true), /无法使用/)
    console.log('OCR 引擎不可用，已验证文字层读取、扫描件诊断及可恢复提示')
  } else {
    const result = await read(mixed, true)
    assert.deepEqual(result.ocrPages, [2])
    assert.deepEqual(result.segments[0], before.segments[0])
    assert.equal(result.segments[1].location, '第 2 页')
    assert.match(result.segments[1].text, /Delivery/i)
    if (status.languages.includes('zh-Hans')) assert.match(result.segments[1].text, /观察|分钟/)
    assert.ok(!result.emptyPages)
    console.log(
      status.engine,
      '混合 PDF 第 1 页文字层原样保留，第 2 页英文及中文本地识别成功，空文件、损坏与过长诊断通过',
    )
  }
} finally {
  await browser.close()
}
