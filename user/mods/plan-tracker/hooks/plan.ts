// $ に触らない純粋な処理。設計: dotagents/docs/design/plan-tracker.md
import type { Change, Origin, Plan, Step, Todo, TodoKind, TodoStatus } from '../types'

export const emptyPlan = (): Plan => ({
  goal: '',
  steps: [],
  todos: [],
  changes: [],
  asking: [],
  updatedAt: '',
})

const MAX_CHANGES = 200

// 引用の照合と ID のために、空白・改行・記号の揺れを詰める
export const normalize = (text: string): string =>
  text.replace(/[`*_>#]/g, '').replace(/\s+/g, ' ').trim()

// 同じ内容の残件が別のターンで抽出されても重複しないよう、正規化した本文から ID を作る（FNV-1a）
export const todoId = (kind: TodoKind, text: string): string => {
  let h = 0x811c9dc5
  for (const c of `${kind}:${normalize(text)}`) {
    h ^= c.codePointAt(0) ?? 0
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return `${kind[0]}${h.toString(36)}`
}

// ---- plan ツール ----

export type PlanInput = {
  goal: string
  steps: Step[]
  todos?: { id?: string; kind: TodoKind; text: string; status: TodoStatus; resolution?: string }[]
}

export const validateSteps = (steps: Step[]): string | null => {
  const ids = new Set<string>()
  let doing = 0
  for (const s of steps) {
    for (const x of [s, ...(s.children ?? [])]) {
      if (ids.has(x.id)) return `工程の id "${x.id}" が重複している`
      ids.add(x.id)
      if (x.status === 'doing') doing += 1
      if (x !== s && 'children' in x && (x as Step).children?.length)
        return `工程 "${x.id}" の子がさらに子を持っている（子は 1 段まで）`
    }
  }
  if (doing > 1) return `doing の工程が ${doing} 個ある（1 つだけにする）`
  return null
}

export const applyPlanInput = (
  plan: Plan,
  input: PlanInput,
  at: string,
): { plan: Plan } | { error: string } => {
  if (typeof input?.goal !== 'string' || !Array.isArray(input.steps))
    return { error: 'goal（文字列）と steps（配列）が必要' }
  const error = validateSteps(input.steps)
  if (error) return { error }
  let next: Plan = { ...plan, goal: input.goal, steps: input.steps, updatedAt: at }
  const todos = input.todos ?? []
  const add = todos.filter(t => !t.id && t.status === 'open')
  const resolve = todos
    .map(t => ({ ...t, id: t.id ?? todoId(t.kind, t.text) }))
    .filter(t => t.status !== 'open' || next.todos.some(x => x.id === t.id))
  next = merge(next, {
    add: add.map(t => ({ kind: t.kind, text: t.text, quote: '' })),
    resolve: resolve.map(t => ({ id: t.id, status: t.status, resolution: t.resolution, quote: '' })),
  }, 'plan', at)
  return { plan: next }
}

// ---- 合流・変化・取り消し ----

export type AddItem = { kind: TodoKind; text: string; quote: string }
export type ResolveItem = { id: string; status: TodoStatus; resolution?: string; quote: string }

export const merge = (
  plan: Plan,
  delta: { add?: AddItem[]; resolve?: ResolveItem[] },
  origin: Origin,
  at: string,
): Plan => {
  const todos = [...plan.todos]
  const change: Change = { id: `c${plan.changes.length}-${at}`, at, origin: origin === 'ask' ? 'ask' : 'extract', added: [], resolved: [] }
  for (const a of delta.add ?? []) {
    const id = todoId(a.kind, a.text)
    // hidden（取り消された）項目も「ある」とみなし、再追加しない
    if (todos.some(t => t.id === id)) continue
    todos.push({ id, kind: a.kind, text: a.text.trim(), status: 'open', source: origin === 'user' ? 'plan' : origin, setBy: origin })
    change.added.push({ todoId: id, quote: a.quote })
  }
  for (const r of delta.resolve ?? []) {
    const i = todos.findIndex(t => t.id === r.id)
    const t = todos[i]
    if (!t || t.status === r.status) continue
    // 開発者が変えた項目は、抽出では変えない
    if (origin === 'extract' && t.setBy === 'user') continue
    todos[i] = { ...t, status: r.status, resolution: r.resolution ?? t.resolution, setBy: origin, hidden: origin === 'user' ? false : t.hidden }
    change.resolved.push({ todoId: t.id, from: t.status, to: r.status, resolution: r.resolution, quote: r.quote })
  }
  const recorded = (origin === 'extract' || origin === 'ask') && (change.added.length || change.resolved.length)
  return {
    ...plan,
    todos,
    changes: recorded ? [...plan.changes, change].slice(-MAX_CHANGES) : plan.changes,
    updatedAt: at,
  }
}

export const undo = (plan: Plan, changeId: string, at: string): Plan => {
  const change = plan.changes.find(c => c.id === changeId)
  if (!change || change.undone) return plan
  const todos = plan.todos.map(t => {
    if (change.added.some(a => a.todoId === t.id))
      return { ...t, status: 'dropped' as const, hidden: true, setBy: 'user' as const }
    const r = change.resolved.find(x => x.todoId === t.id)
    return r ? { ...t, status: r.from, setBy: 'user' as const } : t
  })
  return {
    ...plan,
    todos,
    changes: plan.changes.map(c => (c.id === changeId ? { ...c, undone: true } : c)),
    updatedAt: at,
  }
}

const NEXT_STATUS: Record<TodoStatus, TodoStatus> = { open: 'done', done: 'dropped', dropped: 'open' }

export const cycleTodo = (plan: Plan, id: string, at: string): Plan => {
  const t = plan.todos.find(x => x.id === id)
  if (!t) return plan
  return merge(plan, { resolve: [{ id, status: NEXT_STATUS[t.status], quote: '' }] }, 'user', at)
}

// ---- 抽出 ----

export const EXTRACT_SYSTEM = `あなたは開発者と AI アシスタントの会話から、作業を完了する前に片付いている必要がある事柄を抜き出す。
2 種類を区別する。
- judgement: 決める必要があるが、まだ決まっていない事柄。アシスタントがユーザーに問うているもの、アシスタントやユーザーが「決める必要がある」と挙げた論点を含む。
- dod: 作業の完了の条件のうち、まだ満たされていないもの。ユーザーかアシスタントが述べた完了の条件、完了の前に確かめる必要があると述べられた事柄を含む。完了を妨げない「分からないこと」は含めない。
作業の手順（これから行う工程）は抜き出さない。
入力: 今回のユーザーの発言、今回のアシスタントの返答、片付いていない項目（id 付き）。
片付いていない項目のうち、今回の発言や返答で決まった・答えが出た・満たされたものは resolve に status: done で、不要になったものは status: dropped で入れる。
出力は JSON のみ（前後に説明を書かない）:
{ "add": [{ "kind": "judgement" | "dod", "text": "...", "quote": "..." }],
  "resolve": [{ "id": "...", "status": "done" | "dropped", "resolution": "...", "quote": "..." }] }
text は短い 1 文にする。quote は根拠の文を、今回のユーザーの発言かアシスタントの返答から原文のまま写す（要約しない）。根拠の文を写せないものは出力しない。片付いていない項目と同じ内容は add に入れない。該当が無ければ {"add":[],"resolve":[]} を返す。`

export const openTodos = (plan: Plan): Todo[] =>
  plan.todos.filter(t => t.status === 'open' && !t.hidden)

export const extractPrompt = (prompt: string, answer: string, plan: Plan): string =>
  [
    '## 今回のユーザーの発言',
    prompt || '（なし）',
    '## 今回のアシスタントの返答',
    answer,
    '## 片付いていない項目',
    JSON.stringify(openTodos(plan).map(t => ({ id: t.id, kind: t.kind, text: t.text }))),
  ].join('\n\n')

export type Extraction = { add: AddItem[]; resolve: ResolveItem[] }

export const parseExtraction = (text: string): Extraction | null => {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let raw: unknown
  try {
    raw = JSON.parse(text.slice(start, end + 1))
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object') return null
  const o = raw as { add?: unknown; resolve?: unknown }
  const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0
  const add = (Array.isArray(o.add) ? o.add : []).filter(
    (a): a is AddItem => (a?.kind === 'judgement' || a?.kind === 'dod') && isStr(a.text) && isStr(a.quote),
  )
  const resolve = (Array.isArray(o.resolve) ? o.resolve : []).filter(
    (r): r is ResolveItem => isStr(r?.id) && (r.status === 'done' || r.status === 'dropped') && isStr(r.quote),
  )
  return { add, resolve }
}

// 原文に無い引用を根拠にした追加・消し込みを捨てる
export const verifyQuotes = (ext: Extraction, haystack: string): Extraction => {
  const hay = normalize(haystack)
  const ok = (q: string) => normalize(q).length > 0 && hay.includes(normalize(q))
  return { add: ext.add.filter(a => ok(a.quote)), resolve: ext.resolve.filter(r => ok(r.quote)) }
}

// ---- 表示 ----

export type Counts = { judgement: number; steps: number; dod: number; total: number }

const allSteps = (plan: Plan) => plan.steps.flatMap(s => [s, ...(s.children ?? [])])

export const counts = (plan: Plan): Counts => {
  const open = openTodos(plan)
  const judgement = open.filter(t => t.kind === 'judgement').length
  const dod = open.filter(t => t.kind === 'dod').length
  const steps = allSteps(plan).filter(s => s.status === 'todo' || s.status === 'doing' || s.status === 'blocked').length
  return { judgement, steps, dod, total: judgement + steps + dod }
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)

export const bandLine1 = (plan: Plan): string | null => {
  const c = counts(plan)
  const parts = [c.judgement && `判断 ${c.judgement}`, c.steps && `工程 ${c.steps}`, c.dod && `DoD ${c.dod}`].filter(Boolean)
  const rest = c.total ? `残り ${c.total}（${parts.join('・')}）` : ''
  const top = plan.steps
  const doingIdx = top.findIndex(s => s.status === 'doing' || s.children?.some(x => x.status === 'doing'))
  if (!top.length) return rest || null
  if (!c.total) return `✓ 完了: ${clip(plan.goal, 40)}`
  const doing = doingIdx >= 0 ? top[doingIdx] : undefined
  const after = top.slice(Math.max(doingIdx, 0) + (doing ? 1 : 0)).find(s => s.status === 'todo')
  const head = doing
    ? `▶ ${doingIdx + 1}/${top.length} ${clip(doing.title, 30)}`
    : `· ${top.filter(s => s.status === 'done' || s.status === 'skipped').length}/${top.length}`
  return [head, after && `→ 次: ${clip(after.title, 24)}`, rest && `｜ ${rest}`].filter(Boolean).join(' ')
}

const KIND_LABEL: Record<TodoKind, string> = { judgement: '判断', dod: 'DoD' }

export const bandLine2 = (plan: Plan): string | null => {
  const change = plan.changes.at(-1)
  if (!change) return null
  const byKind = (k: TodoKind) =>
    change.added.filter(a => plan.todos.find(t => t.id === a.todoId)?.kind === k).length
  const adds = (['judgement', 'dod'] as const).filter(k => byKind(k)).map(k => `+${byKind(k)} ${KIND_LABEL[k]}`)
  const res = change.resolved.map(r => {
    const t = plan.todos.find(x => x.id === r.todoId)
    return `${r.to === 'done' ? '✓' : '–'} "${clip(t?.text ?? '?', 20)}"`
  })
  const src = change.origin === 'ask' ? '質問' : '抽出'
  const full = `${src}: ${[...adds, ...res].join(' ／ ')}`
  const short = `${src}: ${[...adds, res.length && `片付け ${res.length}`].filter(Boolean).join(' ／ ')}`
  const line = full.length <= 80 ? full : short
  return change.undone ? `${line}（取り消し済み）` : line
}

export const planSummary = (plan: Plan): string => bandLine1(plan) ?? '計画は空'
