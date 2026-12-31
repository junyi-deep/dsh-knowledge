import { formatInfo } from './upload'
import { useState } from 'react'
import { Stethoscope } from 'lucide-react'
import { Btn } from '../ui'
import { useData, type Call } from './common'

export function WordHelp({ call, format }: { call: Call; format?: string }) {
  const [show, expand] = useState(false)
  const word = formatInfo(format || '')?.word
  const status = useData(call, word && show ? 'source.wordStatus' : '', {})
  if (!word) return null
  return (
    <div>
      <Btn
        tip={show ? '收起 Word 提取环境检测结果' : '检测 Word 提取环境'}
        aria-expanded={show}
        onClick={() => expand(!show)}
      >
        <Stethoscope /> {show ? '收起检测结果' : '检测 Word 提取环境'}
      </Btn>
      {show && (
        <p className="k-hint" role={status.error ? 'alert' : 'status'}>
          {status.error || status.value?.message || '正在检查内置 Word 提取器…'}
        </p>
      )}
    </div>
  )
}
