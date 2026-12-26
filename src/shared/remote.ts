import type { RemoteResult, TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { z } from 'zod'

export const bundleName = 'dsh-knowledge'
export const serviceKey = 'knowledgeRemote'
export const namespace = 'knowledge'
const id = bundleName + '#' + namespace + '/call'
const request = z.strictObject({
  op: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_.-]{0,79}$/),
  input: z.record(z.string(), z.json()),
})
const response = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), data: z.json() }),
  z.strictObject({ ok: z.literal(false), error: z.string(), code: z.string().optional() }),
])
export type Request = z.infer<typeof request>
export type Response = z.infer<typeof response>
export interface KnowledgeRemote {
  call(request: Request, signal?: AbortSignal): Promise<RemoteResult<Response>>
}
declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertRemoteNamespaceMap {
    knowledge: KnowledgeRemote
  }
  interface TypertRemoteMap {
    'knowledge/call': KnowledgeRemote['call']
  }
}
export const contribution: TypertRemoteContribution = {
  package: bundleName,
  descriptors: [
    {
      id,
      service: serviceKey,
      namespace,
      method: 'call',
      invocation: { kind: 'direct' },
      parameters: [
        {
          name: 'request',
          wire: 'request',
          source: 'json',
          codec: { mode: 'strict', typeSymbol: id + ':input', create: () => request },
        },
      ],
      result: { mode: 'strict', typeSymbol: id + ':output', create: () => response },
      cancellation: { parameter: 'signal' },
    },
  ],
}
