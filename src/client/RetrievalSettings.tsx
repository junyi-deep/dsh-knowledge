import { modelGrant, grantTarget } from '../shared/model'
import { ModelConsent } from './ModelConsent'
import { useState, type ReactNode } from 'react'
import { ChevronDown, CircleHelp, RotateCcw } from 'lucide-react'
import { Btn, Input, Menu } from '../ui'
import { useAutosave, type Form } from './Autosave'
import { useData, type Shared } from './common'
import { levels, modes, preset, retrievalSchema, type Retrieval, type Level } from '../shared/retrieval'

function Field({ name, help, children }: { name: string; help: string; children: ReactNode }) {
  return (
    <div className="k-ret-field">
      <span>
        {name}
        <Btn className="icon k-ret-help" data-help="" aria-label={name + '说明'} tip={help}>
          <CircleHelp />
        </Btn>
      </span>
      {children}
    </div>
  )
}

const descriptions = {
  loose: '尽量多找，保留部分匹配的线索。',
  balanced: '兼顾召回与准确性，适合日常查询。',
  strict: '优先返回同时命中主要关键词的片段，可能漏掉同义改写。',
}

const snapshot = ({
  version,
  settings,
  target,
}: {
  version: number
  settings: Retrieval
  target: string
}) => ({
  version,
  fields: { ...settings, rerank: modelGrant(settings.rerank, target) },
})
const settings = (fields: Record<string, unknown>) => ({ ...fields, rerank: !!fields.rerank })
const retrieval: Form = {
  grant: 'rerank',
  read: async (call) => snapshot(await call('retrieval.get')),
  save: async (call, { fields, version }) =>
    snapshot(
      await call('retrieval.save', {
        settings: settings(fields),
        target: grantTarget(fields.rerank),
        expectedRevision: version,
      }),
    ),
  validate: (p) =>
    retrievalSchema.safeParse(settings(p)).success
      ? ''
      : p.candidates < p.limit
        ? '候选数量不能小于最大返回数量。'
        : '请检查高级参数中的数值范围。',
  names: {
    level: '检索方式',
    mode: '检索模式',
    limit: '最大返回数量',
    candidates: '候选数量',
    keywordWeight: '关键词权重',
    semanticWeight: '语义权重',
    filter: '低相关性过滤',
    minimum: '最低匹配度',
    keywordScore: '关键词最低分',
    semanticScore: '语义最低分',
    hybridScore: '混合最低分',
    rerank: '模型重排',
    window: '重排数量',
    rerankMinimum: '重排最低分',
  },
}
export function RetrievalSettings(props: Shared & { advanced?: boolean }) {
  const [retry, reload] = useState(0)
  const { value, error } = useData(props.call, 'retrieval.get', {}, retry)
  if (error)
    return (
      <div role="alert">
        {error}
        <Btn tip="重新读取检索设置" onClick={() => reload((v) => v + 1)}>
          重试
        </Btn>
      </div>
    )
  if (!value) return <span role="status">正在读取检索设置…</span>
  return <RetrievalEditor {...props} initial={snapshot(value)} />
}
function RetrievalEditor(props: Shared & { advanced?: boolean; initial: ReturnType<typeof snapshot> }) {
  const { lib } = props
  const form = useAutosave(props, retrieval, props.initial)
  const [advanced, toggle] = useState(!!props.advanced)
  const [review, ask] = useState(false)
  const grant = form.value.rerank
  const p = settings(form.value) as Retrieval
  const change = (patch: Partial<Retrieval>) => form.edit(patch, true)
  const level = (key: Level) => {
    const next = preset(key)
    change({
      level: key,
      limit: next.limit,
      candidates: next.candidates,
      filter: true,
      minimum: next.minimum,
      rerankMinimum: next.rerankMinimum,
    })
  }
  type Numeric = { [K in keyof Retrieval]: Retrieval[K] extends number | null ? K : never }[keyof Retrieval]
  function number(
    key: Numeric,
    name: string,
    help: string,
    min: number,
    max: number,
    unit = '',
    optional = false,
  ) {
    const v = p[key]
    return (
      <Field name={name} help={help}>
        <span className="k-ret-number">
          <Input
            {...form.input}
            aria-label={name}
            type="number"
            min={min}
            max={max}
            step={optional ? 'any' : 1}
            placeholder={optional ? '不限' : undefined}
            value={v == null || Number.isNaN(v) ? '' : v}
            onChange={(e) =>
              form.edit({ [key]: e.target.value === '' ? (optional ? null : NaN) : e.target.valueAsNumber })
            }
          />
          {unit}
        </span>
      </Field>
    )
  }
  function switcher(key: 'filter' | 'rerank', name: string, help: string) {
    return (
      <Field name={name} help={help}>
        <Btn
          role="switch"
          aria-checked={p[key]}
          className="k-ret-switch"
          aria-label={name}
          tip={(p[key] ? '关闭' : '开启') + name}
          onClick={() => (key === 'rerank' && !p.rerank ? ask(!review) : change({ [key]: !p[key] }))}
        >
          <span />
        </Btn>
      </Field>
    )
  }
  const base = preset(p.level)
  const custom =
    p.minimum !== base.minimum ||
    p.limit !== base.limit ||
    p.candidates !== base.candidates ||
    !p.filter ||
    (p.rerank && p.rerankMinimum !== base.rerankMinimum)
  const local = p.mode === 'local'
  const ready = !!lib.searchEndpoint?.includeRaw
  return (
    <section className="k-ret" aria-label="检索设置">
      <p className="k-hint">仅对「{lib.name}」生效。知识搜索、会话工具和 MCP 共用设置，不改变读取权限。</p>
      <Field
        name="匹配严格程度"
        help="选择档位会重设返回数量、候选数量和两项相关性门槛，并开启低相关性过滤。保留检索模式、权重、XERJ 分数和模型开关。下次查询生效，无需重新建索引。"
      >
        <div className="k-ret-levels" role="group" aria-label="匹配严格程度">
          {(Object.keys(levels) as Level[]).map((key) => (
            <Btn
              key={key}
              aria-pressed={key === p.level}
              aria-label={levels[key]}
              tip={descriptions[key]}
              onClick={() => level(key)}
            >
              {levels[key]}
            </Btn>
          ))}
        </div>
      </Field>
      <p className="k-hint">
        {custom ? '已自定义此档位。' : descriptions[p.level]} 每次最多 {p.limit || '—'} 条
        {p.filter
          ? '，匹配度至少 ' + (Number.isFinite(p.minimum) ? p.minimum : '—') + '%'
          : '，已关闭低相关性过滤'}
        。
      </p>
      {form.feedback()}
      {p.rerank && !local && !advanced && (
        <p className="k-hint">
          {grant === lib.currentModel.key
            ? '已开启模型重排。检索时向 DSH 模型发送问题和候选片段，可能产生费用。'
            : '模型重排已暂停，请展开高级参数核对默认模型。'}
        </p>
      )}
      <Btn
        className="k-ret-more"
        tip={advanced ? '收起高级参数' : '展开高级参数'}
        aria-expanded={advanced}
        onClick={() => toggle(!advanced)}
      >
        高级参数
        <ChevronDown />
      </Btn>
      {advanced && (
        <>
          <Field
            name="检索模式"
            help="自动模式根据 XERJ 后端选择混合或关键词检索。语义优先只在 XERJ 中使用向量，仍合并本地结果。仅本地跳过 XERJ 和 AI 重排，仍可搜索已建的文档、源码和图谱。"
          >
            <Menu
              className="k-ret-mode"
              tip="选择检索模式"
              items={(Object.keys(modes) as Retrieval['mode'][]).map((mode) => ({
                label: modes[mode],
                selected: p.mode === mode,
                action: () => change({ mode }),
              }))}
            >
              {modes[p.mode]}
              <ChevronDown />
            </Menu>
          </Field>
          {!ready && !local && <p className="k-hint">尚未启用 XERJ，当前使用本地检索。</p>}
          {switcher(
            'filter',
            '过滤低相关性结果',
            '合并各路候选后，按照原文、标题、标签、代码符号和关联证据的匹配程度过滤。关闭后仍会校验版本、权限和明确的编号，不会放宽授权。',
          )}
          {number(
            'limit',
            '最大返回数量',
            '知识搜索每次最多显示 1 至 50 条。会话与 MCP 会在此范围内遵守调用方要求和工具自身上限。',
            1,
            50,
            '条',
          )}
          {number(
            'candidates',
            '候选数量',
            '每轮先从 XERJ 请求的分块数量，也限制合并后进入最终排序的候选数。1 至 200，不能低于最大返回数量。数量越大越容易找全，查询也可能更慢。',
            1,
            200,
            '条',
          )}
          {p.filter &&
            number(
              'minimum',
              '最低匹配度',
              '0 至 100。按有效词命中比例计算，完整短语、代码关系、图谱及语义证据也参与判断。分值表示匹配强度，不能解释成答案正确的概率。',
              0,
              100,
              '%',
            )}
          <h3>XERJ</h3>
          <p className="k-hint">权重只用于混合检索。原始分数留空表示不限，只影响 XERJ 候选。</p>
          {number(
            'keywordWeight',
            '关键词权重',
            '混合检索中关键词排名的权重，范围 1 至 10。提高后更偏向精确名称、术语和产品型号，也会改变混合分数的尺度。',
            1,
            10,
          )}
          {number(
            'semanticWeight',
            '语义权重',
            '混合检索中向量排名的权重，范围 1 至 10。提高后更容易找到不同措辞的内容。需要可用的语义索引。',
            1,
            10,
          )}
          {number(
            'keywordScore',
            '关键词最低分',
            '仅对 XERJ 关键词查询设置 min_score。BM25 分值因语料而异，可以大于 1。建议先留空，参考同一索引实测结果再调高。',
            0,
            100000,
            '',
            true,
          )}
          {number(
            'semanticScore',
            '语义最低分',
            '仅对 XERJ 语义查询设置 min_score。分数取决于向量模型与相似度算法，不能直接视为置信度。更换模型后建议重新评估。',
            0,
            100000,
            '',
            true,
          )}
          {number(
            'hybridScore',
            '混合最低分',
            '仅对混合查询设置 min_score。默认权重 2 和 1 时，两路均为第一名的分数约为 0.04918。过高会排除全部 XERJ 结果。',
            0,
            100000,
            '',
            true,
          )}
          <h3>模型重排</h3>
          <p className="k-hint">
            开启后，搜索、会话和 MCP 查询可将问题、候选标题和片段（可能含源码）发送给 DSH
            默认模型，可能产生费用。仅本地模式暂停重排。
          </p>
          {switcher(
            'rerank',
            'AI 重排',
            '将问题与已授权的候选标题、每段最多 480 个字符交给 DSH 默认模型打分排序。最多等待 10 秒，失败时沿用检索排序。仅本地检索和会话预检查不会调用模型。',
          )}
          <ModelConsent
            grant={grant}
            current={lib.currentModel}
            review={review}
            purpose="重排"
            confirm={(rerank) => {
              ask(false)
              form.edit({ rerank }, true)
            }}
          />
          {p.rerank && (
            <>
              {number(
                'window',
                '重排数量',
                '只评估排名靠前的 1 至 20 个候选，数量越大耗时与模型费用越高。设置重排最低分后只返回已评估且达标的结果。',
                1,
                20,
                '条',
              )}
              {number(
                'rerankMinimum',
                '重排最低分',
                '由 DSH 模型为每个候选打 0 至 100 分。低于门槛的片段不返回。设为 0 时只调整顺序，未评分的候选保留在后面。',
                0,
                100,
                '分',
              )}
            </>
          )}
        </>
      )}
      <div className="k-inline k-ret-actions">
        <Btn
          tip="恢复自动检索和全部默认参数"
          onClick={() => {
            ask(false)
            change(preset())
          }}
        >
          <RotateCcw />
          恢复默认
        </Btn>
      </div>
    </section>
  )
}
