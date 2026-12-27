// Run from project root with node prototype/next/build.mjs.
import { build } from 'esbuild'
import { readFileSync, writeFileSync } from 'node:fs'
const load = (file) => readFileSync(file, 'utf8')
const {
  outputFiles: [js],
} = await build({
  entryPoints: ['prototype/next/App.tsx'],
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
  jsx: 'automatic',
  target: 'es2022',
  minify: true,
  legalComments: 'inline',
  define: { 'process.env.NODE_ENV': '"production"' },
})
const notice = [
  'NOTICE',
  'src/LICENSE.yi-ui',
  'node_modules/react/LICENSE',
  'node_modules/react-dom/LICENSE',
  'node_modules/lucide-react/LICENSE',
]
  .map(load)
  .join('\n')
  .replaceAll('--', '- -')
writeFileSync(
  'prototype/next/index.html',
  `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline' blob:; img-src data: blob:; connect-src 'none'; worker-src blob:;">
<title>知识库 · 导入与发布交互原型</title>
<!-- ${notice} -->
<style>${load('src/tokens.css')}\n${load('prototype/next/ui.css')}</style></head>
<body><div id="root"></div><script>${js.text.replace(/<\/script/gi, '<\\/script')}</script></body></html>`,
)
