import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  FileText,
  FolderOpen,
  Search,
  Library,
  Plus,
  X,
} from 'lucide-react'
import { Btn, Modal } from '../ui'
import { Choose, Save, useData, type Call, type Row } from './common'
import { ImagePreview } from './Processing'
import { importFile, fileTypes, waitingForImage, hasMedia, autoImageNotice, checkImagePolicy } from './upload'
import { Remember } from './Remember'

type Choice = { documents: Row[]; sources: Row[]; deep?: boolean }
const empty: Choice = { documents: [], sources: [] }
export function serialize(choice: Choice) {
  return {
    docIds: choice.documents.map((d) => d.id),
    sourceIds: choice.sources.map((s) => s.id),
    ...(choice.deep ? { deep: true } : {}),
  }
}
export function selected(row: Row | undefined): Choice {
  return { documents: row?.documents || [], sources: row?.sources || [], deep: row?.raw?.deep === true }
}
export function scopeLabel(r: Row) {
  const labels = [
    ...(r.documents || []).map((d: Row) => d.name),
    ...(r.sources || []).map((d: Row) => d.name + '（含后续新增）'),
  ]
  return labels.length ? labels.join('、') + (r.raw?.deep ? ' · 可连续阅读' : '') : '不读取原文'
}
function DeepRead({
  checked,
  change,
  disabled,
}: {
  checked?: boolean
  change: (checked: boolean) => void
  disabled?: boolean
}) {
  return (
    <label className="k-deep-read">
      <input
        type="checkbox"
        aria-label="允许按页、章节连续阅读"
        checked={!!checked}
        disabled={disabled}
        data-tip="允许模型分次读取所选资料的已提取正文，随原文授权一同撤销"
        onChange={(e) => change(e.target.checked)}
      />
      <span>
        允许按页、章节连续阅读
        {checked && <small className="k-hint">选中资料的全部已提取文字都可能分次发给模型。</small>}
      </span>
    </label>
  )
}
export function notifyGrants() {
  window.dispatchEvent(new Event('dsh-knowledge:grants'))
}

export function ScopePicker({
  call,
  value,
  onChange,
}: {
  call: Call
  value: Choice
  onChange: (v: Choice) => void
}) {
  const [pick, show] = useState<'documents' | 'sources'>()
  const preview = useData(call, value.sources.length ? 'grant.preview' : '', { raw: serialize(value) })
  const names = { documents: '资料', sources: '来源' }
  return (
    <div className="k-scope-picker">
      {preview.value && <span className="k-hint">当前包含 {preview.value.count} 份可用资料</span>}
      {preview.error && <span role="alert">{preview.error}</span>}
      <p>
        原文范围{' '}
        <span className="k-hint">
          {value.documents.length + value.sources.length
            ? value.deep
              ? '可连续阅读'
              : '仅读可用片段'
            : '默认关闭'}
        </span>
      </p>
      {(['documents', 'sources'] as const).map((k) =>
        value[k].map((item) => (
          <div key={k + item.id} className="k-inline">
            <span className="k-truncate">
              {item.name}
              {k === 'sources' ? ' · 含后续新增资料' : ''}
            </span>
            <Btn
              className="icon"
              tip={'移除' + names[k] + '「' + item.name + '」'}
              onClick={() =>
                onChange({ ...value, deep: false, [k]: value[k].filter((x) => x.id !== item.id) })
              }
            >
              <X />
            </Btn>
          </div>
        )),
      )}
      <div className="k-inline">
        <Btn tip="选择可读取的原始资料" onClick={() => show('documents')}>
          <FileText />
          选资料
        </Btn>
        <Btn tip="选择可读取的整个知识源" onClick={() => show('sources')}>
          <FolderOpen />
          选知识源
        </Btn>
      </div>
      {!!(value.documents.length + value.sources.length) && (
        <DeepRead checked={value.deep} change={(deep) => onChange({ ...value, deep })} />
      )}
      {!!(value.documents.length + value.sources.length) && (
        <p className="k-hint">
          允许检索选中资料的原文片段，调用时片段可能发给模型。
          {value.sources.length ? '所选知识源后续新增的资料也会自动可读。' : ''}
        </p>
      )}
      {pick && (
        <Choose
          call={call}
          title={pick === 'documents' ? '选择原始资料' : '选择知识源'}
          op={pick === 'documents' ? 'browse.list' : 'source.list'}
          input={pick === 'documents' ? { kind: 'doc', onlyAvailable: true } : {}}
          selected={value[pick].map((x) => x.id)}
          close={() => show(undefined)}
          select={(r) => {
            if (!value[pick].some((item) => item.id === r.id))
              onChange({
                ...value,
                deep: false,
                [pick]: [...value[pick], { id: r.id, name: r.name || r.title }],
              })
            show(undefined)
          }}
        />
      )}
    </div>
  )
}
type GrantProps = {
  call: Call
  lib: Row
  docId: string
  sessionId?: string
  close: () => void
  notify: (s: string) => void
}
export function Grant({ call, lib, docId, sessionId, close, notify }: GrantProps) {
  const [session, set] = useState<Row | undefined>(
    sessionId ? { id: sessionId, name: '当前会话' } : undefined,
  )
  const [choose, show] = useState(!sessionId)
  const [deep, setDeep] = useState(false)
  const { value, error } = useData(call, 'browse.list', { kind: 'doc', ids: [docId], onlyAvailable: true })
  const doc = value?.items?.[0]
  const current = useData(call, session ? 'grant.get' : '', { sessionId: session?.id })
  return (
    <Modal
      title="在会话中使用资料"
      close={close}
      description={'「' + lib.name + '」 · 只读这份资料，命中片段会交给所选会话的模型。'}
    >
      <strong>{doc?.title || error || (value ? '资料已不可用' : '正在读取资料…')}</strong>
      <Btn className="nav" tip="选择 DSH 主会话" onClick={() => show(true)}>
        <span className="k-truncate">
          {session ? session.name + ' · ' + session.id.slice(-8) : '选择会话'}
        </span>
        <ChevronDown />
      </Btn>
      {current.error && <span role="alert">{current.error}</span>}
      <DeepRead checked={deep} change={setDeep} />
      {current.value && <Explain grant={current.value} />}
      <footer>
        <Btn tip="放弃并关闭" onClick={close}>
          取消
        </Btn>
        {session && doc && current.value && (
          <Save
            tip="用这份提问"
            run={async () => {
              await saveGrant(call, session.id, current.value, [doc.id], [], deep)
              notify('已授权。请在所选会话中提问')
              close()
            }}
          >
            用这份提问
          </Save>
        )}
      </footer>
      {choose && (
        <Choose
          call={call}
          title="选择会话"
          op="session.list"
          close={() => (session ? show(false) : close())}
          select={(s) => {
            setDeep(false)
            set(s)
            show(false)
          }}
        />
      )}
    </Modal>
  )
}
function Explain({ grant }: { grant: Row }) {
  return (
    <p className="k-hint">
      {grant.raw ? '本库之前选择的原文范围将替换为当前选择。' : ''}
      {grant.access !== 'off' ? '已有的知识主题权限保持不变。' : ''}撤销后，已进入对话的内容仍保留。
    </p>
  )
}
async function saveGrant(
  call: Call,
  sessionId: string,
  g: Row,
  docIds: string[],
  sourceIds: string[],
  deep?: boolean,
) {
  await call('grant.set', {
    sessionId,
    access: g.access,
    expectedRevision: g.version,
    raw: { docIds, sourceIds, ...(deep ? { deep: true } : {}) },
  })
  notifyGrants()
}
let lastLibrary = ''
type ContextProps = { call: Call; sessionId: string }
export function ConversationGrant({
  call,
  sessionId,
  close,
  manage,
  initialLibrary,
}: { close: () => void; manage?: (libraryId?: string) => void; initialLibrary?: Row } & ContextProps) {
  const { value, error } = useData(call, 'library.list', { limit: 100 })
  const other = useData(call, 'grant.session', { sessionId })
  const [selectedLib, setLib] = useState<Row | undefined>(initialLibrary)
  const granted = other.value?.grants || []
  const single = granted.length === 1 ? granted[0] : undefined
  const lib =
    selectedLib ||
    (single && { id: single.libraryId, name: single.name }) ||
    value?.items.find((l: Row) => l.id === lastLibrary) ||
    value?.items[0]
  const [file, setFile] = useState<File>()
  const [choice, setChoice] = useState<Choice>(empty)
  const [choose, show] = useState<'library' | 'doc' | 'source'>()
  const [progress, setProgress] = useState<number>()
  const control = useRef<AbortController | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  const scoped = useCallback<Call>(
    (op, input, signal) => call(op, { ...input, libraryId: lib?.id }, signal),
    [call, lib?.id],
  )
  const grant = useData(scoped, lib ? 'grant.get' : '', { sessionId, libraryId: lib?.id })
  const [ocr, recognize] = useState(false)
  const [policyEpoch, recheck] = useState(0)
  // This is independent of the session grant. A first import has no
  // pre-existing library or policy, so it never waits on this lookup.
  const policy = useData(
    scoped,
    lib && file ? 'publish.policy' : '',
    { libraryId: lib?.id, sourceId: 'manual' },
    policyEpoch,
  )
  const media = useData(
    scoped,
    lib && file && hasMedia(file) ? 'media.policy' : '',
    { libraryId: lib?.id, sourceId: 'manual' },
    policyEpoch,
  )
  const [message, feedback] = useState('')
  const [notice, explain] = useState('')
  useEffect(() => () => control.current?.abort(), [])
  function pick(f?: File) {
    if (!f || progress != null) return
    setChoice(empty)
    setFile(f)
    recognize(/\.(png|jpe?g|webp)$/i.test(f.name))
    feedback('')
  }
  const active = file || choice.documents.length || choice.sources.length
  async function confirm(use: boolean) {
    if (control.current || !value || !active) return
    if (lib && !grant.value) throw new Error(grant.error || '请等待会话权限加载完成')
    const c = new AbortController()
    control.current = c
    setProgress(0)
    try {
      if (use && file && /\.(png|jpe?g|webp)$/i.test(file.name) && !ocr)
        throw Error('请勾选本机文字识别，或先只加入本库，在「提取与图片」解析后再授权。')
      if (file && lib) {
        if (hasMedia(file)) {
          try {
            await checkImagePolicy(scoped, lib.id, media.value, c.signal)
          } catch (e) {
            recheck((n) => n + 1)
            throw e
          }
        }
        const latest = await scoped('publish.policy', { sourceId: 'manual' }, c.signal)
        if (latest.enabled && latest.config.mode !== 'collect' && latest.version !== policy.value?.version) {
          recheck((v) => v + 1)
          throw new Error('本库后台整理策略已更新，请核对处理范围后再提交。')
        }
      }
      const dest = lib || (await call('library.create', { name: '个人资料' }, c.signal))
      if (!lib) setLib(dest)
      lastLibrary = dest.id
      const { docIds, sourceIds } = serialize(choice)
      if (file) {
        const doc = await importFile(call, dest.id, file, {
          signal: c.signal,
          ocr: ocr && /\.(png|jpe?g|webp)$/i.test(file.name),
          onProgress: setProgress,
        })
        if (!use && waitingForImage(doc)) {
          feedback('原图已保留，可在「提取与图片」识别或解析。')
          setFile(undefined)
          return
        }
        if (doc.status !== 'available')
          throw new Error(doc.error || '资料暂不可用，未授权当前会话。请在待处理中检查。')
        docIds.push(doc.id)
      }
      c.signal.throwIfAborted()
      if (use) {
        const target: Call = (op, input) => call(op, { ...input, libraryId: dest.id }, c.signal)
        await saveGrant(
          target,
          sessionId,
          grant.value || { access: 'off', version: 0 },
          docIds,
          sourceIds,
          choice.deep,
        )
        close()
      } else {
        feedback('资料已加入本库，没有授予会话使用权。')
        setFile(undefined)
      }
    } finally {
      control.current = null
      setProgress(undefined)
    }
  }
  function cancel() {
    if (control.current) control.current.abort()
    else close()
  }
  return (
    <Modal
      title="在当前会话使用资料"
      close={cancel}
      className="k-scope-dialog"
      description={'当前会话 · ' + sessionId.slice(-8) + '。仅在本次会话中使用，子会话不继承。'}
    >
      {error && <p role="alert">{error}</p>}
      {value && (other.value || other.error) && (
        <>
          <Btn
            className="nav"
            tip="切换目标知识库"
            disabled={!lib || progress != null}
            onClick={() => show('library')}
          >
            <Library />
            <span className="k-truncate">{lib?.name || '个人资料 · 导入时创建'}</span>
            {lib && <ChevronDown />}
          </Btn>
          {!active && grant.value && <GrantSummary grant={grant.value} />}
          {!active && other.value && <SessionTools status={other.value} sessionId={sessionId} call={call} />}
          <input
            ref={picker}
            type="file"
            hidden
            aria-label="选择会话资料文件"
            accept={fileTypes}
            onChange={(e) => {
              pick(e.target.files?.[0])
              e.target.value = ''
            }}
          />
          <div
            className="k-scope-drop"
            onDragOver={(e) => {
              e.preventDefault()
              e.stopPropagation()
            }}
            onDrop={(e) => {
              e.preventDefault()
              e.stopPropagation()
              if (e.dataTransfer.files.length !== 1) explain('请每次选择一份文件')
              else {
                explain('')
                pick(e.dataTransfer.files[0])
              }
            }}
          >
            <Btn
              tip="添加文件并在本次会话使用"
              disabled={progress != null}
              onClick={() => picker.current?.click()}
            >
              <Plus />
              <span className="k-truncate">{file?.name || '添加文件并在本次会话使用'}</span>
            </Btn>
            <span className="k-hint">
              {progress != null
                ? '提取中 · ' + Math.floor(progress) + '%'
                : '可拖入一份 PDF、Word、图片或文本文件。默认在本机保存副本。'}
            </span>
          </div>
          {file && /\.(png|jpe?g|webp)$/i.test(file.name) && (
            <label className="k-proc-toggle">
              <input type="checkbox" checked={ocr} onChange={(e) => recognize(e.target.checked)} />
              在本机识别图片文字并保留原图
            </label>
          )}
          {notice && <p role="alert">{notice}</p>}
          {lib && !file && !active && (
            <Btn className="nav" tip="从库中选取" onClick={() => show('doc')}>
              <FolderOpen />
              从库中选取
              <ArrowRight />
            </Btn>
          )}
          {lib && !file && !active && (
            <Btn className="nav" tip="按知识源授权原文" onClick={() => show('source')}>
              <Library />
              按知识源选择
              <ArrowRight />
            </Btn>
          )}
          {!!active && !file && <ScopePicker call={scoped} value={choice} onChange={setChoice} />}
          {file && (
            <DeepRead
              checked={choice.deep}
              disabled={progress != null}
              change={(deep) => setChoice({ ...choice, deep })}
            />
          )}
          {!!active && (
            <div className="k-scope-note">
              <strong>
                {file || (choice.documents.length === 1 && !choice.sources.length)
                  ? '只读这一份原文'
                  : '只读所选原文'}
              </strong>
              <p>检索命中片段会交给当前会话模型。无需发布知识主题。</p>
              <Explain grant={grant.value || { access: 'off' }} />
              {other.value?.grants.some((g: Row) => g.libraryId !== lib?.id) && (
                <p className="k-hint">其他知识库已授予本会话的权限保持不变。</p>
              )}
            </div>
          )}
          {autoImageNotice(media.value) && (
            <p className="k-scope-alert" role="status">
              {autoImageNotice(media.value)}
            </p>
          )}
          {file && policy.value?.enabled && policy.value.config.mode !== 'collect' && (
            <p className="k-scope-alert" role="status">
              <strong>
                本库「手动添加」已启用{policy.value.config.mode === 'auto' ? '自动发布' : '整理后审核'}。
              </strong>
              即使只加入本库，新资料也会按策略交给 DSH 默认模型后台整理。
              {policy.value.config.mode === 'auto'
                ? '通过检查后自动发布，已有知识主题读取权的会话和外部连接均可查看。'
                : '生成的草稿需经审核才会发布。'}
            </p>
          )}
          {file && policy.error && <p role="alert">无法核对本库后台整理设置，提交时将重试。</p>}
          {grant.error && <span role="alert">{grant.error}</span>}
          {message && <span role="status">{message}</span>}
          <footer>
            {progress != null ? (
              <Btn tip="取消本次添加" onClick={cancel}>
                取消
              </Btn>
            ) : (
              <>
                {!active && manage && (
                  <Btn
                    tip="管理会话与外部连接"
                    onClick={() => {
                      close()
                      manage(lib?.id)
                    }}
                  >
                    管理权限
                  </Btn>
                )}
                {file && (
                  <Save tip="只加入本库" className="" run={() => confirm(false)}>
                    只加入本库
                  </Save>
                )}
                {!!active && (
                  <Save tip={file ? '加入本库并在此会话使用' : '用这份提问'} run={() => confirm(true)}>
                    <Check />
                    {file ? '加入本库并在此会话使用' : '用这份提问'}
                  </Save>
                )}
              </>
            )}
          </footer>
          {choose === 'library' && (
            <Choose
              call={call}
              title="切换知识库"
              op="library.list"
              close={() => show(undefined)}
              select={(l) => {
                setLib(l)
                setChoice(empty)
                show(undefined)
              }}
            />
          )}
          {choose === 'source' && (
            <Choose
              call={scoped}
              title="选择知识源"
              op="source.list"
              close={() => show(undefined)}
              select={(s) => {
                setChoice({ documents: [], sources: [{ id: s.id, name: s.name }] })
                show(undefined)
              }}
            />
          )}
          {choose === 'doc' && (
            <Choose
              call={scoped}
              title="选择原始资料"
              op="browse.list"
              input={{ kind: 'doc', onlyAvailable: true }}
              close={() => show(undefined)}
              select={(d) => {
                setChoice({ documents: [{ id: d.id, name: d.title }], sources: [] })
                show(undefined)
              }}
            />
          )}
        </>
      )}
    </Modal>
  )
}
function GrantSummary({ grant }: { grant: Row }) {
  const inv = grant.inventory
  if (!inv) return null
  const pages = grant.access !== 'off'
  return (
    <div className="k-scope-summary">
      <p>
        本库有 {inv.docs} 份可用原文、{inv.pages} 篇可读知识主题
        {inv.issues ? '，' + inv.issues + ' 份原文异常' : ''}。
      </p>
      <p>
        {grant.raw
          ? '会话已选原文 · ' + scopeLabel(grant)
          : pages
            ? '当前会话只读已发布的知识主题。要问同步的文档，请在下方选资料或知识源。'
            : '选择资料或知识源后即可提问。同步文件不会自动授予会话读取权。'}
      </p>
      {!!inv.stale && pages && <p>另有 {inv.stale} 篇知识主题需要核对引用，暂不参与检索。</p>}
      {!inv.docs && !!inv.issues && <p>请到知识库的「待处理」检查提取失败或失联的原文。</p>}
    </div>
  )
}
const providers: Record<string, string> = {
  'acp-claude': 'Claude Code',
  'acp-codex': 'Codex',
  'acp-opencode': 'OpenCode',
  'acp-pi': 'Pi',
}
function searchLabel(search?: Row) {
  if (!search || search.state === 'never') return '尚未调用检索'
  if (search.state === 'failed') return '上次检索失败'
  return search.hits ? '上次检索命中 ' + search.hits + ' 条' : '上次检索未命中'
}
const retrievalOptions = [
  { value: 'smart', title: '智能', help: '先在本机匹配授权资料，相关时提醒模型检索。' },
  { value: 'priority', title: '优先', help: '每个问题都优先查授权资料，并提醒模型核对出处。' },
  { value: 'manual', title: '按需', help: '关闭本机自动匹配，由模型根据提问决定是否检索。' },
]
function localLabel(check?: Row) {
  if (check?.state === 'matched') return '本机找到 ' + check.hits + ' 条'
  if (check?.state === 'empty') return '本机未命中'
  if (check?.state === 'failed') return '本机匹配未完成'
  if (check?.state === 'skipped') return '本轮未自动检索'
  if (check?.state === 'checking') return '本机匹配中'
  return ''
}
function SessionTools({ status, call, sessionId }: ContextProps & { status: Row }) {
  const [mode, setMode] = useState(status.mode ?? 'smart')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  async function change(next: string) {
    if (pending || next === mode) return
    setError('')
    setPending(true)
    try {
      const result = await call('grant.mode', { sessionId, mode: next })
      setMode(result.mode)
      notifyGrants()
    } catch (e: any) {
      setError(e.message)
    } finally {
      setPending(false)
    }
  }
  if (!status.backend || !status.grants.length) return null
  const { backend, tools, lastSearch } = status
  const bridge = backend.kind === 'bridge'
  const name = bridge ? providers[backend.provider] || backend.provider || '外部内核' : 'DSH'
  const registered = tools?.includes('knowledge_search')
  return (
    <div className="k-scope-retrieval">
      <div className="k-scope-modes" role="group" aria-label="当前会话检索方式">
        <span>会话检索</span>
        {retrievalOptions.map(({ value, title, help }) => (
          <Btn
            key={value}
            disabled={pending}
            aria-pressed={mode === value}
            tip={title + '检索 · ' + help}
            onClick={() => void change(value)}
          >
            {title}
          </Btn>
        ))}
      </div>
      <p className="k-hint">{retrievalOptions.find((o) => o.value === mode)?.help}</p>
      {error && <p role="alert">{error}</p>}
      <details className="k-scope-diagnostics">
        <summary data-tip="查看此会话的工具、检索状态和使用方法">
          {name} · {registered ? '宿主已注册检索工具' : '宿主尚未注册检索工具'} · {searchLabel(lastSearch)}
        </summary>
        {!!localLabel(status.preflight) && (
          <p>{localLabel(status.preflight)}。只有模型调用工具后才会收到引用片段。</p>
        )}
        {registered && <p>{tools.join(' · ')}</p>}
        {bridge && (
          <p>
            {backend.provider === 'acp-claude'
              ? 'Claude Code 可通过 ToolSearch 按需加载知识库工具，首次请求可能只显示工具搜索。'
              : '由 dsh-agent-bridge 转交工具。是否调用由内核和模型决定。'}
          </p>
        )}
        <p>
          {!registered
            ? '请核对主会话授权和内核是否已就绪。'
            : '可直接问「我们项目的发布流程是什么？请附上出处。」'}
        </p>
        {lastSearch?.at && <p>最近一次检索 · {new Date(lastSearch.at).toLocaleString('zh-CN')}</p>}
      </details>
    </div>
  )
}
function emptyScope(g: Row) {
  if (g.raw) return '所选原文暂不可用'
  return g.stalePages ? '知识主题待核对' : '尚无已发布知识主题'
}
export function ConversationDock({ call, sessionId }: ContextProps) {
  const [snapshot, set] = useState<Row>()
  const [chooseFor, choose] = useState<Row>()
  const [ticket, select] = useState<Row>()
  const [error, fail] = useState('')
  useEffect(() => {
    set(undefined)
    select(undefined)
    choose(undefined)
    fail('')
    let current = true,
      pending = false
    const controller = new AbortController()
    const load = async () => {
      if (!current || pending || document.hidden) return
      pending = true
      try {
        const data = await call('grant.session', { sessionId }, controller.signal)
        if (current) set({ ...data, sessionId })
      } catch {
        if (current) set(undefined)
      } finally {
        pending = false
      }
    }
    void load()
    const timer = setInterval(load, 2500)
    window.addEventListener('dsh-knowledge:grants', load)
    return () => {
      current = false
      controller.abort()
      clearInterval(timer)
      window.removeEventListener('dsh-knowledge:grants', load)
    }
  }, [call, sessionId])
  const citation = useData(call, ticket ? 'grant.citation' : '', {
    sessionId,
    ticket: ticket?.ticket,
    libraryId: ticket?.libraryId,
  })
  if (snapshot?.sessionId !== sessionId || !snapshot?.grants.length) return null
  const lookup = snapshot.lastSearch
  const called = lookup && lookup.state !== 'never'
  const local = !snapshot.hits.length && snapshot.preflight?.state === 'matched'
  const citations: Row[] = local ? snapshot.localHits || [] : snapshot.hits
  const option = retrievalOptions.find((o) => o.value === snapshot.mode)
  return (
    <div className="dsk-root dsk-scope-container">
      <div className="k-scope-dock">
        {snapshot.grants.map((g: Row) => {
          const label = g.raw ? scopeLabel(g) : g.name
          const empty = g.visibility === 'empty'
          return (
            <div key={g.libraryId} className="k-scope-chip">
              <FileText />
              <span className="k-truncate">{label}</span>
              <small>
                {g.visibility === 'offline'
                  ? '存储离线'
                  : empty
                    ? emptyScope(g)
                    : !g.raw
                      ? '仅已发布知识主题'
                      : snapshot.grants.length === 1 &&
                          g.raw &&
                          g.access === 'off' &&
                          g.documents.length === 1 &&
                          !g.sources.length
                        ? '仅这份 · 可提问'
                        : '可提问'}
              </small>
              {empty && (
                <Btn
                  className="k-scope-select"
                  tip={
                    g.hasDocuments
                      ? '选择「' + g.name + '」的原文或知识源，无需发布'
                      : '为「' + g.name + '」添加资料并在会话中使用'
                  }
                  onClick={() => choose({ id: g.libraryId, name: g.name })}
                >
                  {g.hasDocuments ? '选原文' : '添加资料'}
                </Btn>
              )}
              <Btn
                className="icon"
                tip={'撤销本会话对「' + g.name + '」的' + (g.raw ? '原文' : '知识主题') + '读取权'}
                onClick={async () => {
                  try {
                    await call('grant.set', {
                      sessionId,
                      libraryId: g.libraryId,
                      access: g.raw ? g.access : 'off',
                      expectedRevision: g.version,
                    })
                    fail('')
                    select(undefined)
                    notifyGrants()
                  } catch (e: any) {
                    fail(e.message)
                  }
                }}
              >
                <X />
              </Btn>
            </div>
          )
        })}
        {snapshot.lastSearch && snapshot.grants.some((g: Row) => g.visibility === 'ready') && (
          <span
            className="k-scope-history"
            role="status"
            tabIndex={0}
            data-tip={
              snapshot.tools?.includes('knowledge_search')
                ? '点击输入框旁的知识库图标切换检索方式。自动匹配仅在本机进行，模型检索后才会收到原文片段。'
                : '工具尚未注册。请在输入框旁的知识库入口检查当前会话。'
            }
          >
            <Search aria-hidden="true" size={14} />
            {snapshot.tools?.includes('knowledge_search') ? (
              <>
                {option?.title || '智能'} · {localLabel(snapshot.preflight) || '可直接提问'}
                {(called || local) && (
                  <>
                    {' '}
                    · {snapshot.backend?.provider === 'acp-claude' ? 'Claude Code ' : '模型 '}
                    {searchLabel(lookup)}
                  </>
                )}
              </>
            ) : (
              '等待检索工具就绪'
            )}
          </span>
        )}
        {chooseFor && (
          <ConversationGrant
            call={call}
            sessionId={sessionId}
            initialLibrary={chooseFor}
            close={() => choose(undefined)}
          />
        )}
        {!!snapshot.hits.length && <Remember call={call} sessionId={sessionId} />}
        {citations.map((r: Row) => (
          <Btn
            key={r.ticket}
            tip={(local ? '查看本机匹配「' : '查看出处「') + r.title + '」' + (r.locator || '')}
            onClick={() => select(r)}
          >
            <BookOpen />
            <span className="k-truncate">{r.title}</span>
            {r.locator}
          </Btn>
        ))}
        {error && <span role="alert">{error}</span>}
        {ticket && citations.some((r: Row) => r.ticket === ticket.ticket) && (
          <Modal
            title={local ? '本机匹配 · 尚未发送给模型' : '查看出处'}
            close={() => select(undefined)}
            className="reading"
          >
            {citation.error && <p role="alert">{citation.error}</p>}
            {citation.value && (
              <>
                <strong>
                  {citation.value.title} · {citation.value.locator}
                </strong>
                <ImagePreview
                  call={call}
                  id={citation.value.id}
                  libraryId={ticket.libraryId}
                  revision={citation.value.revision}
                  locator={citation.value.locator}
                />
                <p className="k-scope-quote">
                  {citation.value.before}
                  <mark>{citation.value.quote}</mark>
                  {citation.value.after}
                </p>
              </>
            )}
          </Modal>
        )}
      </div>
    </div>
  )
}
