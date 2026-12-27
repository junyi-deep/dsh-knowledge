// The raster page has no text layer. Optional first page has embedded text.
// All pixels come from a disposable browser canvas, with no network requests.
export async function scannedPDF(browser, mixed = false) {
  const page = await browser.newPage()
  const data = await page.evaluate(() => {
    const c = document.createElement('canvas')
    c.width = 1400
    c.height = 700
    const ctx = c.getContext('2d')
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, c.width, c.height)
    ctx.fillStyle = 'black'
    ctx.font = '63px Arial'
    ctx.fillText('Delivery policy 2026', 120, 150)
    ctx.fillText('每批观察时间至少 20 分钟', 120, 270)
    ctx.fillText('Access code LQ-731', 120, 350)
    return c.toDataURL('image/jpeg', 0.99)
  })
  await page.close()
  const img = Buffer.from(data.split(',')[1], 'base64').toString('binary')
  const content = 'q 700 0 0 350 0 0 cm /Im1 Do Q'
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 700 350] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /XObject /Subtype /Image /Width 1400 /Height 700 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' +
      img.length +
      ' >>\nstream\n' +
      img +
      '\nendstream',
    '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream',
  ]
  if (mixed) {
    objs[1] = '<< /Type /Pages /Kids [6 0 R 3 0 R] /Count 2 >>'
    const text = 'BT /F1 16 Tf 40 50 Td (Existing text 628) Tj ET'
    objs.push(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 700 350] /Resources << /Font << /F1 7 0 R >> >> /Contents 8 0 R >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      '<< /Length ' + text.length + ' >>\nstream\n' + text + '\nendstream',
    )
  }
  let pdf = '%PDF-1.5\n'
  const idx = objs.map((s, i) => {
    const j = pdf.length
    pdf += i + 1 + ' 0 obj\n' + s + '\nendobj\n'
    return j
  })
  const xref = pdf.length
  pdf +=
    'xref\n0 ' +
    (objs.length + 1) +
    '\n0000000000 65535 f \n' +
    idx.map((j) => String(j).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<< /Size ' +
    (objs.length + 1) +
    ' /Root 1 0 R >>\nstartxref\n' +
    xref +
    '\n%%EOF\n'
  return Buffer.from(pdf, 'binary')
}
