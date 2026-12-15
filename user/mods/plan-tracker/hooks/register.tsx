// plan-tracker: 作業の現在地と完了までの残件を帯・pane・質問ダイアログの上に出す。
// 仕様: dotagents/docs/internal/specs/0001-plan-tracker.md / 設計: dotagents/docs/design/plan-tracker.md
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Plan, Step, Todo } from '../types'
import {
  EXTRACT_SYSTEM,
  applyPlanInput,
  bandLine1,
  bandLine2,
  counts,
  cycleTodo,
  emptyPlan,
  extractPrompt,
  merge,
  openTodos,
  parseExtraction,
  planSummary,
  todoId,
  undo,
  verifyQuotes,
} from './plan'
import type { PlanInput } from './plan'

const PANE = 'plan'
const TOOL = 'mcp__plan-tracker__plan'
const plan = atom({ plugin: 'plan-tracker', key: 'plan' } as const, emptyPlan(), { shape: 'plan-1' })
const lastPrompt = atom({ plugin: 'plan-tracker', key: 'lastPrompt' } as const, '')

const GUIDE = `## plan-tracker
ユーザーの画面には、作業の工程と完了までの残件が常に表示されている。3 工程以上かかる依頼を受けたら、作業を始める前に plan ツールで目的と工程を書き、工程を始めた・終えた・増えた・減ったときにも plan を呼ぶ。作業の完了の条件（DoD）を自分で立てたら plan の todos に書き、満たしたら done にする。ユーザーへの質問や決めるべき論点は会話から自動で集められるので、plan に書く必要はない。`

const DESCRIPTION = `ユーザーの画面に、作業の工程と現在地と、完了までの残件を表示するためのツール。あなた自身の記憶のためではない。
3 工程以上かかる依頼を受けたら、作業を始める前に呼ぶ。工程を始めた・終えた・増えた・減ったときに呼ぶ。
毎回、工程の全体を渡す（差分ではない）。doing は常に 1 つだけにする。子の工程は 1 段まで。
作業の完了の条件（DoD）を自分で立てたら todos に kind: "dod", status: "open" で書く。満たしたら同じ id か同じ text で status: "done" にする。
ユーザーへの質問や決めるべき論点は会話から自動で集められるので、書く必要はない。既にある残件を片付いた・不要にしたいときだけ todos に書く。`

const stepSchema = {
  type: 'object',
  required: ['id', 'title', 'status'],
  properties: {
    id: { type: 'string' },
    title: { type: 'string' },
    status: { enum: ['todo', 'doing', 'done', 'skipped', 'blocked'] },
    note: { type: 'string' },
  },
}

const INPUT_SCHEMA = {
  type: 'object',
  required: ['goal', 'steps'],
  properties: {
    goal: { type: 'string', description: 'この作業の目的（1 行）' },
    steps: {
      type: 'array',
      items: { ...stepSchema, properties: { ...stepSchema.properties, children: { type: 'array', items: stepSchema } } },
    },
    todos: {
      type: 'array',
      items: {
        type: 'object',
        required: ['kind', 'text', 'status'],
        properties: {
          id: { type: 'string', description: '既存の残件を指すときの id（省略時は text から求める）' },
          kind: { enum: ['judgement', 'dod'] },
          text: { type: 'string' },
          status: { enum: ['open', 'done', 'dropped'] },
          resolution: { type: 'string' },
        },
      },
    },
  },
}

// $.state を書くたびに $.store にも写し、--resume で戻せるようにする
async function write($: EngineInterface, fn: (p: Plan, at: string) => Plan) {
  const at = new Date(await $.clock.now()).toISOString()
  await update($, plan, p => fn(p ?? emptyPlan(), at))
  const sid = await $.session.id()
  await $.store.set(`plan:${sid}`, await read($, plan))
}

export const register: Register = (on, options) => {
  const extractModel = typeof options.extractModel === 'string' && options.extractModel ? options.extractModel : 'haiku'
  let warnedModel = false

  on('session.start', async ($, e, next) => {
    await $.tool.register({ name: 'plan', description: DESCRIPTION, inputSchema: INPUT_SCHEMA, isDeferred: false })
    await $.command.register({ name: 'plan-tracker', description: '作業の工程と残件を pane で開く' })
    const sid = await $.session.id()
    const saved = (await $.store.get(`plan:${sid}`)) as Plan | undefined
    const current = await read($, plan)
    if (saved && Array.isArray(saved.todos) && !current.updatedAt) await update($, plan, () => saved)
    return next(e)
  })

  on('command.run', { command: 'plan-tracker' }, async $ => {
    const opened = await $.ui.open({ id: PANE, title: 'Plan' })
    return {
      text: opened.isPlaced
        ? 'Plan pane を開いた。'
        : `Plan pane を開けなかった: ${'reason' in opened ? String(opened.reason) : '理由不明'}`,
    }
  }).catch(($, e, next) => next(e))

  on('prompt.compose', async ($, e, next) => {
    const r = await next(e)
    return { sections: [...r.sections, { id: 'plan-tracker:guide', text: GUIDE, scope: 'session' as const }] }
  })

  // ---- plan ツール ----
  on('tool.run', { tool: TOOL }, async ($, e) => {
    const input = e as unknown as PlanInput
    let error: string | null = null
    await write($, (p, at) => {
      const r = applyPlanInput(p, input, at)
      if ('error' in r) {
        error = r.error
        return p
      }
      return r.plan
    })
    if (error) return { deny: `plan を更新しなかった: ${error}` }
    return { result: planSummary(await read($, plan)) }
  }).catch(() => ({ deny: 'plan-tracker の内部エラーで plan を更新できなかった' }))

  // ---- AskUserQuestion: 前に要判断へ足し、答えが返ったら片付ける ----
  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    const questions = ((e as unknown as { questions?: { question?: string }[] }).questions ?? [])
      .map(q => q.question)
      .filter((q): q is string => typeof q === 'string' && q.length > 0)
    const ids = questions.map(q => todoId('judgement', q))
    await write($, (p, at) => ({
      ...merge(p, { add: questions.map(q => ({ kind: 'judgement' as const, text: q, quote: q })) }, 'ask', at),
      asking: ids,
    }))
    const ran = await next(e)
    if (!('deny' in ran && ran.deny) && !ran.isError) {
      const answers = answersOf(ran.result)
      await write($, (p, at) =>
        merge(p, {
          resolve: questions.map((q, i) => ({ id: ids[i]!, status: 'done' as const, resolution: answers[q], quote: q })),
        }, 'ask', at),
      )
    }
    await write($, p => ({ ...p, asking: [] }))
    return ran
  }).catch(($, e, next) => next(e))

  // ---- 抽出 ----
  on('prompt.submit', async ($, e, next) => {
    if (!e.command) await update($, lastPrompt, () => e.text)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId || e.reason !== 'answer' || !e.answer.trim()) return done
    const prompt = await read($, lastPrompt)
    const current = await read($, plan)
    const r = await $.model.complete({
      model: extractModel,
      system: [{ text: EXTRACT_SYSTEM, cache: true }],
      prompt: extractPrompt(prompt, e.answer, current),
      effort: 'low',
      timeoutMs: 60_000,
    }).catch((err: unknown) => ({ isAnswered: false as const, reason: String(err) }))
    if (!r.isAnswered) {
      if (!warnedModel) {
        warnedModel = true
        $.ui.toast(`plan-tracker: 抽出モデル ${extractModel} の呼び出しに失敗（${'reason' in r ? r.reason : '?'}）`)
      }
      return done
    }
    $.ui.log(`plan-tracker extract usage: ${JSON.stringify(r.usage)}`, { to: 'debug' })
    const parsed = parseExtraction(r.text)
    if (!parsed) return done
    const ext = verifyQuotes(parsed, `${prompt}\n${e.answer}`)
    await write($, (p, at) => merge(p, ext, 'extract', at))
    return done
  })

  // ---- 帯 ----
  // ---- statusLine の下（terminal）: 帯の内容をここに出す ----
  on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    const p = await read($, plan)
    const lines = [bandLine1(p), bandLine2(p)].filter((l): l is string => !!l)
    if (!lines.length) return next(e)
    const text = [e.props.text, ...lines].filter(Boolean).join('\n')
    return next({ ...e, props: { ...e.props, text } })
  })

  // ---- 帯（terminal 以外。terminal は statusLine に出す） ----
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || e.surface === 'terminal') return next(e)
    const p = await read($, plan)
    const l1 = bandLine1(p)
    const l2 = bandLine2(p)
    if (!l1 && !l2) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const last = p.changes.at(-1)
    return (
      <Box flexDirection="column">
        {l1 && <Text>{l1}</Text>}
        {l2 && last && (
          <Box>
            <Text dimColor>  {l2} </Text>
            {!last.undone && (
              <Button key="undo" label="取り消す" onPress={() => write($, (q, at) => undo(q, last.id, at))} />
            )}
          </Box>
        )}
      </Box>
    )
  })

  // ---- pane ----
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const p = await read($, plan)
    const c = counts(p)
    const mark = { done: '✓', doing: '▶', todo: '·', blocked: '⏸', skipped: '–' } as const
    const stepRow = (s: Omit<Step, 'children'>, indent: string) => (
      <Text dimColor={s.status === 'done' || s.status === 'skipped'} bold={s.status === 'doing'}>
        {indent}{mark[s.status]} {s.title}
      </Text>
    )
    const todoRow = (t: Todo) => (
      <Box>
        <Button key={`t-${t.id}`} label={t.status === 'open' ? '☐' : t.status === 'done' ? '☑' : '–'} onPress={() => write($, (q, at) => cycleTodo(q, t.id, at))} />
        <Text dimColor={t.status !== 'open'}> {t.text}</Text>
      </Box>
    )
    const recent = p.todos.filter(t => t.status !== 'open' && !t.hidden).slice(-3)
    const open = openTodos(p)
    return (
      <Box flexDirection="column">
        <Text bold>{p.goal || '（目的は未設定）'}</Text>
        <Text dimColor>残り {c.total}（判断 {c.judgement}・工程 {c.steps}・DoD {c.dod}）</Text>
        <Text> </Text>
        <Text bold>工程</Text>
        {p.steps.length === 0 && <Text dimColor>  まだ無い</Text>}
        {p.steps.flatMap(s => [stepRow(s, '  '), ...(s.children ?? []).map(x => stepRow(x, '    '))])}
        <Text> </Text>
        <Text bold>要判断</Text>
        {open.filter(t => t.kind === 'judgement').map(todoRow)}
        <Text bold>DoD</Text>
        {open.filter(t => t.kind === 'dod').map(todoRow)}
        {recent.length > 0 && <Text dimColor>直近に片付いたもの</Text>}
        {recent.map(todoRow)}
        <Text> </Text>
        <Text bold>変化の履歴</Text>
        {p.changes.slice(-10).reverse().map(ch => (
          <Box flexDirection="column">
            <Box>
              <Text dimColor={ch.undone}>{ch.at.slice(11, 19)} {ch.origin === 'ask' ? '質問' : '抽出'}{ch.undone ? '（取り消し済み）' : ''} </Text>
              {!ch.undone && <Button key={`u-${ch.id}`} label="取り消す" onPress={() => write($, (q, at) => undo(q, ch.id, at))} />}
            </Box>
            {ch.added.map(a => (
              <Text dimColor>  + {p.todos.find(t => t.id === a.todoId)?.text} ← "{a.quote.slice(0, 60)}"</Text>
            ))}
            {ch.resolved.map(r => (
              <Text dimColor>  {r.to === 'done' ? '✓' : '–'} {p.todos.find(t => t.id === r.todoId)?.text} ← "{r.quote.slice(0, 60)}"</Text>
            ))}
          </Box>
        ))}
      </Box>
    )
  })

  // ---- 質問ダイアログの上 ----
  on('ui.render', { component: 'AskUserQuestion' }, async ($, e, next) => {
    const node = await next(e)
    const p = await read($, plan)
    const others = openTodos(p).filter(t => t.kind === 'judgement' && !p.asking.includes(t.id))
    if (!others.length) return node
    const { Box, Text } = $.ui.resolve(e)
    const shown = others.slice(0, 4)
    return (
      <Box flexDirection="column">
        <Text dimColor>ほかの要判断（{others.length}）</Text>
        {shown.map(t => <Text dimColor>  ☐ {t.text.slice(0, 70)}</Text>)}
        {others.length > shown.length && <Text dimColor>  ほか {others.length - shown.length} 件</Text>}
        {node}
      </Box>
    )
  })
}

// AskUserQuestion の結果の形は未確認。answers が質問文をキーにした辞書なら拾う
const answersOf = (result: unknown): Record<string, string> => {
  const a = (result as { answers?: unknown } | null)?.answers
  if (!a || typeof a !== 'object') return {}
  return Object.fromEntries(Object.entries(a).map(([k, v]) => [k, String(v)]))
}
