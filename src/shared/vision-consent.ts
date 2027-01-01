type Scope = {
  provider: string
  model: string
  vision: string
  autoVision: boolean
  ocr: boolean
}

// Local recognition can keep legible pages out of an automatic model request.
// Turning it off must not implicitly grant permission for those pages.
export function coversVision(granted: Scope, requested: Scope) {
  return (
    requested.vision === 'off' ||
    (granted.provider === requested.provider &&
      granted.model === requested.model &&
      (granted.vision === requested.vision || granted.vision === 'figures') &&
      (!requested.autoVision || (granted.autoVision && (!granted.ocr || requested.ocr))))
  )
}
