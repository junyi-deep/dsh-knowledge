// Shared by the stdio server and the authenticated host. A raw socket caller
// must pass the same checks as a caller using the MCP SDK.
import { z } from 'zod'

const text = (max) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((s) => !s.includes('\0'))
const requestId = text(128).optional().describe('可选的唯一请求标识。重试时保持不变，不同操作使用不同标识。')
const source = z.strictObject({
  title: text(256),
  text: text(100000).describe('资料原文，由调用方提供。不会读取文件或访问网址。'),
  url: z
    .httpUrl()
    .max(2048)
    .refine((value) => {
      const u = URL.parse(value)
      return u && !u.username && !u.password
    })
    .optional(),
  quote: text(1200).optional().describe('原文中的连续片段，省略时取开头的文字。'),
})
export const managementInputs = {
  add: z.strictObject({
    title: text(256),
    body: text(100000).describe('要直接发布的完整 Markdown 正文。'),
    folderId: z.uuid().optional().describe('用 knowledge_folders 查询本库目录。省略时归入未分类。'),
    tags: z.array(text(64)).max(128).optional(),
    source: source.optional().describe('仅在有真实原文时提供。缺省时不创建来源。'),
    links: z
      .array(
        z.strictObject({
          target: z.uuid().describe('本库已发布的目标知识页 ID'),
          type: text(40),
          evidence: text(600).optional(),
        }),
      )
      .max(32)
      .optional(),
    requestId,
  }),
  propose: z.strictObject({
    pageId: z.uuid(),
    baseVersion: z.int().positive().describe('knowledge_read 返回的 page.version'),
    body: text(100000).describe('建议替换的完整 Markdown 正文，由用户审核后生效。'),
    requestId,
  }),
  folders: z.strictObject({
    query: text(128).optional(),
    limit: z.int().min(1).max(100).optional(),
    cursor: text(4096).optional(),
  }),
}
