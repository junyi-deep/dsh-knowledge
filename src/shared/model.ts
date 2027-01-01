// Keep reasoning preferences out of the identity. JSON preserves the boundary
// even when provider routes or model IDs contain slashes.
export function modelKey(selection?: { provider: string; model: string }) {
  return selection?.provider && selection.model ? JSON.stringify([selection.provider, selection.model]) : ''
}
export function modelName(target: string) {
  return target ? JSON.parse(target).join(' / ') : '未选择默认模型'
}
