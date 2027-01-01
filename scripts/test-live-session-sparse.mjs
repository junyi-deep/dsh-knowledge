// Sole seam is the real isolated DSH conversation, picker and model requests.
// Page 1 has evidence. Pages 2–5 intentionally have no text layer.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { runSession } from './dsh-ui-test.mjs'
function sparse() {
  const stream =
    'BT /TypeA 16 Tf 40 50 Td (SyntheticOrbit CHECK941. Fixture has only one page with text.) Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 5 /Kids [4 0 R 5 0 R 6 0 R 7 0 R 8 0 R] >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
    ...Array.from(
      { length: 5 },
      (_, i) =>
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 740 300] /Resources << /Font << /TypeA << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> ' +
        (i ? '' : '/Contents 3 0 R') +
        ' >>',
    ),
  ]
  let pdf = '%PDF-1.5\n'
  const offsets = objects.map((x, i) => {
    const at = pdf.length
    pdf += i + 1 + ' 0 obj\n' + x + '\nendobj\n'
    return String(at).padStart(10, '0') + ' 00000 n \n'
  })
  return Buffer.from(
    pdf +
      'xref\n0 9\n0000000000 65535 f \n' +
      offsets.join('') +
      'trailer\n<< /Root 1 0 R /Size 9 >>\nstartxref\n' +
      pdf.length +
      '\n%%EOF',
  )
}
const calls = []
await runSession(
  async function sparseEvidence({ page, click, until, shot }) {
    await click('配置当前会话的知识库')
    await page
      .getByLabel('添加文件到本会话')
      .setInputFiles({ name: '五页.pdf', mimeType: 'application/pdf', buffer: sparse() }, { timeout: 60000 })
    await click('查看当前会话的读取范围')
    await page.getByText(/其中 1 份仅部分可用/).waitFor()
    await page.keyboard.press('Escape')
    await page
      .locator('[data-composer-input=true]')
      .first()
      .fill('检索 SyntheticOrbit，复核本页和下一节的覆盖率')
    await click('Send message')
    const response = await until(() => calls.find((c) => c.results.length === 2), '未收到后续原文')
    for (const text of response.results) {
      assert.match(text, /CHECK941/)
      assert.match(text, /仅部分正文可用/)
      assert.match(text, /1\/5/)
      assert.match(text, /2、3、4、5/)
    }
    await page.getByText('已核对后续章节').first().waitFor()
    await shot('sparse-answer')
  },
  {
    generator: fileURLToPath(new URL('./fixtures/selected-model.mjs', import.meta.url)),
    observe(c) {
      calls.push(c)
    },
  },
)
