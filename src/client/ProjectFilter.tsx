import { SessionMenu } from './UseInSession'
import { useData, type Call, type Row } from './common'

export function ProjectFilter({
  call,
  epoch,
  sourceId,
  projectId,
  noExternal,
  choose,
}: {
  call: Call
  epoch: number
  sourceId?: string
  projectId?: string
  noExternal?: boolean
  choose: (id: string | undefined) => void
}) {
  const { value } = useData(call, 'project.list', { sourceId }, epoch)
  const projects: Row[] = value || []
  if (!projects.length && !projectId) return null
  const project = projects.find((p) => p.id === projectId)
  return (
    <>
      <select
        className="k-project-filter"
        aria-label="筛选代码项目"
        data-tip="只查看指定项目的资料和代码关系"
        value={projectId || ''}
        onChange={(e) => choose(e.currentTarget.value || undefined)}
      >
        <option value="">全部项目</option>
        {projectId && !projects.some((p) => p.id === projectId) && (
          <option value={projectId}>{value ? '项目已不可用' : '读取中…'}</option>
        )}
        {projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      {project && (
        <SessionMenu
          call={call}
          choice={{ kind: 'project', id: project.id, revision: project.revision, noExternal }}
          tip={'项目「' + project.name + '」的更多操作'}
        />
      )}
    </>
  )
}
