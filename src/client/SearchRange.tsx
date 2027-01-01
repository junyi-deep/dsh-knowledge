import { useState } from 'react'
import { ChevronDown, X } from 'lucide-react'
import { Btn, Input, Modal } from '../ui'
import { Choose, type Shared, type Row } from './common'
import { ProjectFilter } from './ProjectFilter'

export type SearchRange = {
  sourceId?: string
  sourceName?: string
  projectId?: string
  content?: 'code' | 'docs'
  format?: string
  since?: string
  tag?: string
  tagName?: string
  noExternal?: boolean
}
export function filters(r: SearchRange) {
  return {
    content: r.content,
    sourceId: r.sourceId,
    projectId: r.projectId,
    format: r.format,
    updatedSince: r.since ? new Date(r.since + 'T00:00').getTime() : undefined,
    tags: r.tag ? [r.tag] : [],
  }
}
export function chips(r: SearchRange) {
  return [
    [r.sourceName, { sourceId: undefined, sourceName: undefined }],
    [r.content === 'docs' ? '文档' : r.content === 'code' ? '源码' : '', { content: undefined }],
    [r.format, { format: undefined }],
    [r.since && r.since + ' 起', { since: undefined }],
    [r.tagName && '#' + r.tagName, { tag: undefined, tagName: undefined }],
  ] as const
}
type Props = Pick<Shared, 'call' | 'epoch' | 'lib'> & {
  initial: SearchRange
  apply: (range: SearchRange) => void
  close: () => void
}
export function SearchOptions({ initial, apply, call, epoch, lib, close }: Props) {
  const [r, set] = useState(initial)
  const [picker, choose] = useState<'source' | 'tag'>()
  const source = picker === 'source'
  const restricted = lib.retrieval?.mode === 'local'
  return (
    <Modal title="搜索范围" description={'仅在「' + lib.name + '」内查找，不改变会话权限。'} close={close}>
      <div className="k-inline">
        {(['source', 'tag'] as const).map((key) => {
          const name = key === 'source' ? '知识源' : '标签'
          const selected = key === 'source' ? r.sourceName : r.tagName
          return (
            <div className="k-inline" key={key}>
              <Btn tip={'选择' + name} onClick={() => choose(key)}>
                <span className="k-truncate">{selected || '全部' + name}</span>
                <ChevronDown />
              </Btn>
              {selected && (
                <Btn
                  className="icon"
                  tip={'移除' + name + '筛选'}
                  onClick={() =>
                    set({
                      ...r,
                      ...(key === 'source'
                        ? { sourceId: undefined, sourceName: undefined }
                        : { tag: undefined, tagName: undefined }),
                    })
                  }
                >
                  <X />
                </Btn>
              )}
            </div>
          )
        })}
        <ProjectFilter
          call={call}
          epoch={epoch}
          sourceId={r.sourceId}
          projectId={r.projectId}
          noExternal={restricted || r.noExternal || initial.noExternal}
          choose={(projectId) => set({ ...r, projectId })}
        />
      </div>
      <label>
        内容类型
        <select
          data-tip="限定搜索的内容类型"
          value={r.content || ''}
          onChange={(e) =>
            set({ ...r, content: (e.currentTarget.value || undefined) as SearchRange['content'] })
          }
        >
          <option value="">文档与源码</option>
          <option value="docs">文档</option>
          <option value="code">源码</option>
        </select>
      </label>
      <label>
        文件格式
        <Input
          placeholder="例如 pdf 或 ts"
          maxLength={32}
          value={r.format || ''}
          onChange={(e) => set({ ...r, format: e.target.value })}
        />
      </label>
      <label>
        更新起始日期
        <Input
          data-tip="仅搜索从这天起更新的资料"
          type="date"
          value={r.since || ''}
          onChange={(e) => set({ ...r, since: e.target.value })}
        />
      </label>
      {restricted ? (
        <p className="k-hint">本库仅本地检索，已禁止外发。</p>
      ) : (
        <label>
          <input
            type="checkbox"
            checked={!!r.noExternal}
            onChange={(e) => set({ ...r, noExternal: e.target.checked })}
          />{' '}
          禁止外发
        </label>
      )}
      <p className="k-hint">禁止外发时，仅使用本机能力。此限制也适用于查看原文、提问和重试。</p>
      <footer>
        <Btn
          className="primary"
          tip="应用搜索范围"
          onClick={() =>
            apply({ ...r, format: r.format?.trim().toLowerCase().replace(/^\./, '') || undefined })
          }
        >
          应用
        </Btn>
      </footer>
      {picker && (
        <Choose
          title={source ? '选择知识源' : '选择标签'}
          op={picker + '.list'}
          call={call}
          close={() => choose(undefined)}
          select={(v) => {
            set({
              ...r,
              ...(source ? { sourceId: v.id, sourceName: v.name } : { tag: v.id, tagName: v.label }),
            })
            choose(undefined)
          }}
        />
      )}
    </Modal>
  )
}
