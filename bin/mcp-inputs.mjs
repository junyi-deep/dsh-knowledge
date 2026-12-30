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

// The authenticated host checks this schema again for raw socket callers.
export const addInput = z.strictObject({
  title: text(256).describe('资料标题'),
  text: text(100000).describe('资料正文，可使用 Markdown。不会打开本机文件或访问网址。'),
  tags: z.array(text(64)).max(128).optional().describe('资料标签。限定标签的连接只能选授权列表中的标签。'),
  requestId: text(128).optional().describe('可选的幂等标识。重试同一次添加时保持不变。'),
})
