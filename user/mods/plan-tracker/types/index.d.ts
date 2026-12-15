export type StepStatus = 'todo' | 'doing' | 'done' | 'skipped' | 'blocked'
export type Step = {
  id: string
  title: string
  status: StepStatus
  note?: string
  children?: Omit<Step, 'children'>[]
}
export type TodoKind = 'judgement' | 'dod'
export type TodoStatus = 'open' | 'done' | 'dropped'
export type Origin = 'extract' | 'ask' | 'plan' | 'user'
export type Todo = {
  id: string
  kind: TodoKind
  text: string
  status: TodoStatus
  source: 'extract' | 'ask' | 'plan'
  resolution?: string
  setBy?: Origin
  hidden?: boolean
}
export type Change = {
  id: string
  at: string
  origin: 'extract' | 'ask'
  added: { todoId: string; quote: string }[]
  resolved: { todoId: string; from: TodoStatus; to: TodoStatus; resolution?: string; quote: string }[]
  undone?: boolean
}
export type Plan = {
  goal: string
  steps: Step[]
  todos: Todo[]
  changes: Change[]
  asking: string[]
  updatedAt: string
}

declare module 'claude-code' {
  interface PluginState {
    'plan-tracker': { plan: Shaped<Plan>; lastPrompt: string }
  }
}
