import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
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
  const shortcut = '配置当前会话的知识库'
  const composer = page.locator('[data-composer-input=true]').first()
  const prompt = '每批观察多久？'
  const status = () => call('grant.session', { sessionId })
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
  const box = (name) => page.getByRole('checkbox', { name, exact: true })
  const sourceTab = () => page.getByRole('tab', { name: '知识源', exact: true }).click()
  const filter = () => page.getByRole('textbox', { name: '搜索知识源', exact: true })
  const save = async () => {
    await click('保存选择')
    await button('保存选择').waitFor({ state: 'hidden' })
  }
  assert.equal(await page.getByRole('button', { name: shortcut, exact: true }).count(), 1)
  await composer.fill(prompt)
  await click(shortcut)
  await page.getByText(/还没有知识库/).waitFor()
  await click('取消更改')
  const { id: libraryId } = await call('library.create', { name: '交付库' })
  const { id: other } = await call('library.create', { name: '团队库' })
  const { id: third } = await call('library.create', { name: '独立库' })
  const own = await source(call, fixture, libraryId, '交付资料', { '交付手册.pdf': pdf })
  const team = await source(call, fixture, other, '团队资料', { '团队.txt': 'CLOVER326' })
  const backup = await source(call, fixture, other, '备份资料', { '备份.txt': 'AZURE927' })
  await source(call, fixture, other, '内部资料', { '值班表.txt': 'WEEKEND-934' })
  await call('doc.add', { libraryId: third, title: '公共手册', text: 'MONDAY-123' })
  const grant = () => call('grant.get', { libraryId, sessionId })
  assert.equal((await grant()).access, 'off')
  await click(shortcut)
  await box('交付库').check()
  await sourceTab()
  const covered = box('交付资料 · 交付库 · 已选整库')
  await covered.waitFor()
  assert(await covered.isChecked())
  assert(await covered.isDisabled())
  await click('取消更改')
  assert.equal((await status()).grants.length, 0)
  await click(shortcut)
  await box('交付库').check()
  await box('独立库').check()
  await sourceTab()
  await filter().fill('团队资料')
  await box('团队资料 · 团队库').check()
  assert.equal(await box('内部资料 · 团队库').count(), 0)
  await filter().fill('备份')
  await box('备份资料 · 团队库').check()
  await save()
  const selected = await status()
  assert.equal(selected.grants.length, 3)
  assert.equal(selected.grants.filter((g) => g.raw.all).length, 2)
  assert.deepEqual(
    selected.grants.find((g) => g.libraryId === other).raw.sourceIds.sort(),
    [team.sourceId, backup.sourceId].sort(),
  )
  assert.equal(await composer.evaluate((e) => e.value ?? e.innerText), prompt)
  const answer = await send()
  assert.match(answer, /20分钟/)
  assert.match(answer, /第2页/)
  const hit = (await status()).hits.find((h) => h.id === own.docs[0].id)
  assert(hit)
  const citation = await call('grant.citation', { libraryId, sessionId, ticket: hit.ticket })
  assert.match(normalized(citation.quote), /20分钟/)
  assert.match(await send('CLOVER326'), /CLOVER326/)
  assert.match(await send('AZURE927'), /AZURE927/)
  assert.doesNotMatch(await send('WEEKEND-934'), /WEEKEND-934/)
  console.log(
    'Selected two libraries and two sources from a third library, preserved composer content and verified PDF p.2 and cross-source isolation',
  )
  await click(shortcut)
  await click('清空当前会话的全部知识库选择')
  await save()
  assert.equal((await status()).grants.length, 0)
  assert.equal((await grant()).access, 'off')
  assert.match(await send('CLOVER326', false), /noknowledgeaccess/)
  await stop()
  await boot(true)
  assert.equal((await status()).grants.length, 0)
  assert.equal((await call('library.info', { libraryId })).docs, 1)
  console.log('Clearing permissions removed tools and restart kept documents without restoring access')
}
