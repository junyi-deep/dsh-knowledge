import type { Parser } from './types.ts'
export default [
  { label: '文本', extensions: ['txt', 'rst', 'csv', 'log'], kind: 'text', version: 2 },
  { label: 'Markdown', extensions: ['md', 'mdx', 'markdown'], kind: 'markdown', version: 2 },
  { label: 'Word', extensions: ['doc', 'docx'], kind: 'word', version: 1, legacy: true },
  { label: 'PDF', extensions: ['pdf'], kind: 'pdf', version: 1, legacy: true },
  { label: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'], kind: 'image', version: 1, legacy: true },
] satisfies Parser[]
