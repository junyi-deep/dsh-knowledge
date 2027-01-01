import { useState } from 'react'
import { Copy } from 'lucide-react'
import { Save } from './common'
export function CopyText({ text, source, code }: { text: string; source?: string; code?: boolean }) {
  const [copied, set] = useState(false)
  const tip = code ? '复制代码' : source ? '复制带出处的引用' : '复制原句'
  return (
    <Save
      className=""
      tip={tip}
      run={async () => {
        await navigator.clipboard.writeText(source ? text + '\n—— ' + source : text)
        set(true)
        setTimeout(() => set(false), 1400)
      }}
    >
      <Copy />
      {copied ? '已复制' : code ? '复制代码' : source ? '复制引用' : '复制原句'}
    </Save>
  )
}
