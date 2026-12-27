// All files are synthetic and constructed in the isolated DSH test environment.
import { join } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'

export async function pdfData(browser, long = false) {
  const page = await browser.newPage()
  try {
    const text = long
      ? [
          ...Array.from(
            { length: 120 },
            (_, i) => 'Chapter ' + (i + 1) + ' ' + 'A small ordinary paragraph. '.repeat(38),
          ),
          '雪松复核码为 LQ-731。',
        ]
      : ['交付手册 第一章', '每批观察 20 分钟。', '第三章 附录']
    await page.setContent(
      '<style>div{break-after:page;font:12px/1.5 monospace;max-width:600px}</style>' +
        text.map((s) => '<div>' + s + '</div>').join(''),
    )
    return await page.pdf()
  } finally {
    await page.close()
  }
}
export async function source(call, fixture, libraryId, name, contents) {
  const folder = join(fixture.cwd, randomUUID())
  mkdirSync(folder, { mode: 0o700 })
  for (const [file, data] of Object.entries(contents)) writeFileSync(join(folder, file), data)
  const invoke = (op, args) => call(op, { libraryId, requestId: randomUUID(), ...args })
  const { token } = await invoke('source.preview', {
    config: { name, location: folder, kind: 'local', keep: true },
  })
  const { id: sourceId } = await invoke('source.save', { token, confirmed: true })
  const { id } = await invoke('run.start', { sourceId })
  for (let j = 0; j < 400; j++) {
    const job = await invoke('run.get', { id })
    if (!['running', 'queued'].includes(job.status)) {
      assert.equal(job.status, 'success')
      const docs = (await invoke('browse.list', { sourceId, kind: 'doc' })).items
      assert.equal(docs.length, Object.keys(contents).length)
      assert(docs.every((d) => d.status === 'available'))
      return { sourceId, docs }
    }
    await wait(100)
  }
  throw new Error('Fixture sync timeout')
}
