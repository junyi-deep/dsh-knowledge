import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { pdfData, source } from './scoped-fixture.mjs'

export async function documents({ call, boot, stop, fixture, browser, observed, until, getPage }) {
  await boot(true)
  const page = getPage()
  const sessionId = await until(
    async () => (await call('session.list')).items[0]?.id,
    'Waiting for active session',
  )
  assert.equal((await call('library.list')).items.length, 0)
  writeFileSync(
    join(fixture.cwd, 'synthetic.json'),
    JSON.stringify({ sessionId, own: {}, other: { libraryId: randomUUID(), pageId: randomUUID() } }),
  )
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const click = (name) => button(name).click()
  const shortcut = '为当前会话添加资料'
  const composer = page.locator('[data-composer-input=true]').first()
  const prompt = '每批观察多久？'
  const tip = page.locator('.k-scope-chip').first()
  const normalized = (s) => s.replace(/\s/g, '')
  const send = async (q, allow = true) => {
    const at = observed.length
    if (q) await composer.fill(q)
    await click('Send message')
    await until(
      () => observed.slice(at).some((e) => e.input.kind === 'agent' && e.block.type === 'text'),
      'Waiting for DSH tool result',
      30000,
    )
    const turns = observed.slice(at).filter((e) => e.input.kind === 'agent')
    assert.equal(turns[0].input.prompt, q || prompt)
    assert.equal(turns[0].input.tools.includes('knowledge_search'), allow)
    if (allow) assert.equal(turns[0].block.name, 'knowledge_search')
    const text = turns.at(-1).block.text
    await page.getByText('Synthetic result', { exact: false }).last().waitFor()
    return normalized(text)
  }
  const pdf = await pdfData(browser)
  await composer.fill(prompt)
  await click(shortcut)
  const picker = page.waitForEvent('filechooser')
  await click('添加文件并在本次会话使用')
  await (await picker).setFiles({ name: '交付手册.pdf', mimeType: 'application/pdf', buffer: pdf })
  await page.getByText('只读这一份原文').waitFor()
  await page.getByText('检索命中片段会交给当前会话模型。无需发布知识主题。').waitFor()
  assert.equal((await call('library.list')).items.length, 0)
  await click('加入本库并在此会话使用')
  await tip.getByText('仅这份 · 可提问').waitFor()
  const { id: libraryId } = (await call('library.list')).items[0]
  const grant = () => call('grant.get', { libraryId, sessionId })
  const info = await call('library.info', { libraryId })
  assert.equal(info.docs, 1)
  assert.equal(info.pages, 0)
  assert.equal(info.model, 0)
  assert.equal((await grant()).access, 'off')
  assert.equal((await grant()).raw.docIds.length, 1)
  assert.equal(await composer.evaluate((e) => e.value ?? e.innerText), prompt)
  const answer = await send()
  assert.match(answer, /20分钟/)
  // The isolation probe deliberately performs a forbidden cross-library
  // search right after the first successful one. Both outcomes must be visible.
  await until(
    async () => (await call('grant.session', { sessionId })).lastSearch?.state === 'failed',
    'Waiting for the deliberate cross-library denial',
  )
  await page.locator('.k-scope-history').filter({ hasText: '上次检索失败' }).waitFor()
  assert.match(await send(prompt), /20分钟/)
  const status = await call('grant.session', { sessionId })
  assert(status.tools.includes('knowledge_search'))
  assert.equal(status.lastSearch.state, 'success')
  assert(status.lastSearch.hits > 0)
  await page.locator('.k-scope-history').filter({ hasText: '上次检索命中' }).waitFor()
  assert.equal(await page.getByRole('button', { name: '管理当前会话的知识库权限' }).count(), 0)
  assert.equal(await page.getByRole('button', { name: shortcut }).count(), 1)
  assert.match(answer, /第2页/)
  await click('查看出处「交付手册.pdf」第 2 页')
  await page.locator('.k-scope-quote mark').waitFor()
  assert.match(normalized(await page.locator('.k-scope-quote mark').innerText()), /每批观察20分钟/)
  await click('关闭窗口')
  await click('撤销本会话对「个人资料」的原文读取权')
  await tip.waitFor({ state: 'detached' })
  assert.equal((await grant()).raw, undefined)
  console.log(
    '01 · Empty DSH session, preserved draft, file chooser, PDF ingestion, exact p.2 citation and revocation passed',
  )
  const second = (await call('library.create', { name: '甲库' })).id
  const team = await source(call, fixture, second, '团队资料', {
    '手册.pdf': pdf,
    '长文档.pdf': await pdfData(browser, true),
  })
  await source(call, fixture, second, '内部资料', { '值班表.txt': 'WEEKEND-934' })
  const chooseDoc = async () => {
    await click(shortcut)
    await click('切换目标知识库')
    await click('甲库')
    await click('从库中选取')
    await click('手册.pdf')
    await page.getByText('只读这一份原文').waitFor()
  }
  await chooseDoc()
  await click('关闭窗口')
  const current = () => call('grant.get', { libraryId: second, sessionId })
  assert.equal((await current()).version, 0)
  await chooseDoc()
  await click('用这份提问')
  await tip.getByText('仅这份 · 可提问').waitFor()
  assert.deepEqual((await current()).raw.docIds, [team.docs.find((x) => x.title === '手册.pdf').id])
  assert.match(await send(prompt), /20分钟/)
  assert.doesNotMatch(await send('雪松复核码'), /长文档|LQ-731/)
  console.log(
    '24 · Cancel did not grant. Confirmed single-document access excluded another PDF in the same source.',
  )
  await click(shortcut)
  await click('按知识源授权原文')
  await click('团队资料')
  await page.getByText('当前包含 2 份可用资料').waitFor()
  await click('用这份提问')
  await tip.getByText('团队资料（含后续新增）').waitFor()
  assert.deepEqual((await current()).raw.sourceIds, [team.sourceId])
  assert.match(await send('雪松复核码'), /LQ-731/)
  await click('查看出处「长文档.pdf」第 121 页')
  assert.match(await page.locator('.k-scope-quote mark').innerText(), /LQ-731/)
  await click('关闭窗口')
  assert.doesNotMatch(await send('WEEKEND-934'), /值班表|WEEKEND-934/)
  await click('撤销本会话对「甲库」的原文读取权')
  await tip.waitFor({ state: 'detached' })
  assert.doesNotMatch(await send('雪松复核码', false), /LQ-731|长文档/)
  assert.equal((await current()).raw, undefined)
  console.log('25 · Granted source only, 121-page PDF, forbidden source and immediate revocation passed')
  // Reproduce the misleading "no readable material" label on a library with
  // synced originals but no pages. Never opt into originals just to clear it.
  await call('grant.set', {
    libraryId: second,
    sessionId,
    access: 'read',
    expectedRevision: (await current()).version,
  })
  await tip.getByText('尚无已发布知识主题').waitFor()
  const selectRaw = button('选择「甲库」的原文或知识源，无需发布')
  await selectRaw.hover()
  await page.getByRole('tooltip').filter({ hasText: '选择「甲库」的原文或知识源' }).waitFor()
  await selectRaw.click()
  await page.getByText(/本库有 3 份可用原文、0 篇可读知识主题/).waitFor()
  await page.getByText(/当前会话只读已发布的知识主题/).waitFor()
  await page.locator('.k-scope-diagnostics summary').click()
  await page.getByText(/knowledge_search · knowledge_read/).waitFor()
  assert.equal((await current()).raw, undefined)
  await click('按知识源授权原文')
  await click('团队资料')
  await click('用这份提问')
  await tip.getByText('团队资料（含后续新增）').waitFor()
  assert.equal((await current()).access, 'read')
  assert.match(await send('雪松复核码'), /LQ-731/)
  await click('撤销本会话对「甲库」的原文读取权')
  await tip.getByText('尚无已发布知识主题').waitFor()
  await click('撤销本会话对「甲库」的知识主题读取权')
  await tip.waitFor({ state: 'detached' })
  assert.equal((await current()).raw, undefined)
  console.log(
    'Pages-only grant explains missing documents, scoped source selection and search feedback passed',
  )
  // An owner policy can send imported content to a model independently
  // of session permissions. Verify disclosure before either save action.
  for (const mode of ['review', 'auto']) {
    const policy = await call('publish.policy', { libraryId: second, sourceId: 'manual' })
    await call('publish.save', {
      libraryId: second,
      sourceId: 'manual',
      enabled: true,
      config: { mode },
      authorized: true,
      confirmed: true,
      expectedRevision: policy.version,
    })
    await click(shortcut)
    await page
      .locator('input[aria-label="选择会话资料文件"]')
      .setInputFiles({ name: '未提交.pdf', mimeType: 'application/pdf', buffer: pdf })
    await page
      .locator('.k-scope-alert')
      .filter({ hasText: mode === 'auto' ? '自动发布' : '整理后审核' })
      .waitFor()
    await click('关闭窗口')
  }
  assert.equal((await call('library.info', { libraryId: second })).docs, 3)
  assert.equal((await current()).raw, undefined)
  console.log('Manual source policy disclosed before submitting, cancel did not import or grant access')
  // Import a DOCX via the actual composer, then verify the selected
  // library follows the user into the permission panel.
  const sample = JSON.parse(readFileSync(new URL('./fixtures/word.json', import.meta.url), 'utf8'))
  await click(shortcut)
  await click('切换目标知识库')
  await click('个人资料')
  await page.locator('input[aria-label="选择会话资料文件"]').setInputFiles({
    name: 'Word 表格.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: Buffer.from(sample.docx, 'base64'),
  })
  await click('加入本库并在此会话使用')
  await tip.getByText('仅这份 · 可提问').waitFor()
  assert.match(await send('CELL210'), /CELL210/)
  await click('查看出处「Word 表格.docx」第 2 段')
  assert.match(await page.locator('.k-scope-quote mark').innerText(), /CELL210/)
  await click('关闭窗口')
  await click('撤销本会话对「个人资料」的原文读取权')
  await tip.waitFor({ state: 'detached' })
  console.log('Word DOCX imported in the composer, search and table paragraph citation verified')
  await click(shortcut)
  await click('切换目标知识库')
  await click('甲库')
  await click('管理会话与外部连接')
  await page.getByText(sessionId, { exact: true }).first().waitFor()
  const switcher = page.locator('[data-tip="切换知识库"]:visible').first()
  assert.match(await switcher.innerText(), /甲库/)
  for (const name of ['个人资料', '甲库']) {
    await switcher.click()
    await page.getByRole('dialog').getByRole('button', { name, exact: true }).click()
    await page.getByText(sessionId, { exact: true }).first().waitFor()
    assert.match(await switcher.innerText(), new RegExp(name))
  }
  await click('查看全部资料')
  await click('打开「手册.pdf」')
  await click('在当前会话使用这份资料')
  await button('用这份提问').waitFor()
  await click('放弃并关闭')
  assert.equal((await current()).raw, undefined)
  await click('在当前会话使用这份资料')
  await click('用这份提问')
  const after = await until(async () => {
    const g = await current()
    return g.raw ? g : undefined
  }, 'Grant from reader')
  assert.deepEqual(after.raw.docIds, [team.docs.find((x) => x.title === '手册.pdf').id])
  await call('grant.set', { libraryId: second, sessionId, expectedRevision: after.version, access: 'off' })
  console.log('24 · Owner document reader also requires explicit confirmation for the selected session')
  await stop()
  await boot(true)
  const reopened = await call('library.info', { libraryId })
  assert.equal(reopened.docs, 2)
  assert.equal(reopened.pages, 0)
  assert.equal((await current()).raw, undefined)
  assert.equal((await grant()).raw, undefined)
  console.log('Restart retained the imported file and left both grants revoked')
}
