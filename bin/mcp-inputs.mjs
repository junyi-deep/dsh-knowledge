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
// Only exposed for the live host. Snapshots contain no raw-document grants.
export const readOptions = {
  page: z.int().positive().optional().describe('PDF 文件中的实际页码，从 1 开始。'),
  segment: z
    .int()
    .nonnegative()
    .optional()
    .describe('原文分段序号，从 0 开始。可使用上次返回的 previousSegment 或 nextSegment。'),
  context: z
    .int()
    .min(0)
    .max(3)
    .optional()
    .describe('围绕命中位置、指定页或分段，各取前后 0 至 3 段。0 表示读取当前段。'),
  chapter: text(160).optional().describe('章节标题或章号，例如「第三章」或「Chapter 3」。单独使用。'),
  cursor: z
    .uuid()
    .optional()
    .describe('用上次返回的 nextCursor 继续读同一范围。保留 pageId，省略其他位置参数。'),
}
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
