import { z } from 'zod'

export const levels = { balanced: '自动', strict: '更精确', loose: '更全面' } as const
export const modes = {
  auto: '自动',
  local: '仅本地',
  keyword: '关键词',
  hybrid: '混合检索',
  semantic: '语义优先',
} as const
const count = (max: number) => z.number().int().min(1).max(max)
const percent = z.number().int().min(0).max(100)
const score = z.number().min(0).max(100000).nullable()
export const retrievalSchema = z
  .strictObject({
    level: z.enum(['loose', 'balanced', 'strict']),
    mode: z.enum(['auto', 'local', 'keyword', 'hybrid', 'semantic']),
    limit: count(50),
    candidates: count(200),
    keywordWeight: count(10),
    semanticWeight: count(10),
    filter: z.boolean(),
    minimum: percent,
    keywordScore: score,
    semanticScore: score,
    hybridScore: score,
    rerank: z.boolean(),
    window: count(20),
    rerankMinimum: percent,
  })
  .refine((p) => p.candidates >= p.limit, '候选数量不能小于返回数量')
export type Retrieval = z.infer<typeof retrievalSchema>
export type Level = Retrieval['level']
export function preset(level: Level = 'balanced'): Retrieval {
  const defaults = {
    loose: { limit: 30, candidates: 100, minimum: 20, rerankMinimum: 20 },
    balanced: { limit: 20, candidates: 60, minimum: 45, rerankMinimum: 45 },
    strict: { limit: 10, candidates: 40, minimum: 80, rerankMinimum: 80 },
  }
  return {
    level,
    ...defaults[level],
    mode: 'auto',
    keywordWeight: 2,
    semanticWeight: 1,
    filter: true,
    keywordScore: null,
    semanticScore: null,
    hybridScore: null,
    rerank: false,
    window: 10,
  }
}
