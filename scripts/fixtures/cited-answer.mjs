// Deterministic answer for the local DSH model server in test-live-owner.mjs.
const { kind, prompt } = JSON.parse(Buffer.concat(await Array.fromAsync(process.stdin)).toString())
if (kind === 'text' && prompt.includes('交付手册.pdf') && /每批观察\s*20\s*分钟/.test(prompt)) {
  console.log('每批观察 20 分钟 [1]。')
} else {
  console.log('当前资料没有提供足够依据。')
}
