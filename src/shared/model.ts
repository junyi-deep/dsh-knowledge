// Keep reasoning preferences out of the identity. JSON preserves the boundary
// even when provider routes or model IDs contain slashes.
export function modelKey(selection?: { provider: string; model: string }) {
  return selection?.provider && selection.model ? JSON.stringify([selection.provider, selection.model]) : ''
}
export function modelName(target: string) {
  return target ? JSON.parse(target).join(' / ') : '未选择默认模型'
}

// Keep each grant atomic for autosave conflict checks. Earlier versions
// saved only a switch. An enabled but unbound grant may never dispatch.
export const legacyGrant = Symbol('unbound model grant')
export type ModelGrant = false | typeof legacyGrant | string
export function modelGrant(enabled: boolean, target?: string): ModelGrant {
  if (!enabled) return false
  return target || legacyGrant
}

export function grantTarget(grant: ModelGrant) {
  return typeof grant === 'string' ? grant : ''
}
