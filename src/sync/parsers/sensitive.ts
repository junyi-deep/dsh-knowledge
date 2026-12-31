// Apply the same screening to plain text, logs and structured values. Never
// return the offending value in a diagnostic or write it to an index.
const sensitive =
  /password|passwd|passphrase|pwd|secrets?|token|apikey|privatekey|accesskey|auth(?:orization)?(?:key|header)?$|credentials?|cookie|sessionid|clientkey|connectionstring|签名密钥|密钥|密码|口令|令牌/i
export function sensitiveKey(key: string) {
  return sensitive.test(key.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, ''))
}
export const sensitiveValue = (value: string) =>
  /(?:\b(?:bearer|basic)\s+\S{6,}|\b[a-z]{2,20}:\/\/[^\s/:@]+:[^\s/@]+@|-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:sk-[\w-]{16,}|AKIA[A-Z0-9]{16}|gh[pousr]_[\w]{20,}))/i.test(
    value,
  )

export function screenLines(text: string, config = false) {
  let keyBlock = false,
    continuation = false,
    section = false
  const field =
    /(?:pass(?:word|wd|phrase)|pwd|secret|token|api[-_. ]?key|private[-_. ]?key|access[-_. ]?key|authorization|credentials?|cookie|session[-_. ]?id|connection[-_. ]?string|密钥|密码|口令|令牌)["'\s]*[:=]/i
  if (!config && !text.includes('\\u') && !field.test(text) && !sensitiveValue(text)) return text
  const filter = (line: string) => {
    const cleaned = line.replace(/\\u([\da-f]{4})/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    if (config && /^\s*\[.+\]\s*$/.test(cleaned)) section = sensitiveKey(cleaned)
    if (/-----BEGIN [\w ]*PRIVATE KEY-----/.test(line)) keyBlock = true
    const hide =
      keyBlock ||
      section ||
      continuation ||
      sensitiveValue(cleaned) ||
      field.test(cleaned) ||
      (config && sensitiveKey(cleaned.trim().split(/[\s=:]/, 1)[0]))
    continuation = hide && /\\\s*$/.test(line)
    if (/-----END [\w ]*PRIVATE KEY-----/.test(line)) keyBlock = false
    return hide ? '' : line
  }
  // Limit replacement match arrays on very long logs, retaining multiline
  // redaction state across batches.
  const chunks: string[] = []
  for (let start = 0; start < text.length;) {
    const newline = text.indexOf('\n', start + 262144)
    const end = newline === -1 ? text.length : newline + 1
    chunks.push(text.slice(start, end).replace(/[^\n]+/g, filter))
    start = end
  }
  return chunks.join('')
}
