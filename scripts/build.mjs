import { build } from 'esbuild'
import { compileCSS } from './compile-css.mjs'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
mkdirSync('prototype', { recursive: true })
const css = [
  compileCSS(),
  ...['client/knowledge', 'client/tags', 'client/grants', 'demo'].map((name) =>
    readFileSync('src/' + name + '.css', 'utf8'),
  ),
].join('\n')
const js = (
  await build({
    entryPoints: ['src/main.tsx'],
    minify: true,
    write: false,
    format: 'iife',
    bundle: true,
    legalComments: 'inline',
    target: 'es2022',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
).outputFiles[0].text
const license = ['src/LICENSE.yi-ui', 'src/components/ui/LICENSE']
  .map((x) => readFileSync(x, 'utf8'))
  .join('\n')
writeFileSync(
  'prototype/index.html',
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Knowledge · DeepSeek Harness 知识库原型</title><!--${license}--><style>${css}</style></head><body><div id="root"></div><script>${js.replace(/<\/script/gi, '<\\/script')}</script></body></html>`,
)

// CLI and MCP examples are produced from the same sample documents as the offline UI.
const catalog = (
  await build({
    entryPoints: ['src/catalog.ts'],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
  })
).outputFiles[0]
const { seed, snapshot } = await import(
  'data:text/javascript;base64,' + Buffer.from(catalog.contents).toString('base64')
)
mkdirSync('examples', { recursive: true })
for (const book of seed)
  writeFileSync('examples/' + book.id + '.json', JSON.stringify(snapshot(book), null, 2) + '\n')
